#!/usr/bin/env bash
# Start / stop / status for the 3 Fiber nodes.
# Uses systemd (keepwood-fnn@<node>) when installed, else falls back to nohup.
# Usage: scripts/fiber/nodes.sh start|stop|status|restart
set -euo pipefail

ROOT="${KEEPWOOD_ROOT:-/www/wwwroot/keepwood}"
NAMES="funder hub steward"

if [ -f /etc/systemd/system/keepwood-fnn@.service ]; then
  case "${1:-status}" in
    start|stop|restart) for n in $NAMES; do sudo systemctl "$1" "keepwood-fnn@$n"; done ;;
    status) for n in $NAMES; do
              printf '%s: %s (pid %s)\n' "$n" "$(systemctl is-active "keepwood-fnn@$n" || true)" \
                "$(systemctl show -p MainPID --value "keepwood-fnn@$n")"; done ;;
    *) echo "usage: $0 start|stop|status|restart"; exit 1 ;;
  esac
  exit 0
fi

# shellcheck disable=SC1091
set -a; . "$ROOT/.env.fiber"; set +a
is_running() { [ -f "$1/fnn.pid" ] && kill -0 "$(cat "$1/fnn.pid")" 2>/dev/null; }

start() {
  for n in $NAMES; do
    d="$ROOT/fiber/$n"
    if is_running "$d"; then echo "$n already running (pid $(cat "$d/fnn.pid"))"; continue; fi
    RUST_LOG="${RUST_LOG:-info}" nohup "$ROOT/bin/fnn" -c "$d/config.yml" -d "$d" >> "$d/fnn.log" 2>&1 &
    echo $! > "$d/fnn.pid"
    echo "$n started (pid $!)"
  done
}
stop() {
  for n in $NAMES; do
    d="$ROOT/fiber/$n"
    if is_running "$d"; then kill "$(cat "$d/fnn.pid")" && echo "$n stopped"; fi
    rm -f "$d/fnn.pid"
  done
}
status() {
  for n in $NAMES; do
    d="$ROOT/fiber/$n"
    if is_running "$d"; then echo "$n: running (pid $(cat "$d/fnn.pid"))"; else echo "$n: stopped"; fi
  done
}
case "${1:-status}" in
  start) start ;;
  stop) stop ;;
  restart) stop; sleep 2; start ;;
  status) status ;;
  *) echo "usage: $0 start|stop|status|restart"; exit 1 ;;
esac
