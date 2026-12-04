"""Offline replay of the four pinned Unichain inputs. Outputs only to BACKTEST-03."""
from __future__ import annotations

import bisect
import csv
import gzip
import hashlib
import heapq
import io
import json
import statistics
import subprocess
from collections import Counter, deque
from dataclasses import dataclass, field
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
OUT = ROOT / "data/backtest03"
HISTORY = "ebb21d910e6735b247e5a85b9eaf465f670afb9a:data/rc1/historical/"
QUALIFIED_SOURCE = "89a0ec0166fefb85813a16e2f8c392a9a395a0dc"
V4_CORE = "59d3ecf53afa9264a16bba0e38f4c5d2231f80bc"
SWAP_FILE = "swaps_usdc_eth_64158812_65368411.csv.gz"
SWAP_SHA = "a7d66220547cc6000ce6f0dc0f2dca9cc525aa0caf71ce7723576805ffe8fd52"
USDC = "0x078d782b760474a361dda0af3839290b0ef57ad6"
ETH = ZERO = "0x" + "00" * 20
WETH = "0x4200000000000000000000000000000000000006"
DOMINANT = "0x3258f413c7a88cda2fa8709a589d221a80f6574f63df5a5b6774485d8acc39d9"
START, END, BLOCK = 1794907171, 1796116770, 64158812
PIPS, Q96, DAY = 10**6, 2**96, 86400
INITIAL_U, INITIAL_W = 5_000_000 * PIPS, 5000 * 10**18 // 3
MIN_WEIGHT = 1000 * PIPS
VAULT_CAP = 2_500_000 * PIPS
LEND_GAS, RECALL_GAS = 3_934_015, 2_066_479  # Existing study's operation budget.
RECOVERY_DELAY, HYSTERESIS = 601, 50_000 * PIPS
STRATEGIES = ("isolated", "shared", "fixed", "conditional")


def require(ok: bool, why: str) -> None:
    if not ok:
        raise ValueError(why)


def ceil(n: int, d: int) -> int:
    return -(-n // d)


def sell_quotes(w: int, u: int, mid: int, band: int) -> list[tuple[str, int, int]]:
    """Return (hook, raw W in, raw USDC out) with the adapter ordered USDC, WETH."""
    factor = PIPS + band
    qa = (w * Q96 // mid) * PIPS // factor
    result = [("A", w, qa)] if 0 < qa < Q96 and 0 < w < Q96 else []
    edge = 10 + ceil(40 * u, 10_000 * PIPS)
    if edge <= 200 and 0 < u < Q96:
        wb = ceil(ceil(u * mid, Q96) * factor * (PIPS + edge), PIPS**2)
        if 0 < wb < Q96:
            result.append(("B", wb, u))
    return result


def recycle_quote(hook: str, w: int, original_u: int, mid: int, band: int) -> int:
    edge = 0 if hook == "A" else 10 + ceil(40 * original_u, 10_000 * PIPS)
    return ceil(ceil(w * Q96, mid) * (PIPS + band) * (PIPS + edge), PIPS**2)


def capacity(free: int, exposed: int) -> int:
    return max(0, (9 * free - exposed) // 10)


def q96_price(sqrt: int, usdc0: bool) -> int:
    return sqrt**2 // Q96 if usdc0 else Q96**3 // sqrt**2


def usd_price(mid: int) -> float:
    return Q96 * 10**12 / mid


def units_to_usdc(u: int, w: int, mid: int) -> float:
    return (u * mid + w * Q96) / (mid * PIPS)


@dataclass(frozen=True)
class Order:
    ts: int
    u: int
    w: int
    book: int
    hooked: bool
    assigned: bool
    mid: int
    later: int


def load() -> tuple[list[Order], list[tuple], int, int, dict]:
    hashes = {}

    def raw(name: str) -> bytes:
        data = subprocess.check_output(["git", "show", HISTORY + name], cwd=ROOT)
        hashes[name] = hashlib.sha256(data).hexdigest()
        return data

    def csv_rows(data: bytes):
        return csv.DictReader(io.TextIOWrapper(io.BytesIO(data), encoding="utf-8"))

    pools = {}
    for pid, entry in json.loads(raw("pools.json"))["selected"].items():
        key = entry["key"]
        c0, c1 = key["currency0"].lower(), key["currency1"].lower()
        u0 = c0 == USDC
        require((c0 if u0 else c1) == USDC and (c1 if u0 else c0) in (ETH, WETH), "unexpected pair")
        fee = int(key["fee"])
        pools[pid] = u0, 0 if fee == 500 else 1 if fee in (100, 3000, 10000) else 2, key["hooks"].lower() != ZERO
    prints, benchmark = [], []
    last, seen = (0, 0, 0), set()
    for row in csv_rows(gzip.decompress(raw(SWAP_FILE))):
        key = tuple(int(row[k]) for k in ("block_number", "tx_index", "log_index"))
        ts, pid, tx = int(row["block_timestamp"]), row["pool_id"], row["tx_hash"]
        require(key > last and (tx, key[2]) not in seen, "duplicate or out-of-order event")
        require(ts == START + key[0] - BLOCK and START <= ts <= END, "unexpected event time")
        last = key
        seen.add((tx, key[2]))
        u0, book, hooked = pools[pid]
        u, w = (int(row[k]) for k in (("amount0", "amount1") if u0 else ("amount1", "amount0")))
        require(u * w <= 0, "same-sign event")
        mid = q96_price(int(row["sqrtPriceX96"]), u0)
        if pid == DOMINANT:
            benchmark.append((ts, mid))
        assigned = int(tx[-8:], 16) % 100 < 10
        prints.append((ts, u, w, book, hooked, assigned))
    require(len(prints) == 199_178 and hashes[SWAP_FILE] == SWAP_SHA and len(pools) == 35, "historical pin mismatch")
    times, mids = zip(*benchmark)
    orders = []
    for row in prints:
        ts = row[0]
        prior = bisect.bisect_left(times, ts) - 1
        later = bisect.bisect_left(times, ts + 300)
        mid = mids[prior] if prior >= 0 and ts - times[prior] <= 300 else 0
        forward = mids[later] if later < len(mids) and times[later] <= ts + 600 else 0
        orders.append(Order(*row, mid, forward))

    vault = [(int(r["timestamp"]), int(r["assets_per_share_raw"]), int(r["total_assets_raw"]))
             for r in csv_rows(raw("vault_share_price.csv"))]
    require(len(vault) == 337 and vault[0][0] <= START and vault[-1][0] <= END
            and all(b[0] - a[0] == 3600 for a, b in zip(vault, vault[1:]))
            and all(rate > 0 and assets > 0 for _, rate, assets in vault), "vault samples")
    receipts = list(csv_rows(raw("receipts_sample.csv")))
    gas_price = int(statistics.median(int(r["effective_gas_price_wei"]) for r in receipts))
    l1_wei = int(statistics.median(int(r["l1_fee_wei"] or 0) for r in receipts))
    base_gas = int(statistics.median(int(r["gas_used"]) for r in receipts))
    vault_pin = json.loads(raw("erc4626_vault_verification.json"))["candidates"][0]
    require(vault_pin["asset()"] == USDC and vault_pin["symbol()"] == "eUSDC-1", "vault pin mismatch")
    gas_path = ROOT / "data/live02/public/execution/ledger.json"
    evidence = gas_path.read_bytes()
    hashes[str(gas_path.relative_to(ROOT))] = hashlib.sha256(evidence).hexdigest()
    receipts_by_stage = {r["stage"]: r["gasUsed"] for r in json.loads(evidence)["transactions"] if r["status"] == 1}
    gas = {
        **{f"sell_{h}": receipts_by_stage[f"roundtrip_50bps_swap_hook{h}"] for h in "AB"},
        **{f"recycle_{h}": receipts_by_stage[f"roundtrip_50bps_recycle_hook{h}"] for h in "AB"},
        "recover": receipts_by_stage["roundtrip_recover_hookA_2"],
        "lend": LEND_GAS, "recall": RECALL_GAS, "base": base_gas, "l1_wei": l1_wei,
    }
    observed = {
        "historical_commit": HISTORY.split(":")[0],
        "sha256": hashes, "rows": len(orders), "pools": len(pools), "vault_samples": len(vault),
        "start_ts": START, "end_ts": END, "receipt_samples": len(receipts),
        "receipt_median_l2_gas_price_wei": gas_price, "gas": gas,
        "notional_usdc": sum(abs(o.u) for o in orders) / PIPS,
        "zero_leg_rows": sum(not o.u or not o.w for o in orders),
        "hooked_rows": sum(o.hooked for o in orders),
        "dominant_pool_prints": len(benchmark),
        "first_dominant_price": usd_price(mids[0]), "last_dominant_price": usd_price(mids[-1]),
        "terminal_mark_age_s": END - times[-1], "opening_vault_assets_usdc": vault[0][2] / PIPS,
        "pin_vault_cash_raw": int(vault_pin["euler"]["cash()"]),
        "pin_vault_max_deposit_probe_raw": int(vault_pin["maxDeposit(probe)"]),
        "initial_usdc_raw": INITIAL_U, "initial_weth_raw": INITIAL_W,
    }
    return orders, vault, mids[-1], gas_price, observed


@dataclass
class Book:
    free: int
    w: int
    exposure: int = 0
    committed_w: int = 0
    # Keyed by actual WETH output, including wei. Each heap item represents one filled commitment.
    open: dict = field(default_factory=dict)


@dataclass
class Sleeve:
    shares: int = 0
    principal: int = 0
    realized: int = 0
    lent: int = 0
    returned: int = 0
    opened: int = 0
    pause_until: int = 0
    winding_down: bool = False

    def value(self, rate: int) -> int:
        return self.shares * rate // PIPS

    def lend(self, amount: int, rate: int, ts: int, book: Book) -> bool:
        shares = amount * PIPS // rate
        if not shares or shares * 10 < amount:
            return False
        if not self.shares:
            self.opened = ts
        book.free -= amount
        self.lent += amount
        self.principal += amount
        self.shares += shares
        return True

    def recall(self, requested: int, rate: int, available: int, book: Book) -> tuple[int, int]:
        max_redeem = ((available + 1) * PIPS - 1) // rate
        burn = min(self.shares, requested, max_redeem)
        if burn == 0:
            return 0, 0
        paid = burn * rate // PIPS
        basis = self.principal * burn // self.shares
        self.principal -= basis
        self.shares -= burn
        self.realized += paid - basis
        self.returned += paid
        book.free += paid
        return burn, paid


@dataclass(frozen=True)
class Scenario:
    name: str
    band: int | None
    gas_price: int
    capture_all: bool = False
    cash: str = "quarter_aum"


def replay(orders: list[Order], vault: list[tuple], terminal_mid: int, gas: dict, max_deposit: int,
           scenario: Scenario, strategy: str) -> dict:
    books = [Book(INITIAL_U, INITIAL_W)]
    if strategy == "isolated":
        books += [Book(INITIAL_U // 3, INITIAL_W // 3) for _ in range(2)]
        books[0].free -= 2 * books[1].free
        books[0].w -= 2 * books[1].w
    sleeve = Sleeve()
    counts = Counter()
    notional = Counter()
    gas_usd = Counter()
    due = []
    hour_history = deque(maxlen=24)
    rate_history = deque(maxlen=25)
    requested = 0
    u_flow, w_flow = 0, 0
    last_ts, ref_mid = START, Q96 * 10**12 // 3000
    rate = vault[0][1]
    cash = 0
    next_sample = 1
    exposure_seconds = loan_seconds = available_seconds = 0
    markout = gains = losses = 0.0

    def count(label: str, o: Order) -> None:
        counts[label] += 1
        notional[label] += abs(o.u)

    def cost(action: str) -> int:
        return gas[action] * scenario.gas_price + gas["l1_wei"]

    def charge(action: str) -> None:
        gas_usd[action] += cost(action) / 10**18 * usd_price(ref_mid)

    def advance(ts: int) -> None:
        nonlocal last_ts, exposure_seconds, loan_seconds, available_seconds
        dt = ts - last_ts
        require(dt >= 0, "retrograde event")
        exposure_seconds += dt * sum(b.exposure for b in books)
        loan_seconds += dt * sleeve.principal
        available_seconds += dt * sum(capacity(b.free, b.exposure) for b in books)
        last_ts = ts

    def lending(ts: int, new_rate: int, aum: int, final: bool = False) -> None:
        nonlocal rate, cash, requested
        book = books[0]
        if not final:
            cash = {"quarter_aum": aum // 4, "liquid": 2**256, "zero": 0}[scenario.cash]
            hour_history.append(book.exposure + requested)
            requested = 0
            rate_history.append(new_rate)
        rate = new_rate
        if strategy not in ("fixed", "conditional") or scenario.band is None:
            return
        past = rate_history[0] if len(rate_history) == 25 else rate
        if rate < past:
            sleeve.pause_until = max(sleeve.pause_until, ts + 3 * DAY)
        if final or (sleeve.shares and ts >= sleeve.opened + 7 * DAY) or (
                strategy == "conditional" and ts < sleeve.pause_until):
            sleeve.winding_down = True

        max_principal = min(VAULT_CAP, (book.free + sleeve.principal) // 2)
        if strategy == "fixed":
            target = min(INITIAL_U // 5, max_principal)
        else:
            need = ceil(5 * max(hour_history, default=0), 4)
            buffer = max(0, ceil(10 * need - 9 * book.exposure, 9))
            target = min(max_principal, max(0, book.free + sleeve.value(rate) - buffer))
        if sleeve.winding_down:
            target = 0
        if sleeve.shares and (sleeve.winding_down or sleeve.principal > target + HYSTERESIS):
            want = sleeve.shares if target == 0 else ceil((sleeve.principal - target) * sleeve.shares, sleeve.principal)
            burned, paid = sleeve.recall(want, rate, cash, book)
            cash -= paid
            charge("recall")
            counts["recall_attempts"] += 1
            counts["recall_failed"] += burned == 0
            counts["recall_partial"] += 0 < burned < want
            notional["recall_unfulfilled"] += (want - burned) * rate // PIPS
            if sleeve.shares == 0:
                sleeve.winding_down = False
            return  # No redeposit or second attempt at the same controller tick.

        if sleeve.winding_down:
            sleeve.winding_down = False
            return
        amount = min(book.free, max_deposit, target - sleeve.principal)
        if amount <= HYSTERESIS:
            return
        if strategy == "conditional":
            if len(rate_history) < 25 or rate <= past:
                counts["lends_rate_gated"] += 1
                return
            expected = (amount / PIPS) * 3 * (rate - past) / past
            tx_cost = (cost("lend") + cost("recall")) / 10**18 * usd_price(ref_mid)
            if expected < 2 * tx_cost:
                counts["lends_cost_gated"] += 1
                return
        # The fixed factory cap and linear share conversions are scenario assumptions.
        if sleeve.lend(amount, rate, ts, book):
            counts["lend_attempts"] += 1
            charge("lend")

    def close(book: Book, item: tuple, back: int | None) -> None:
        _expiry, _serial, hook, q, w = item
        entries = book.open[(hook, w)]
        del entries[item[1]]
        if not entries:
            del book.open[(hook, w)]
        book.exposure -= q
        book.committed_w -= w
        if back is None:
            book.w += w
            counts["recoveries"] += 1
            charge("recover")
        else:
            book.free += back

    def events_through(ts: int) -> None:
        nonlocal next_sample
        while True:
            hour = vault[next_sample][0] if next_sample < len(vault) else END + 1
            recovery = due[0][0] if due else END + 1
            if min(hour, recovery) > ts:
                return
            if recovery <= hour:
                expiry, _, idx, item = heapq.heappop(due)
                advance(expiry)
                book = books[idx]
                if item[1] in book.open.get((item[2], item[4]), {}):
                    close(book, item, None)
            else:
                advance(hour)
                lending(*vault[next_sample])
                next_sample += 1

    lending(START, vault[0][1], vault[0][2])
    for serial, o in enumerate(orders):
        events_through(o.ts)
        advance(o.ts)
        if o.mid:
            ref_mid = o.mid
        if not o.u or not o.w:
            count("invalid", o)
            continue
        count("valid", o)
        if o.hooked:
            count("hook_event_ambiguous", o)
            continue
        count("comparable", o)
        if o.u > 0:
            requested += o.u
        if o.mid == 0 or scenario.band is None:
            count("reference_unavailable", o)
            continue

        idx = o.book if strategy == "isolated" else 0
        book = books[idx]
        candidates = []
        if o.u > 0:
            for hook, w, q in sell_quotes(-o.w, o.u, o.mid, scenario.band):
                surplus = q - o.u if hook == "A" else ((-o.w - w) * Q96) // o.mid
                candidates.append((surplus, hook, q, w, None, f"sell_{hook}"))
        else:
            for hook in "AB":
                for item in book.open.get((hook, o.w), {}).values():
                    back = recycle_quote(hook, o.w, item[3], o.mid, scenario.band)
                    if 0 < back < Q96:
                        candidates.append((-o.u - back, hook, back, o.w, item, f"recycle_{hook}"))

        if not candidates:
            count("no_executable_shape", o)
            continue
        if o.u < 0:
            count("recycle_exact_match", o)
        price_comp = [c for c in candidates if c[0] >= 0]
        if not price_comp:
            count("price_uncompetitive", o)
            continue
        count("price_competitive", o)
        # Compare USDC-equivalent terms after modeled incremental transaction gas versus the receipt sample.
        ranked = []
        for c in price_comp:
            surplus, hook, q, w, item, action = c
            incremental = ceil((gas[action] - gas["base"]) * scenario.gas_price * Q96, o.mid)
            if surplus >= incremental:
                ranked.append((surplus - incremental, c))
        if not ranked:
            count("gas_uncompetitive", o)
            continue
        count("all_in_price_competitive", o)
        fundable = capacity(book.free, book.exposure)
        executable = [r for r in ranked if o.u < 0 or MIN_WEIGHT <= fundable and r[1][2] <= fundable]
        if not executable:
            count("capacity_refusal", o)
            restored = capacity(book.free + sleeve.value(rate), book.exposure)
            if sleeve.shares and any(MIN_WEIGHT <= restored and c[2] <= restored for _, c in ranked):
                count("lent_capacity_refusal", o)
            continue
        count("competitive_available", o)
        if not (scenario.capture_all or o.assigned):
            count("not_routed", o)
            continue
        _, (_, hook, q, w, item, action) = max(executable, key=lambda r: (r[0], r[1][1] == "A"))
        if o.u > 0:
            item = (o.ts + RECOVERY_DELAY, serial, hook, q, w)
            book.open.setdefault((hook, w), {})[serial] = item
            heapq.heappush(due, (item[0], serial, idx, item))
            book.free -= q
            book.exposure += q
            book.committed_w += w
            du, dw = -q, w
        else:
            close(book, item, q)
            du, dw = q, -w
        u_flow += du
        w_flow += dw
        charge(action)
        count("fills", o)
        count(action, o)
        pnl = units_to_usdc(du, dw, terminal_mid)
        gains += max(0, pnl)
        losses += min(0, pnl)
        if o.later:
            markout += units_to_usdc(du, dw, o.later)
            counts["markout_observed"] += 1

    events_through(END)
    advance(END)
    lending(END, rate, vault[-1][2], final=True)
    total_u = sum(b.free for b in books)
    total_w = sum(b.w + b.committed_w for b in books)
    asset_value = sleeve.value(rate)
    require(total_u == INITIAL_U + u_flow - sleeve.lent + sleeve.returned, "cash conservation")
    require(total_w == INITIAL_W + w_flow, "WETH conservation")
    require(sleeve.realized == sleeve.returned - (sleeve.lent - sleeve.principal), "principal conservation")
    require(all(b.exposure == sum(i[3] for entries in b.open.values() for i in entries.values())
                and b.committed_w == sum(i[4] for entries in b.open.values() for i in entries.values())
                and max(b.free, b.w, b.exposure, b.committed_w) < Q96
                and min(b.free, b.w, b.exposure, b.committed_w) >= 0 for b in books), "commitment conservation")
    require(counts["valid"] + counts["invalid"] == len(orders)
            and counts["comparable"] + counts["hook_event_ambiguous"] == counts["valid"]
            and sum(counts[k] for k in ("reference_unavailable", "no_executable_shape", "price_uncompetitive",
                                        "gas_uncompetitive", "capacity_refusal", "not_routed", "fills"))
            == counts["comparable"], "row reconciliation")
    trade = units_to_usdc(u_flow, w_flow, terminal_mid)
    yield_usdc = (sleeve.realized + asset_value - sleeve.principal) / PIPS
    require(abs(trade - gains - losses) < 1e-6, "LP P&L reconciliation")
    lend_cost = gas_usd["lend"] + gas_usd["recall"]
    baseline_usd = units_to_usdc(INITIAL_U, INITIAL_W, terminal_mid)
    lp_net = trade + yield_usdc - lend_cost - gas_usd["recover"]
    total_net = trade + yield_usdc - sum(gas_usd.values())
    flat_counts = ("valid comparable invalid hook_event_ambiguous reference_unavailable no_executable_shape "
                   "recycle_exact_match price_uncompetitive gas_uncompetitive capacity_refusal lent_capacity_refusal "
                   "not_routed price_competitive all_in_price_competitive competitive_available fills "
                   "sell_A sell_B recycle_A recycle_B recoveries markout_observed lend_attempts recall_attempts "
                   "recall_failed recall_partial lends_cost_gated lends_rate_gated").split()
    return {
        "scenario": scenario.name, "strategy": strategy, **{key: counts[key] for key in flat_counts},
        "competitive_count_pct": 100 * counts["competitive_available"] / counts["valid"],
        "potential_fill_count_pct": 100 * counts["fills"] / counts["valid"],
        "potential_fill_notional_pct": 100 * notional["fills"] / notional["valid"],
        "competitive_notional_usdc": notional["competitive_available"] / PIPS,
        "potential_fill_notional_usdc": notional["fills"] / PIPS,
        "capacity_refusal_notional_usdc": notional["capacity_refusal"] / PIPS,
        "lent_capacity_refusal_notional_usdc": notional["lent_capacity_refusal"] / PIPS,
        "exposure_utilization_pct": 100 * exposure_seconds / ((END - START) * INITIAL_U),
        "lending_utilization_pct": 100 * loan_seconds / ((END - START) * INITIAL_U),
        "mean_fundable_usdc": available_seconds / ((END - START) * PIPS),
        "lp_trade_gain_usdc": gains, "lp_trade_loss_usdc": losses, "trading_contribution_usdc": trade,
        "five_minute_markout_usdc": markout, "lp_gross_nav_usdc": baseline_usd + trade + yield_usdc,
        "buy_hold_terminal_usdc": baseline_usd, "lp_gross_pnl_vs_initial_usdc": baseline_usd - 10_000_000 + trade + yield_usdc,
        "lent_usdc": sleeve.lent / PIPS, "returned_usdc": sleeve.returned / PIPS,
        "lending_realized_usdc": sleeve.realized / PIPS,
        "lending_unrealized_usdc": (asset_value - sleeve.principal) / PIPS,
        "lending_increment_usdc": yield_usdc, "lending_gas_usdc": lend_cost,
        "recall_unfulfilled_requested_usdc": notional["recall_unfulfilled"] / PIPS,
        "unrecalled_principal_usdc": sleeve.principal / PIPS, "unrecalled_mark_usdc": asset_value / PIPS,
        "terminal_open_commitments": sum(len(x) for b in books for x in b.open.values()),
        "trader_gas_usdc": sum(v for k, v in gas_usd.items() if k.startswith(("sell_", "recycle_"))),
        "recovery_gas_usdc": gas_usd["recover"], "tx_gas_usdc": sum(gas_usd.values()),
        "lp_net_vs_hold_usdc": lp_net, "gas_adjusted_net_vs_hold_usdc": total_net,
        "net_excluding_unrealized_yield_usdc": total_net - (asset_value - sleeve.principal) / PIPS,
        "net_return_bps_on_initial": total_net / 1000,
    }


def main() -> None:
    orders, vault, terminal, observed_gas, observed = load()
    scenarios = (
        Scenario("reference_missing", None, observed_gas),
        Scenario("band_sample_10pct", 8082, observed_gas),
        Scenario("band_sample_2gwei", 8082, 2_000_000_000),
        Scenario("zero_band_10pct", 0, observed_gas),
        Scenario("zero_band_2gwei", 0, 2_000_000_000),
        Scenario("band_all_eligible", 8082, observed_gas, capture_all=True),
        Scenario("zero_band_all_eligible", 0, observed_gas, capture_all=True),
        Scenario("band_recall_liquid", 8082, observed_gas, cash="liquid"),
        Scenario("band_recall_blocked", 8082, observed_gas, cash="zero"),
    )
    rows = [replay(orders, vault, terminal, observed["gas"], observed["pin_vault_max_deposit_probe_raw"], s, strategy)
            for s in scenarios for strategy in STRATEGIES]
    for i in range(0, len(rows), len(STRATEGIES)):
        baseline = rows[i + 1]["gas_adjusted_net_vs_hold_usdc"]
        for r in rows[i:i + len(STRATEGIES)]:
            r["net_vs_shared_usdc"] = r["gas_adjusted_net_vs_hold_usdc"] - baseline
    config = {"qualified_source": QUALIFIED_SOURCE, "v4_core": V4_CORE,
              "scenarios": [vars(s) for s in scenarios], "factory_cap_raw": VAULT_CAP,
              "hysteresis_raw": HYSTERESIS, "min_weight_raw": MIN_WEIGHT,
              "recovery_delay_seconds": RECOVERY_DELAY}
    OUT.mkdir(exist_ok=True)
    (OUT / "validation.json").write_text(json.dumps({"observed": observed, "model": config}, indent=2) + "\n")
    with (OUT / "strategy_summary.csv").open("w", newline="") as handle:
        writer = csv.DictWriter(handle, fieldnames=list(rows[0]))
        writer.writeheader()
        writer.writerows(rows)
    print(f"Validated {len(orders):,} historical swaps and reconciled {len(rows)} replay paths")


if __name__ == "__main__":
    main()
