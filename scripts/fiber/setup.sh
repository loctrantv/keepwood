#!/usr/bin/env bash
# Install fnn and prepare the Fiber testnet nodes (funder, hub, steward).
# Safe to re-run: existing keys are kept; config.yml is regenerated from infra/fiber/config.template.yml.
set -euo pipefail

ROOT="${KEEPWOOD_ROOT:-/www/wwwroot/keepwood}"
FNN_VERSION="${FNN_VERSION:-v0.10.1}"
CKB_RPC_URL="${CKB_RPC_URL:-https://testnet.ckbapp.dev/}"
TEMPLATE="$ROOT/infra/fiber/config.template.yml"

# name:rpc_port:p2p_port. Override to prepare one more node, e.g. a cooperative's own node for the
# "steward runs its own node" demo: FIBER_NODES="coop:8257:8258" scripts/fiber/setup.sh
NODES="${FIBER_NODES:-funder:8227:8228 hub:8237:8238 steward:8247:8248}"

mkdir -p "$ROOT/bin" "$ROOT/fiber"

# 1. fnn binary
if [ ! -x "$ROOT/bin/fnn" ]; then
  tmp="$(mktemp -d)"
  url="https://github.com/nervosnetwork/fiber/releases/download/${FNN_VERSION}/fnn_${FNN_VERSION}-x86_64-linux-portable.tar.gz"
  echo "Downloading $url"
  curl -fsSL "$url" -o "$tmp/fnn.tar.gz"
  tar -xzf "$tmp/fnn.tar.gz" -C "$tmp"
  bin="$(find "$tmp" -type f -name fnn | head -1)"
  [ -n "$bin" ] || { echo "fnn binary not found in archive"; exit 1; }
  install -m 755 "$bin" "$ROOT/bin/fnn"
  rm -rf "$tmp"
fi
"$ROOT/bin/fnn" --version || true

# 2. Shared secret for encrypting node keys (kept out of git)
if [ ! -f "$ROOT/.env.fiber" ]; then
  umask 077
  echo "FIBER_SECRET_KEY_PASSWORD=$(openssl rand -hex 24)" > "$ROOT/.env.fiber"
fi

# 3. Per-node directory, CKB key and config
for spec in $NODES; do
  IFS=: read -r name rpc p2p <<< "$spec"
  dir="$ROOT/fiber/$name"
  mkdir -p "$dir/ckb"
  if [ ! -f "$dir/ckb/key" ]; then
    (umask 077; openssl rand -hex 32 > "$dir/ckb/key")
    echo "Generated CKB key for $name"
  fi
  sed -e "s#__P2P_PORT__#$p2p#" -e "s#__RPC_PORT__#$rpc#" \
      -e "s#__NODE_NAME__#keepwood-$name#" -e "s#__CKB_RPC_URL__#$CKB_RPC_URL#" \
      "$TEMPLATE" > "$dir/config.yml"
  echo "Prepared $name (rpc 127.0.0.1:$rpc, p2p $p2p)"
done
