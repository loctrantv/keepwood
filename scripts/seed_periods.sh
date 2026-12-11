#!/usr/bin/env bash
# Queue monthly payout periods for the preset control parcels (demo history).
# Usage (on the server): scripts/seed_periods.sh [year] [first_month] [last_month] [amount] [CKB|RUSD]
# Needs KW_ADMIN_TOKEN in .env.api (skips the public rate limit). Jobs run one at a time in the API.
# OWN_NODE_PARCELS="can-gio-mangrove" COOP_PUBKEY=02...: those parcels are paid to the steward's own node (coop daemon).
# Optional: PARCELS="u-minh-thuong-peat altamira-loss" (default: all four presets), DAYS="01-10" for a partial month.
set -euo pipefail
ROOT="${KEEPWOOD_ROOT:-/www/wwwroot/keepwood}"
API="${KW_API:-http://127.0.0.1:8790}"
TOKEN="$(grep -E '^KW_ADMIN_TOKEN=' "$ROOT/.env.api" | cut -d= -f2-)"
[ -n "$TOKEN" ] || { echo "set KW_ADMIN_TOKEN in $ROOT/.env.api first"; exit 1; }
YEAR="${1:-2026}"; FIRST="${2:-1}"; LAST="${3:-11}"; AMT="${4:-2}"; ASSET="${5:-CKB}"
for m in $(seq "$FIRST" "$LAST"); do
  start=$(printf '%s-%02d-01' "$YEAR" "$m")
  end=$(date -d "$start +1 month -1 day" +%F)
  if [ -n "${DAYS:-}" ]; then start=$(printf '%s-%02d-%s' "$YEAR" "$m" "${DAYS%-*}"); end=$(printf '%s-%02d-%s' "$YEAR" "$m" "${DAYS#*-}"); fi
  for parcel in ${PARCELS:-can-gio-mangrove u-minh-thuong-peat leuweung-sancang altamira-loss}; do
    steward=""
    case " ${OWN_NODE_PARCELS:-} " in *" $parcel "*) steward=",\"steward\":\"own_node\",\"steward_pubkey\":\"$COOP_PUBKEY\"";; esac
    r=$(curl -s -X POST "$API/api/parcels/$parcel/periods" -H "Content-Type: application/json" -H "X-Admin-Token: $TOKEN" \
      -d "{\"start\":\"$start\",\"end\":\"$end\",\"asset\":\"$ASSET\",\"amount\":$AMT$steward}")
    echo "$parcel $start..$end -> $(echo "$r" | python3 -c 'import json,sys; d=json.load(sys.stdin); print(d.get("id") or d.get("error"))')"
  done
done
