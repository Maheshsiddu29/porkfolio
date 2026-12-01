"""Builds data/rc1/RC1_GAS.json from the isolated benchmark log (cache/rc/gas.log, rows RC1GAS / RC1CAP printed by
test/rc/RcGasBench.t.sol) and the complete-transaction receipts of the recorded demo (data/rc1/demo/demo_run.json).

Usage: python3 -I script/rc/gas_report.py cache/rc/gas.log
"""

import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]


def main():
    log = Path(sys.argv[1]).read_text().splitlines()
    bench, cap = [], []
    for line in log:
        line = line.strip()
        if line.startswith("RC1GAS|"):
            _, section, label, x, gas = line.split("|")
            bench.append({"section": section, "label": label, "x": int(x), "callGas": int(gas)})
        elif line.startswith("RC1CAP|"):
            _, what, lent, reach = line.split("|")
            cap.append({"setup": what, "lent": lent, "reachUsdcRaw": int(reach)})
    demo = json.loads((ROOT / "data/rc1/demo/demo_run.json").read_text())
    receipts = [
        {"stage": s["id"], "function": t["function"], "gasUsed": t["gasUsed"], "status": t["status"]}
        for s in demo["stages"] for t in s["transactions"] if not t["function"].startswith("CREATE")
    ]
    out = {
        "benchmark": {
            "command": "RC1_BENCH=true FOUNDRY_GAS_LIMIT=9223372036854775807 sh script/rc/test_rc.sh --match-contract RcGasBench --isolate -vv",
            "method": "gasleft difference around one top-level call under --isolate (cold storage); excludes the 21,000 "
                      "intrinsic gas and calldata cost of a real transaction",
            "build": "foundry.toml default profile: solc 0.8.26, cancun, via-IR, optimizer_runs 44,444,444; "
                     "src/rc/RuleXShard.sol at 200 runs (compilation restriction)",
            "rows": bench,
        },
        "accessibleCapital": {
            "note": "Independent of gas. One quote reaches at most 4 funded legs, so at most the 4 largest shards' active "
                    "capacity; lent USDC is excluded from capacity.",
            "rows": cap,
        },
        "demoReceipts": {
            "note": "Complete-transaction gasUsed from anvil receipts of the recorded local demo (3 LPs; first quotes)",
            "gitCommit": demo["build"]["gitCommit"],
            "rows": receipts,
        },
        "p3bv11Reference": {
            "W1_P16": 921_760, "build": "P3B-V1.1 shard at 2,000 runs",
            "caveat": "P3B-V1.1's W1 helper used vm.warp(block.timestamp + 13) in a loop, which via-IR may hoist; whether "
                      "its 31-lot state was reached is unverified. The RC1 W1 asserts 31 unexpired lots and 2 pending "
                      "tranches per LP.",
        },
    }
    (ROOT / "data/rc1/RC1_GAS.json").write_text(json.dumps(out, indent=1))
    print(f"{len(bench)} benchmark rows, {len(cap)} capital rows, {len(receipts)} demo receipts")


if __name__ == "__main__":
    main()
