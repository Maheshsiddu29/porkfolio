"""Turns P3B-V1.1 Foundry logs into docs/engineering/data/P3BV11_BENCHMARK.json.

Usage (from the repository root):
    python3 -I -B simulations/p3bv11/bench_report.py OUT.json COMMIT \
        prod=<bench log> deployable=<bench log> fairness=<log> useful=<log> demo=<log>

Every number in the output is copied from a log line printed by a test, or computed from such numbers by a formula
stated in the field's name or in `derived_definitions`. The P3B-V1 capital study is re-normalised from the committed
docs/engineering/data/P3BV1_BENCHMARK.json (section 5 of P3BV11_USEFUL_CAPITAL.md).
"""

import json
import math
import re
import sys

ROW = re.compile(r"^\s*(P3BV11\|.*)$")
DEMO = re.compile(r"^\s*(DEMO\|.*)$")
STATUS = re.compile(r"^\[(PASS|FAIL|SKIP)[^\]]*\] (\w+)\(")


def parse(path):
    rows, demo, status = [], [], {}
    with open(path) as f:
        for line in f:
            m = STATUS.match(line)
            if m:
                status[m.group(2)] = m.group(1)
            m = ROW.match(line)
            if m:
                rows.append(m.group(1).strip())
            m = DEMO.match(line)
            if m:
                demo.append(m.group(1).strip())
    return rows, demo, status


ATTR = re.compile(r"^\w+=\S+$")


def kv(fields):
    """Fields of the form key=value with no spaces are attributes; anything else is label text."""
    out = {}
    for f in fields:
        if ATTR.match(f):
            k, v = f.split("=", 1)
            out[k] = int(v) if re.fullmatch(r"-?\d+", v) else v
    return out


def gas_rows(rows, build):
    out = []
    for r in rows:
        p = [x.strip() for x in r.split("|")]
        sec = p[1]
        if sec in ("size", "meta"):
            continue
        if sec in ("fairness", "useful"):
            continue
        attrs = kv(p[2:-2])
        label = "|".join(x for x in p[2:-2] if not ATTR.match(x))
        out.append({"build": build, "section": sec, "label": label, "x": int(p[-2]), "gas": int(p[-1]), **attrs})
    return out


def sizes(rows):
    out = {}
    for r in rows:
        p = [x.strip() for x in r.split("|")]
        if p[1] == "size":
            out[p[2]] = int(p[-1])
        if p[1] == "meta":
            out["meta: " + p[2]] = int(p[-1])
    return out


def fairness(rows):
    runs = {}
    for r in rows:
        p = [x.strip() for x in r.split("|")]
        if p[1] != "fairness":
            continue
        key = p[2] + "|" + p[3]
        d = runs.setdefault(key, {"router": p[2], "workload": p[3]})
        for f in p[4:]:
            k, v = f.split("=", 1)
            if k == "probeCapTime":
                d[k] = [int(x) for x in v.split(",")]
            else:
                d[k] = int(v)
    for d in runs.values():
        ct = d.get("probeCapTime", [])
        if ct:
            mean = sum(ct) / len(ct)
            sd = math.sqrt(sum((x - mean) ** 2 for x in ct) / len(ct))
            d["probe_capital_time_mean"] = round(mean, 1)
            d["probe_capital_time_cv"] = round(sd / mean, 4) if mean else None
            d["probe_capital_time_max_over_min"] = round(max(ct) / min(ct), 3) if min(ct) else None
            # shards 0..7 hold 2, 4, 8, 16, 2, 4, 8, 16 LPs
            by = {}
            for i, s in enumerate([2, 4, 8, 16, 2, 4, 8, 16]):
                by.setdefault(s, []).append(ct[i])
            d["probe_capital_time_by_shard_lps"] = {str(k): v for k, v in sorted(by.items())}
        if d.get("volumeAfterJoin"):
            share = d["newcomerVolume"] / d["volumeAfterJoin"]
            w = d["newcomerMeanWeightPpm"] / 1e6
            d["newcomer_volume_share"] = round(share, 4)
            d["newcomer_mean_weight_share"] = round(w, 4)
            d["newcomer_share_over_weight"] = round(share / w, 3) if w else None
    return list(runs.values())


def useful(rows):
    runs = {}
    for r in rows:
        p = [x.strip() for x in r.split("|")]
        if p[1] != "useful":
            continue
        key = "|".join(p[2:7])
        d = runs.setdefault(key, {"set": p[2], "lps": int(p[3]), "distribution": p[4], "workload": p[5], "router": p[6]})
        d.update(kv(p[7:]))
    for d in runs.values():
        if d.get("demandUSDC"):
            d["filled_over_demand"] = round(d["filledUSDC"] / d["demandUSDC"], 4)
            d["refused_idle_over_demand"] = round(d["refusedIdleUSDC"] / d["demandUSDC"], 4)
        if d.get("idleCapStartUSDC"):
            d["reach4_over_idle_at_start"] = round(d["reach4StartUSDC"] / d["idleCapStartUSDC"], 5)
    return list(runs.values())


def renormalise_p3bv1(path):
    """P3B-V1 capital study: filled volume as a share of demand, and as a ratio to the single reserve."""
    d = json.load(open(path))
    rows = d["capital_efficiency"]
    single = {r["pattern"]: r["filledUSDC"] for r in rows if r["config"] == "single"}
    out = []
    for r in rows:
        demand = r["filledUSDC"] + r["refusedUSDC"]
        out.append(
            {
                "pattern": r["pattern"],
                "config": r["config"],
                "demandUSDC": demand,
                "filledUSDC": r["filledUSDC"],
                "filled_share_of_demand": round(r["filledUSDC"] / demand, 4),
                "ratio_to_single_reserve_filled": round(r["filledUSDC"] / single[r["pattern"]], 4),
                "strandedUSDC": r["strandedUSDC"],
            }
        )
    return out


def main():
    out_path, commit = sys.argv[1], sys.argv[2]
    logs = dict(a.split("=", 1) for a in sys.argv[3:])
    result = {
        "artifact": "P3B-V1.1 benchmark, fairness, useful-capital and demo outputs",
        "commit": commit,
        "toolchain": "forge 1.7.1; solc 0.8.26, evm cancun, via-IR, bytecode_hash none",
        "builds": {
            "prod": "every contract at the default profile (optimizer_runs 44,444,444), as P3B-V1 measured",
            "deployable": "the shard implementation compiled separately at optimizer_runs 2,000 (fits EIP-170), "
            "deployed via P3BV11_SHARD_ARTIFACT; everything else at the default profile",
        },
        "measurement": "gas rows are single transactions under forge --isolate (cold access lists, 21,000 intrinsic "
        "included); swap rows are complete PoolSwapTest.swap transactions",
        "commands": {
            "deployable_artifact": "FOUNDRY_OPTIMIZER_RUNS=2000 FOUNDRY_OUT=out/p3bv11-runs2000 "
            "FOUNDRY_CACHE_PATH=cache/p3bv11/c2000 forge build test/p3bv11/RuleXShard11.sol --sizes",
            "prod": "P3BV11_BENCH=true FOUNDRY_GAS_LIMIT=9223372036854775807 sh cache/p3bv11/t.sh "
            "--match-contract 'P3BV11GasBench|P3BV11PendingBaseline' --isolate -vv",
            "deployable": "P3BV11_SHARD_ARTIFACT=out/p3bv11-runs2000/RuleXShard11.sol/RuleXShard11.json "
            "P3BV11_BENCH=true FOUNDRY_GAS_LIMIT=9223372036854775807 sh cache/p3bv11/t.sh "
            "--match-contract P3BV11GasBench --isolate -vv",
            "fairness": "P3BV11_SHARD_ARTIFACT=... P3BV11_BENCH=true FOUNDRY_GAS_LIMIT=9223372036854775807 "
            "sh cache/p3bv11/t.sh --match-contract P3BV11Fairness --isolate -vv",
            "useful": "P3BV11_SHARD_ARTIFACT=... P3BV11_BENCH=true FOUNDRY_GAS_LIMIT=9223372036854775807 "
            "sh cache/p3bv11/t.sh --match-contract P3BV11Scalability --isolate -vv",
            "demo": "P3BV11_SHARD_ARTIFACT=... sh cache/p3bv11/t.sh --match-contract P3BV11Demo --isolate -vv",
        },
        "derived_definitions": {
            "probe_capital_time": "sum over quote steps of the probe LP's committed USDC (E), in whole USDC",
            "probe_capital_time_cv": "population standard deviation / mean over the 8 original probes",
            "newcomer_share_over_weight": "(newcomer volume / all volume after it joined) / its mean router weight share",
            "filled_over_demand": "filled USDC / requested USDC (at most 1)",
            "refused_idle_over_demand": "USDC of quotes refused while total idle capacity >= q, / requested USDC",
            "ratio_to_single_reserve_filled": "P3B-V1 only: filled USDC / the single reserve's filled USDC under the "
            "same quote sequence; a ratio, not a share of demand, and it can exceed 1",
        },
        "tests": {},
        "gas_rows": [],
        "sizes": {},
    }
    for name in ("prod", "deployable"):
        if name in logs:
            rows, _, st = parse(logs[name])
            result["gas_rows"] += gas_rows(rows, name)
            result["sizes"][name] = sizes(rows)
            result["tests"][name] = st
    if "fairness" in logs:
        rows, _, st = parse(logs["fairness"])
        result["fairness"] = fairness(rows)
        result["tests"]["fairness"] = st
    if "useful" in logs:
        rows, _, st = parse(logs["useful"])
        result["useful_capital"] = useful(rows)
        result["tests"]["useful"] = st
    if "demo" in logs:
        _, demo, st = parse(logs["demo"])
        result["demo"] = demo
        result["tests"]["demo"] = st
    result["p3bv1_capital_renormalised"] = renormalise_p3bv1("docs/engineering/data/P3BV1_BENCHMARK.json")
    # envelope maximum and headroom (production and deployable builds separately)
    for b in ("prod", "deployable"):
        g = [r for r in result["gas_rows"] if r["build"] == b and r["section"] != "baseline-pending"
             and r["section"] != "baseline-sybil"]
        if g:
            mx = max(g, key=lambda r: r["gas"])
            result.setdefault("envelope_E2", {})[b] = {
                "max_gas": mx["gas"],
                "max_row": mx["section"] + " | " + mx["label"] + " | x=" + str(mx["x"]),
                "B2": 15_000_000,
                "headroom": 15_000_000 - mx["gas"],
            }
    json.dump(result, open(out_path, "w"), indent=1)
    print("rows", len(result["gas_rows"]), "->", out_path)


if __name__ == "__main__":
    main()
