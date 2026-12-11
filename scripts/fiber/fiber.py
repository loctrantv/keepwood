#!/usr/bin/env python3
"""Small CLI for the 3 Keepwood Fiber testnet nodes (stdlib only).

  info               node pubkey, CKB address, on-chain CKB and stablecoin balances per node
  connect            connect funder and steward to hub over local P2P
  open [CKB]         open channels funder->hub and hub->steward (default 500 CKB each)
  open-udt SUSD|RUSD [AMOUNT]
                     open stablecoin channels funder->hub and hub->steward (default 200 each;
                     funder and hub need that much of the token on L1, plus about 185 CKB each for channel cells)
  channels           list channels and balances (CKB, SUSD, RUSD)
  hold settle|cancel [AMOUNT] [CKB|SUSD|RUSD]
                     hold-invoice test: steward invoice locked by a Keepwood secret,
                     funder pays via hub, then settle (release) or cancel (refund)
"""
import hashlib
import json
import os
import re
import secrets
import sys
import time
import urllib.request

NODES = {"funder": 8227, "hub": 8237, "steward": 8247}
P2P = {"funder": 8228, "hub": 8238, "steward": 8248}
CKB_RPC = os.environ.get("CKB_RPC_URL", "https://testnet.ckbapp.dev/")
SHANNON = 100_000_000
# Testnet stablecoins (xUDT, 8 decimals), whitelisted in each node's config.yml.
# SUSD: Sapa USD, community faucet https://susd.truthixify.dev/ (500 SUSD per address, CKB included).
# RUSD: Stable++ RUSD, fnn's default testnet whitelist entry (faucet often unavailable).
TOKENS = {
    "SUSD": {"code_hash": "0x25c29dc317811a6f6f3985a7a9ebc4838bd388d19d0feeecf0bcd60f6c0975bb", "hash_type": "type",
             "args": "0x6ff0537e5c2510e58ecf8c82766d42e8ff281c993a90189b85178ba6ee19cdc000000000"},
    "RUSD": {"code_hash": "0x1142755a044bf2ee358cba9f2da187ce928c91cd4dc8692ded0337efa677d21a", "hash_type": "type",
             "args": "0x878fcc6f1f08d48e87bb1c3b3d5083f23f8a39c5d5c764f253b55b998526439b"},
}
TOKEN_UNIT = 100_000_000
_id = 0


def rpc(url, method, params=None):
    global _id
    _id += 1
    body = json.dumps({"jsonrpc": "2.0", "id": _id, "method": method,
                       "params": [params] if isinstance(params, dict) else (params or [])}).encode()
    req = urllib.request.Request(url, body, {"Content-Type": "application/json",
                                             "User-Agent": "keepwood-fiber-cli/0.1"})
    with urllib.request.urlopen(req, timeout=60) as r:
        res = json.load(r)
    if "error" in res:
        raise RuntimeError(f"{method}: {res['error']}")
    return res.get("result")


def node(name, method, params=None):
    return rpc(f"http://127.0.0.1:{NODES[name]}", method, params)


# --- CKB testnet address (bech32m full format) -------------------------------
_CHARSET = "qpzry9x8gf2tvdw0s3jn54khce6mua7l"


def _polymod(values):
    gen = [0x3B6A57B2, 0x26508E6D, 0x1EA119FA, 0x3D4233DD, 0x2A1462B3]
    chk = 1
    for v in values:
        b = chk >> 25
        chk = (chk & 0x1FFFFFF) << 5 ^ v
        for i in range(5):
            chk ^= gen[i] if (b >> i) & 1 else 0
    return chk


def _convertbits(data, frombits, tobits):
    acc, bits, ret, maxv = 0, 0, [], (1 << tobits) - 1
    for v in data:
        acc = (acc << frombits) | v
        bits += frombits
        while bits >= tobits:
            bits -= tobits
            ret.append((acc >> bits) & maxv)
    if bits:
        ret.append((acc << (tobits - bits)) & maxv)
    return ret


def script_to_address(script, hrp="ckt"):
    ht = {"data": 0, "type": 1, "data1": 2, "data2": 4}[script["hash_type"]]
    payload = bytes([0x00]) + bytes.fromhex(script["code_hash"][2:]) + bytes([ht]) + bytes.fromhex(script["args"][2:])
    data = _convertbits(payload, 8, 5)
    hrpx = [ord(c) >> 5 for c in hrp] + [0] + [ord(c) & 31 for c in hrp]
    pm = _polymod(hrpx + data + [0] * 6) ^ 0x2BC830A3
    checksum = [(pm >> 5 * (5 - i)) & 31 for i in range(6)]
    return hrp + "1" + "".join(_CHARSET[d] for d in data + checksum)


def balance(script):
    res = rpc(CKB_RPC, "get_cells_capacity",
              [{"script": script, "script_type": "lock"}])
    return int(res["capacity"], 16) / SHANNON if res else 0.0


def udt_balance(lock, token):
    """Sum of a token (xUDT amount = first 16 bytes of cell data, little endian) held by lock."""
    q = {"script": lock, "script_type": "lock", "filter": {"script": TOKENS[token], "script_type": "type"}}
    total, cursor = 0, None
    while True:
        r = rpc(CKB_RPC, "get_cells", [q, "asc", "0x64"] + ([cursor] if cursor else []))
        total += sum(int.from_bytes(bytes.fromhex(c["output_data"][2:34]), "little") for c in r["objects"])
        if len(r["objects"]) < 100:
            return total / TOKEN_UNIT
        cursor = r["last_cursor"]


def token_of(script):
    """Symbol of a channel's funding UDT script: CKB for none, None if not a known token."""
    if not script:
        return "CKB"
    for sym, t in TOKENS.items():
        if script.get("code_hash") == t["code_hash"] and script.get("args") == t["args"]:
            return sym
    return None


# --- commands ----------------------------------------------------------------
def cmd_info():
    for n in NODES:
        try:
            i = node(n, "node_info")
        except Exception as e:  # noqa: BLE001
            print(f"{n}: unreachable ({e})")
            continue
        lock = i["default_funding_lock_script"]
        print(json.dumps({
            "node": n, "version": i.get("version"), "pubkey": i["pubkey"],
            "address": script_to_address(lock), "balance_ckb": balance(lock),
            **{f"balance_{t.lower()}": udt_balance(lock, t) for t in TOKENS},
            "peers": int(i["peers_count"], 16), "channels": int(i["channel_count"], 16),
            "addresses": i.get("addresses"),
        }))


ROOT = os.environ.get("KEEPWOOD_ROOT", "/www/wwwroot/keepwood")


def _peer_id(name):
    """Peer id from node_info, or from the 'Started listening' line in fnn.log
    (node_info.addresses is empty when no public address is announced)."""
    for a in node(name, "node_info").get("addresses", []):
        if "/p2p/" in a:
            return a.split("/p2p/")[1]
    with open(os.path.join(ROOT, "fiber", name, "fnn.log"), encoding="utf-8", errors="replace") as f:
        ids = re.findall(rf"/tcp/{P2P[name]}/p2p/(\w+)", f.read())
    if not ids:
        raise RuntimeError(f"peer id for {name} not found")
    return ids[-1]


def _local_addr(name):
    return f"/ip4/127.0.0.1/tcp/{P2P[name]}/p2p/{_peer_id(name)}"


def cmd_connect():
    hub_addr = _local_addr("hub")
    steward_addr = _local_addr("steward")
    node("funder", "connect_peer", {"address": hub_addr, "save": True})
    node("hub", "connect_peer", {"address": steward_addr, "save": True})
    time.sleep(3)
    for n in NODES:
        print(n, "peers:", [p.get("pubkey") for p in node(n, "list_peers").get("peers", [])])


def cmd_open(ckb=500):
    amt = hex(int(ckb * SHANNON))
    hub_pk = node("hub", "node_info")["pubkey"]
    steward_pk = node("steward", "node_info")["pubkey"]
    print("funder->hub", node("funder", "open_channel", {"pubkey": hub_pk, "funding_amount": amt, "public": True}))
    print("hub->steward", node("hub", "open_channel", {"pubkey": steward_pk, "funding_amount": amt, "public": True}))


def cmd_open_udt(token, amount=200):
    amt = hex(int(amount * TOKEN_UNIT))
    hub_pk = node("hub", "node_info")["pubkey"]
    steward_pk = node("steward", "node_info")["pubkey"]
    for src, dst in (("funder", hub_pk), ("hub", steward_pk)):
        r = node(src, "open_channel", {"pubkey": dst, "funding_amount": amt, "public": True,
                                       "funding_udt_type_script": TOKENS[token]})
        print(f"{src} {token} channel", r)
    print("wait for ChannelReady with: fiber.py channels")


def cmd_channels():
    for n in NODES:
        for c in node(n, "list_channels", {}).get("channels", []):
            asset = token_of(c.get("funding_udt_type_script")) or "other UDT"
            unit = SHANNON if asset == "CKB" else TOKEN_UNIT if asset in TOKENS else 1
            print(json.dumps({
                "node": n, "channel_id": c.get("channel_id"), "peer": c.get("pubkey"), "asset": asset,
                "state": (c.get("state") or {}).get("state_name"), "local": int(c.get("local_balance", "0x0"), 16) / unit,
                "remote": int(c.get("remote_balance", "0x0"), 16) / unit,
            }))


def _wait(fn, want, timeout=120):
    end, last = time.time() + timeout, None
    while time.time() < end:
        last = fn()
        if last in want:
            return last
        time.sleep(2)
    return last


def cmd_hold(mode, amount=1, asset="CKB"):
    preimage = "0x" + secrets.token_hex(32)
    phash = "0x" + hashlib.sha256(bytes.fromhex(preimage[2:])).hexdigest()
    params = {
        "amount": hex(int(amount * (SHANNON if asset == "CKB" else TOKEN_UNIT))), "currency": "Fibt",
        "description": f"keepwood hold test ({mode}, {asset})", "payment_hash": phash,
        "hash_algorithm": "sha256", "expiry": hex(3600),
        "final_expiry_delta": hex(16 * 3600 * 1000),
    }
    if asset != "CKB":
        params["udt_type_script"] = TOKENS[asset]
    inv = node("steward", "new_invoice", params)
    print("invoice created, payment_hash", phash)
    pay = node("funder", "send_payment", {"invoice": inv["invoice_address"]})
    print("payment sent:", pay.get("status"))

    def inv_status():
        return node("steward", "get_invoice", {"payment_hash": phash})["status"]

    print("invoice status after payment:", _wait(inv_status, {"Received", "Paid"}))

    if mode == "settle":
        node("steward", "settle_invoice", {"payment_hash": phash, "payment_preimage": preimage})
    else:
        try:
            r = node("steward", "cancel_invoice", {"payment_hash": phash})
            print("cancel_invoice ->", r.get("status"))
        except RuntimeError as e:
            print("cancel_invoice refused:", e)

    def pay_status():
        return node("funder", "get_payment", {"payment_hash": phash})["status"]

    print("final invoice status:", _wait(inv_status, {"Paid", "Cancelled", "Expired"}, 60))
    print("final payment status:", _wait(pay_status, {"Success", "Failed"}, 60))


if __name__ == "__main__":
    a = sys.argv[1:] or ["info"]
    {"info": lambda: cmd_info(), "connect": lambda: cmd_connect(),
     "open": lambda: cmd_open(float(a[1]) if len(a) > 1 else 500),
     "open-udt": lambda: cmd_open_udt(a[1].upper(), float(a[2]) if len(a) > 2 else 200),
     "channels": lambda: cmd_channels(),
     "hold": lambda: cmd_hold(a[1], float(a[2]) if len(a) > 2 else 1, a[3].upper() if len(a) > 3 else "CKB")}[a[0]]()
