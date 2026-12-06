#!/usr/bin/env bash
# Install Keepwood systemd units. Run with sudo.
# Usage: sudo scripts/install-systemd.sh [fnn|api|worker|all]
set -euo pipefail
ROOT="${KEEPWOOD_ROOT:-/www/wwwroot/keepwood}"
what="${1:-all}"

install_unit() { install -m 644 "$ROOT/infra/systemd/$1" "/etc/systemd/system/$1"; echo "installed $1"; }

if [ "$what" = fnn ] || [ "$what" = all ]; then
  # migrate from nohup: stop old processes first (keeps all node data and channels)
  for n in funder hub steward; do
    p="$ROOT/fiber/$n/fnn.pid"
    if [ -f "$p" ] && kill -0 "$(cat "$p")" 2>/dev/null; then
      kill "$(cat "$p")"; while kill -0 "$(cat "$p")" 2>/dev/null; do sleep 1; done
      echo "stopped nohup $n"
    fi
    rm -f "$p"
  done
  install_unit keepwood-fnn@.service
  systemctl daemon-reload
  for n in funder hub steward; do systemctl enable --now "keepwood-fnn@$n"; done
fi
for svc in api worker; do
  if { [ "$what" = "$svc" ] || [ "$what" = all ]; } && [ -f "$ROOT/infra/systemd/keepwood-$svc.service" ]; then
    install_unit "keepwood-$svc.service"
    systemctl daemon-reload
    systemctl enable "keepwood-$svc"; systemctl restart "keepwood-$svc"
  fi
done
