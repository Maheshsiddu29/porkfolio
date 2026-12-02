#!/usr/bin/env python3
"""GAS-01: per-LP attribution table from opcode_profile.py JSON outputs (fund_P{P}.json) for several P.

Usage: attribution_table.py DIR [--prefix fund] [--ps 1,4,8,16,32] [--ref 16]
Rows: storage variables (SLOAD/SSTORE gas and counts) and non-storage opcode classes. Columns: gas at each P, the
marginal gas per LP between the two largest P (exact for every row that is linear in P), and the reference P's
fixed part (value at ref - ref x marginal)."""
import argparse
import json
import os

ap = argparse.ArgumentParser()
ap.add_argument("dir")
ap.add_argument("--prefix", default="fund")
ap.add_argument("--ps", default="1,4,8,16,32")
ap.add_argument("--ref", type=int, default=16)
a = ap.parse_args()
ps = [int(x) for x in a.ps.split(",")]
D = {p: json.load(open(os.path.join(a.dir, f"{a.prefix}_P{p}.json"))) for p in ps}
rows = {}


def add(key, p, gas, cnt=None):
    r = rows.setdefault(key, {})
    g0, c0 = r.get(p, (0, ""))
    c = "; ".join(x for x in (c0, cnt or "") if x)
    r[p] = (g0 + gas, c)


for p, d in D.items():
    for v, c in d["by_variable"].items():
        base = v.split("[i]")[0] if not v.startswith("?") else v
        reads = c.get("SLOAD cold", 0), c.get("SLOAD warm", 0)
        w = {k[7:]: n for k, n in c.items() if k.startswith("SSTORE ")}
        sl = reads[0] * 2100 + reads[1] * 100
        add(f"{base}: SLOAD", p, sl, f"{reads[0]} cold / {reads[1]} warm")
        add(f"{base}: SSTORE", p, c["gas"] - sl, ", ".join(f"{n}x{k.split()[0]}" for k, n in sorted(w.items())))
    for k, c in d["by_class"].items():
        if k in ("SLOAD", "SSTORE"):
            continue
        add(f"compute: {k}", p, c["gas"], f"{c['ops']} ops")
    add("TOTAL frame (excl. child calls)", p, d["frame_gas_excl_child_calls"])
hi, lo = ps[-1], ps[-2]
print(f"| Item | " + " | ".join(f"P={p}" for p in ps) + f" | per LP ({lo}->{hi}) | fixed at P={a.ref} | counts at P={a.ref} |")
print("| --- | " + " | ".join("---:" for _ in ps) + " | ---: | ---: | --- |")
order = sorted(rows, key=lambda k: (k.startswith("TOTAL"), -rows[k].get(a.ref, (0, ""))[0]))
for k in order:
    r = rows[k]
    if all(r.get(p, (0, ""))[0] == 0 for p in ps):
        continue
    g = [r.get(p, (0, ""))[0] for p in ps]
    m = (r.get(hi, (0, ""))[0] - r.get(lo, (0, ""))[0]) / (hi - lo)
    fx = r.get(a.ref, (0, ""))[0] - a.ref * m
    print(f"| {k} | " + " | ".join(f"{x:,}" for x in g) + f" | {m:,.0f} | {fx:,.0f} | {r.get(a.ref, (0, ''))[1]} |")
