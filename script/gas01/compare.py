#!/usr/bin/env python3
"""GAS-01: joins `RC2GAS|section|label|P|legs|gas` rows of a baseline and a candidate log into a markdown table.
Usage: compare.py BASE.log CAND.log [--json OUT.json]"""
import json, re, sys
def rows(path):
    out = {}
    order = []
    for line in open(path):
        m = re.search(r"RC2GAS\|([^|]*)\|([^|]*)\|(\d+)\|(\d+)\|(\d+)", line)
        if m:
            k = (m.group(1), m.group(2), int(m.group(3)), int(m.group(4)))
            if k not in out:
                order.append(k)
            out[k] = int(m.group(5))
    return out, order
b, order = rows(sys.argv[1])
c, _ = rows(sys.argv[2])
res = []
print("| Section | Operation | P | Legs | RC2 | GAS-01 | Change | % |")
print("| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |")
for k in order:
    if k not in c:
        continue
    d = c[k] - b[k]
    pct = 100.0 * d / b[k] if b[k] else 0
    res.append({"section": k[0], "op": k[1], "P": k[2], "legs": k[3], "rc2": b[k], "gas01": c[k], "delta": d, "pct": round(pct, 2)})
    print(f"| {k[0]} | {k[1]} | {k[2]} | {k[3]} | {b[k]:,} | {c[k]:,} | {d:+,} | {pct:+.1f}% |")
if "--json" in sys.argv:
    json.dump(res, open(sys.argv[sys.argv.index("--json") + 1], "w"), indent=1)
