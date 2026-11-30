# P3B-0 counterexamples

Date: 2026-11-30. Adversarial traces with 2 to 3 LPs, built before any implementation, as the brief requires. Each
trace runs through five books.

| Book | What it is |
| --- | --- |
| **RX** | The frozen rule-X book, `claims.py` at `2778d87`, extracted by `git show` and checked against its git blob id; integer arithmetic. This is the specification. `ClaimsBookModel` replays each RX log and equals it (`P3B0Counterexamples.t.sol`, `test_T1` .. `test_T8`) |
| **RXR** | Rule X with exact rational division: the best any index can do numerically |
| **IN** | Liquity's stability-pool index transplanted. Running product for capacity; each quote's result accrues at settlement to the capacity present then; settled proceeds compound into capacity at the LP's next own event |
| **IF** | Funding-indexed. Each quote stores sigma_k = alpha_k P at funding; an LP owns base x sigma_k of each quote funded after its checkpoint. Compounding deferred as in IN. Its index arithmetic is not cross-checked by a second implementation; where no deferred compounding occurs (T5, T6) it equals RXR |
| **IO** | Exact rational construction: global linear maps for attached LPs, explicit handling of clipped, window and leaver LPs (`P3B0_INDEXED_ACCOUNTING_PROOF.md` section 5). Asserted equal to RXR |

Units:
- USDC amounts are raw (1e6 = $1).
- Values are at the research's reference prices ($1 USDC, $3,000 counter asset).
- An LP's value is its free tokens, plus its open stakes at cost, plus everything it was paid.
- "Stake diff" is the largest absolute difference of any LP's stake in any quote from its RX stake.

Reproduce:

```
python3 -I -B simulations/p3b0/indexed_probe.py ../Piggybank-v4sim
cache/p3b0/mt.sh --match-contract P3B0Counterexamples -vv
```

Full per-book outputs (every split, settlement, exit and account) are in `docs/engineering/data/P3B0_PROBE.json`.

## 1. Smallest counterexample to exact equivalence (B1)

Three LPs. One quote of one raw unit. Executed by `test_B1_largestRemainderDependsOnEveryOtherOwner` and by the frozen
book (`largest_remainder` in the probe output).

| | LP 1 free / capacity | LP 2 | LP 3 | Total free | Total capacity | Rule X gives the unit to |
| --- | --- | --- | --- | ---: | ---: | --- |
| World A | 5 / 4 | 4 / 3 | 4 / 3 | 13 | 10 | LP 1 (remainder 4/10) |
| World B | 5 / 4 | 6 / 5 | 2 / 1 | 13 | 10 | LP 2 (remainder 5/10) |

LP 1's state, the quote, the LP count and both totals are identical, yet LP 1's entitlement differs. With lazy
checkpoints, the other LPs' capacities are not stored anywhere at quote time. A rule-X-exact funding must therefore
evaluate every eligible LP. This is the stop condition of the brief, and no optimized ledger was written.

## 2. Further minimal counterexamples

| Id | Executed by | Setup | Rule X | Why an O(1) index cannot match it |
| --- | --- | --- | --- | --- |
| B2 | `test_B2_integerPathIsNotAProductOfFactors` | Capacities 7 and 3; quotes of 5, then 2 | Stakes (4, 1), then (1, 1) | A product gives (10/3, 5/3), then (4/3, 2/3). The integer path is per-LP |
| B4 | `test_B4_clipCrossingDependsOnFunderState` | LPs of 1,000 USDC fund 1,600; LP 2 exits 60% (world 1) or 95% (world 2) of its free USDC, clipping its capacity to 0; the quote returns 1,700 | Fundable after settlement: 1,782 USDC (world 1), 1,719 USDC (world 2) | Every aggregate is equal before the settlement (fundable 100 USDC in both). The settlement must read the clipped funder |
| B5 | `test_B5_activationWindowSettlementIsNotLinear` | LP 1 (50 USDC stake) deposits 1,000; its quote returns 120 inside the 12 s window | Active capacity +60 USDC (inventory-bound: min(a, un - pending)) | A linear credit gives u 60 + (1 - u) 50 = 59 USDC |
| Rank | `rank_probe` in the probe | Passive LPs join between quotes that overlap by 0, 1, 2 or 4 | Responses have rank 1, 2, 3, 5 (= 1 + open quotes) | Liquity's product/sum stores 2 numbers per LP: it fails at 2 overlapping quotes |

## 3. The brief's seven traces, plus an activation-window trace

All values are in USD. For IN and IF, the per-LP deviation is listed (candidate minus RX). RXR and IO differ from RX
by less than $0.000001 per LP in every trace, with stake differences below one raw unit (shown).

### T1. A and B fund quote 1; C deposits; quote 1 settles; quote 2 is funded

Ops:
1. A (1,000 USDC) and B (3,000 USDC) fund 1,000.
2. Quote 1 is filled.
3. C deposits 2,000 USDC.
4. Quote 1 returns 1,100 (+10%).
5. Quote 2 of 2,000 is funded and returns 2,300 (+15%).

| | A | B | C | Notes |
| --- | ---: | ---: | ---: | --- |
| RX value | 1,075.41 | 3,226.23 | 2,098.36 | Quote 1 is split 250 / 750; C has no part of it |
| IN deviation | -118.59 | -355.77 | +474.37 | C receives part of quote 1's result: the settlement-time sum. **Ownership FAIL** |
| IF deviation | -6.09 | -18.27 | +24.37 | Quote 1's gain is not yet capacity for A and B, so C funds a larger share of quote 2 (stake diff 162.4 USDC) |
| RXR, IO stake diff | 0.311 raw | | | |

### T2. A, B and C fund different overlapping quotes; they settle out of order

Ops:
1. A deposits; quote 1 (500) is funded.
2. B deposits; quote 2 (600) is funded.
3. C deposits; quote 3 (900) is funded.
4. Quote 2 settles (+10%), then quote 3 (-10%).
5. Quote 4 (800) is funded.
6. Quote 1 settles (+10%).
7. Quote 5 (800) is funded.
8. Quote 5 settles (-20%), then quote 4 (+20%).

| | A | B | C | Notes |
| --- | ---: | ---: | ---: | --- |
| RX value | 1,019.37 | 1,033.38 | 967.25 | |
| IN deviation | -553.22 | -109.53 | +662.75 | Misattribution; quotes 4 and 5 refused |
| IF deviation | +36.98 | -19.10 | -17.88 | Quotes 4 and 5 **refused**: settled capital is not capacity until each LP acts |
| RXR, IO stake diff | 0.651 raw | | | IO: max backlog 10 maps, no detached work |

### T3. One LP withdraws its available capital while a quote is open

Ops:
1. A and B (1,000 USDC each) fund 1,600.
2. B exits 95% of its free USDC, so its capacity clips to zero.
3. Quote 1 returns 1,700.
4. Quote 2 (400) is funded.
5. B exits entirely and becomes a leaver.
6. B is released from quote 2.
7. Quote 2 returns 380.

| | A | B | Notes |
| --- | ---: | ---: | --- |
| RX value | 1,210.10 | 1,050.00 | B's capacity crosses back to positive at quote 1's settlement; B funds 180.1 of quote 2, then is released |
| IN deviation | +689.90 | -850.00 | Misattribution; quote 2 refused |
| IF deviation | -160.10 | 0.00 | Quote 2 **refused** (capacity 100 USDC instead of 1,719) |
| RXR, IO stake diff | 0.042 raw | | IO: 1 detached-funder visit at settlement (the B4 work) |

### T4. An LP suffers a loss before its next commitment

Ops:
1. A (1,000) and B (500) fund 1,200.
2. Quote 1 returns 840 (-30%).
3. B deposits 100.
4. Quote 2 (600) is funded and returns 690.

| | A | B | Notes |
| --- | ---: | ---: | --- |
| RX value | 815.16 | 514.84 | |
| IN, IF deviation | -55.16 | -34.84 | Quote 2 **refused** by both |
| RXR, IO stake diff | 0.484 raw | | |

### T5. Multiple deposits and partial exits cross the tenure boundary

Ops:
1. A deposits 1,000 USDC + 1/3 ETH at t = 0, then 500 USDC at 50,000.
2. B deposits 1,000.
3. Quote 1 (1,000) is funded at 60,000.
4. A exits 50% at 86,399 (lot unexpired) and at 86,400 (expired).
5. Quote 1 returns 1,050.
6. A exits 100% at 136,399 and at 136,400.

| | A | B | Notes |
| --- | ---: | ---: | --- |
| RX value | 2,530.00 | 1,020.00 | Exit amounts identical in RX, RXR, IF and IO: the lot floor is per LP |
| IN deviation | -201.30 | +201.30 | Misattribution of quote 1 |
| IF, RXR, IO deviation | 0 | 0 | |

### T6. Rounding leaves a one-unit remainder

Capacities 4, 3 and 3 raw units fund a 1-unit quote, which lapses.

Rule X gives the unit to the largest remainder (LP 1). Every index gives 0.4 / 0.3 / 0.3 in rationals, or 0 / 0 / 0
with floors, which leaves the unit unowned. The stake difference is 0.615 raw. Values are equal after the lapse.

This is B1 in trace form: an index can be conservative (dust to an unowned account), not equal.

### T7. Two hooks use the same reserve at once

Ops:
1. A (2,000) and B (1,000) deposit.
2. H1 quote 11 (900) and H2 quote 21 (600) are funded and filled.
3. C deposits 1,500.
4. H1 quote 13 (700) is funded.
5. Quote 21 returns 690.
6. H2 quote 22 (1,000) is funded.
7. Quote 11 is recovered in kind.
8. Quote 22 returns 850; quote 13 returns 630.

| | A | B | C | Notes |
| --- | ---: | ---: | ---: | --- |
| RX value | 1,976.74 | 988.37 | 1,404.90 | Nothing in rule X depends on which hook asked |
| IN deviation | -546.93 | -273.47 | +820.40 | Misattribution |
| IF deviation | +14.24 | +7.12 | -21.37 | Quote 21's return not compounded before quote 22 (stake diff 142.4 USDC) |
| RXR, IO stake diff | 0.471 raw | | | IO: max backlog 8 |

### T8. Settlement inside an activation window (B5 in trace form)

Ops:
1. A and B (100 USDC each) fund 100.
2. A deposits 1,000.
3. 2 s later, quote 1 returns 120.
4. Quote 2 (150) is funded inside the window.
5. Quote 2 returns 165.

| | A | B | Notes |
| --- | ---: | ---: | --- |
| RX value | 1,117.89 | 117.11 | A's active capacity in the window is 110 (inventory-bound), not 109 |
| IN, IF deviation | -1.23 / -7.89 | -13.77 / -7.11 | Quote 2 **refused** by both |
| RXR, IO stake diff | 0.421 raw | | IO: 1 window funding visit, 1 detached settlement visit |

## 4. What the counterexamples establish

1. **Exact equality fails on rounding alone** (B1, B2, T6). The difference is under one raw unit per stake per step,
   but it is structural: it cannot be removed by better indexing.
2. **A settlement-time index (Liquity's S) breaks per-quote ownership** (IN, every trace with a join or exit between
   funding and settlement). It reproduces the rejected rule-D transfer from incumbents to late joiners: up to
   $820.40 in T7.
3. **A funding-time index keeps ownership but cannot compound cheaply** (IF). Deferring compounding refuses quotes
   rule X funds (T2, T3, T4, T8) and moves value between LPs (up to $160.10 in T3). That is an economic change, not
   an approximation.
4. **Exact compounding in rationals is possible without touching passive LPs** (IO == RXR on all traces). It needs
   per-LP state of dimension 1 + m and per-LP realization work that grows with history (rank probe;
   `P3B0_GAS_BENCHMARK.md`). Clipped funders (T3) and window LPs (T8) still need explicit per-LP work at settlement.

None of these differences is hidden by an aggregate: every trace's total value is identical across the books that
fund the same quotes.
