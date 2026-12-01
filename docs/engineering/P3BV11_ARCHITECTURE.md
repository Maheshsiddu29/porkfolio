# P3B-V1.1: shard admission, capital router and useful-capital scalability (architecture, before measurement)

Date: 2026-11-30. Branch `impl/p3bv11-routing`, worktree `../Piggybank-p3bv11`, from P3B-V1 `b3da953`.

Scope: test-only routing and scalability study. No `src/` change, no economic evaluation, no change to the frozen
V4SIM (`../Piggybank-v4sim` at `37f8c40`).

**This document is committed before any P3B-V1.1 measurement.** It fixes:
- the parameters;
- the gas budgets and declared workloads (section 6);
- the verdict rules (section 7).

Results go into separate reports. The P3B-V1 verdicts are unchanged by anything here: P3B-V1 was accepted as PARTIAL.

## 1. Starting state (verified)

| Item | Value |
| --- | --- |
| P3B-V1 branch and tip | `impl/p3bv1-sharding` at `b3da953` (worktree `../Piggybank-p3bv1`, clean). Commits `1838aa4` to `b3da953` preserved |
| This branch | `impl/p3bv11-routing`, created at `b3da953`; no other branch or worktree modified |
| Inputs read | the six `P3BV1_*.md` reports, `data/P3BV1_BENCHMARK.json` (319 rows, capital study), the five `p3bv1_*.svg` curves, the preregistration draft, `P3BV1_ARCHITECTURE.md` (trust boundaries) |
| P3B-V1 code reused unchanged | `test/p3bv1/` (ledger, shard, factory, hook, tests). Used as the unmitigated baseline |

## 2. What P3B-V1 left open

| P3B-V1 finding | Status entering P3B-V1.1 |
| --- | --- |
| Practical shard size 16 LPs (B1); 4 legs × 64 LPs with 32 pending tranches per LP = 25.7M gas (> B2) | Fixed by parameter or admission rule, not yet measured |
| Pending-tranche griefing: +71,000 gas per attacking LP per funding (at 64 LPs) | Mitigation proposed, not implemented |
| CE-1 router chooses which identical LP earns; CE-3 curator routes to its own shard | Unaddressed: routing was caller-supplied |
| CE-2 a 1-raw account takes a slot | Unaddressed: no minimum deposit |
| ROUTING LIVENESS, PERMISSIONLESS ONBOARDING | UNPROVEN |
| 10,000 LPs: one quote reaches at most 4 shards | Measured as a fact. Not resolved |
| Capital study "97% to 102%" | Ratio to the single reserve's filled volume, not a share of demand. Section 5 of the useful-capital report re-derives it |

## 3. New test-only components (`test/p3bv11/`)

P3B-V1 files are not edited. The new ledger is a copy of `RuleXLedger` with the changes listed below, so the P3B-V1
measurements stay reproducible on this branch.

| Component | Change from P3B-V1 |
| --- | --- |
| `RuleXLedger11` | (a) Same-second deposits merge into the newest tranche and lot. Exact, because pending and lot sums depend only on the timestamp. (b) **Pending-tranche cap K**: a deposit that would create the (K+1)-th pending tranche is refused (`PendingCap`). (c) An O(1) maintained `capSum` = Σ over accounts of floor((u·un − (1−u)·E)/1e6)⁺. This equals the shard's fundable capacity 12 s later, if nothing else happens. (d) `_fundUpTo(q_max)`: one-pass exact Rule-X funding of min(q_max, A). (e) Per-shard LP cap at most **32** |
| `RuleXShard11` | (a) **Minimum deposit M** (value at the research reference price) for every deposit, top-ups included. (b) **Displacement**: when the shard is full, a new depositor may name an account to be displaced, which requires all of: value < M, E = 0, no locks, no unexpired lot. The displaced account is paid exactly what the frozen model's full `redeem` pays (the lot floor is zero by the precondition) and its slot is reassigned. (c) `reserveUpTo`. (d) `routerWeight()` = capSum if the shard accepts every registered hook and is not paused, else 0 |
| `ShardFactory11` | Clones of `RuleXShard11`; LP cap 1 to 32; K and M fixed per factory |
| `CapitalRouter` | Membership of shards in a fixed-size Fenwick (binary indexed) tree of 2^D positions, weighted by `routerWeight`. `draw()`: capacity-weighted sortition, O(D) reads, callable only by registered hooks. `sync(shard)`: permissionless; reads the weight from the shard, O(D) writes. `join` needs weight ≥ W_min; `evict` is open to anyone once weight < W_min |
| `RoutedShardHook` | `ShardHook` modes 0 to 2 unchanged (open routing, the P3B-V1 baseline), plus mode 3, the routed sell (section 5) |

Admission rules refuse a deposit or reassign an empty-of-entitlement slot. **None of them changes the outcome of an
operation the frozen model accepts.** This is checked by differential replay against `ClaimsBookModel`, the frozen
reference that P3A replayed exactly.

## 4. Parameters (provisional, fixed now)

| Symbol | Value | Basis |
| --- | --- | --- |
| P_max | 32 LP accounts per shard | Owner instruction (provisional maximum) |
| P_target | 16 | Owner instruction (initial performance target) |
| L | 4 funded legs per quote | P3B-V1 |
| K | 2 pending tranches per LP | P3B-V1 finding 1 |
| M | 1,000 USD of value (1,000 USDC = 1e9 raw) | Test default; sensitivity reported, not tuned |
| D (tree depth) | 12 (4,096 positions) by default; 10 and 16 measured | 4,096 × 16 LPs = 65,536 LPs |
| W_min (router membership) | 1,000 USDC of capacity (1e9 raw) | Same order as M |
| Draws per routed quote | R-H: 1. R-S: 4 | Section 5 |
| Shard calls per routed quote | At most 8 (draws plus candidates); funded legs at most L | Bounds the transaction |

## 5. Router designs (R-H chosen before measurement)

| Id | Selection | Role |
| --- | --- | --- |
| R-O | The caller names every leg (P3B-V1 mode 0) | Baseline; fairness not enforced |
| R-S | Up to 4 contract draws; no caller legs | Comparator: fully enforced selection |
| **R-H** | 1 contract draw first, then up to 4 caller candidates, in caller order | **Primary design** |

**Mode 3 execution of one quote of q USDC:**
1. Draws come first: shard s = `router.draw()`; it funds min(remaining, its active capacity) with `reserveUpTo`.
2. Candidates follow in the caller's order, each funding min(remaining, capacity). Duplicates are skipped.
3. A shard that reverts with `Paused` or `HookNotAccepted` is skipped. **Any other revert, including out-of-gas,
   reverts the swap.** This removes the gas-limit steering attack on try/catch.
4. If anything remains after L funded legs or after all attempts, the swap reverts `Fragmented`, and every shard is
   unchanged.
5. Otherwise the counter asset is split over the legs (largest remainder, ties to the lower address), each shard is
   filled, and every touched shard's router weight is re-synced.

**R-H liveness argument** (to be tested, not assumed). Suppose candidates C (|C| ≤ 3) have Σ capacity ≥ q at execution.
The draw d takes x = min(q, cap_d):
- If d ∈ C, the rest of C still holds at least q − x.
- If d ∉ C, C holds at least q ≥ q − x, within L legs.

So the draw can never make a quote that 3 known shards can fund infeasible.

**Fairness the contracts can enforce, and what they cannot.**
- The contracts can enforce that the drawn leg's shard is chosen by the contract, with probability ∝ eventual capacity
  in the router's last-synced weights.
- They cannot hide the draw from a submitter. Every input is on-chain state, so a submitter can simulate the draw
  and decide when to submit. Section 7 treats this as a counterexample to test for, not an assumption.

## 6. Gas budgets and declared workloads (fixed before measurement)

All gas figures are complete transactions:
- `forge --isolate`, 21,000 intrinsic gas included;
- router → `PoolManager.unlock` → hook → router and shards → ERC-20 settlement.

| Budget | Value | Use |
| --- | --- | --- |
| B1 | 1,000,000 gas | The declared single-quote workload W1 below must not exceed it |
| B2 | 15,000,000 gas | No measured cell of the declared envelope E2 may exceed it. Headroom = 15M − measured maximum, stated |
| Independence tolerance | ±max(1%, 2,000 gas) | Unrelated LPs, shards, hooks |

**W1, the B1 workload.**
- An R-H routed sell, one funded leg.
- The shard has P_target = 16 LPs, every LP funding.
- Every LP is at the pending cap K = 2, one tranche still pending.
- Every LP holds 31 live lots.
- First quote on the shard (cold).
- Router depth 12, with the draw and the post-funding weight sync.

The same cell at P = 32 is reported; it is not required to meet B1.

**E2, the B2 envelope.**
- P ∈ {16, 32}; funded legs ∈ {1, 2, 4}; R-O and R-H.
- Pending tranches per LP: 1, 2, 4, 8, 16 and 32 attempted.
  - The P3B-V1 shard has no mitigation.
  - The P3B-V1.1 shard runs the same deposit sequence, same-second and distinct-second, and refuses beyond K.
- Sybil accounts: unmitigated 1-raw sybils, and sybils at M.
- Concurrent activity in the same block: open quotes from another hook, queued exits, instant exits.
- Router depth 10, 12 and 16.
- The worst R-H case: 8 shard calls, 4 funded.
- Recycle of a 4-leg quote; recovery and lapse of a 32-LP leg.

## 7. Verdict rules (fixed before measurement)

| Verdict | PASS requires | FAIL if |
| --- | --- | --- |
| EXACT FUNDER OWNERSHIP | `RuleXLedger11` equals `ClaimsBookModel` on every output and state after every operation of the randomized differential (merges, K refusals, `fundUpTo` emulated as fund(min(q, fundable))), and on the research fixture replay. Settlement pays only recorded funders, per leg, in routed quotes. A displaced account receives exactly the model's full redeem | Any mismatch |
| MULTI-VAULT BACKING | Physical claims ≥ accounted backing + owed in every shard after every operation, including routed quotes with skipped, paused, stale and failing shards. A `Fragmented` or failing quote leaves every shard unchanged | Any counterexample |
| SHARD ADMISSION SAFETY | All of these hold, with no outcome change for accepted operations (differential): the cap ≤ 32 is enforced; K bounds the tranche entries read per LP in funding; displacement is possible only under its precondition; and holding a slot below M while blocking displacement needs a commitment, a lock or an unexpired lot (the cost of each route measured) | A slot, entitlement or exit right is lost by an LP that met the preconditions, or an admission rule changes an accepted outcome |
| FULL TRANSACTION GAS | W1 ≤ B1 measured; every E2 cell ≤ B2, with the maximum and headroom stated | W1 > B1 or any E2 cell > B2 |
| ROUTER SAFETY | No caller input can cause loss, double funding, an unbacked shard or partial state. Inputs tested: candidates, order, duplicates, fake shards, gas limit, stale weights, paused and non-accepting shards. Draw only by registered hooks; weights only from the shard | Any counterexample |
| ROUTER FAIRNESS | (a) Enforceable: no caller-controlled input (hookData, candidate order, gas limit, timing, nonce burning) lets a caller raise the selection frequency of a chosen shard above its weight share for the drawn leg; **and** (b) observed: in the synthetic fairness simulation, R-H's identical probe LPs' capital-time per unit capacity has a coefficient of variation ≤ 0.25 | A counterexample to (a): FAIL. (a) holds but (b) not met or not measured: UNPROVEN |
| ROUTING LIVENESS | R-H executes every quote that ≤ 3 shards known to the caller can fund at execution, whatever the draw and the stale weights (randomized test). No refusal of such a quote in any experiment | A counterexample: FAIL. Only statistical evidence: UNPROVEN |
| PERMISSIONLESS ONBOARDING | An LP with ≥ M can always enter by (1) a free slot, (2) displacing a sub-M account under the precondition, or (3) creating a shard and joining the router (measured cost). A new shard receives drawn flow without any discretionary party; in simulation its share of drawn volume matches its weight share within ±25% relative. Router positions cannot be held below W_min | Any route depends on a discretionary party, or a new eligible shard can be excluded without cost: FAIL. Only partially measured: UNPROVEN |
| USEFUL CAPITAL SCALABILITY | At 10,000 LPs under R-H, for workload Q-small (quotes ≤ one median shard's capacity) **and** Q-mixed (log-uniform from 0.01× to 4× one full shard's capacity): volume refused while total idle capacity ≥ q is ≤ 1% of demand | Above 1% in either workload. The per-quote reach (the sum of the largest 4 shards' capacity) is reported in both cases |
| READY FOR ECONOMIC EVALUATION | YES only if exact ownership, backing, admission safety, full gas and router safety PASS, routing liveness is not FAIL, and the preregistration is revised. Owner approval is still required | Otherwise NO |
| READY FOR PRODUCTION | NO (out of scope) | — |

## 8. Experiments

| # | Experiment | Data |
| --- | --- | --- |
| 1 | Differential, admission and displacement tests | Synthetic randomized; research fixture (P3A, inspected) |
| 2 | Router safety, liveness and grinding tests | Synthetic |
| 3 | Fairness simulation | Shards of 2 to 16 LPs, one identical probe LP in each. Seeded synthetic quotes on a real PoolManager; R-O (greedy max-fundable), R-S, R-H |
| 4 | Gas matrix W1 and E2 | Section 6 |
| 5 | Useful capital at 100, 1,000 and 10,000 LPs | Distributions: uniform; skewed (deterministic Pareto-like deposits); imbalanced shard fill. Workloads Q-small and Q-mixed. All three routers |
| 6 | Judge demonstration | Small Foundry scenario, recorded outputs |

No research evaluation, adversarial or holdout world is opened. No economic quantity (income, P&L) is computed;
capital-time and volume are mechanical quantities.

## 9. Out of scope

- Production engineering;
- the economic evaluation;
- a price source;
- hook-registry governance;
- fees;
- the frozen V4SIM.
