"""Recalculate existing paired lending means from the committed simulation rows."""
import gzip
import hashlib
import json
import math
import statistics
import subprocess

RC1 = "e8480f263d7923607a976fd121ed156325c62598:docs/research/rc1/results/RC1"
RC2 = "9cfe58366a44750d4936f8886e10c33b8871b152:docs/research/rc2/results/RC2"
hashes = {}


def read(path):
    raw = subprocess.check_output(["git", "show", path])
    hashes[path] = hashlib.sha256(raw).hexdigest()
    return raw


def worlds(path):
    rows = [json.loads(line) for line in gzip.decompress(read(path)).splitlines()]
    assert len(rows) == 192 and all(w["ok"] and w["partition"] == "val3" for w in rows)
    result = {(w["cell"], w["seed"]): w for w in rows}
    assert len(result) == len(rows)
    return result


def gas_units(run, gas, sharded):
    lending = run.get("lend")
    if not lending:
        return 0
    size = "16" if sharded else "32"
    counters = {"lend": "lends", "recall": "recalls", "exit": "own_exits"}
    return sum(lending[counter] * gas[action][size] for action, counter in counters.items())


def net(run, gwei, gas, design):
    # The stored shared-reserve and RC1 sharded rows already contain the fill gas units.
    # Each fee is charged on positive increases of the corresponding cumulative high-water mark.
    gas_price = gwei * 1e-9 * 3000
    daily_tv = run["daily_tv_usd"]
    daily_gas = run["daily_gas_units"]
    paths = [[d[s] - g[s] * gas_price for d, g in zip(daily_tv, daily_gas)] for s in "ABC"]
    protocol_hwm = max(0, *(sum(day) for day in zip(*paths)))
    operator_hwm = sum(max(0, *path) for path in paths)
    trading = sum(run["tv_usd"].values())
    units = sum(run["gas_units"].values()) + gas_units(run, gas, design.startswith("SHD"))
    return trading - units * gas_price - 0.10 * protocol_hwm - 0.20 * operator_hwm + run.get("lend_result_usd", 0)


def comparison(rows, baseline, design, base, gwei, gas, expected):
    assert rows.keys() == baseline.keys()
    deltas = []
    results = []
    active = []
    check = {"ticks": 0, "positive_target": 0, "gated_by_rate": 0, "gated_by_cost": 0, "lend_sent": 0}
    for key, world in rows.items():
        assert world["tape"] == baseline[key]["tape"]
        run = world["runs"][design]
        delta = net(run, gwei, gas, design) - net(baseline[key]["runs"][base], gwei, gas, base)
        deltas.append(delta)
        results.append(run.get("lend_result_usd", 0))
        if run.get("lend", {}).get("lends", 0):
            active.append((key, run["lend"]["lends"], delta, results[-1]))
        cond = (run.get("rc2") or {}).get("cond") or {}
        for name in check:
            check[name] += cond.get(name, 0)
    mean = statistics.fmean(deltas)
    assert math.isclose(mean, expected["mean"], abs_tol=1e-6), (design, gwei, mean, expected["mean"])
    return {
        "design": design, "baseline": base, "gas_gwei_assumed": gwei, "n": len(deltas),
        "incremental_net_usd_mean": mean, "lending_result_usd_mean": statistics.fmean(results),
        "archived_ci95": expected["ci95"], "lending_worlds": len(active), "conditional_counters": check,
        "single_active_world": active[0] if len(active) == 1 else None,
    }


rc1 = json.loads(read(RC1 + "_ECON_SUMMARY.json"))
rc2 = json.loads(read(RC2 + "_ECON_SUMMARY.json"))
r1 = worlds(RC1 + "_WORLDS.jsonl.gz")
o1 = worlds(RC1 + "_WORLDS_OBS.jsonl.gz")
r2 = worlds(RC2 + "_WORLDS.jsonl.gz")
o2 = worlds(RC2 + "_WORLDS_OBS.jsonl.gz")
gas = rc1["gas"]["lend_gas"]

a = []
for name, metrics in rc1["contrasts"].items():
    design, base = name.split(" - ")
    if "-L200-" in design or "-L400-" in design:
        rows = o1 if design.endswith("-obs") else r1
        a.append(comparison(rows, r1, design, base, 2, gas, metrics["NET@2"]))

b = []
parity = 0
for item in rc2["contrasts"] + rc2["obs_contrasts"]:
    design, base = item["a"], item["b"]
    if not design.startswith(("SH-Lfix200", "SH-Lcond")):
        continue
    rows = o2 if design.endswith("-obs") else r2
    b.append(comparison(rows, r2, design, base, float(item["metric"].split("@")[1]), gas, item))
    if design.startswith("SH-Lfix200") and item["metric"] == "NET@2":
        prior = o1 if design.endswith("-obs") else r1
        for key, world in rows.items():
            left = world["runs"][design]
            right = prior[key]["runs"][design.replace("Lfix200", "L200")]
            for digest in ("decision_digest", "outcome_digest"):
                assert left[digest] == right[digest]
            parity += 1

assert all(row["incremental_net_usd_mean"] < 0 for row in a)
assert all(row["archived_ci95"][0] <= 0 for row in b if "Lcond" in row["design"])
print(json.dumps({
    "scope": "Recomputed paired means from committed per-world simulator results. Confidence intervals are archived.",
    "archived_input_sha256": hashes, "rc1": a, "rc2": b,
    "exact_rc1_rc2_fixed_lending_digest_pairs": parity, "rc2_archived_verdict": rc2["verdict_lending"],
}, indent=2))
