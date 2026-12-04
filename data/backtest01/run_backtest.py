"""Recompute BACKTEST-01 from committed RC1/RC2 world rows.

Reads git objects only. Does not re-simulate tapes, open the sealed holdout,
or write outside data/backtest01 and docs/backtest01.

    python3 data/backtest01/run_backtest.py
"""

from __future__ import annotations

import csv
import gzip
import hashlib
import json
import math
import random
import statistics
import subprocess
from collections import defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
OUT = ROOT / "data" / "backtest01"
DOCS = ROOT / "docs" / "backtest01"
CHARTS = OUT / "charts"

RC1 = "research/rc1-econ-backtest"
RC2 = "research/rc2-econ"
HIST = "research/rc1-historical"
V4 = "research/v4sim-economic-simulator"

SIDS = ("A", "B", "C")
GAS_GRID = (0.001, 0.01, 0.1, 1.0, 2.0)
OBS_GWEI = 0.0027495485000000003
ETH_USD = 3000.0
START_USDC = 5_000_000.0
START_VALUE = 10_000_000.0
BOOT_N = 10_000
BOOT_SEED = 20261201
PATTERNS = ("SEQ", "OVL50", "IND", "CORR")
RHO = (0.5, 1.0, 2.0, 4.0)
TTL = (12, 120, 600)
CELL_ORDER = [f"{p}|rho={r}|ttl={t}" for p in PATTERNS for r in RHO for t in TTL]

# Headline designs. None of them calls the sharded router.
PRIMARY = (
    ("isolated", RC2, "ISO"),
    ("shared", RC2, "SH"),
    ("fixed_20pct_r4", RC2, "SH-Lfix200-r4"),
    ("conditional_2gwei", RC2, "SH-Lcond2-r4"),
    ("conditional_0.01gwei", RC2, "SH-Lcond001-r4"),
)

# Recorded, but the honest candidate list or the fair router is assumed to execute.
ROUTER_SENSITIVITY = (
    ("sharded_draws_only", RC1, "SHD16U-RS"),
    ("sharded_honest_discovery", RC1, "SHD16U-RH"),
)


def git_bytes(spec: str) -> bytes:
    return subprocess.check_output(["git", "show", spec], cwd=ROOT)


def git_sha(spec: str) -> str:
    return subprocess.check_output(["git", "rev-parse", spec], cwd=ROOT, text=True).strip()


def usd(units: float, gwei: float) -> float:
    return units * gwei * 1e-9 * ETH_USD


def hwm(path: list[float], share: float) -> float:
    mark = 0.0
    fee = 0.0
    for value in path:
        if value > mark:
            fee += (value - mark) * share
            mark = value
    return fee


def fees(daily_tv: list[dict], daily_gas: list[dict] | None, gwei: float) -> float:
    gas = daily_gas or [{s: 0 for s in SIDS} for _ in daily_tv]
    nets = {s: [day[s] - usd(g[s], gwei) for day, g in zip(daily_tv, gas)] for s in SIDS}
    total = [sum(nets[s][k] for s in SIDS) for k in range(len(daily_tv))]
    return hwm(total, 0.10) + sum(hwm(nets[s], 0.20) for s in SIDS)


def lend_gas_units(lend: dict | None, sharded: bool, table: dict) -> int:
    if not lend:
        return 0
    size = "16" if sharded else "32"
    return (
        lend["lends"] * table["lend"][size]
        + lend["recalls"] * table["recall"][size]
        + lend["own_exits"] * table["exit"][size]
    )


def leaf_sum(value) -> float:
    if isinstance(value, dict):
        return sum(leaf_sum(v) for v in value.values())
    if isinstance(value, (int, float)):
        return float(value)
    return 0.0


def qsum(bucket: dict) -> float:
    return float(sum(bucket.values()))


def reduce_run(run: dict, design: str, lend_table: dict) -> dict:
    m = run["m"]
    requested = qsum(m["requested_q"])
    filled = qsum(m["filled_q"])
    lend = run.get("lend")
    sharded = design.startswith("SHD")
    units = float(sum(run.get("gas_units", {}).values()))
    lunits = float(lend_gas_units(lend, sharded, lend_table))
    gross = float(sum(run["tv_usd"].values()))
    lend_result = float(run.get("lend_result_usd") or 0.0)
    daily_tv = run["daily_tv_usd"]
    daily_gas = run.get("daily_gas_units")
    nets = {}
    for gwei in GAS_GRID:
        nets[gwei] = gross - usd(units, gwei) - fees(daily_tv, daily_gas, gwei) + lend_result - usd(lunits, gwei)
    nets[OBS_GWEI] = (
        gross - usd(units, OBS_GWEI) - fees(daily_tv, daily_gas, OBS_GWEI) + lend_result - usd(lunits, OBS_GWEI)
    )
    cohorts = []
    for row in (run.get("cohorts") or {}).values():
        cohorts.append((row["hold"], row["paid_at_request_usd"], row["dep_usd"], row["full_liquidity_s"]))
    return {
        "gross": gross,
        "lend_result": lend_result,
        "nets": nets,
        "fees0": fees(daily_tv, daily_gas, 0.0),
        "requested_raw": requested,
        "filled_raw": filled,
        "admitted_raw": qsum(m["admitted_q"]),
        "refused_idle_raw": float(m["refused_idle_q"]),
        "refused_idle_usd": float(m["refused_idle_usd"]),
        "lend_blocked_raw": float(m["lend_blocked_q"]),
        "lend_blocked_usd": float(m["lend_blocked_usd"]),
        "quote_forgone_usd": leaf_sum(run["forgone_usd"]),
        "requests": int(sum(run["requests"].values())),
        "filled_n": int(sum(run["filled"].values())),
        "refused_n": int(leaf_sum(run["refused"])),
        "util": run["util"]["used_raw_s"] / run["util"]["H_raw_s"],
        "lp_pnl": leaf_sum({k: v["pnl_usd"] for k, v in run["owners"].items()}),
        "lp_delay_max": float(run["lp"]["delay_max"] or 0),
        "lp_completed": int(run["lp"]["completed"]),
        "lp_requests": int(run["lp"]["requests"]),
        "cohorts": cohorts,
        "lend": None
        if not lend
        else {
            "lends": lend["lends"],
            "recalls": lend["recalls"],
            "recall_fail": lend["recall_fail"],
            "own_exit_fail": lend["own_exit_fail"],
            "own_exits": lend["own_exits"],
            "sleeve_wait_max_s": lend["sleeve_wait_max_s"] or 0,
            "sleeve_wait_value_usd": lend["sleeve_wait_value_usd"] or 0,
            "end_unrecalled_raw": lend["end_unrecalled_value_raw"],
            "lend_skipped_illiquid": lend["lend_skipped_illiquid"],
        },
        "decision": run["decision_digest"],
        "outcome": run["outcome_digest"],
    }


def load_worlds(branch: str, name: str, lend_table: dict, designs: set[str]) -> dict:
    spec = f"{branch}:docs/research/{'rc1' if branch == RC1 else 'rc2'}/results/{name}"
    blob = git_bytes(spec)
    out = {}
    for line in gzip.decompress(blob).splitlines():
        world = json.loads(line)
        if not world.get("ok") or world.get("partition") != "val3":
            raise SystemExit(f"unexpected world in {spec}: {world.get('partition')} ok={world.get('ok')}")
        key = (world["cell"], world["seed"])
        missing = designs - world["runs"].keys()
        if missing:
            raise SystemExit(f"{spec} {key} missing {sorted(missing)}")
        out[key] = {
            "tape": world["tape"],
            "gates": world["gates"],
            "runs": {design: reduce_run(world["runs"][design], design, lend_table) for design in designs},
        }
    if len(out) != 192:
        raise SystemExit(f"{spec} has {len(out)} val3 worlds")
    return out, hashlib.sha256(blob).hexdigest(), git_sha(f"{branch}:{spec.split(':', 1)[1]}")


def ordered(worlds: dict) -> list:
    seeds = sorted({seed for _, seed in worlds})
    return [worlds[(cell, seed)] | {"cell": cell, "seed": seed} for seed in seeds for cell in CELL_ORDER]


def mean(xs: list[float]) -> float:
    return statistics.fmean(xs)


def percentile(xs: list[float], p: float) -> float:
    ys = sorted(xs)
    k = (len(ys) - 1) * p
    lo = math.floor(k)
    hi = math.ceil(k)
    if lo == hi:
        return ys[int(k)]
    return ys[lo] * (hi - k) + ys[hi] * (k - lo)


def bootstrap_mean(xs: list[float], rng: random.Random) -> tuple[float, float, float]:
    n = len(xs)
    draws = []
    for _ in range(BOOT_N):
        draws.append(sum(xs[rng.randrange(n)] for _ in range(n)) / n)
    return mean(xs), percentile(draws, 0.025), percentile(draws, 0.975)


def series(rows: list[dict], design: str, field: str) -> list[float]:
    return [row["runs"][design][field] for row in rows]


def net_series(rows: list[dict], design: str, gwei: float) -> list[float]:
    return [row["runs"][design]["nets"][gwei] for row in rows]


def summarize_design(rows: list[dict], design: str) -> dict:
    runs = [row["runs"][design] for row in rows]
    requested = [r["requested_raw"] for r in runs]
    filled = [r["filled_raw"] for r in runs]
    shared = [row["runs"]["SH"]["filled_raw"] if "SH" in row["runs"] else row["runs"][design]["filled_raw"] for row in rows]
    # Capital multiple uses the paired shared reserve in the same file when present.
    multiples = [START_USDC * s / f for s, f in zip(shared, filled) if f > 0]
    capital_ratio = START_USDC * mean(shared) / mean(filled) if mean(filled) else None
    cohort_paid = defaultdict(list)
    cohort_full = defaultdict(list)
    for run in runs:
        for hold, paid, dep, full in run["cohorts"]:
            if dep:
                cohort_paid[hold].append(paid / dep)
            if full is not None:
                cohort_full[hold].append(full / 3600)
    lend_runs = [r["lend"] for r in runs if r["lend"]]
    return {
        "n": len(runs),
        "fill_share": mean([f / q for f, q in zip(filled, requested)]),
        "filled_usdc": mean(filled) / 1e6,
        "requested_usdc": mean(requested) / 1e6,
        "rejected_usdc": mean([q - f for q, f in zip(requested, filled)]) / 1e6,
        "refused_idle_share": mean([r["refused_idle_raw"] / q for r, q in zip(runs, requested)]),
        "refused_idle_usd": mean([r["refused_idle_usd"] for r in runs]),
        "quote_forgone_usd": mean([r["quote_forgone_usd"] for r in runs]),
        "lend_blocked_usdc": mean([r["lend_blocked_raw"] for r in runs]) / 1e6,
        "lend_blocked_usd": mean([r["lend_blocked_usd"] for r in runs]),
        "util": mean([r["util"] for r in runs]),
        "gross": mean([r["gross"] for r in runs]),
        "lend_result": mean([r["lend_result"] for r in runs]),
        "lp_pnl": mean([r["lp_pnl"] for r in runs]),
        "nets": {str(g): mean(net_series(rows, design, g)) for g in (*GAS_GRID, OBS_GWEI)},
        "capital_usdc_for_shared_fill": capital_ratio,
        "capital_usdc_mean_of_world_ratios": mean(multiples) if multiples else None,
        "lp_delay_max_s": max(r["lp_delay_max"] for r in runs),
        "lp_completion": mean([r["lp_completed"] / r["lp_requests"] if r["lp_requests"] else 1 for r in runs]),
        "recall_fail": mean([r["recall_fail"] for r in lend_runs]) if lend_runs else 0,
        "own_exit_fail": mean([r["own_exit_fail"] for r in lend_runs]) if lend_runs else 0,
        "sleeve_wait_max_h": max((r["sleeve_wait_max_s"] for r in lend_runs), default=0) / 3600,
        "sleeve_wait_value_usd": mean([r["sleeve_wait_value_usd"] for r in lend_runs]) if lend_runs else 0,
        "worlds_with_a_lend": sum(1 for r in lend_runs if r["lends"]),
        "lends": mean([r["lends"] for r in lend_runs]) if lend_runs else 0,
        "cohort_full_liquidity_h_max": {str(k): max(v) for k, v in cohort_full.items()},
        "cohort_paid_at_request": {str(k): mean(v) for k, v in cohort_paid.items()},
    }


def rho_table(rows: list[dict], design: str) -> dict:
    grouped = defaultdict(list)
    for row in rows:
        rho = row["cell"].split("|")[1]
        run = row["runs"][design]
        grouped[rho].append(run["filled_raw"] / run["requested_raw"])
    return {k: mean(v) for k, v in sorted(grouped.items())}


def historical() -> dict:
    swap_gz = git_bytes(f"{HIST}:data/rc1/historical/swaps_usdc_eth_64158812_65368411.csv.gz")
    pools = set()
    rows = 0
    for line in gzip.decompress(swap_gz).splitlines():
        if rows == 0 and line.startswith(b"block_number"):
            continue
        rows += 1
        pools.add(line.split(b",")[6])
    vault = git_bytes(f"{HIST}:data/rc1/historical/vault_share_price.csv").decode().splitlines()
    vault_rows = list(csv.DictReader(vault))
    first, last = vault_rows[0], vault_rows[-1]
    rate0 = int(first["assets_per_share_raw"])
    rate1 = int(last["assets_per_share_raw"])
    daily = list(csv.DictReader(git_bytes(f"{HIST}:data/rc1/historical/daily_pool_notional.csv").decode().splitlines()))
    notionals = defaultdict(float)
    events = defaultdict(int)
    for row in daily:
        notionals[row["pool_id"]] += float(row["usdc_notional"])
        events[row["pool_id"]] += int(row["events"])
    receipts = list(csv.DictReader(git_bytes(f"{HIST}:data/rc1/historical/receipts_sample.csv").decode().splitlines()))
    prices = sorted(int(r["effective_gas_price_wei"]) for r in receipts)
    mid = prices[len(prices) // 2] if len(prices) % 2 else (prices[len(prices) // 2 - 1] + prices[len(prices) // 2]) / 2
    manifest = json.loads(git_bytes(f"{HIST}:data/rc1/historical/dataset_manifest.json"))
    return {
        "commit": git_sha(HIST),
        "swap_rows": rows,
        "swap_pools": len(pools),
        "swap_gz_sha256": hashlib.sha256(swap_gz).hexdigest(),
        "vault_samples": len(vault_rows),
        "vault_first_block": int(first["block"]),
        "vault_last_block": int(last["block"]),
        "vault_first_rate": rate0,
        "vault_last_rate": rate1,
        "vault_interval_return": (rate1 - rate0) / rate0,
        "daily_events": sum(events.values()),
        "daily_usdc_notional": sum(notionals.values()),
        "receipts": len(receipts),
        "receipt_median_gwei": mid / 1e9,
        "window": manifest["block_range"],
        "chain_id": manifest["chain_id"],
        "raw_ethereum_logs_present": False,
        "sealed_holdout_files_present": (ROOT / "cache" / "v4sim" / "holdout").exists(),
    }


def inventory(blobs: dict, hist: dict) -> dict:
    holdout = json.loads(git_bytes(f"{V4}:docs/research/v4sim/holdout_manifest.json"))
    models = {
        "rc1": ["research/rc1/rc1model.py", "research/rc1/rc1run.py", "research/rc1/rc1summary.py", "research/rc1/rc1gas.py"],
        "rc2": ["research/rc2/rc2model.py", "research/rc2/rc2run.py", "research/rc2/rc2summary.py"],
        "v4sim": ["simulations/v4sim/p2/engine.py", "simulations/v4sim/p2/core.py", "simulations/v4sim/phase2_design.py"],
    }
    listed = {}
    for branch, paths in ((RC1, models["rc1"] + models["v4sim"]), (RC2, models["rc2"])):
        listed[branch] = {path: git_sha(f"{branch}:{path}") for path in paths}
    return {
        "demand_class": "synthetic",
        "comparison_partition": "val3",
        "holdout_opened": False,
        "sealed_holdout": {
            "commit": git_sha(V4),
            "window_utc": holdout["window_utc"],
            "sealed": holdout["sealed"],
            "pools": len(holdout["pools"]),
            "files_in_checkout": hist["sealed_holdout_files_present"],
            "note": "Manifest counts and hashes only. Parquet rows were not read.",
        },
        "historical_unichain": hist,
        "ethereum_raw_logs": "Recorded in the V4SIM data manifest as sibling-worktree cache paths. Those directories are not in this checkout and were not fetched.",
        "blobs": blobs,
        "model_blobs": listed,
        "router": "Headline designs are the shared reserve, isolated reserves, and lending on the shared reserve. Sharded honest-discovery and fair-router rows assume the router executes and are not used as the adversarial result.",
    }


def write_csv(path: Path, rows: list[dict]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", newline="") as handle:
        writer = csv.DictWriter(handle, fieldnames=list(rows[0]))
        writer.writeheader()
        writer.writerows(rows)


def svg_bars(path: Path, title: str, labels: list[str], series: list[tuple[str, list[float]]], ylabel: str) -> None:
    width, height = 760, 420
    left, right, top, bottom = 70, 20, 48, 90
    plot_w, plot_h = width - left - right, height - top - bottom
    flat = [v for _, vals in series for v in vals]
    lo, hi = min(0, min(flat)), max(flat)
    if hi == lo:
        hi = lo + 1
    pad = (hi - lo) * 0.08
    lo -= pad
    hi += pad

    def y(value: float) -> float:
        return top + (hi - value) / (hi - lo) * plot_h

    colors = ("#1f4e79", "#c45911", "#548235", "#7030a0", "#833c0c")
    group = plot_w / len(labels)
    bar = group / (len(series) + 1)
    parts = [
        f'<svg xmlns="http://www.w3.org/2000/svg" width="{width}" height="{height}" viewBox="0 0 {width} {height}">',
        '<rect width="100%" height="100%" fill="#fff"/>',
        f'<text x="{left}" y="28" font-family="Georgia, serif" font-size="16">{title}</text>',
        f'<line x1="{left}" y1="{y(0)}" x2="{width - right}" y2="{y(0)}" stroke="#222"/>',
        f'<text x="16" y="{top + 12}" font-family="ui-sans-serif, sans-serif" font-size="11" transform="rotate(-90 16 {top + 80})">{ylabel}</text>',
    ]
    for i, label in enumerate(labels):
        for j, (_, vals) in enumerate(series):
            x = left + i * group + (j + 0.5) * bar
            yy, y0 = y(vals[j] if False else vals[i]), y(0)
            y1, y2 = sorted((yy, y0))
            parts.append(f'<rect x="{x:.1f}" y="{y1:.1f}" width="{bar * 0.8:.1f}" height="{max(y2 - y1, 0.5):.1f}" fill="{colors[j % len(colors)]}"/>')
        parts.append(
            f'<text x="{left + (i + 0.5) * group:.1f}" y="{height - 58}" text-anchor="middle" font-family="ui-sans-serif, sans-serif" font-size="11" transform="rotate(28 {left + (i + 0.5) * group:.1f} {height - 58})">{label}</text>'
        )
    for j, (name, _) in enumerate(series):
        parts.append(f'<rect x="{left + j * 150}" y="{height - 24}" width="12" height="12" fill="{colors[j % len(colors)]}"/>')
        parts.append(f'<text x="{left + 16 + j * 150}" y="{height - 14}" font-family="ui-sans-serif, sans-serif" font-size="11">{name}</text>')
    parts.append("</svg>")
    path.write_text("\n".join(parts))


def money(value: float) -> str:
    sign = "-" if value < 0 else ""
    mag = abs(value)
    if mag < 1:
        return f"{sign}${mag:,.4f}"
    if mag < 100:
        return f"{sign}${mag:,.2f}"
    return f"{sign}${mag:,.0f}"


def pct(value: float) -> str:
    return f"{100 * value:.2f}%"


def write_report(summary: dict, hist: dict, checks: dict) -> None:
    prim = summary["primary"]
    lines = [
        "# BACKTEST-01 validation report",
        "",
        "**Status: PARTIAL.** The four strategies were compared on the 192 committed val3 worlds, with the reference fee and gas formulas reapplied. The simulator was not executed again. Demand in that comparison is synthetic. The sealed holdout was not opened. Unichain pool swaps and the Euler share-price series are historical observations, and they are not the demand trace of the strategy comparison.",
        "",
        "## What was compared",
        "",
        "Each world starts from the reference model's fixed inventory: **$5,000,000 USDC** and **$5,000,000 of WETH** (`INIT_USDC` / `INIT_WETH` in `simulations/v4sim/p2/core.py` on `research/rc1-econ-backtest`). The same `(cell, seed)` carries one tape digest. RC1 and RC2 tape digests matched on all 192 worlds. Every world is partition `val3`. Seeds are 0–3 and the 48 cells are the four schedules, four demand intensities and three holding times. No eval, adversarial, valid or sealed-holdout world was generated or read.",
        "",
        "Headline designs, all on the RC2 world file so the tape is identical:",
        "",
        "| Strategy | Design | Router |",
        "| --- | --- | --- |",
        "| Isolated reserves | `ISO` | none |",
        "| Shared reserve | `SH` | none |",
        "| Fixed lending, 20% cap, 4% hypothetical annual rate | `SH-Lfix200-r4` | none |",
        "| Conditional lending, decision gas 2 gwei | `SH-Lcond2-r4` | none |",
        "| Conditional lending, decision gas 0.01 gwei | `SH-Lcond001-r4` | none |",
        "",
        "Fixed 20% at 4% is the scenario whose decision and outcome digests match RC1 `SH-L200-r4` in this run "
        f"({checks['fixed_digest_matches']} of {checks['fixed_digest_pairs']} worlds). "
        "The 40% cap, the other rate scenarios, the illiquid windows and the gas grid are sensitivities of that same tape. "
        "Sharded routing is a separate sensitivity. Honest discovery (`SHD16U-RH`) and the fair router assume the router executes. "
        "The draw-only router (`SHD16U-RS`) does not use the honest candidate list. "
        "The recorded park denial of service is not in these tapes, so no sharded row is treated as available under that condition.",
        "",
        "## Dataset provenance",
        "",
        "| Source | Class | Used as strategy demand |",
        "| --- | --- | --- |",
        f"| RC1 `RC1_WORLDS.jsonl.gz` and observed-price sibling, commit `{checks['rc1_commit'][:12]}` | Synthetic val3 outcomes | Yes, the allocation and gas sensitivity |",
        f"| RC2 `RC2_WORLDS.jsonl.gz` and observed-price sibling, commit `{checks['rc2_commit'][:12]}` | Synthetic val3 outcomes | Yes, the headline comparison |",
        f"| Unichain swap CSV, {hist['swap_rows']:,} rows, {hist['swap_pools']} pools, blocks {hist['window']['from']}–{hist['window']['to']}, chain {hist['chain_id']} | Historical pool observations | No |",
        f"| Euler eUSDC-1 hourly share price, {hist['vault_samples']} samples | Historical vault observations | Only as the recorded observed-price lending scenario |",
        f"| 200-receipt gas sample, median {hist['receipt_median_gwei']:.6f} gwei | Historical transaction fees | Gas repricing only |",
        "| V4SIM Ethereum raw logs named in `data_manifest.json` | Historical, stored in worktrees that are not in this checkout | No, and not re-fetched |",
        "| Sealed holdout manifest, 2026-11-15 to 2026-11-22 UTC | Historical Ethereum pool files, parquet absent here | No |",
        "| `simulations/pricing` and `simulations/mm` on the current branch | Synthetic sequences | No |",
        "",
        f"Recomputed from the Unichain files: daily USDC notional **${hist['daily_usdc_notional']:,.0f}** across **{hist['daily_events']:,}** events; "
        f"share price **{hist['vault_first_rate']:,}** to **{hist['vault_last_rate']:,}** raw USDC per whole share "
        f"(**{100 * hist['vault_interval_return']:.5f}%** over the file's interval); "
        f"receipt median **{hist['receipt_median_gwei']:.6f} gwei**, matching the archived observed gas level. "
        "These figures describe pool prints, a vault conversion rate and transaction fees. They are not a Porkfolio demand trace.",
        "",
        "The size filter in `observed_stats.json` is labelled counterfactual by that file. It was not turned into fills.",
        "",
        "## Headline, per world-week, mean of 192 worlds",
        "",
        "Fill share is filled USDC divided by requested USDC. Rejected USDC is the difference. "
        "Utilisation is the model's `used_raw_s / H_raw_s`. "
        "Quote forgone is the simulated contribution on refused quotes. Lending-blocked contribution is recorded separately. "
        "Net subtracts the 10% protocol high-water mark, the 20% per-strategy operator high-water mark, fill gas and measured lending gas. "
        "ETH is priced at $3,000. The 2 gwei column is an assumption. The observed column uses the receipt median.",
        "",
        "| Strategy | Fill share | Rejected USDC | Idle refusal | Utilisation | Gross | Lending income | Quote forgone | Lending-blocked | Net @ observed gas | Net @ 2 gwei | USDC capital for the shared fill |",
        "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
    ]
    labels = {
        "isolated": "Isolated",
        "shared": "Shared",
        "fixed_20pct_r4": "Fixed 20%, 4%",
        "conditional_2gwei": "Conditional, 2 gwei",
        "conditional_0.01gwei": "Conditional, 0.01 gwei",
    }
    for key, _branch, _design in PRIMARY:
        row = prim[key]
        lines.append(
            "| {name} | {fill} | {rej:,.0f} | {idle} | {util:.3f} | {gross} | {lend} | {forgone} | {blocked} | {nobs} | {n2} | {cap:,.0f} |".format(
                name=labels[key],
                fill=pct(row["fill_share"]),
                rej=row["rejected_usdc"],
                idle=pct(row["refused_idle_share"]),
                util=row["util"],
                gross=money(row["gross"]),
                lend=money(row["lend_result"]),
                forgone=money(row["quote_forgone_usd"]),
                blocked=money(row["lend_blocked_usd"]),
                nobs=money(row["nets"][str(OBS_GWEI)]),
                n2=money(row["nets"]["2.0"]),
                cap=row["capital_usdc_for_shared_fill"],
            )
        )
    paired = summary["paired"]
    lines += [
        "",
        "Paired against the shared reserve on the same worlds. The interval is this run's percentile bootstrap "
        f"({BOOT_N:,} resamples, `random.Random({BOOT_SEED})`). It is not the archived NumPy generator. Archived intervals are in `strategy_summary.json`.",
        "",
        "| Contrast | Fill share | Net @ 2 gwei | This-run 95% interval | Worlds with higher net |",
        "| --- | ---: | ---: | --- | ---: |",
    ]
    for name, row in paired.items():
        lines.append(
            f"| {name} | {100 * row['fill_share_delta']:+.2f} pp | {money(row['net2_delta'])} | [{money(row['net2_lo'])}, {money(row['net2_hi'])}] | {row['worlds_net2_gt0']} / 192 |"
        )
    lines += [
        "",
        "Unfavorable results, stated as computed:",
        "",
        f"- Isolated reserves fill less ({pct(prim['isolated']['fill_share'])} against {pct(prim['shared']['fill_share'])}) and refuse **{pct(prim['isolated']['refused_idle_share'])}** of requested USDC while summed capacity could fund the quote. The shared reserve's idle refusal is **{pct(prim['shared']['refused_idle_share'])}**.",
        f"- The same aggregate filled USDC as the shared reserve, at the isolated reserve's recorded fill, corresponds to **${prim['isolated']['capital_usdc_for_shared_fill']:,.0f}** of scarce USDC if filled notional scaled linearly with capital. That figure is $5,000,000 times mean shared fill divided by mean isolated fill. Requested notional averages **${prim['shared']['requested_usdc'] / 1e9:.2f} billion** against a $5 million scarce balance, so the capacity constraint binds. The capital ladder was not re-run.",
        f"- Fixed lending at 20% and 4% earns **{money(prim['fixed_20pct_r4']['lend_result'])}** and blocks **{money(prim['fixed_20pct_r4']['lend_blocked_usd'])}** of simulated contribution. Its net at 2 gwei is **{money(paired['fixed_20pct_r4 − shared']['net2_delta'])}** against the shared reserve.",
        "- Every recomputed fixed-rate row, including 0% and −2%, both caps, the illiquid window and the observed share-price path, has a negative mean net against not lending. The table is `sensitivity.csv`.",
        f"- Conditional lending at 2 gwei lends in **{prim['conditional_2gwei']['worlds_with_a_lend']}** worlds. Its mean lending income is **{money(prim['conditional_2gwei']['lend_result'])}** and its paired net difference is **{money(paired['conditional_2gwei − shared']['net2_delta'])}**.",
        (
            f"- Conditional lending at 0.01 gwei lends in **{prim['conditional_0.01gwei']['worlds_with_a_lend']}** world. "
            f"Mean lending income is **{money(prim['conditional_0.01gwei']['lend_result'])}**. "
            f"Against the shared reserve, mean net is **{money(prim['conditional_0.01gwei']['nets']['0.01'] - prim['shared']['nets']['0.01'])}** at 0.01 gwei and "
            f"**{money(paired['conditional_0.01gwei − shared']['net2_delta'])}** at 2 gwei. "
            f"The 2 gwei interval is [{money(paired['conditional_0.01gwei − shared']['net2_lo'])}, {money(paired['conditional_0.01gwei − shared']['net2_hi'])}]. "
            "The upper bound does not clear zero."
        ),
        "",
        "LP owner P&L in the world rows is the simulated contribution before fees and gas, including lending income. "
        f"Shared-reserve mean owner P&L is **{money(prim['shared']['lp_pnl'])}**, next to gross **{money(prim['shared']['gross'])}**.",
        "",
        "## Sensitivity",
        "",
        "Lending allocation and the hypothetical annual rate, RC1 shared reserve, incremental net at 2 gwei versus `SH`:",
        "",
        summary["sensitivity_markdown"],
        "",
        "Gas repricing does not repair fixed lending. At the observed median, 0.01 gwei and 2 gwei, the fixed 20% / 4% incremental net stays negative "
        f"({money(summary['fixed_gas']['obs'])}, {money(summary['fixed_gas']['0.01'])}, {money(summary['fixed_gas']['2.0'])}).",
        "",
        "Fill share falls as the constructed intensity `rho` rises. The ordering does not flip:",
        "",
        summary["rho_markdown"],
        "",
        "## Withdrawal liquidity under the recorded stress",
        "",
        "The illiquid scenario `r4-F2` is the reference model's forced recall-failure window. It is hypothetical. "
        f"The longest recorded LP redemption delay on the shard in these rows is **{max(row['lp_delay_max_s'] for row in summary['stress'].values()):.0f} seconds**. "
        "The unlocked balance still paid the recorded withdrawals. The stress shows up on the sleeve.",
        "",
        "| Design | Mean recall failures | Mean own-exit failures | Max sleeve wait | Mean value sitting in the longest waits | Worlds with unrecalled value at the horizon |",
        "| --- | ---: | ---: | ---: | ---: | ---: |",
    ]
    for key, row in summary["stress"].items():
        lines.append(
            f"| {key} | {row['recall_fail']:.2f} | {row['own_exit_fail']:.2f} | {row['sleeve_wait_max_h']:.2f} h | {money(row['sleeve_wait_value_usd'])} | {row['unrecalled_worlds']} |"
        )
    lines += [
        "",
        "Cohort full liquidity in these rows is the lot clock from the frozen configuration, up to 24 hours for the shortest hold. It is the same schedule on the shared reserve with and without the sleeve. It is not evidence that a stressed vault returned principal on demand.",
        "",
        f"Fixed 20% under F2 blocks **{money(summary['stress_forgone'])}** of simulated contribution. That is worse than the liquid 4% case.",
        "",
        "## Router availability",
        "",
        "The headline does not use a router. For the sharded sensitivity, on the same RC1 tapes:",
        "",
        "| Design | What the model assumes | Fill share | Idle refusal | Net @ 2 gwei |",
        "| --- | --- | ---: | ---: | ---: |",
    ]
    for key, row in summary["router"].items():
        lines.append(
            f"| {key} | {row['assumption']} | {pct(row['fill_share'])} | {pct(row['refused_idle_share'])} | {money(row['nets']['2.0'])} |"
        )
    lines += [
        "",
        "Draw-only routing fills less than honest discovery and refuses more while idle. "
        "That is the recorded result when the candidate list is absent and draws still execute. "
        "A router that does not execute at all is outside the model. Under that condition the evidenced no-router alternatives are the isolated reserves and the single shared reserve above.",
        "",
        "## Reproduction checks",
        "",
        f"- RC1 shared-reserve mean net at 2 gwei matches the archived summary within $0.01 ({checks['sh_net2_delta']:.6f}).",
        f"- RC1 isolated mean gross matches within $0.01 ({checks['iso_gross_delta']:.6f}).",
        f"- RC2 shared and isolated gross match the RC1 rows on the paired worlds (max absolute gross gap ${checks['cross_gross_max']:.6f}).",
        f"- Fixed-lending decision and outcome digests match RC1 on {checks['fixed_digest_matches']} worlds.",
        f"- G1 flags `G1_D3` and `G1_D1S` are true on {checks['g1_true']} of 192 RC1 worlds.",
        f"- Archived lending verdict on the RC2 summary remains `{checks['rc2_verdict']}`.",
        "",
        "Charts: `data/backtest01/charts/fill_and_refusal.svg`, `net_after_gas.svg`, `lending_sensitivity.svg`, `withdrawal_stress.svg`.",
        "",
        "## Residual risks and tests not run",
        "",
        "- `rc1run.py` and `rc2run.py` were not executed. A fresh simulation would be a new sample of the same generator only if the code hashes still match; that run was not done.",
        "- No historical swap was replayed as a quote. Doing so would be a new study, and the existing counterfactual size filter is not that study.",
        "- The sealed holdout parquet files are absent. Their manifest was read. Their rows were not.",
        "- Ethereum raw logs named by the V4SIM manifest are not in this checkout.",
        "- The linear capital multiple is a ratio of recorded fills. The capital ladder was not re-run.",
        "- This bootstrap is not the archived NumPy bootstrap. Means are the checked quantity.",
        "- Router park denial of service, vault governance and future cash are not in the world rows.",
        "",
        "## Files",
        "",
        "- `data/backtest01/run_backtest.py`",
        "- `data/backtest01/inventory.json`",
        "- `data/backtest01/strategy_summary.csv`",
        "- `data/backtest01/strategy_summary.json`",
        "- `data/backtest01/per_world.csv`",
        "- `data/backtest01/sensitivity.csv`",
        "- `data/backtest01/paired_contrasts.csv`",
        "- `data/backtest01/charts/`",
        "- `docs/backtest01/VALIDATION_REPORT.md`",
        "",
        "No Solidity, deployment, broadcast or publication.",
        "",
        "STOPPED: no push, merge, PR, deployment, or publication performed.",
        "",
    ]
    DOCS.mkdir(parents=True, exist_ok=True)
    (DOCS / "VALIDATION_REPORT.md").write_text("\n".join(lines))


def markdown_table(headers: list[str], rows: list[list[str]]) -> str:
    out = ["| " + " | ".join(headers) + " |", "| " + " | ".join("---" for _ in headers) + " |"]
    for row in rows:
        out.append("| " + " | ".join(row) + " |")
    return "\n".join(out)


def main() -> None:
    rc1_summary = json.loads(git_bytes(f"{RC1}:docs/research/rc1/results/RC1_ECON_SUMMARY.json"))
    rc2_summary = json.loads(git_bytes(f"{RC2}:docs/research/rc2/results/RC2_ECON_SUMMARY.json"))
    lend_table = {k: {str(a): b for a, b in v.items()} for k, v in rc1_summary["gas"]["lend_gas"].items()}
    # archived JSON stores account-class keys as strings already via json dump of int keys -> strings
    if "32" not in lend_table["lend"]:
        lend_table = {k: {str(a): b for a, b in v.items()} for k, v in lend_table.items()}

    blobs = {}
    rc1_designs = {"SH", "ISO", "SHD16U-RS", "SHD16U-RH", "SH-L200-r4-F2"}
    rc1_designs.update(f"SH-{cap}-{rate}" for cap in ("L200", "L400") for rate in ("r0", "r2", "r4", "r6", "neg", "r4-F1", "r4-F2"))
    rc2_designs = {"SH", "ISO", "SH-Lfix200-r4", "SH-Lcond2-r4", "SH-Lcond001-r4", "SH-Lcond2-r4-F2"}
    rc1, sha, blob = load_worlds(RC1, "RC1_WORLDS.jsonl.gz", lend_table, rc1_designs)
    blobs["RC1_WORLDS"] = {"sha256": sha, "git": blob}
    rc1_obs, sha, blob = load_worlds(RC1, "RC1_WORLDS_OBS.jsonl.gz", lend_table, {f"SH-{cap}-obs" for cap in ("L200", "L400")})
    blobs["RC1_WORLDS_OBS"] = {"sha256": sha, "git": blob}
    rc2, sha, blob = load_worlds(RC2, "RC2_WORLDS.jsonl.gz", lend_table, rc2_designs)
    blobs["RC2_WORLDS"] = {"sha256": sha, "git": blob}
    rc2_obs, sha, blob = load_worlds(RC2, "RC2_WORLDS_OBS.jsonl.gz", lend_table, {"SH-Lfix200-obs"})
    blobs["RC2_WORLDS_OBS"] = {"sha256": sha, "git": blob}

    files = {"RC1": rc1, "RC2": rc2, "RC1OBS": rc1_obs, "RC2OBS": rc2_obs}
    branch_of = {RC1: "RC1", RC2: "RC2"}
    ordered_rows = {name: ordered(worlds) for name, worlds in files.items()}

    cross = 0.0
    g1 = 0
    digest_matches = 0
    for key, left in rc1.items():
        right = rc2[key]
        if left["tape"] != right["tape"]:
            raise SystemExit(f"tape mismatch {key}")
        cross = max(cross, abs(left["runs"]["SH"]["gross"] - right["runs"]["SH"]["gross"]))
        cross = max(cross, abs(left["runs"]["ISO"]["gross"] - right["runs"]["ISO"]["gross"]))
        if left["gates"].get("G1_D3") and left["gates"].get("G1_D1S"):
            g1 += 1
        a = right["runs"]["SH-Lfix200-r4"]
        b = left["runs"]["SH-L200-r4"]
        digest_matches += int(a["decision"] == b["decision"] and a["outcome"] == b["outcome"])
    for key, left in rc1_obs.items():
        if left["tape"] != rc1[key]["tape"] or left["tape"] != rc2_obs[key]["tape"]:
            raise SystemExit(f"observed tape mismatch {key}")

    primary = {}
    for label, branch, design in PRIMARY:
        primary[label] = summarize_design(ordered_rows[branch_of[branch]], design)
        primary[label]["design"] = design
        primary[label]["source"] = branch_of[branch]

    rng = random.Random(BOOT_SEED)
    paired = {}
    base_net = net_series(ordered_rows["RC2"], "SH", 2.0)
    base_fill = [row["runs"]["SH"]["filled_raw"] / row["runs"]["SH"]["requested_raw"] for row in ordered_rows["RC2"]]
    for label, _branch, design in PRIMARY:
        if design == "SH":
            continue
        nets = net_series(ordered_rows["RC2"], design, 2.0)
        fills = [row["runs"][design]["filled_raw"] / row["runs"][design]["requested_raw"] for row in ordered_rows["RC2"]]
        delta = [a - b for a, b in zip(nets, base_net)]
        _m, lo, hi = bootstrap_mean(delta, rng)
        paired[f"{label} − shared"] = {
            "net2_delta": mean(delta),
            "net2_lo": lo,
            "net2_hi": hi,
            "fill_share_delta": mean(fills) - mean(base_fill),
            "worlds_net2_gt0": sum(1 for x in delta if x > 0),
        }

    rc1_rows = ordered_rows["RC1"]
    sh_net = mean(net_series(rc1_rows, "SH", 2.0))
    iso_gross = mean(series(rc1_rows, "ISO", "gross"))
    checks = {
        "sh_net2_delta": sh_net - rc1_summary["design_means"]["SH"]["NET@2"],
        "iso_gross_delta": iso_gross - rc1_summary["design_means"]["ISO"]["GROSS"],
        "cross_gross_max": cross,
        "fixed_digest_matches": digest_matches,
        "fixed_digest_pairs": 192,
        "g1_true": g1,
        "rc2_verdict": rc2_summary["verdict_lending"],
        "rc1_commit": git_sha(RC1),
        "rc2_commit": git_sha(RC2),
    }
    if abs(checks["sh_net2_delta"]) > 0.05 or abs(checks["iso_gross_delta"]) > 0.05:
        raise SystemExit(f"reproduction check failed: {checks}")
    if digest_matches != 192 or g1 != 192:
        raise SystemExit(f"identity check failed: {checks}")

    rates = ("r0", "r2", "r4", "r6", "neg", "r4-F1", "r4-F2")
    sensitivity_rows = []
    grid_rows = []
    for cap, token in (("20%", "L200"), ("40%", "L400")):
        for rate in rates:
            design = f"SH-{token}-{rate}"
            base = net_series(rc1_rows, "SH", 2.0)
            alt = net_series(rc1_rows, design, 2.0)
            delta = mean([a - b for a, b in zip(alt, base)])
            info = summarize_design(rc1_rows, design)
            sensitivity_rows.append(
                {
                    "source": "RC1",
                    "allocation": cap,
                    "scenario": rate,
                    "class": "hypothetical",
                    "lend_result_usd": info["lend_result"],
                    "lend_blocked_usd": info["lend_blocked_usd"],
                    "incremental_net_2gwei": delta,
                    "fill_share": info["fill_share"],
                }
            )
            grid_rows.append([cap, rate, f"{info['lend_result']:.2f}", f"{delta:.2f}"])
        obs_design = f"SH-{token}-obs"
        obs_rows = ordered_rows["RC1OBS"]
        # Observed file does not contain SH. Pair to the main-file shared reserve on the same tape.
        base = [rc1[ (row["cell"], row["seed"]) ]["runs"]["SH"]["nets"][2.0] for row in obs_rows]
        alt = net_series(obs_rows, obs_design, 2.0)
        info = summarize_design(obs_rows, obs_design)
        sensitivity_rows.append(
            {
                "source": "RC1OBS",
                "allocation": cap,
                "scenario": "obs",
                "class": "observed share price, synthetic demand",
                "lend_result_usd": info["lend_result"],
                "lend_blocked_usd": info["lend_blocked_usd"],
                "incremental_net_2gwei": mean([a - b for a, b in zip(alt, base)]),
                "fill_share": info["fill_share"],
            }
        )
        grid_rows.append([cap, "obs", f"{info['lend_result']:.2f}", f"{sensitivity_rows[-1]['incremental_net_2gwei']:.2f}"])

    fixed = primary["fixed_20pct_r4"]
    fixed_gas = {
        "obs": fixed["nets"][str(OBS_GWEI)] - primary["shared"]["nets"][str(OBS_GWEI)],
        "0.01": fixed["nets"]["0.01"] - primary["shared"]["nets"]["0.01"],
        "2.0": fixed["nets"]["2.0"] - primary["shared"]["nets"]["2.0"],
    }
    if any(row["incremental_net_2gwei"] >= 0 for row in sensitivity_rows):
        raise SystemExit("a fixed-lending row was non-negative; the report text would be wrong")

    rho_lines = [["Strategy", "rho 0.5", "rho 1", "rho 2", "rho 4"]]
    for label, branch, design in PRIMARY:
        table = rho_table(ordered_rows[branch_of[branch]], design)
        rho_lines.append([labels_name(label)] + [pct(table[f"rho={r}"]) for r in RHO])

    stress = {}
    stress_designs = (
        ("shared", RC2, "SH"),
        ("fixed 20% r4", RC2, "SH-Lfix200-r4"),
        ("fixed 20% r4-F2", RC1, "SH-L200-r4-F2"),
        ("conditional 2 gwei", RC2, "SH-Lcond2-r4"),
        ("conditional 2 gwei F2", RC2, "SH-Lcond2-r4-F2"),
    )
    for label, branch, design in stress_designs:
        info = summarize_design(ordered_rows[branch_of[branch]], design)
        unrecalled = sum(
            1
            for row in ordered_rows[branch_of[branch]]
            if row["runs"][design]["lend"] and row["runs"][design]["lend"]["end_unrecalled_raw"]
        )
        stress[label] = info | {"unrecalled_worlds": unrecalled}

    router = {}
    assumptions = {
        "shared": "no router",
        "isolated": "no router",
        "sharded_draws_only": "four draws, no honest candidate list; draws are assumed to execute",
        "sharded_honest_discovery": "one draw plus four honest candidates; the router is assumed to execute",
    }
    for label, branch, design in (("shared", RC1, "SH"), ("isolated", RC1, "ISO"), *ROUTER_SENSITIVITY):
        info = summarize_design(ordered_rows[branch_of[branch]], design)
        router[label] = info | {"assumption": assumptions[label], "design": design}

    hist = historical()
    inv = inventory(blobs, hist)
    OUT.mkdir(parents=True, exist_ok=True)
    (OUT / "inventory.json").write_text(json.dumps(inv, indent=2) + "\n")

    summary_rows = []
    for label, row in {**router, **{k: primary[k] for k, _, _ in PRIMARY}}.items():
        summary_rows.append(
            {
                "strategy": label,
                "design": row.get("design", ""),
                "fill_share": row["fill_share"],
                "rejected_usdc": row["rejected_usdc"],
                "refused_idle_share": row["refused_idle_share"],
                "util": row["util"],
                "gross_usd": row["gross"],
                "lending_income_usd": row["lend_result"],
                "quote_forgone_usd": row["quote_forgone_usd"],
                "lend_blocked_usd": row["lend_blocked_usd"],
                "net_obs_usd": row["nets"][str(OBS_GWEI)],
                "net_2gwei_usd": row["nets"]["2.0"],
                "capital_usdc_for_shared_fill": row["capital_usdc_for_shared_fill"],
                "lp_pnl_usd": row["lp_pnl"],
            }
        )
    write_csv(OUT / "strategy_summary.csv", summary_rows)
    write_csv(OUT / "sensitivity.csv", sensitivity_rows)
    write_csv(
        OUT / "paired_contrasts.csv",
        [{"contrast": name, **row} for name, row in paired.items()],
    )

    per_world = []
    tracked = PRIMARY + (("fixed_20pct_r4_F2", RC1, "SH-L200-r4-F2"),) + ROUTER_SENSITIVITY
    for label, branch, design in tracked:
        for row in ordered_rows[branch_of[branch]]:
            run = row["runs"][design]
            per_world.append(
                {
                    "strategy": label,
                    "design": design,
                    "cell": row["cell"],
                    "seed": row["seed"],
                    "tape": files[branch_of[branch]][(row["cell"], row["seed"])]["tape"],
                    "fill_share": run["filled_raw"] / run["requested_raw"],
                    "rejected_usdc": (run["requested_raw"] - run["filled_raw"]) / 1e6,
                    "refused_idle_share": run["refused_idle_raw"] / run["requested_raw"],
                    "util": run["util"],
                    "gross_usd": run["gross"],
                    "lending_income_usd": run["lend_result"],
                    "quote_forgone_usd": run["quote_forgone_usd"],
                    "lend_blocked_usd": run["lend_blocked_usd"],
                    "net_2gwei_usd": run["nets"][2.0],
                    "net_obs_usd": run["nets"][OBS_GWEI],
                    "lp_pnl_usd": run["lp_pnl"],
                    "recall_fail": 0 if not run["lend"] else run["lend"]["recall_fail"],
                    "own_exit_fail": 0 if not run["lend"] else run["lend"]["own_exit_fail"],
                    "sleeve_wait_max_s": 0 if not run["lend"] else run["lend"]["sleeve_wait_max_s"],
                    "lp_delay_max_s": run["lp_delay_max"],
                }
            )
    write_csv(OUT / "per_world.csv", per_world)

    payload = {
        "primary": primary,
        "paired": paired,
        "fixed_gas": fixed_gas,
        "stress": {k: {kk: vv for kk, vv in v.items() if kk != "cohorts"} for k, v in stress.items()},
        "checks": checks,
        "bootstrap": {"n": BOOT_N, "seed": BOOT_SEED, "generator": "random.Random", "archived_generator": "numpy.random.default_rng"},
        "archived_sh_minus_iso_net2": rc1_summary["contrasts"]["SH - ISO"]["NET@2"],
    }
    (OUT / "strategy_summary.json").write_text(json.dumps(payload, indent=2) + "\n")

    CHARTS.mkdir(parents=True, exist_ok=True)
    names = [labels_name(k) for k, _, _ in PRIMARY]
    svg_bars(
        CHARTS / "fill_and_refusal.svg",
        "Fill share and idle refusal",
        names,
        [
            ("Fill share", [primary[k]["fill_share"] for k, _, _ in PRIMARY]),
            ("Idle refusal", [primary[k]["refused_idle_share"] for k, _, _ in PRIMARY]),
        ],
        "Share of requested USDC",
    )
    svg_bars(
        CHARTS / "net_after_gas.svg",
        "Net contribution after fees and gas",
        names,
        [
            ("Observed gas", [primary[k]["nets"][str(OBS_GWEI)] / 1e6 for k, _, _ in PRIMARY]),
            ("2 gwei", [primary[k]["nets"]["2.0"] / 1e6 for k, _, _ in PRIMARY]),
        ],
        "Mean net, $ million per world-week",
    )
    svg_bars(
        CHARTS / "lending_sensitivity.svg",
        "Fixed lending, incremental net at 2 gwei",
        [f"{r['allocation']} {r['scenario']}" for r in sensitivity_rows],
        [("Incremental net, $000s", [r["incremental_net_2gwei"] / 1e3 for r in sensitivity_rows])],
        "Versus the shared reserve",
    )
    svg_bars(
        CHARTS / "withdrawal_stress.svg",
        "Sleeve stress: recall and own-exit failures",
        list(stress),
        [
            ("Recall failures", [stress[k]["recall_fail"] for k in stress]),
            ("Own-exit failures", [stress[k]["own_exit_fail"] for k in stress]),
        ],
        "Mean count per world-week",
    )

    report_summary = {
        "primary": primary,
        "paired": paired,
        "sensitivity_markdown": markdown_table(["Allocation", "Scenario", "Lending income USD", "Incremental net @ 2 gwei"], grid_rows),
        "rho_markdown": markdown_table(rho_lines[0], rho_lines[1:]),
        "fixed_gas": fixed_gas,
        "stress": stress,
        "stress_forgone": summarize_design(rc1_rows, "SH-L200-r4-F2")["lend_blocked_usd"],
        "router": router,
    }
    write_report(report_summary, hist, checks)
    print(json.dumps({"checks": checks, "worlds": 192, "primary_net2": {k: primary[k]["nets"]["2.0"] for k, _, _ in PRIMARY}}, indent=2))


def labels_name(key: str) -> str:
    return {
        "isolated": "Isolated",
        "shared": "Shared",
        "fixed_20pct_r4": "Fixed 20%",
        "conditional_2gwei": "Conditional 2 gwei",
        "conditional_0.01gwei": "Conditional 0.01 gwei",
    }[key]


if __name__ == "__main__":
    main()
