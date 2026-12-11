#!/usr/bin/env python3
"""Add the SUSD whitelist entry to each node's config.yml (keeps a .bak copy). Restart the nodes afterwards.
Usage: scripts/fiber/add_susd.py [root]"""
import shutil
import sys

ROOT = sys.argv[1] if len(sys.argv) > 1 else "/www/wwwroot/keepwood"
TEMPLATE = f"{ROOT}/infra/fiber/config.template.yml"
start = open(TEMPLATE, encoding="utf8").read()
block = start[start.index("    # Sapa USD (SUSD)"):start.index("\nservices:")].rstrip("\n") + "\n"
for name in ("funder", "hub", "steward"):
    p = f"{ROOT}/fiber/{name}/config.yml"
    s = open(p, encoding="utf8").read()
    if "name: SUSD" in s:
        print(name, "already has SUSD")
        continue
    i = s.index("\nservices:")
    shutil.copy(p, p + ".bak-susd")
    open(p, "w", encoding="utf8").write(s[:i].rstrip("\n") + "\n" + block + s[i:])
    print(name, "SUSD added")
