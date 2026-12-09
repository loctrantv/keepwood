#!/usr/bin/env python3
"""Reset demo history: cancel any held Fiber invoice, then delete periods, events, analyses and preset parcels.
Stop or restart keepwood-api first so no job is running; its next start seeds the current presets again.
Parcels drawn by users are kept. Anchors already on CKB are not affected."""
import json
import sqlite3
import sys
import urllib.request

ROOT = sys.argv[1] if len(sys.argv) > 1 else "/www/wwwroot/keepwood"
db = sqlite3.connect(f"{ROOT}/data/keepwood.db", timeout=10)


def steward(method, params):
    req = urllib.request.Request("http://127.0.0.1:8247", json.dumps(
        {"jsonrpc": "2.0", "id": 1, "method": method, "params": [params]}).encode(), {"Content-Type": "application/json"})
    return json.load(urllib.request.urlopen(req, timeout=20))


for pid, state, ph, inv in db.execute("select id, state, payment_hash, invoice from periods").fetchall():
    if not inv:
        continue
    st = steward("get_invoice", {"payment_hash": ph}).get("result", {}).get("status")
    if st in ("Open", "Received"):
        r = steward("cancel_invoice", {"payment_hash": ph})
        print(pid, state, st, "-> cancelled" if "result" in r else r)
for t in ("events", "periods", "analyses"):
    print(t, "deleted", db.execute(f"delete from {t}").rowcount)
print("preset parcels deleted", db.execute("delete from parcels where kind='preset'").rowcount)
db.commit()
