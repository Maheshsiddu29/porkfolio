# P3B-V1.1: a trust-minimised capital router (test-only prototype)

Date: 2026-12-01. Branch `impl/p3bv11-routing`; measured code at `9b14c06`. Code:
- `test/p3bv11/CapitalRouter.sol`;
- `test/p3bv11/RoutedShardHook.sol` (mode 3);
- `test/p3bv11/RuleXShard11.sol` (`reserveUpTo`, `routerWeight`).

Tests:
- `Router11.t.sol` (17 tests, default suite);
- `P3BV11Fairness.t.sol` and `P3BV11Scalability.t.sol` (bench-only).

Design fixed before measurement in `P3BV11_ARCHITECTURE.md` section 5.

## 1. Design

**Router state.**
- Member shards sit in a Fenwick tree of 2^D positions (D = 12 by default), weighted by `routerWeight()`. That is the
  shard's O(1) exact capacity sum (eventual capacity), or 0 if it is paused or does not accept every hook.
- `join` (weight ≥ W_min = 1,000 USDC), `sync` and `evict` (weight < W_min) are open to anyone.
- `draw()` is open only to registered hooks: r = keccak(prevrandao, nonce) mod total, then a binary descent.

**Nothing on-chain iterates LPs, shards or hooks.**
- A draw reads at most D tree nodes.
- A weight change writes at most D + 1 nodes.
- Each funded leg runs the shard's O(P) Rule-X loop, P ≤ 32.

**Routed sell (mode 3, R-H = 1 draw):**
1. Draws come first. Each drawn shard funds min(remaining, its active capacity) by exact Rule X (`reserveUpTo`, one
   pass).
2. Caller candidates follow, in caller order, the same way. Duplicates are skipped.
3. At most 4 funded legs and at most draws + candidates ≤ 8 shard calls.
4. A shard reverting `Paused` or `HookNotAccepted` is skipped. Any other revert, including out-of-gas, reverts the
   swap.
5. Not fully funded: revert `Fragmented(funded, q)`.
6. Otherwise: split the counter asset (largest remainder, ties to the lower address), fill every leg, burn, and
   re-sync every touched shard's weight. Recycles re-sync too.

## 2. What the contracts enforce, and what they do not

| Property | Enforced? | How / evidence |
| --- | --- | --- |
| Only genuine shards | Yes | `isShard` for candidates; only clones can join (`test_joinRules`, `test_fakeAndDuplicateCandidates`) |
| Weights are truthful at sync time | Yes | Read from the shard; no other input (`test_syncIsTruthfulAndPermissionless`) |
| Weights are current | **No** | Stale between syncs. Corrected when the shard is drawn or used (`test_staleWeightCorrectsWhenDrawn`). Caller-named sells (mode 0) do not re-sync: demo step 7 shows a 60,000 weight on a shard with 0 capacity until anyone syncs |
| Backing, exact Rule X, ownership per leg | Yes | Shard-side, unchanged from P3B-V1 (`test_routedLegsSettleToOriginalFunders`, `test_randomizedRoutedBacking`: 10 × 100 operations, 231 routed sells served, 146 refused, every shard backed after each operation, every failed swap left every shard unchanged, router total = sum of member weights) |
| Atomic multi-shard failure | Yes | `test_fragmentedQuoteRevertsAtomically`: shards, router total and draw nonce unchanged |
| No double funding by one shard | Yes | Duplicate candidates and drawn-shard repeats are skipped |
| Gas-limit steering of the drawn leg | Yes | `test_outOfGasCannotSkipTheDrawnShard`: 291 gas limits from 150k to 1.6M; 217 served by the drawn shard, 74 reverted, **0 served by the candidate** |
| The drawn leg's shard is contract-chosen, ∝ weight | Yes, for a given state | `test_drawFrequencies`: weights 9 : 27 : 18 give 531 / 1,481 / 988 of 3,000 (expected 500 / 1,500 / 1,000) |
| The submitter cannot choose the state it is drawn in | **No: CE-5** | `test_CE_grindingSteersTheDrawnLeg` |
| The remainder after the draw is fairly placed | **No: CE-6** | `test_CE_callerChoosesTheRemainder`: 64% of a 24,999 USDC quote went to the caller's chosen shard |

## 3. Liveness

**Claim (R-H).** Any quote that ≤ 3 shards the caller names can fund at execution is executed, whatever the draw and
whatever the stale weights.
- **Argument:**
  - The draw takes x = min(q, cap_d), and the candidates are tried after it.
  - If d is one of them, the rest still hold at least q − x.
  - Otherwise the 3 hold q in the 3 legs left.
- **Randomized test** (`test_livenessHybridRandomized`), 120 states with:
  - unsynced deposits and exits;
  - a random shard paused;
  - random draws.

  R-H served 120 of 120 quotes sized up to the 3 largest fundable shards' total. R-S, on the same states, served 93 and
  refused 27 while total idle capacity covered the quote.
- **Useful-capital experiments** (`refusedWithinTop3N`, `P3BV11_USEFUL_CAPITAL.md`): all 19 R-H runs (of 57 runs) recorded
  0 refusals of a quote that the 3 largest fundable shards could fund.

**What liveness does not cover.**
- **Quotes that need 4 shards.** The drawn leg uses one of the 4 leg slots. If the drawn shard is small, a quote the 4
  largest shards could fund is refused. Observed: 10,000 imbalanced, Q-mixed, 3 refusals while within the 4-shard
  reach.
- **Quotes beyond the 4 largest shards** (fragmentation): always refused, `Fragmented`. Demo step 6: 120,000 USDC idle,
  39,000 reachable, a 79,500 quote refused.
- **Discovery.** Candidates come from an off-chain view, O(shards). Liveness assumes at least one honest discovery
  source, or the submitter's own.
- **Contention.** Another quote may take the capacity first. That is competition, not a failure; nothing bounds
  retries.

## 4. Fairness: enforceable against observed

**Enforceable.**
- For a given chain state, the drawn leg's shard is fixed by the contract with probability ∝ eventual capacity.
- No caller input changes it: not hookData, not candidate order, not the gas limit.

**Not enforceable (CE-5).**
- The draw is a function of public state (prevrandao and nonce). `router.peek()` returns it before submission.
- A submitter that controls order flow submits when the next draw is its own shard. Otherwise it waits for another
  block, or burns the draw with a minimal quote, which is a real swap served by the drawn shard.
- Result: 20 of 20 of the curator's quotes landed in its shard, which holds 18,000 / 54,000 of the weight. It took 23
  burn quotes (6.0M gas, not isolated).
- The demo shows the waiting form: 10 of 10, 89 skipped prevrandao values.
- **No atomic in-swap selection can prevent this.** Whatever the swap can read, the submitter can simulate. Prevention
  needs randomness unknown at submission (commit-reveal across blocks, or a VRF), which adds latency or a trusted
  party. Not implemented.

**Observed** (`P3BV11Fairness.t.sol`):
- 8 shards of 2, 4, 8 and 16 LPs; one identical probe LP (10,000 USDC) in each.
- 300 quotes, single seed; capital-time per probe.

| Router | Workload | Probe capital-time CV | max/min | Probes by shard size (2 / 4 / 8 / 16 LPs) |
| --- | --- | ---: | ---: | --- |
| R-O (greedy max-fundable) | small (≤ 9,000 USDC) | **1.73** | ∞ | 0 / 0 / 0 / all: only the two 16-LP shards' probes ever fund |
| R-S | small | 0.145 | 1.64 | no size pattern |
| **R-H** | small | **0.145** | 1.64 | identical to R-S: one draw suffices for small quotes |
| R-O | large (3,000 to 60,000 USDC) | 0.089 | 1.27 | rises with shard size: 2 LPs 1.98M; 16 LPs 2.50M |
| R-S | large | 0.046 | 1.13 | — |
| **R-H** | large | **0.049** | 1.16 | — |

R-H meets the observed criterion (CV ≤ 0.25) in both workloads; R-O does not on small quotes (CE-1 at scale).

**Newcomer** (a 4-LP shard joining at step 150), volume share after joining against its mean weight share:

| Router | Small | Large |
| --- | --- | --- |
| R-H | 7.92% vs 6.06% (×1.31) | 6.29% vs 10.51% (×0.60) |
| R-S | 7.92% vs 6.06% (×1.31) | 6.35% vs 7.94% (×0.80) |
| R-O | 0 | 7.30% vs 6.25% (×1.17) |

- **Small quotes:** about 9 draws after joining, so the ratio is mostly sampling noise.
- **Large quotes:** structural. A 36,000-capacity shard can take at most 36,000 of a quote it is drawn for, and the
  caller-chosen remainder goes to large shards.

## 5. Economic advantage the router leaves, and who gets it

| Advantage | Who benefits | Bound |
| --- | --- | --- |
| Timing / burn steering of the drawn leg (CE-5) | Anyone who controls order flow (an aggregator, solver, builder or large trader) and owns or is paid by a shard | The cost of waiting, or about one minimal routed swap per burn: expected 1/s − 1 burns for weight share s. On fast chains waiting is cheap |
| Remainder placement (CE-6) | Same parties, and shards the discovery service favours | Up to (q − drawn part) per quote; 0 for quotes that fit the drawn shard |
| Large-shard bias on large quotes | LPs in large shards | Measured: newcomer ×0.60 on large quotes |
| Stale-weight over-selection | LPs of shards whose weight was not reduced | One wasted draw (re-synced on use). The 0-capacity draw costs gas (worst shape: 5 calls, 5.03M) |
| Under-selection until sync | The shard's own LPs, who are harmed | Ends when anyone pays about 86k gas for `sync` |

**Detection.** Every draw emits `Drawn(hook, nonce, r, shard)` and every routed quote emits
`Routed(k, q, legs, drawnQ)`. The share of volume that was contract-selected (`drawnQ / q`) and each submitter's hit
rate on affiliated shards are observable on-chain. This is detection by statistics, not prevention.

## 6. Gas (deployable build, `P3BV11_GAS_AND_ADMISSION.md`)

| Shape | 1 leg | 2 legs | 4 legs |
| --- | ---: | ---: | ---: |
| R-H, 16 LPs per shard, 2 pending per LP | 983,636 | 1,665,984 | 3,037,545 |
| R-H, 32 LPs per shard | 1,528,809 | 2,687,343 | 5,005,730 |
| Router overhead per funded leg (W1 against caller-named) | +111,792 | — | — |

## 7. Verdicts (rules from the architecture, section 7)

| Verdict | Result | Reason |
| --- | --- | --- |
| ROUTER SAFETY | **PASS** | No counterexample. Candidates, order, duplicates, fake shards, gas limit, stale weights, and paused or non-accepting shards were tested; backing held after 1,000 randomized operations; draws by registered hooks only; weights only from shards |
| ROUTER FAIRNESS | **FAIL** | Rule (a) has a counterexample: CE-5 raises a chosen shard's drawn frequency from 1/3 to 20/20. The observed criterion (b) holds (CV 0.145 and 0.049), but it does not override (a) |
| ROUTING LIVENESS | **PASS** (for the predeclared scope: quotes ≤ 3 known shards can fund) | Argument, a 120/120 randomized test, and 0 such refusals in every experiment. Not covered: quotes needing 4 shards, fragmentation beyond 4 shards, discovery honesty |
