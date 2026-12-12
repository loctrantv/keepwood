#!/usr/bin/env python3
"""Reset demo history: cancel any held Fiber invoice, then delete periods, events, analyses, escrow records and preset parcels.
Escrow cells still live on chain are listed first: close them with `ckbtool escrow-close` or keep their refund tx.
Stop or restart keepwood-api first so no job is running; its next start seeds the current presets again.
Parcels drawn by users are kept. Anchors already on CKB are not affected.
With --parcel <id>, only that parcel's periods, events and analyses are deleted; escrows and parcels are kept.
The worker's cumulative loss history (data/loss) of the same parcels is deleted too, so re-runs start clean."""
import glob
import json
import shutil
import sqlite3
import sys
import urllib.request

args = sys.argv[1:]
ONLY = None
if "--parcel" in args:
    i = args.index("--parcel")
    ONLY = args[i + 1]
    del args[i:i + 2]
ROOT = args[0] if args else "/www/wwwroot/keepwood"
db = sqlite3.connect(f"{ROOT}/data/keepwood.db", timeout=10)


def steward(method, params):
    req = urllib.request.Request("http://127.0.0.1:8247", json.dumps(
        {"jsonrpc": "2.0", "id": 1, "method": method, "params": [params]}).encode(), {"Content-Type": "application/json"})
    return json.load(urllib.request.urlopen(req, timeout=20))


WHERE = " where parcel_id = ?" if ONLY else ""
ARGS = (ONLY,) if ONLY else ()
for pid, state, ph, inv in db.execute("select id, state, payment_hash, invoice from periods" + WHERE, ARGS).fetchall():
    if not inv:
        continue
    st = steward("get_invoice", {"payment_hash": ph}).get("result", {}).get("status")
    if st in ("Open", "Received"):
        r = steward("cancel_invoice", {"payment_hash": ph})
        print(pid, state, st, "-> cancelled" if "result" in r else r)
if ONLY:
    print("events deleted", db.execute("delete from events where period_id in (select id from periods where parcel_id = ?)", ARGS).rowcount)
    for t in ("periods", "analyses"):
        print(t, "deleted", db.execute(f"delete from {t} where parcel_id = ?", ARGS).rowcount)
    db.commit()
    for d in glob.glob(f"{ROOT}/data/loss/{ONLY}-*"):
        shutil.rmtree(d)
        print("loss history deleted", d)
    sys.exit(0)
for eid, state, cell, idx, cap in db.execute("select id, state, cell_tx, cell_index, cell_capacity from escrows").fetchall():
    if state == "active":
        print("escrow", eid, "still holds", cap / 1e8, "CKB in", f"{cell}:{idx}")
for t in ("events", "periods", "analyses", "escrows"):
    print(t, "deleted", db.execute(f"delete from {t}").rowcount)
print("preset parcels deleted", db.execute("delete from parcels where kind='preset'").rowcount)
db.commit()
for d in glob.glob(f"{ROOT}/data/loss/*-*"):
    shutil.rmtree(d)
    print("loss history deleted", d)
