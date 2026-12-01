# P3B-0c: liveness, arithmetic safety and accounting evidence

Date: 2026-11-30. Branch `impl/p3b0c-liveness`, from P3B-0b `900eef9`. Rule: `P3B0C_SPEC_V2.md` (committed
`112f45a` before any v2 code) with amendments 1 and 2.

Measurements: `P3B0C_GAS_BENCHMARK.md`. Detach and dust: `P3B0C_DETACH_AND_DUST.md`.

## 1. Verdicts

| Gate | Result | Basis |
| --- | --- | --- |
| ACCOUNTING INTEGRITY | **PASS** | Section 6: every invariant holds after every operation of 30 scenarios and 2,000 random sequences. The Solidity prototype equals the model on 38 fixtures (30 scenarios, 8 random sequences). Every defect the checks found was fixed and rechecked (section 7) |
| ORIGINAL FUNDER ATTRIBUTION | **PASS** | Late entry, any settlement order, ranges up to 400 open quotes, leaver release. In every random sequence without a discrete divergence, the indexed model stays within $0.00042 per LP of the independent exact reference; the 11 divergent sequences start at a payout threshold, not a misattribution (section 6.2) |
| LP-COUNT-INDEPENDENT HOT PATH | **PASS** | Fund, fill, settle and rollover read no LP record (guarded in every Python run); flat from 1 to 1,000 LPs in Solidity |
| OPEN-QUOTE LIVENESS | **PASS** | Section 2: no operation iterates over open quotes. Measured at 1 to 1,000 open quotes |
| DORMANT LP WITHDRAWAL LIVENESS | **FAIL** | Section 4: under the criterion fixed in spec v2 before measurement, short epochs and long dormancy need too many realization calls |
| DUST OWNERSHIP AND SAFETY | **FAIL** | `P3B0C_DETACH_AND_DUST.md` section 5: backing holds, ownership is impossible without visiting every LP (counterexample) |

## 2. Open-quote liveness (F-4, F-6)

m is the number of quotes of a cohort; for ranges, j <= m.

| Operation | v1 | v2 | Why it is bounded |
| --- | --- | --- | --- |
| Settle | O(m): open-list scan | O(1) removal (stored index), plus O(log m) tree updates only if the cohort has ranges | The quote stores its open-list index; removal swaps the last entry in and updates its index |
| Member exit or lock that detaches | O(m): one explicit stake per open quote | O(1): one range (g, b, j) | Range value = prefix sums over funding index < j |
| Range valuation (exit, claim, credits) | — | O(log m) per range; O(log m log h) as of a past boundary | Growing Fenwick trees; versioned nodes for as-of-boundary queries |
| Leaver release | O(1) per quote, one call per quote | One call: O(ranges x log m) | Prefix sum of filled-open values; released base by suffix tree |
| Fund or fill in a cohort with ranges | O(1) | O(log m) | Point updates |

**Correctness of the prefix structures.**
- A cohort gets them at its first range, with a snapshot of every sum so far. Every later j is >= the first, so the
  snapshot lies inside every later prefix.
- A power-of-two node p stores only (p/2, p]. An update stops at the first power of two it reaches: no index can reach
  a node whose interval does not contain it.
- A prefix query adds the usual nodes, then the chain p, p/2, ..., 1.
- Versioned nodes keep one entry per epoch; a query as of boundary e takes the last entry with an epoch < e.

These are exercised by:
- M1 (10, 100, 400 quotes: a detach at m/2, settlement in random order across boundaries, a leaver release);
- S2 (six settlement orders);
- R1 (release rejected while a reservation is open);
- the randomized sequences.

All are replayed exactly by the prototype.

**Stale index, duplicate release, overwritten record, settlement after removal.** All rejected. Re-funding a used key,
settling a settled quote, filling twice, lapsing a filled quote and a second release each revert. Every open quote's
stored index is checked against its position by the differential replays, since any stale index would change a later
settlement's output.

## 3. Arithmetic safety (F-7)

**Assumption.** Each token's total supply is below 2^96 raw units (USDC about 6e16, WETH about 3e24; both well below).

**Enforced bounds** (reject, fail closed):
- A1: every raw input < 2^96;
- A2: sigma <= P;
- A3: per-unit capacity <= 2^40 P at funding;
- A4: fewer than 2^32 quotes per cohort;
- A5: recycle result per unit < 2^200 (in-kind recovery stays available).

| Quantity | Bound | Reason |
| --- | --- | --- |
| Holdings, pools (raw) | < 2^96 | Supply assumption |
| fp balances, bases, Blo, Bhi, R, PR, J | < 2^157 | Holdings x T (2^60), plus rounding slack |
| sigma | <= P < 2^90 | A2 |
| rho (lapse) | <= P | No releases on a reserved quote; `pool = q`, `Bk = Bhi_k >= Blo >= q T` (A2) |
| rho, v (fill, recovery) | < 2^186 | `a x T P / Bhi_k` with `Bhi_k >= q T`; the remaining pool shrinks with released base |
| rho (recycle) | < 2^200 | A5 |
| Cohort vectors, dV entries, prefix sums, versioned values | < 2^232 | Fewer than 2^32 terms (A4) of at most 2^200 each |
| `U x dU`, `(PPM - U) x Eg` | < 2^252 | 2^20 x 2^232 |
| LP terms `b x x / P`; credits `b x num / D`; `Blo x I / P`; `R x num / D` | Results < 2^157 | Each is a token amount bounded by the pool or holdings value it shares. The products (up to about 2^408) are formed in 512 bits with `FullMath.mulDiv` |

Every product the specification divides goes through `FullMath.mulDiv` or `mulDivRoundingUp`, with exact sign
handling. Every sum is checked int256, so an overflow would revert rather than wrap.

**Tested at the limits** (not only at observed magnitudes). B1 runs at the A1 boundary in both the model and the
prototype:
- deposits of 2^96 - 1 raw of each asset;
- a quote of 2^95 raw, a fill of 2^96 - 1 and a recycle of 2^96 - 1;
- full exits.

Inputs of 2^96 are rejected.

## 4. Dormant LP withdrawal liveness

### 4.1 Mechanism (spec v2 section 6)

`realize(o, maxSteps)`: any caller, resumable, at most maxSteps active boundaries per call. Per boundary it reads:
- the epoch's next pointer;
- its list of changed cohorts and their increments, touching only positions and ranges the LP holds;
- its list of matured cohorts, whose terms move into own balances.

It then computes the base from running sums in O(1). Positions live in memory, are compacted as cohorts mature, and
are written back once per call.

**Paths for a dormant LP.**
- Realization calls, then the exit, which needs the checkpoint at the current epoch.
- A matured lock is paid without realization (`complete`).

### 4.2 Completion bound

Let:
- K0 = boundaries behind;
- S = boundaries per call;
- Delta_t = time between calls.

New boundaries arrive at most `ceil(Delta_t / E)` per interval, so the boundaries left after n calls are at most
`K0 - n x (S - ceil(Delta_t / E))`. Completion is guaranteed when `S > Delta_t / E`.

Measured: one 15M-gas call processes about 290 boundaries (section 4.3). That is 24 hours of 300-second epochs.
New epoch activity cannot prevent completion unless calls are spaced more than a day apart. It does move the
completion point forward by one boundary per epoch while realization runs; a dormant LP cannot freeze its
participation before realization reaches the present (section 4.4).

### 4.3 Measured matrix

`P3B0C_GAS_BENCHMARK.md` section 4. Every epoch active, quotes open across epochs, calls capped at 13.5M gas.

| Inactivity | E = 300 s | E = 900 s | E = 3,600 s |
| --- | --- | --- | --- |
| 1 day | 2 calls, 13.7M gas | 2 calls, 4.8M | 1 call, 1.3M |
| 7 days | 8 calls, 94M | 4 calls, 32M | 2 calls, 8.1M |
| 30 days | **31 calls**, 404M | **11 calls**, 135M | 4 calls, 34M |
| 180 days | **181 calls**, 2.42B | **61 calls**, 807M | **16 calls**, 202M |

Bold cells break the criterion: criterion 1 (64 calls) at 180 days and 300 s; criterion 2 (10 calls) in the other
bold cells. About 46,700 gas per active boundary; no exact compression is available, because each boundary's base
floors the previous one's result per LP.

**DORMANT LP WITHDRAWAL LIVENESS: FAIL.** Realization is bounded, permissionless, resumable and always completes, and
no funds are trapped. But practical recovery, as defined before measurement, is not established for short epochs or
long inactivity.

### 4.4 Why an exit cannot start before realization

An "exit intent" that stops the LP from rolling would have to remove its base from the next boundary's aggregates. The
base is unknown until realization reaches that boundary: it depends on the whole dormant history. Removing an interval
instead would widen the cohort's bounds by the LP's entire possible base, and loosen Blo for every other member.

The completion point is therefore the current epoch at the end of realization, and the bound in 4.2 is the liveness
guarantee. The capital of a dormant LP is not withdrawable until then, except matured locks.

## 5. Hot path and rollover

- Fund, fill and settle never read an LP record. Python swaps the LP table for a guard during every such call.
- The LP-count benchmark is flat from 1 to 1,000 LPs.
- Rollover reads the ending cohort, the accumulators and at most two activation buckets, and pushes one maturity entry.

## 6. Validation runs

### 6.1 Python

```
python3 -I -B simulations/p3b0c/be2_check.py 2000   # 30 scenarios + 2,000 random sequences; writes P3B0C_CHECK.json, fixtures
python3 -I -B simulations/p3b0c/be2_stress.py       # sybil and rounding stress up to 10,001 LPs; writes P3B0C_STRESS.json
python3 -I -B simulations/p3b0c/be2_dust.py         # dust counterexample; writes P3B0C_DUST_COUNTEREXAMPLE.json
```

| Run | Result |
| --- | --- |
| 30 scenarios | Every invariant after every operation. Discrete outcomes equal to the exact reference except S5 (capacity edge, finding F-3, unchanged from v1) |
| 2,000 random sequences | 248,982 operations, 10,155 refused (capacity), 37,883 rejected (invalid). No invariant failed. Fixtures identical to the 300-seed run (SHA-256 compared) |
| Bound widths | Relative width of [Blo, Bhi] at most 3.8e-8; over-contribution at most 2.2e-8 (both at 1-raw bases) |
| Stress | 10,000 one-unit sybils: honest LP's loss 8e-12 raw; quote size loss under 1 raw; no refusal |

### 6.2 Divergences from the exact reference (explained, not hidden)

12 of 2,000 sequences differ from the exact reference by more than $0.001 (P3B-0b: 15).

**One (seed 357, $0.003) is continuous.** A headroom-scaled partial exit paid a few raw units more in one book.
Unchanged from P3B-0b.

**11 start at a payout threshold.** The indexed model's floored balances are up to about 1 raw unit below the exact
ones, so a "nothing to pay" threshold can fall on different sides:
- **5 sequences** (seeds 364, 368, 1225, 1334, 1340): a full exit or lock pays 1 raw USDC in the exact reference and
  nothing in the indexed model. The paying LP detaches or leaves in the exact book only. The indexed LP has withdrawn
  nothing, so it keeps only the sub-raw capacity its own book credits it.
- **6 sequences** (seeds 829, 849, 931, 934, 965, 1358): a lock whose payout is scaled by lot-floor headroom locks some
  counter asset (190,412 to 271,365,055 wei) in one book and nothing in the other.
  - In five of them, status is unchanged: counter-asset locks no longer detach under the v2 F-2 rule. In v1, this
    class detached.
  - The large dollar differences (seed 849: $6,480) arise after the request exists in one book only. Every later
    request id then refers to a different request: the harness artifact recorded in P3B-0b. Not separately
    re-verified per seed.

None is a conservation or attribution error. Each book is internally consistent and satisfies every invariant.

### 6.3 Solidity

```
sh cache/p3b0/mt.sh --match-contract P3B0cEpochLedgerTest        # 21 passed, 0 failed
P3B0C_DORMANT_FULL=true FOUNDRY_GAS_LIMIT=9223372036854775807 sh cache/p3b0/mt.sh --match-contract P3B0cGasBench --isolate -vv   # 15 passed
```

- The differential replays all 38 fixtures (30 scenarios and 8 random sequences) and checks every
  returned value and every LP view after every operation.
- The one-unit negative control (a fixture altered by one unit) fails as expected, so the replay detects a 1-fp
  difference.

## 7. Defects found by the checks and fixed before commit

| Found by | Defect | Fix |
| --- | --- | --- |
| Seed 22, I-3 | A member that stayed after an exit and then detached in the same epoch had its exit counted twice (PR plus the aggregate adjustment) | Spec v2 amendment 1: restore the member's exit adjustments when it changes state |
| Seed 23, I-3 | After a detach, credits from earlier settlements in the new range were removed again at a later state change | Same amendment: reset the credit baseline at the detach |
| Seed 94, I-7 | Release did not realize the leaver first, so its outcome depended on whether anyone had realized the account | Release realizes first; valid only with an open filled stake |
| Arithmetic proof | A recycle against a nearly fully released quote could exceed the per-unit bound | Spec v2 amendment 2 (A5) |
| Solidity differential, seed R2 | The prototype kept a leaver's ended positions as positions, while the model converts them to ranges. A later rejoin floored credits in a different aggregate (1 fp) | The prototype converts every leaver position to a range, as specified |
| Solidity differential | Fixed-size (2^32) Fenwick trees made every update touch about 32 nodes | Growing trees: O(log index) |
| Benchmark | The realization buffer grew with boundaries processed, so memory cost grew quadratically | In-place compaction |
| 2,000-seed run (seeds 516, 1421, 1507, 1618: "other" divergences from the exact reference) | "Credit-bearing state" was tested per cohort. A leaver whose range quotes had all settled, in a cohort that still had later open quotes, was sent down the rejoin path (refused inside the 12 s window) instead of joining | Credit-bearing state is tested per range: open quotes with index < j. Model and prototype |
