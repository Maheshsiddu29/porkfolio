"""Builds data/rc2/RC2_GAS.json from the RC2 gas bench log (rows `RC2GAS|section|design|P|legs|gas`).

    RC2_BENCH=true FOUNDRY_GAS_LIMIT=9223372036854775807 sh script/rc2/test_rc2.sh --match-contract Rc2GasBench \
        --isolate -vv > cache/rc2/gas.log
    python3 -I script/rc2/gas_json.py cache/rc2/gas.log

Gas in a row is the call-frame gas of one swap (21,000 intrinsic gas and calldata excluded). `fill_cells` adds the
21,000 so that a cell is comparable with the complete-transaction cells of the RC1 economic backtest; calldata is
still excluded (a few hundred gas for these payloads). Cells are keyed `<kind>|P<P>|L<legs>`: RH = RC1-RH (RC1
CapitalRouter and RoutedShardHook), FP = RC2-FP with the G04 adapter on mock feeds.
"""
import json
import os
import subprocess
import sys

INTRINSIC = 21_000


def main(path):
    rows = []
    for line in open(path):
        line = line.strip()
        if not line.startswith("RC2GAS|"):
            continue
        _, section, design, p, legs, gas = line.split("|")
        rows.append({"section": section, "design": design, "P": int(p), "legs": int(legs), "callGas": int(gas)})
    cells = {}
    for r in rows:
        kind = {"RC1-RH": "RH", "RC2-FP G04 adapter": "FP"}.get(r["design"])
        if kind and r["section"] in ("W1", "E2"):
            cells[f"{kind}|P{r['P']}|L{r['legs']}"] = {"callGas": r["callGas"], "gas": r["callGas"] + INTRINSIC}
    root = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
    commit = subprocess.run(["git", "-C", root, "rev-parse", "HEAD"], capture_output=True, text=True).stdout.strip()
    dirty = bool(subprocess.run(["git", "-C", root, "status", "--porcelain", "src", "test"], capture_output=True,
                                text=True).stdout.strip())
    out = {"source": "test/rc2/Rc2GasBench.t.sol, --isolate", "gitCommit": commit, "srcOrTestDirty": dirty,
           "method": "call-frame gas of PoolSwapTest.swap; fill_cells add 21,000 intrinsic gas; calldata excluded",
           "rows": rows, "fill_cells": cells}
    dst = os.path.join(root, "data", "rc2", "RC2_GAS.json")
    with open(dst, "w") as f:
        json.dump(out, f, indent=1)
        f.write("\n")
    print(dst, len(rows), "rows", len(cells), "cells")


if __name__ == "__main__":
    main(sys.argv[1])
