"""BACKTEST-02: replay the pinned Unichain swap file through four books.

The rules below are fixed in this file before the metrics are read. Observed pool
swaps are executed prints. They are not a record of quotes that were never sent.

    python3 data/backtest02/replay.py
"""

from __future__ import annotations

import bisect
import csv
import gzip
import hashlib
import json
import subprocess
from collections import defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
OUT = ROOT / "data" / "backtest02"
DOCS = ROOT / "docs" / "backtest02"
CHARTS = OUT / "charts"
HIST = "research/rc1-historical"
DOCUMENTED_SWAP_SHA = "a7d66220547cc6000ce6f0dc0f2dca9cc525aa0caf71ce7723576805ffe8fd52"
ANCHOR_BLOCK = 64_158_812
ANCHOR_TS = 1_794_907_171
WINDOW_END = 1_796_116_770
USDC = "0x078d782b760474a361dda0af3839290b0ef57ad6"
ETH = "0x0000000000000000000000000000000000000000"
WETH = "0x4200000000000000000000000000000000000006"
DOMINANT = "0x3258f413c7a88cda2fa8709a589d221a80f6574f63df5a5b6774485d8acc39d9"

# Frozen reference inventory: $5,000,000 USDC and $5,000,000 of ETH at $3,000.
INIT_USDC = 10_000_000 * 500_000 // 1_000_000 * 10**6
INIT_WETH = (10_000_000 - 5_000_000) * 10**18 * 10**6 // 3_000_000_000
# Fee-tier books. Equal thirds. Remainder stays with book A so the sum matches the shared book.
BOOK_OF_FEE = {100: "B", 500: "A", 3000: "B", 10000: "B"}
FILL_GAS = 296_061
LEND_GAS = 3_934_015
RECALL_GAS = 2_066_479
OBS_GWEI = 0.0027495485
ETH_USD_GAS = 3000.0
SHARE = 1_000_000


def git_bytes(spec: str) -> bytes:
    return subprocess.check_output(["git", "show", spec], cwd=ROOT)


def usd_gas(units: float, gwei: float) -> float:
    return units * gwei * 1e-9 * ETH_USD_GAS


def eth_px(sqrt: int, usdc_is_token0: bool) -> float:
    p = (sqrt / 2**96) ** 2
    return (1e12 / p) if usdc_is_token0 else (p * 1e12)


def money(value: float) -> str:
    sign = "-" if value < 0 else ""
    mag = abs(value)
    if mag < 1:
        return f"{sign}${mag:,.4f}"
    if mag < 100:
        return f"{sign}${mag:,.2f}"
    return f"{sign}${mag:,.0f}"


def load() -> tuple[list[dict], list[dict], list[tuple[int, int]], dict]:
    if (ROOT / "cache" / "v4sim" / "holdout").exists():
        raise SystemExit("sealed holdout directory is present; refusing to continue")
    raw = git_bytes(f"{HIST}:data/rc1/historical/swaps_usdc_eth_64158812_65368411.csv.gz")
    pools = json.loads(git_bytes(f"{HIST}:data/rc1/historical/pools.json"))
    vault_rows = list(csv.DictReader(git_bytes(f"{HIST}:data/rc1/historical/vault_share_price.csv").decode().splitlines()))
    receipts = list(csv.DictReader(git_bytes(f"{HIST}:data/rc1/historical/receipts_sample.csv").decode().splitlines()))
    selected = pools["selected"]
    meta = []
    for pid, row in selected.items():
        key = row["key"]
        c0, c1 = key["currency0"], key["currency1"]
        if USDC not in (c0, c1):
            raise SystemExit(f"pool {pid} has no USDC leg")
        other = c0 if c1 == USDC else c1
        if other not in (ETH, WETH):
            raise SystemExit(f"pool {pid} counterasset {other}")
        meta.append({
            "id": pid,
            "usdc0": c0 == USDC,
            "fee": int(key["fee"]),
            "book": BOOK_OF_FEE.get(int(key["fee"]), "C"),
            "hooks": key["hooks"],
            "ts": [],
            "sqrt": [],
        })
    index = {row["id"]: i for i, row in enumerate(meta)}
    swaps = []
    seen_log = set()
    seen_tx = set()
    dup_log = dup_tx = 0
    bad_time = bad_order = same_sign = zero_leg = 0
    last_key = None
    file_sorted = True
    dominant_paid = dominant_recv = 0
    notionals = []
    price_ratios = []
    with gzip.open(__import__("io").BytesIO(raw), "rt") as handle:
        for row in csv.DictReader(handle):
            pid = row["pool_id"]
            if pid not in index:
                raise SystemExit(f"swap pool not selected: {pid}")
            block = int(row["block_number"])
            ts = int(row["block_timestamp"])
            txi = int(row["tx_index"])
            logi = int(row["log_index"])
            key = (block, txi, logi)
            if last_key is not None and key < last_key:
                file_sorted = False
                bad_order += 1
            last_key = key
            if ts != ANCHOR_TS + (block - ANCHOR_BLOCK):
                bad_time += 1
            if key in seen_log:
                dup_log += 1
            seen_log.add(key)
            txkey = (row["tx_hash"], logi)
            if txkey in seen_tx:
                dup_tx += 1
            seen_tx.add(txkey)
            usdc = int(row["amount1"] if not meta[index[pid]]["usdc0"] else row["amount0"])
            eth = int(row["amount0"] if not meta[index[pid]]["usdc0"] else row["amount1"])
            if usdc == 0 or eth == 0:
                zero_leg += 1
            elif (usdc > 0) == (eth > 0):
                same_sign += 1
            sqrt = int(row["sqrtPriceX96"])
            if usdc and eth:
                leg = (abs(usdc) / 1e6) / (abs(eth) / 1e18)
                px = eth_px(sqrt, meta[index[pid]]["usdc0"])
                if px > 0:
                    price_ratios.append(leg / px)
            if pid == DOMINANT:
                dominant_paid += int(usdc < 0)
                dominant_recv += int(usdc > 0)
            notionals.append(abs(usdc) / 1e6)
            swaps.append((ts, block, txi, logi, index[pid], usdc, eth, sqrt))
    if not file_sorted:
        swaps.sort()
    for ts, _b, _x, _l, pi, _u, _e, sqrt in swaps:
        meta[pi]["ts"].append(ts)
        meta[pi]["sqrt"].append(sqrt)
    vault = [(int(r["timestamp"]), int(r["assets_per_share_raw"])) for r in vault_rows]
    fees = []
    for rec in receipts:
        pid = rec["pool_id"]
        l2 = int(rec["gas_used"]) * int(rec["effective_gas_price_wei"])
        l1 = int(rec["l1_fee_wei"] or 0)
        px = eth_px(int(rec["sqrtPriceX96"]), meta[index[pid]]["usdc0"])
        fees.append((l2 + l1) / 1e18 * px)
    fees.sort()
    mid = fees[len(fees) // 2] if len(fees) % 2 else 0.5 * (fees[len(fees) // 2 - 1] + fees[len(fees) // 2])
    ratios = sorted(price_ratios)
    checks = {
        "swap_gz_sha256": hashlib.sha256(raw).hexdigest(),
        "documented_sha_matches": hashlib.sha256(raw).hexdigest() == DOCUMENTED_SWAP_SHA,
        "rows": len(swaps),
        "rows_match_199178": len(swaps) == 199_178,
        "pools": len(meta),
        "duplicate_block_tx_log": dup_log,
        "duplicate_tx_log": dup_tx,
        "timestamp_mismatches": bad_time,
        "file_already_chronological": file_sorted,
        "out_of_order_rows": bad_order,
        "zero_legs": zero_leg,
        "same_sign_legs": same_sign,
        "usdc_notional": sum(notionals),
        "dominant_swapper_paid_usdc": dominant_paid,
        "dominant_swapper_received_usdc": dominant_recv,
        "price_ratio_p50": ratios[len(ratios) // 2],
        "price_ratio_outside_50pct": sum(1 for x in ratios if x < 0.5 or x > 1.5),
        "vault_samples": len(vault),
        "vault_first_rate": vault[0][1],
        "vault_last_rate": vault[-1][1],
        "vault_monotonic_time": all(a[0] < b[0] for a, b in zip(vault, vault[1:])),
        "vault_rate_never_zero": all(r > 0 for _, r in vault),
        "observed_median_tx_fee_usdc": mid,
        "receipts": len(fees),
        "holdout_opened": False,
        "init_usdc_raw": INIT_USDC,
        "init_weth_raw": INIT_WETH,
    }
    return swaps, meta, vault, checks


def future_px(pool: dict, pos: int, ts: int, horizon: int) -> float | None:
    i = bisect.bisect_left(pool["ts"], ts + horizon, pos + 1)
    if i >= len(pool["ts"]):
        return None
    return eth_px(pool["sqrt"][i], pool["usdc0"])


def prepare(swaps: list[tuple], pools: list[dict]) -> list[dict]:
    cursor = defaultdict(int)
    out = []
    for ts, _b, _x, _l, pi, usdc, eth, sqrt in swaps:
        pool = pools[pi]
        pos = cursor[pi]
        cursor[pi] += 1
        px = eth_px(sqrt, pool["usdc0"])
        px1 = future_px(pool, pos, ts, 60)
        px5 = future_px(pool, pos, ts, 300)
        deth = -eth
        out.append({
            "ts": ts,
            "pool": pi,
            "book": pool["book"],
            "usdc": usdc,
            "need_usdc": usdc > 0,
            "need": usdc if usdc > 0 else eth,
            "take_usdc": -usdc,
            "take_eth": deth,
            "notional": abs(usdc) / 1e6,
            "px": px,
            "m1": None if px1 is None else deth / 1e18 * (px1 - px),
            "m5": None if px5 is None else deth / 1e18 * (px5 - px),
            "valid": usdc != 0 and eth != 0 and (usdc > 0) != (eth > 0),
        })
    return out


def new_book(usdc: int, weth: int) -> dict:
    return {
        "start_usdc": usdc, "start_weth": weth, "free": usdc, "weth": weth,
        "min_free": usdc, "min_weth": weth,
        "shares": 0, "value": 0, "rate": 0, "income_raw": 0,
        "lend_txs": 0, "recall_txs": 0, "pause_until": 0,
    }


def accrue(book: dict, rate: int) -> None:
    if book["shares"] == 0:
        book["rate"] = rate
        book["value"] = 0
        return
    new_val = book["shares"] * rate // SHARE
    book["income_raw"] += new_val - book["value"]
    book["value"] = new_val
    book["rate"] = rate


def set_lent(book: dict, target: int, rate: int) -> None:
    if target < 0:
        target = 0
    if book["shares"] and book["value"] > target:
        book["recall_txs"] += 1
        while book["shares"] and book["value"] > target:
            excess = book["value"] - target
            burn = max(1, excess * SHARE // rate)
            burn = min(book["shares"], burn)
            got = burn * rate // SHARE
            book["shares"] -= burn
            book["value"] -= got
            book["free"] += got
            if burn == 0:
                break
        if target == 0 and book["shares"]:
            book["free"] += book["value"]
            book["shares"] = 0
            book["value"] = 0
    room = target - book["value"]
    if room > 0 and book["free"] > 0:
        add = min(book["free"], room)
        shares = add * SHARE // rate
        if shares > 0:
            principal = shares * rate // SHARE
            book["free"] -= principal
            book["shares"] += shares
            book["value"] += principal
            book["lend_txs"] += 1


def replay(quotes: list[dict], vault: list[tuple[int, int]], mode: str, cap_ppm: int, gwei: float) -> dict:
    if mode == "isolated":
        third_u, third_w = INIT_USDC // 3, INIT_WETH // 3
        books = {
            "A": new_book(INIT_USDC - 2 * third_u, INIT_WETH - 2 * third_w),
            "B": new_book(third_u, third_w),
            "C": new_book(third_u, third_w),
        }
    else:
        books = {"ALL": new_book(INIT_USDC, INIT_WETH)}
    buckets = defaultdict(int)
    rate_hist = []
    prev_rate = None
    vi = 0
    filled = rejected = rejected_lent = 0.0
    filled_n = rejected_n = censored = 0
    mark1 = mark5 = 0.0
    missed5 = 0.0
    missed_n = 0
    util_area = 0.0
    lent_area = 0.0
    last_ts = ANCHOR_TS
    max_book_util_area = {name: 0.0 for name in books}

    def drawdown(book: dict) -> float:
        lent = book["value"] / book["start_usdc"]
        usdc_short = max(0.0, book["start_usdc"] - book["free"] - book["value"]) / book["start_usdc"]
        weth_short = max(0.0, book["start_weth"] - book["weth"]) / book["start_weth"]
        return max(usdc_short, weth_short, lent)

    def stamp(ts: int) -> None:
        nonlocal util_area, lent_area, last_ts
        if ts < last_ts:
            return
        dt = ts - last_ts
        if dt > 0:
            for book in books.values():
                book["min_free"] = min(book["min_free"], book["free"])
                book["min_weth"] = min(book["min_weth"], book["weth"])
            vals = [drawdown(b) for b in books.values()]
            util_area += sum(vals) / len(vals) * dt
            max_name = max(books, key=lambda n: drawdown(books[n]))
            max_book_util_area[max_name] += drawdown(books[max_name]) * dt
            lent_area += sum(b["value"] for b in books.values()) / 1e6 * dt
        last_ts = ts

    def decide(ts: int, rate: int) -> None:
        nonlocal prev_rate
        peak = 0
        h0 = (ts - 86_400) // 3600
        h1 = (ts - 1) // 3600
        for hour in range(h0, h1 + 1):
            peak = max(peak, buckets[hour])
        old = None
        for sample_ts, sample_rate in rate_hist:
            if sample_ts <= ts - 86_400:
                old = sample_rate
        for book in books.values():
            accrue(book, rate)
            if mode == "cond" and prev_rate is not None and rate < prev_rate:
                book["pause_until"] = ts + 72 * 3600
                set_lent(book, 0, rate)
                continue
            if mode != "fixed" and mode != "cond":
                continue
            cap = book["start_usdc"] * cap_ppm // 1_000_000
            if mode == "fixed":
                set_lent(book, min(cap, book["free"] + book["value"]), rate)
                continue
            if ts < book["pause_until"] or old is None or rate <= old:
                set_lent(book, 0, rate)
                continue
            liquid = book["free"] + book["value"]
            room = liquid - peak * 125 // 100
            candidate = min(cap, max(0, room))
            ret = (rate - old) / old
            expected = (candidate / 1e6) * ret * 3
            if expected < 2 * usd_gas(LEND_GAS + RECALL_GAS, gwei):
                candidate = 0
            set_lent(book, candidate, rate)
        prev_rate = rate
        rate_hist.append((ts, rate))

    qi = 0
    while qi < len(quotes) or vi < len(vault):
        take_vault = vi < len(vault) and (qi >= len(quotes) or vault[vi][0] <= quotes[qi]["ts"])
        if take_vault:
            ts, rate = vault[vi]
            vi += 1
            stamp(ts)
            decide(ts, rate)
            continue
        q = quotes[qi]
        qi += 1
        stamp(q["ts"])
        buckets[q["ts"] // 3600] += int(abs(q["usdc"]))
        book = books[q["book"] if mode == "isolated" else "ALL"]
        if not q["valid"]:
            rejected += q["notional"]
            rejected_n += 1
            continue
        have = book["free"] if q["need_usdc"] else book["weth"]
        if have < q["need"]:
            rejected += q["notional"]
            rejected_n += 1
            if q["need_usdc"] and book["value"] > 0:
                rejected_lent += q["notional"]
                if q["m5"] is not None:
                    missed5 += q["m5"]
                    missed_n += 1
            continue
        if q["need_usdc"]:
            book["free"] -= q["need"]
        else:
            book["weth"] -= q["need"]
        if q["take_usdc"] > 0:
            book["free"] += q["take_usdc"]
        if q["take_eth"] > 0:
            book["weth"] += q["take_eth"]
        filled += q["notional"]
        filled_n += 1
        if q["m5"] is None:
            censored += 1
        else:
            mark5 += q["m5"]
        if q["m1"] is None:
            pass
        else:
            mark1 += q["m1"]
    if vault:
        stamp(max(WINDOW_END, vault[-1][0]))
    span = max(1, last_ts - ANCHOR_TS)
    income = sum(b["income_raw"] for b in books.values()) / 1e6
    lend_units = sum(b["lend_txs"] * LEND_GAS + b["recall_txs"] * RECALL_GAS for b in books.values())
    return {
        "mode": mode,
        "cap_ppm": cap_ppm,
        "decision_gwei": gwei,
        "requested_usdc": filled + rejected,
        "filled_usdc": filled,
        "rejected_usdc": rejected,
        "rejected_while_lent_usdc": rejected_lent,
        "fill_share": filled / (filled + rejected) if filled + rejected else 0,
        "fills": filled_n,
        "rejects": rejected_n,
        "util": util_area / span,
        "busiest_book_util": max(max_book_util_area.values()) / span,
        "mean_lent_usdc": lent_area / span,
        "lending_income_usd": income,
        "markout_1m_usd": mark1,
        "markout_5m_usd": mark5,
        "markout_5m_censored_fills": censored,
        "missed_markout_5m_usd": missed5,
        "missed_markout_fills": missed_n,
        "lend_txs": sum(b["lend_txs"] for b in books.values()),
        "recall_txs": sum(b["recall_txs"] for b in books.values()),
        "lend_gas_units": lend_units,
        "fill_gas_units": filled_n * FILL_GAS,
        "min_free_usdc": min(b["min_free"] for b in books.values()) / 1e6,
        "min_weth": min(b["min_weth"] for b in books.values()) / 1e18,
    }


def attach_nets(row: dict, fee_usdc: float) -> dict:
    row["gas_observed_fee_usd"] = row["fills"] * fee_usdc + usd_gas(row["lend_gas_units"], OBS_GWEI)
    row["gas_2gwei_usd"] = usd_gas(row["fill_gas_units"] + row["lend_gas_units"], 2.0)
    row["net_5m_observed_fee"] = row["markout_5m_usd"] + row["lending_income_usd"] - row["gas_observed_fee_usd"]
    row["net_5m_2gwei"] = row["markout_5m_usd"] + row["lending_income_usd"] - row["gas_2gwei_usd"]
    row["net_1m_2gwei"] = row["markout_1m_usd"] + row["lending_income_usd"] - row["gas_2gwei_usd"]
    return row


def svg(path: Path, title: str, labels: list[str], series: list[tuple[str, list[float]]], ylabel: str) -> None:
    width, height = 760, 420
    left, top, right, bottom = 64, 46, 16, 110
    vals = [v for _, xs in series for v in xs]
    lo, hi = min(0, min(vals)), max(0, max(vals))
    if hi == lo:
        hi = lo + 1
    pad = (hi - lo) * 0.12
    lo, hi = lo - pad, hi + pad
    plot_w, plot_h = width - left - right, height - top - bottom

    def y(v: float) -> float:
        return top + (hi - v) / (hi - lo) * plot_h

    colors = ("#1f4e79", "#c45911", "#548235", "#7030a0")
    group = plot_w / len(labels)
    bar = group / (len(series) + 1)
    parts = [
        f'<svg xmlns="http://www.w3.org/2000/svg" width="{width}" height="{height}">',
        '<rect width="100%" height="100%" fill="#fff"/>',
        f'<text x="{left}" y="28" font-family="Georgia, serif" font-size="16">{title}</text>',
        f'<line x1="{left}" y1="{y(0):.1f}" x2="{width - right}" y2="{y(0):.1f}" stroke="#222"/>',
    ]
    for i, label in enumerate(labels):
        for j, (_, xs) in enumerate(series):
            x = left + i * group + (j + 0.5) * bar
            y1, y2 = sorted((y(xs[i]), y(0)))
            parts.append(f'<rect x="{x:.1f}" y="{y1:.1f}" width="{bar * 0.82:.1f}" height="{max(0.6, y2 - y1):.1f}" fill="{colors[j % 4]}"/>')
        parts.append(f'<text x="{left + (i + 0.45) * group:.1f}" y="{height - 64}" font-size="11" transform="rotate(28 {left + (i + 0.45) * group:.1f} {height - 64})">{label}</text>')
    for j, (name, _) in enumerate(series):
        parts.append(f'<rect x="{left + j * 170}" y="{height - 22}" width="12" height="12" fill="{colors[j % 4]}"/>')
        parts.append(f'<text x="{left + 16 + j * 170}" y="{height - 12}" font-size="11">{name}</text>')
    parts.append(f'<text x="14" y="{top + 70}" font-size="11" transform="rotate(-90 14 {top + 70})">{ylabel}</text>')
    parts.append("</svg>")
    path.write_text("\n".join(parts))


def write_report(checks: dict, rows: list[dict], books: dict) -> None:
    by = {r["name"]: r for r in rows}
    ok = checks["rows_match_199178"] and checks["documented_sha_matches"] and checks["duplicate_block_tx_log"] == 0 and checks["timestamp_mismatches"] == 0 and checks["same_sign_legs"] == 0
    status = "PARTIAL" if ok else "BLOCKED"
    lines = [
        "# BACKTEST-02 validation report",
        "",
        f"**Status: {status}.** The 199,178 pinned Unichain swaps and the 337 Euler share-price samples were replayed in timestamp order through isolated reserves, one shared reserve, fixed lending and conditional lending. The sealed holdout was not opened. Executed swap prints are the observations. They are not a complete demand record: quotes that never reached a pool, failed transactions and flow that would not have been routed to a reserve are absent.",
        "",
        "## Provenance checks",
        "",
        "| Check | Result |",
        "| --- | --- |",
        f"| Gzip SHA-256 | `{checks['swap_gz_sha256']}` |",
        f"| Matches the historical report | {checks['documented_sha_matches']} |",
        f"| Rows | {checks['rows']:,} |",
        f"| Pools, each with USDC against native ETH or WETH | {checks['pools']} |",
        f"| Duplicate (block, tx, log) | {checks['duplicate_block_tx_log']} |",
        f"| Duplicate (tx, log) | {checks['duplicate_tx_log']} |",
        f"| Timestamp equals 1,794,907,171 + block − 64,158,812 | {checks['timestamp_mismatches']} mismatches |",
        f"| File order already chronological | {checks['file_already_chronological']} |",
        f"| Zero legs / same-sign legs | {checks['zero_legs']} / {checks['same_sign_legs']} |",
        f"| USDC notional, abs(USDC raw) / 1e6 | {checks['usdc_notional']:,.2f} |",
        f"| Dominant pool, swapper paid / received USDC | {checks['dominant_swapper_paid_usdc']:,} / {checks['dominant_swapper_received_usdc']:,} |",
        f"| Median leg-price / post-swap sqrt price | {checks['price_ratio_p50']:.4f} |",
        f"| Swaps whose leg price differs from the sqrt price by more than 50% | {checks['price_ratio_outside_50pct']:,} |",
        f"| Vault samples, rates {checks['vault_first_rate']:,} to {checks['vault_last_rate']:,}, time monotonic | {checks['vault_samples']}, {checks['vault_monotonic_time']} |",
        f"| Receipt-sample median fee at the event price | {checks['observed_median_tx_fee_usdc']:.6f} USDC |",
        "",
        "USDC amounts are the 6-decimal leg. ETH and WETH amounts are the 18-decimal leg. The script treats native ETH and WETH as one inventory at one to one. That is an assumption. The post-swap sqrt price is not the execution price, so the leg-price ratio is a consistency check, not an identity.",
        "",
        "Swapper-paid USDC is a negative USDC delta. Swapper-received USDC is a positive delta. A reserve fill takes the opposite deltas and must hold the asset the swapper receives. A shortfall rejects the whole swap.",
        "",
        "## Rules, fixed before the results",
        "",
        "Every strategy starts from the reference inventory: 5,000,000 USDC and 1,666.666666666666666666 WETH. The swap list, order and starting inventory are the same. Isolated reserves split that inventory into three equal books. The remainder of the division stays on book A, so the three books sum to the shared inventory.",
        "",
        "Book assignment uses the pool key fee, not the outcome: 500 pips to A, 100, 3,000 and 10,000 pips to B, and every dynamic or other fee to C. Observed notional by book:",
        "",
        "| Book | Pools | Swaps | USDC notional |",
        "| --- | ---: | ---: | ---: |",
    ]
    for name, row in books.items():
        lines.append(f"| {name} | {row['pools']} | {row['swaps']:,} | {row['notional']:,.0f} |")
    lines += [
        "",
        "Lending, when it runs, moves free USDC into the Euler share-price series at the latest sample and cannot fill a swap until a later sample recalls it. Income is the integer share-price change on the shares held. Fixed caps are 20% and 40% of that book's starting USDC. Conditional lending uses the recorded RC2 gates without a search: a 1.25 times trailing-24-hour peak buffer, a 50% cap, a positive trailing-24-hour share-price change, a 72-hour pause after any downtick, and a cost gate at the gas price named on the row. The first day has no 24-hour rate history, so the rate gate stays shut. No horizon, cap or gas price was dropped after the run.",
        "",
        "The pool fee is not credited to the reserve. Modeled trading P&L is the inventory's price change to the next same-pool print at least 60 seconds later and at least 300 seconds later. Missing future prints stay out of the sum. Gas is charged on every fill and on every lend or recall. The observed column uses the receipt-sample median fee plus measured lend gas at 0.00275 gwei. The 2 gwei column uses 296,061 gas per fill and the measured lend and recall gas.",
        "",
        "## Results",
        "",
        "Fill share is filled USDC notional over requested USDC notional. Utilisation is the time-weighted average, from the window anchor to the window end, of the largest of the USDC drawdown, the ETH drawdown and the lent fraction. The busiest-book column is that quantity for the book with the highest average. Net figures are markout plus lending income minus gas.",
        "",
        "| Strategy | Fill share | Rejected USDC | Utilisation | Busiest book | Mean USDC lent | Lending income | 5-minute markout | Net, observed fee | Net, 2 gwei |",
        "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
    ]
    for row in rows:
        lines.append(
            "| {name} | {fill:.2%} | {rej:,.0f} | {util:.3f} | {busy:.3f} | {lent:,.0f} | {inc} | {m5} | {nobs} | {n2} |".format(
                name=row["name"], fill=row["fill_share"], rej=row["rejected_usdc"], util=row["util"],
                busy=row["busiest_book_util"], lent=row["mean_lent_usdc"], inc=money(row["lending_income_usd"]),
                m5=money(row["markout_5m_usd"]), nobs=money(row["net_5m_observed_fee"]), n2=money(row["net_5m_2gwei"]),
            )
        )
    lines += [
        "",
        "Unfavorable results, as computed:",
        "",
    ]
    shared = by["Shared"]
    isolated = by["Isolated"]
    fixed20 = by["Fixed 20%"]
    fixed40 = by["Fixed 40%"]
    cond2 = by["Conditional, 2 gwei"]
    cond_obs = by["Conditional, observed gas"]
    lines += [
        f"- Every swap with two nonzero, opposite-sign legs filled in every strategy. The {isolated['rejects']} rejected rows are the zero-leg prints, and their USDC notional is zero. Isolated and shared markouts match because the fills match. Book A is the 500-pip fee tier: {books['A']['notional'] / checks['usdc_notional']:.1%} of notional and one third of the inventory. Its tightest free USDC balance was {isolated['min_free_usdc']:,.0f}. The shared book's tightest free USDC balance was {shared['min_free_usdc']:,.0f}.",
        f"- Five-minute markout on the shared reserve's fills is {money(shared['markout_5m_usd'])}. One-minute markout is {money(shared['markout_1m_usd'])}. {shared['markout_5m_censored_fills']:,} shared fills have no later same-pool print inside the file. The reserve is not credited with the pool fee.",
        f"- At 2 gwei, shared-reserve net is {money(shared['net_5m_2gwei'])}. At the observed median transaction fee it is {money(shared['net_5m_observed_fee'])}.",
        f"- Fixed 20% keeps {fixed20['mean_lent_usdc']:,.0f} USDC lent, earns {money(fixed20['lending_income_usd'])}, and rejects {fixed20['rejected_while_lent_usdc']:,.0f} USDC for lack of free USDC. Against the shared reserve, its net is {money(fixed20['net_5m_observed_fee'] - shared['net_5m_observed_fee'])} at the observed fee and {money(fixed20['net_5m_2gwei'] - shared['net_5m_2gwei'])} at 2 gwei. The 2 gwei gap is {fixed20['recall_txs']} recall transactions and {fixed20['lend_txs']} lend. Fixed 40% earns {money(fixed40['lending_income_usd'])} and is {money(fixed40['net_5m_2gwei'] - shared['net_5m_2gwei'])} at 2 gwei against the shared reserve. The larger cap earns more yield and pays the same transaction count, and it is still behind at 2 gwei.",
        f"- Conditional lending sends {cond2['lend_txs']} lend and {cond2['recall_txs']} recalls at both gas prices. The 72-hour interest estimate cleared the cost gate at 2 gwei as well as at the observed price, so the two rows are the same path. It earns {money(cond2['lending_income_usd'])} and rejects {cond2['rejected_while_lent_usdc']:,.0f} USDC while lent. Against the shared reserve it is {money(cond2['net_5m_observed_fee'] - shared['net_5m_observed_fee'])} at the observed fee and {money(cond2['net_5m_2gwei'] - shared['net_5m_2gwei'])} at 2 gwei.",
        f"- The pin's observed vault cash is about 26,876 USDC. The lends above are {fixed20['mean_lent_usdc'] / 26876:.0f} to {cond2['mean_lent_usdc'] / 26876:.0f} times that cash. The income assumes every recall succeeded. The file has no hourly cash series, so that assumption is not an observation.",
        "",
        "No valid swap was rejected because capital was lent. The lending opportunity cost on this file is the gas of the hourly recall against the share-price yield, not a lost fill. At 2 gwei the gas is larger than the yield for every lend row. At the observed fee the yield is larger than the gas, by about the lending income itself.",
        "",
        "## What this is not",
        "",
        "The replay does not apply the synthetic V4SIM hurdle, shadow price or acceptance model. It does not say these swaps would have been offered to a Porkfolio hook. It does not open the sealed Ethereum holdout, and it does not buy or refetch logs. One cash figure for eUSDC-1 exists at the pin, about 26,876 USDC, and there is no hourly cash series, so recall is assumed to succeed at the share price. A lend larger than that cash could not have been recalled from the vault as it stood at the pin.",
        "",
        "## Files",
        "",
        "- `data/backtest02/replay.py`",
        "- `data/backtest02/validation.json`",
        "- `data/backtest02/strategy_summary.csv`",
        "- `data/backtest02/strategy_summary.json`",
        "- `data/backtest02/charts/`",
        "",
        "No Solidity, router change, deployment or broadcast.",
        "",
        "STOPPED: no push, merge, PR, deployment, or publication performed.",
        "",
    ]
    DOCS.mkdir(parents=True, exist_ok=True)
    (DOCS / "VALIDATION_REPORT.md").write_text("\n".join(lines))


def main() -> None:
    swaps, pools, vault, checks = load()
    if not checks["rows_match_199178"] or not checks["documented_sha_matches"]:
        raise SystemExit(f"dataset check failed: {checks}")
    quotes = prepare(swaps, pools)
    books = {}
    for pool in pools:
        row = books.setdefault(pool["book"], {"pools": 0, "swaps": 0, "notional": 0.0})
        row["pools"] += 1
    for quote in quotes:
        books[quote["book"]]["swaps"] += 1
        books[quote["book"]]["notional"] += quote["notional"]
    specs = (
        ("Isolated", "isolated", 0, OBS_GWEI),
        ("Shared", "shared", 0, OBS_GWEI),
        ("Fixed 20%", "fixed", 200_000, OBS_GWEI),
        ("Fixed 40%", "fixed", 400_000, OBS_GWEI),
        ("Conditional, observed gas", "cond", 500_000, OBS_GWEI),
        ("Conditional, 2 gwei", "cond", 500_000, 2.0),
    )
    rows = []
    for name, mode, cap, gwei in specs:
        row = attach_nets(replay(quotes, vault, mode, cap, gwei), checks["observed_median_tx_fee_usdc"])
        row["name"] = name
        rows.append(row)
        print(name, f"fill {row['fill_share']:.4f}", f"rej {row['rejected_usdc']:.0f}", f"net2 {row['net_5m_2gwei']:.2f}", f"lend {row['lending_income_usd']:.4f}")
    OUT.mkdir(parents=True, exist_ok=True)
    (OUT / "validation.json").write_text(json.dumps({"checks": checks, "books": books}, indent=2) + "\n")
    (OUT / "strategy_summary.json").write_text(json.dumps(rows, indent=2) + "\n")
    with (OUT / "strategy_summary.csv").open("w", newline="") as handle:
        writer = csv.DictWriter(handle, fieldnames=list(rows[0]))
        writer.writeheader()
        writer.writerows(rows)
    labels = [r["name"] for r in rows]
    CHARTS.mkdir(parents=True, exist_ok=True)
    svg(CHARTS / "fill_and_rejection.svg", "Fill share and rejected notional", labels, [
        ("Fill share", [r["fill_share"] for r in rows]),
        ("Rejected, million USDC", [r["rejected_usdc"] / 1e6 for r in rows]),
    ], "Share, or million USDC")
    svg(CHARTS / "utilization.svg", "Capital utilisation", labels, [
        ("Average book", [r["util"] for r in rows]),
        ("Busiest book", [r["busiest_book_util"] for r in rows]),
    ], "Time-weighted drawdown")
    svg(CHARTS / "net_after_gas.svg", "Five-minute markout plus lending, after gas", labels, [
        ("Observed fee", [r["net_5m_observed_fee"] for r in rows]),
        ("2 gwei", [r["net_5m_2gwei"] for r in rows]),
    ], "USD over the 14-day window")
    svg(CHARTS / "lending_cost.svg", "Lending income and USDC rejected while lent", labels, [
        ("Income, USD", [r["lending_income_usd"] for r in rows]),
        ("Rejected while lent, thousand USDC", [r["rejected_while_lent_usdc"] / 1e3 for r in rows]),
    ], "USD, or thousand USDC")
    write_report(checks, rows, books)


if __name__ == "__main__":
    main()
