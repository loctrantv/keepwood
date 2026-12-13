#!/usr/bin/env bash
# Build and restart Keepwood API + worker on the VPS. Fiber nodes are NOT restarted
# (channels stay open). Run from anywhere: bash scripts/deploy.sh
set -euo pipefail
ROOT="${KEEPWOOD_ROOT:-/www/wwwroot/keepwood}"
cd "$ROOT"
export PATH="$PATH:/usr/local/go/bin"

if [ -d .git ]; then
  echo "== git pull"; git pull --ff-only
fi

echo "== build Go binaries"
( cd backend && go build -o ../bin/keepwood-api.new ./cmd/api && go build -o ../bin/ckbtool.new ./cmd/ckbtool )
mv bin/keepwood-api.new bin/keepwood-api
mv bin/ckbtool.new bin/ckbtool

echo "== worker deps"
[ -d worker/.venv ] || python3 -m venv worker/.venv
worker/.venv/bin/pip install -q -r worker/requirements.txt

echo "== first-run files"
mkdir -p data && chmod 700 data
[ -f .env.api ] || { cp .env.api.example .env.api; chmod 600 .env.api; echo "created .env.api (edit KW_CORS_ORIGINS)"; }
[ -f data/anchor.key ] || { (umask 077; openssl rand -hex 32 > data/anchor.key); echo "created anchor key: fund its address from the faucet"; }

echo "== systemd units + restart (sudo)"
# One sudo call (one password prompt): install units, restart worker + api. Fiber nodes are untouched.
sudo bash -c "bash scripts/install-systemd.sh worker && bash scripts/install-systemd.sh api"

echo "== health"
sleep 3
systemctl is-active keepwood-worker keepwood-api keepwood-fnn@funder keepwood-fnn@hub keepwood-fnn@steward
curl -fsS 127.0.0.1:8791/health && echo
curl -fsS 127.0.0.1:8790/api/status | python3 -c 'import json,sys; d=json.load(sys.stdin); print("fiber online:", sum(n["online"] for n in d["fiber"]), "/ 3 | worker:", d["worker_ok"], "| anchor CKB:", d.get("anchor",{}).get("balance_ckb"))'
