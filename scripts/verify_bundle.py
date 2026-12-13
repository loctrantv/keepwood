#!/usr/bin/env python3
"""Independently verify a Keepwood Evidence Bundle against CKB testnet (stdlib only).

Computes SHA-256 of the exact bundle bytes locally and reads the anchor transaction
directly from a public CKB RPC node, without trusting Keepwood's API.

Examples:
  python3 scripts/verify_bundle.py keepwood-bundle-an_xxx.json 0x<anchor_tx_hash>
  python3 scripts/verify_bundle.py --api https://api.example.com --analysis an_xxx
  python3 scripts/verify_bundle.py bundle.json 0x<tx> --rpc https://testnet.ckbapp.dev/ --json
"""
import argparse
import hashlib
import json
import sys
import urllib.error
import urllib.request

DEFAULT_RPC = "https://testnet.ckbapp.dev/"
MAGIC_HEX = "4b574431"  # ASCII "KWD1"
USER_AGENT = "keepwood-verify/1.0"


def http_get(url):
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(req, timeout=30) as r:
        return r.read()


def ckb_rpc(rpc_url, method, params):
    body = json.dumps({"jsonrpc": "2.0", "id": 1, "method": method, "params": params}).encode()
    req = urllib.request.Request(
        rpc_url,
        data=body,
        headers={"Content-Type": "application/json", "User-Agent": USER_AGENT},
    )
    with urllib.request.urlopen(req, timeout=30) as r:
        res = json.load(r)
    if res.get("error"):
        raise RuntimeError("CKB RPC %s: %s" % (method, res["error"]))
    return res.get("result")


def verify(bundle_bytes, tx_hash, rpc_url=DEFAULT_RPC):
    local_sha = hashlib.sha256(bundle_bytes).hexdigest()
    want_data = ("0x" + MAGIC_HEX + local_sha).lower()
    tx_hash = tx_hash.strip()
    if not tx_hash.startswith("0x"):
        tx_hash = "0x" + tx_hash

    res = ckb_rpc(rpc_url, "get_transaction", [tx_hash])
    if not res or not res.get("transaction"):
        return {
            "verified": False,
            "reason": "transaction not found on CKB node",
            "local_sha256": local_sha,
            "tx_hash": tx_hash,
            "rpc": rpc_url,
            "tx_found": False,
            "output_index": -1,
        }

    tx_status = (res.get("tx_status") or {}).get("status", "unknown")
    block_hash = (res.get("tx_status") or {}).get("block_hash")
    outputs_data = res["transaction"].get("outputs_data") or []
    output_index = -1
    for i, d in enumerate(outputs_data):
        if isinstance(d, str) and d.lower() == want_data:
            output_index = i
            break

    verified = output_index >= 0 and tx_status == "committed"
    summary = {}
    try:
        parsed = json.loads(bundle_bytes.decode("utf-8"))
        period = parsed.get("period") or {}
        summary = {
            "schema": parsed.get("schema"),
            "algo_version": parsed.get("algo_version"),
            "parcel_id": parsed.get("parcel_id"),
            "period": "%s..%s" % (period.get("start", "?"), period.get("end", "?")),
            "status": parsed.get("status"),
        }
    except Exception:  # noqa: BLE001
        pass

    return {
        "verified": verified,
        "local_sha256": local_sha,
        "expected_output_data": want_data,
        "tx_hash": tx_hash,
        "tx_found": True,
        "tx_status": tx_status,
        "block_hash": block_hash,
        "output_index": output_index,
        "rpc": rpc_url,
        "bundle": summary,
    }


def main():
    p = argparse.ArgumentParser(description="Verify a Keepwood Evidence Bundle against CKB testnet.")
    p.add_argument("bundle", nargs="?", help="Path to downloaded keepwood-bundle-*.json")
    p.add_argument("tx_hash", nargs="?", help="CKB anchor transaction hash (0x...)")
    p.add_argument("--api", help="Keepwood API base URL (used with --analysis)")
    p.add_argument("--analysis", help="Analysis ID (e.g. an_xxx) to fetch bundle + anchor_tx from --api")
    p.add_argument("--rpc", default=DEFAULT_RPC, help="Public CKB RPC URL (default: %s)" % DEFAULT_RPC)
    p.add_argument("--json", action="store_true", help="Print JSON output")
    args = p.parse_args()

    try:
        if args.api and args.analysis:
            base = args.api.rstrip("/")
            meta = json.loads(http_get("%s/api/analyses/%s" % (base, args.analysis)).decode("utf-8"))
            tx_hash = args.tx_hash or meta.get("anchor_tx") or ""
            if not tx_hash:
                raise RuntimeError("analysis %s has no anchor_tx yet" % args.analysis)
            bundle_bytes = http_get("%s/api/analyses/%s/bundle" % (base, args.analysis))
        elif args.bundle and args.tx_hash:
            with open(args.bundle, "rb") as f:
                bundle_bytes = f.read()
            tx_hash = args.tx_hash
        else:
            p.print_help(sys.stderr)
            return 2

        report = verify(bundle_bytes, tx_hash, args.rpc)
    except (OSError, urllib.error.URLError, RuntimeError, ValueError) as e:
        if args.json:
            print(json.dumps({"verified": False, "error": str(e)}, indent=2))
        else:
            print("ERROR:", e, file=sys.stderr)
        return 1

    if args.json:
        print(json.dumps(report, indent=2))
    else:
        print("CKB RPC:      ", report["rpc"])
        print("Transaction:  ", report["tx_hash"])
        print("Tx status:    ", report.get("tx_status", "not found"))
        if report.get("block_hash"):
            print("Block hash:   ", report["block_hash"])
        print("Local SHA-256:", report["local_sha256"])
        if report.get("bundle"):
            b = report["bundle"]
            print("Bundle:       ", "%s | %s | %s | %s" % (
                b.get("parcel_id") or "-", b.get("period") or "-", b.get("algo_version") or "-", b.get("status") or "-"))
        if report["output_index"] >= 0:
            print("Anchor match:  output #%d == \"KWD1\" + local SHA-256" % report["output_index"])
        else:
            print("Anchor match:  NO matching output found")
        print("Result:       ", "VERIFIED" if report["verified"] else "NOT VERIFIED")

    return 0 if report["verified"] else 1


if __name__ == "__main__":
    sys.exit(main())
