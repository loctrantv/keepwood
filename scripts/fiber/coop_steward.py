#!/usr/bin/env python3
"""A forest steward (cooperative / NGO) running its OWN Fiber node against the Keepwood API.

Keepwood never gets this node's keys or RPC. For every own_node period registered to this node's pubkey:
  awaiting_invoice -> issue a hold invoice for Keepwood's payment_hash on this node, POST it to Keepwood
  released         -> read the preimage Keepwood published, settle the invoice on this node (get paid)
  withheld         -> cancel the invoice so the funder's payment returns at once (else it expires)

Usage:
  coop_steward.py pubkey                      print this node's pubkey (register it with the period)
  coop_steward.py run [--once]                handle periods (loop every 10 s)
Env: COOP_RPC (default http://127.0.0.1:8257), KEEPWOOD_API (default http://127.0.0.1:8790)
"""
import json
import os
import sys
import time
import urllib.request

RPC = os.environ.get("COOP_RPC", "http://127.0.0.1:8257")
API = os.environ.get("KEEPWOOD_API", "http://127.0.0.1:8790")
ADMIN_TOKEN = os.environ.get("KEEPWOOD_ADMIN_TOKEN", "")
# Asset scripts this cooperative accepts (must match its node's udt_whitelist).
UDT = {
    "SUSD": {"code_hash": "0x25c29dc317811a6f6f3985a7a9ebc4838bd388d19d0feeecf0bcd60f6c0975bb", "hash_type": "type",
             "args": "0x6ff0537e5c2510e58ecf8c82766d42e8ff281c993a90189b85178ba6ee19cdc000000000"},
    "RUSD": {"code_hash": "0x1142755a044bf2ee358cba9f2da187ce928c91cd4dc8692ded0337efa677d21a", "hash_type": "type",
             "args": "0x878fcc6f1f08d48e87bb1c3b3d5083f23f8a39c5d5c764f253b55b998526439b"},
}


def http(url, body=None, headers=None):
    hdrs = {"Content-Type": "application/json", "User-Agent": "keepwood-coop/0.1"}
    if headers:
        hdrs.update(headers)
    req = urllib.request.Request(url, json.dumps(body).encode() if body is not None else None, hdrs)
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            return json.load(r)
    except urllib.error.HTTPError as e:
        return {"error": e.read().decode(errors="replace")}


def api_headers():
    return {"X-Admin-Token": ADMIN_TOKEN} if ADMIN_TOKEN else None


def node(method, params=None):
    r = http(RPC, {"jsonrpc": "2.0", "id": 1, "method": method, "params": [params] if params is not None else []})
    if "error" in r:
        raise RuntimeError(f"{method}: {r['error']}")
    return r["result"]


def handle(me):
    periods = http(f"{API}/api/periods")
    if not isinstance(periods, list):
        raise RuntimeError(f"list periods failed: {periods}")
    for p in periods:
        if p.get("steward_mode") != "own_node" or p.get("steward_pubkey", "").lower() != me:
            continue
        pid, st, ph = p["id"], p["state"], p["payment_hash"]
        if st == "awaiting_invoice":
            try:
                inv = node("get_invoice", {"payment_hash": ph})["invoice_address"]
            except RuntimeError:
                params = {"amount": hex(p["amount_base"]), "currency": "Fibt", "payment_hash": ph, "hash_algorithm": "sha256",
                          "description": f"Keepwood {p['parcel_id']} {p['period_start']}..{p['period_end']}",
                          "expiry": hex(24 * 3600), "final_expiry_delta": hex(16 * 3600 * 1000)}
                if p["asset"] != "CKB":
                    params["udt_type_script"] = UDT[p["asset"]]
                inv = node("new_invoice", params)["invoice_address"]
            r = http(f"{API}/api/periods/{pid}/invoice", {"invoice": inv}, api_headers())
            print(pid, "invoice submitted" if "error" not in r else f"invoice rejected: {r['error']}", flush=True)
        elif st == "released":
            pre = http(f"{API}/api/periods/{pid}").get("preimage")
            if pre and node("get_invoice", {"payment_hash": ph})["status"] == "Received":
                node("settle_invoice", {"payment_hash": ph, "payment_preimage": pre})
                print(pid, "settled with the released preimage", flush=True)
        elif st == "withheld":
            if node("get_invoice", {"payment_hash": ph})["status"] in ("Open", "Received"):
                node("cancel_invoice", {"payment_hash": ph})
                print(pid, "verification failed: invoice cancelled, funder refunded", flush=True)


if __name__ == "__main__":
    cmd = sys.argv[1] if len(sys.argv) > 1 else "run"
    me = node("node_info")["pubkey"].lower()
    if cmd == "pubkey":
        print(me)
        sys.exit(0)
    while True:
        try:
            handle(me)
        except Exception as e:  # noqa: BLE001 - keep the daemon alive
            print("error:", e, flush=True)
        if "--once" in sys.argv:
            break
        time.sleep(10)
