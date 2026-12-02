"""Summarize a rehearsal's broadcast files: one row per transaction with its receipt gas and status.

Usage: python3 -I script/live01/receipts.py <dir of NN_stage.json broadcast copies>
Reads only the given files. Gas is the receipt's gasUsed (what the chain charges, intrinsic and calldata included),
not call-frame gas.
"""

import json
import os
import sys


def main(d: str) -> None:
    rows = []
    for f in sorted(os.listdir(d)):
        if not f.endswith(".json"):
            continue
        b = json.load(open(os.path.join(d, f)))
        stage = f[:-5]
        receipts = {r["transactionHash"]: r for r in b.get("receipts", [])}
        for tx in b.get("transactions", []):
            r = receipts.get(tx.get("hash"), {})
            gas = int(r.get("gasUsed", "0x0"), 16)
            ok = int(r.get("status", "0x0"), 16) == 1
            what = tx.get("function") or ("create " + (tx.get("contractName") or "?") if tx.get("transactionType") in ("CREATE", "CREATE2") else "call")
            rows.append((stage, tx.get("transactionType"), what, tx.get("contractAddress") or tx["transaction"].get("to"), gas, ok))
    total = sum(r[4] for r in rows)
    print("| stage | type | function | target | receipt gas | status |")
    print("| --- | --- | --- | --- | ---: | --- |")
    for s, t, w, a, g, ok in rows:
        print(f"| {s} | {t} | {w} | `{a}` | {g:,} | {'ok' if ok else 'FAILED'} |")
    print()
    print(f"transactions: {len(rows)}; all succeeded: {all(r[5] for r in rows)}; total receipt gas: {total:,}")
    by = {}
    for s, *_, g, _ok in rows:
        by[s] = by.get(s, 0) + g
    print()
    print("| stage | receipt gas |")
    print("| --- | ---: |")
    for s, g in by.items():
        print(f"| {s} | {g:,} |")


if __name__ == "__main__":
    main(sys.argv[1])
