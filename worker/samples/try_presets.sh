#!/bin/bash
# Run analyze-only on sample parcels for a few months, print the decision summary. Usage: try_presets.sh name:YYYY-MM ...
cd "$(dirname "$0")"
for arg in "$@"; do
  n=${arg%%:*}; m=${arg#*:}; s="$m-01"; e=$(date -d "$s +1 month" +%F)
  python3 - "$n" "$s" "$e" <<'PY'
import json, sys, urllib.request
n, s, e = sys.argv[1:]
aoi = json.load(open(n + ".geojson", encoding="utf8"))
req = urllib.request.Request("http://127.0.0.1:8791/analyze", json.dumps({"aoi": aoi, "start": s, "end": e, "parcel_id": n}).encode(), {"Content-Type": "application/json"})
try:
    r = json.load(urllib.request.urlopen(req, timeout=900))
except Exception as x:
    print(n, s, "ERROR", getattr(x, "read", lambda: str(x).encode())()[:300]); sys.exit()
b = json.loads(r["bundle_canonical"]); s2 = b["sources"]["sentinel2"]; s1 = b["sources"].get("sentinel1") or {}
print(n, s, r["status"], "| forest", s2.get("baseline_forest_ha"), "ha clean", s2.get("clean_share"), "loss", s2.get("loss_ha"), "patch", s2.get("largest_patch_ha"), "| s1 loss", s1.get("loss_ha"), "|", r["reason"][:120])
PY
done
