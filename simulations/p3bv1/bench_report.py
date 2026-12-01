"""Turns the P3B-V1 Foundry logs into the machine-readable benchmark artifact and the scaling curves.

Inputs (written by the commands in docs/engineering/P3BV1_GAS_FEASIBILITY.md section 1):
  <bench log>    P3BV1_BENCH=true FOUNDRY_GAS_LIMIT=9223372036854775807 sh cache/p3bv1/t.sh --match-contract P3BV1GasBench --isolate -vv
  <capital log>  P3BV1_BENCH=true FOUNDRY_GAS_LIMIT=9223372036854775807 sh cache/p3bv1/t.sh --match-contract P3BV1CapitalEfficiency --isolate -vv
Outputs:
  docs/engineering/data/P3BV1_BENCHMARK.json
  docs/engineering/data/p3bv1_*.svg (scaling curves)

Every number comes from a log row; nothing is extrapolated. Rows are printed by the tests as
  P3BV1|section|label|x|gas|shardReads|shardWrites      (gas: one transaction under --isolate, 21,000 intrinsic included)
  P3BV1|capital|config|patternP|filledN=..|...            (capital-efficiency study)

Run: python3 -I -B simulations/p3bv1/bench_report.py <bench log> <capital log> <commit>
"""
from __future__ import annotations

import json
import os
import re
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, "..", "..", "docs", "engineering", "data")


def parse_bench(path):
    rows, sizes, meta, tests = [], {}, {}, {}
    for line in open(path):
        line = line.strip()
        m = re.match(r"\[(PASS|FAIL[^\]]*)\] (\w+)\(\)", line)
        if m:
            tests[m.group(2)] = m.group(1)
        if not line.startswith("P3BV1|"):
            continue
        parts = line.split("|")
        if parts[1] == "size":
            sizes[parts[2]] = int(parts[4].strip())
        elif parts[1] == "meta":
            meta[parts[2]] = int(parts[4].strip())
        else:
            sec, label, x, gas, r, w = parts[1], parts[2], int(parts[3]), int(parts[4]), int(parts[5]), int(parts[6])
            rows.append({"section": sec, "label": label, "x": x, "gas": gas, "shard_reads": r, "shard_writes": w})
    return rows, sizes, meta, tests


def parse_capital(path):
    out = {}
    if not os.path.exists(path):
        return out
    for line in open(path):
        line = line.strip()
        if line.startswith("P3BV1|capital|") or line.startswith("P3BV1|capital-gas|"):
            p = line.split("|")
            key = (p[2], p[3])
            d = out.setdefault(key, {"config": p[2], "pattern": p[3]})
            for kv in p[4:]:
                k, v = kv.split("=")
                d[k] = int(v)
    return list(out.values())


def pick(rows, section, label):
    return sorted([(r["x"], r["gas"]) for r in rows if r["section"] == section and r["label"] == label])


def plot(rows, capital):
    import matplotlib

    matplotlib.use("Agg")
    matplotlib.rcParams["svg.hashsalt"] = "p3bv1"
    import matplotlib.pyplot as plt

    files = []

    def save(fig, name):
        p = os.path.join(OUT, name)
        fig.savefig(p, format="svg", metadata={"Date": None}, bbox_inches="tight")
        plt.close(fig)
        files.append(name)

    # 1. single-shard LP scaling: complete sell swap
    fig, ax = plt.subplots(figsize=(7, 4.2))
    for sec, lab in [("single-shard-typical", "typical"), ("single-shard-worst-declared", "declared worst case"),
                     ("single-shard-adversarial-32-pending", "adversarial: 32 pending tranches per LP")]:
        pts = pick(rows, sec, "complete sell swap (fund + fill), first quote")
        if pts:
            ax.plot([p[0] for p in pts], [p[1] / 1e6 for p in pts], marker="o", label=lab)
    pts = pick(rows, "single-shard-typical", "complete recycle swap (settles all funders)")
    if pts:
        ax.plot([p[0] for p in pts], [p[1] / 1e6 for p in pts], marker="s", linestyle="--", label="recycle swap (typical)")
    hl = pick(rows, "hookless", "complete swap, W in, exact input, full-range pool, no tick crossed")
    if hl:
        ax.axhline(hl[1][1] / 1e6, color="grey", linestyle=":", label="hookless v4 swap (steady)")
    ax.axhline(1.0, color="red", linestyle="-.", linewidth=0.8, label="B1 = 1M gas")
    ax.set_xlabel("LPs in the selected shard (all funding)")
    ax.set_ylabel("complete transaction gas (millions)")
    ax.set_title("Single-shard LP scaling (measured, --isolate)")
    ax.legend(fontsize=7)
    save(fig, "p3bv1_single_shard.svg")

    # 2. total protocol LPs: the same shard's swap as unrelated LPs grow
    fig, ax = plt.subplots(figsize=(7, 4.2))
    for p in (16, 64, 128):
        pts = []
        for r in rows:
            m = re.match(rf"population-p{p}-total(\d+)$", r["section"])
            if m and r["label"] == "complete sell swap on the measured shard":
                pts.append((int(m.group(1)), r["gas"]))
        pts.sort()
        if pts:
            ax.plot([x for x, _ in pts], [g / 1e6 for _, g in pts], marker="o", label=f"measured shard of {p} LPs")
    ax.set_xscale("log")
    ax.set_xlabel("total LP accounts in the protocol (log)")
    ax.set_ylabel("complete sell swap gas (millions)")
    ax.set_title("Total-LP independence (measured, --isolate)")
    ax.legend(fontsize=7)
    save(fig, "p3bv1_total_lps.svg")

    # 3. legs per quote
    fig, ax = plt.subplots(figsize=(7, 4.2))
    for p in (16, 32, 64):
        pts = pick(rows, f"legs-p{p}", "complete sell swap, all LPs of every leg fund")
        if pts:
            ax.plot([x for x, _ in pts], [g / 1e6 for _, g in pts], marker="o", label=f"{p} LPs per shard")
    ax.axhline(15.0, color="red", linestyle="-.", linewidth=0.8, label="B2 = 15M gas")
    ax.set_xlabel("shards (legs) funding one quote")
    ax.set_ylabel("complete sell swap gas (millions)")
    ax.set_title("Multi-shard execution (measured, --isolate)")
    ax.legend(fontsize=7)
    save(fig, "p3bv1_legs.svg")

    # 4. hook count
    fig, ax = plt.subplots(figsize=(7, 4.2))
    for lab in ("complete sell swap via hook #1", "complete sell swap via the last-registered hook"):
        pts = pick(rows, "hooks", lab)
        if pts:
            ax.plot([x for x, _ in pts], [g / 1e6 for _, g in pts], marker="o", label=lab)
    ax.set_xlabel("registered hooks")
    ax.set_ylabel("complete sell swap gas (millions)")
    ax.set_title("Hook-count independence (measured, --isolate)")
    ax.legend(fontsize=7)
    save(fig, "p3bv1_hooks.svg")

    # 5. capital efficiency
    if capital:
        fig, ax = plt.subplots(figsize=(7.5, 4.2))
        cfgs = ["single", "isolated", "k4-A", "k4-B", "k16-A", "k16-B"]
        pats = sorted({c["pattern"] for c in capital})
        width = 0.8 / max(1, len(pats))
        for j, pat in enumerate(pats):
            base = next((c for c in capital if c["config"] == "single" and c["pattern"] == pat), None)
            ys = []
            for cfg in cfgs:
                c = next((c for c in capital if c["config"] == cfg and c["pattern"] == pat), None)
                ys.append(100 * c["filledUSDC"] / base["filledUSDC"] if c and base and base["filledUSDC"] else 0)
            ax.bar([i + j * width for i in range(len(cfgs))], ys, width=width, label=pat)
        ax.set_xticks([i + width * (len(pats) - 1) / 2 for i in range(len(cfgs))])
        ax.set_xticklabels(cfgs)
        ax.set_ylabel("filled volume, % of the single reserve")
        ax.set_title("Capital-efficiency retention (synthetic flow, measured)")
        ax.legend(fontsize=7, title="demand pattern")
        save(fig, "p3bv1_capital.svg")
    return files


def main():
    bench, capital_log, commit = sys.argv[1], sys.argv[2], sys.argv[3]
    rows, sizes, meta, tests = parse_bench(bench)
    capital = parse_capital(capital_log)
    files = plot(rows, capital)
    doc = {
        "artifact": "P3B-V1 benchmark matrix",
        "commit": commit,
        "toolchain": "forge 1.7.1; solc 0.8.26, evm cancun, via-IR, optimizer_runs 44,444,444, bytecode_hash none "
                     "(foundry.toml default profile = production settings)",
        "measurement": "each row is one transaction under forge --isolate (cold access lists, 21,000 intrinsic gas "
                       "included; calibration row: an empty call costs 21,341); shard_reads/shard_writes = SLOAD/SSTORE "
                       "operations on the measured shard (vm.accesses, repeats counted); 'ledger-only' rows are research-"
                       "ledger calls without tokens or PoolManager and are not transaction costs of the protocol",
        "commands": {
            "bench": "P3BV1_BENCH=true FOUNDRY_GAS_LIMIT=9223372036854775807 sh cache/p3bv1/t.sh --match-contract P3BV1GasBench --isolate -vv",
            "capital": "P3BV1_BENCH=true FOUNDRY_GAS_LIMIT=9223372036854775807 sh cache/p3bv1/t.sh --match-contract P3BV1CapitalEfficiency --isolate -vv",
            "report": "python3 -I -B simulations/p3bv1/bench_report.py <bench log> <capital log> <commit>",
        },
        "tests": tests,
        "bytecode_sizes": sizes,
        "meta": meta,
        "rows": rows,
        "capital_efficiency": capital,
        "curves": files,
    }
    with open(os.path.join(OUT, "P3BV1_BENCHMARK.json"), "w") as f:
        json.dump(doc, f, indent=1)
    print("rows", len(rows), "capital", len(capital), "curves", files)


if __name__ == "__main__":
    main()
