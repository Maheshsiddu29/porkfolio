# P3B-V1: architecture of bounded exact Rule-X vault shards

Date: 2026-11-30. Branch `impl/p3bv1-sharding`, worktree `../Piggybank-p3bv1`, from P3B-0c `d5719be`.

Scope: architecture feasibility, test-only prototypes, gas measurement and adversarial tests. No `src/` change. No
economic evaluation.

**This document is written before any P3B-V1 measurement.** Sections 6 and 7 fix the budgets and acceptance
criteria. Results are in:
- `P3BV1_GAS_FEASIBILITY.md`;
- `P3BV1_ADVERSARIAL_TESTS.md`;
- `P3BV1_DECISION.md`.

## 1. Starting state (verified)

| Item | Value |
| --- | --- |
| P3B-0c branch and tip | `impl/p3b0c-liveness`, `d5719be` (worktree `../Piggybank-p3a`, clean) |
| Ancestry | P3A `fd7bd39` < P3B-0b `900eef9` < `d5719be` (`git merge-base --is-ancestor`) |
| P3B-V1 | New worktree `../Piggybank-p3bv1`, branch `impl/p3bv1-sharding` at `d5719be`. No other worktree modified |
| Frozen V4SIM | `../Piggybank-v4sim` at `37f8c40`, clean. Read only |
| Exact Rule-X reference | `test/model/ClaimsBookModel.sol`: a line-by-line port of `simulations/v4sim/p2/claims.py` at the P2-5B freeze `2778d87`, replayed exactly against 60,148 research book records (P3A) |
| P2-6 | `docs/research/v4sim/phase2/p2-6/INDEPENDENT_EVALUATION_REPORT.md` |

**What P2-6 supports.** P2-6 evaluates **one** shared reserve (D3) against isolated vaults (D1\*). It is evidence for
that single-vault candidate only. Nothing in P2-6 measures a sharded network. Economic equivalence of shards to D3 is
not assumed (section 8).

## 2. What is built (test-only, `test/p3bv1/`)

| Component | Role |
| --- | --- |
| `RuleXLedger` | Exact Rule X for one shard: the frozen model's arithmetic, with packed storage, a pruned lot and tranche queue per LP, and an LP cap. Proven equal to `ClaimsBookModel` by differential replay |
| `RuleXShard` | One independently backed vault (an EIP-1167 clone). Holds its own PoolManager ERC-6909 claims. Reconciles accounted backing against physical claims on every inflow. Has a curator, a pause switch and a hook-acceptance mask |
| `ShardFactory` | Permissionless shard creation (clones), an O(1) `isShard` registry, and a hook registry (ids 0 to 255) |
| `ShardHook` | A Uniswap v4 hook (custom curve) on a real `PoolManager`. A swap sells the funded asset from caller-selected shards (one, or up to four legs) at a test price. A reverse swap recycles an open quote. Recovery and lapse are permissionless after the deadline |

**Assets.** Two test ERC-20 tokens:
- U ("USDC", 6 decimals): the funded asset;
- W ("WETH", 18 decimals): the counter asset.

The reference price for the lot floor is the research's constant (PX0 = 1e18, PX1 = 3e9: $1 and $3,000). The hook's
execution price is an admin-set test value. No oracle is part of this study.

## 3. Rule X inside a shard (unchanged semantics)

| Element | Rule (as in the frozen reference) |
| --- | --- |
| Capacity | a_o = floor((u·un − (1 − u)·E) / 1e6), u = 900,000 ppm, less pending (12 s activation) |
| Funding | q split over every LP's active capacity, floor plus largest remainder (ties to the earlier-admitted LP). Rejected (`Infeasible`) unless each part fits the LP's unlocked USDC and E + f ≤ u·(un + E) |
| Ownership | Per-quote funder parts, fixed at funding. Settlement splits the pool by those parts (largest remainder) |
| Lots | Every deposit is a lot for exactly 86,400 s. Exits, locks and transfers out are limited to headroom = V(unlocked) + E − unexpired lot value |
| Exits | Instant (`redeem`), or queued (`request` / `complete` after 3,600 s) |
| Settlement | `fill`; `recycle` (sell back); `lapse` (unfilled reservation); `recover` (in kind); leaver `release` |

**Admission rules that are new** (they refuse a deposit; they never change an accepted operation's outcome):

| Rule | Purpose |
| --- | --- |
| LP cap per shard (chosen at creation, at most 128) | Bounds the per-quote O(LPs) Rule-X loop |
| At most 32 unexpired lots per LP; further deposits refused | Bounds the lot loop |
| Raw amounts < 2^96 | Packed storage; the P3B-0c A1 bound |

Expired lots are pruned from a head pointer. Lots are pushed in expiry order (`t + 86,400`), so an expired lot never
counts again, and pruning is exact. The frozen model keeps them. The differential proves equality.

The research harness's "matched-control" lots with an explicit expiry are not supported: they are a research device,
not a protocol operation.

## 4. Custody and the six accounting layers (per shard)

| Layer | Where | Invariant enforced on-chain |
| --- | --- | --- |
| Physical claims | `PoolManager.balanceOf(shard, id)` | ≥ accounted backing, checked after every inflow (`Unbacked`) |
| Accounted backing | `backing[2]` | = Σ free + Σ open pools (the ledger's conservation) |
| Committed capital | Σ E (USDC at cost); open pools | Pools are owned only by their recorded funders |
| Pending withdrawal obligations | lockOf (locked inside free) | Paid exactly at `complete` |
| Available execution capacity | Σ active caps (view; O(LPs)) | Recomputed on-chain at every funding; never taken from the caller |
| Per-quote funder entitlements | Per-commitment packed (LP index, part) list | Set once at funding; settled once |

**No cross-shard state.** A shard never reads or writes another shard's state. An LP's tokens move between shards
only by an exit (limited by its own lots) followed by a deposit (a new 86,400 s lot). There is no automatic migration.

## 5. Routing

**Design A (single shard per quote) comes first.** The swapper or router supplies the shard in `hookData`. The hook
validates on-chain:
1. `factory.isShard(shard)` (O(1));
2. the shard accepts the hook's registry id (O(1) mask), and is not paused;
3. the shard's own Rule-X funding succeeds; any failure reverts the whole swap.

An off-chain router may discover candidates (view `fundable`, O(LPs in shard)). It is trusted for nothing:
- backing is reconciled by the shard;
- ownership is fixed by the shard's Rule X;
- the price is the hook's;
- eligibility is checked on-chain.

**Design B (atomic multi-shard funding)** is implemented only if A works and B's assumptions resolve:
- at most 4 legs;
- leg amounts are caller-supplied and must sum exactly to q;
- the counter asset a is split floor(a·q_i/q) plus largest remainder, ties to the lower shard address (not caller
  order);
- each leg is an ordinary Rule-X funding in its own shard;
- atomicity is the EVM's: any failing leg reverts the swap.

**Shard states and the defined outcome**

| Shard state | Outcome |
| --- | --- |
| Full (no capacity) | That leg is refused, so the swap reverts |
| Empty, paused, missing an asset, or hook not accepted | Same |
| Under withdrawal | Same |
| Stale preview | The on-chain recomputation decides |

There is no silent partial fill and no fallback to another shard on-chain: that would need a scan.

## 6. Gas budgets, fixed before measurement

| Name | Budget | Use |
| --- | --- | --- |
| B1, practical swap | 1,000,000 gas for a complete swap transaction (router → PoolManager → hook → shard; 21,000 intrinsic included; `--isolate`, cold) | "Maximum LPs per shard" is the largest measured N (from 1, 8, 16, 32, 48, 64, 96, 128) whose worst case stays within B1 |
| B2, hard execution | 15,000,000 gas per transaction | Any operation that can exceed B2 at the shard's LP cap is a FAIL for that cap |
| Independence tolerance | ±max(1%, 2,000 gas) | Allowed variation in a fixed operation's complete-transaction gas when only unrelated LPs, shards or hooks change |

**Worst case for a single-shard swap:**
- every LP of the shard has positive capacity, a pending tranche and 32 live lots;
- the first quote on a cold shard;
- a filled quote with all N funders.

The warmed steady state is measured separately.

## 7. Acceptance criteria, fixed before measurement

| Verdict | PASS requires |
| --- | --- |
| EXACT RULE-X WITHIN EACH VAULT | The shard ledger equals `ClaimsBookModel` on every output and LP state after every operation of the differential suites (P3A research fixture prefix and randomized sequences) |
| ORIGINAL FUNDER OWNERSHIP | Settlement, release and recovery pay only recorded funders, by their parts. A joiner after funding gets nothing of that quote. Holds within each leg of a multi-shard quote |
| MULTI-VAULT BACKING SAFETY | Physical claims ≥ accounted backing in every shard after every operation (including failing and adversarial cases). No unit is booked twice. A failed leg leaves every shard unchanged |
| BOUNDED TRANSACTION GAS | Each operation's gas is bounded by its touched shards' LP caps, legs ≤ 4 and lots ≤ 32. Within the independence tolerance when total LPs (100, 1,000, 10,000), shards, or registered hooks (2, 8, 32) change. No operation exceeds B2 at the shard cap |
| PERMISSIONLESS GLOBAL LP ONBOARDING | Anyone can create a shard. A new shard serves existing registered hooks without per-hook action by governance. An LP refused by a full shard can participate through a new one. Practical barriers are measured; UNPROVEN where they depend on router behavior |
| ROUTING LIVENESS | Every quote that some single accepted shard (A) or some ≤4-leg combination (B) can fund is executable with caller-supplied selection and no on-chain scan. Stale or dishonest previews cannot cause loss, only reverts. Contract-enforced properties are separated from router assumptions |
| LP POPULATION SCALABILITY | 10,000 LP accounts exist across shards, with every operation of a shard within B1/B2 independent of the total |
| HOOK-COUNT SCALABILITY | An existing hook's complete swap gas is within tolerance at 2, 8 and 32 registered hooks |
| MULTI-SHARD EXECUTION SCALABILITY | 1-, 2- and 4-leg quotes are measured as complete transactions, within B2, with cost additive in legs |
| CAPITAL-EFFICIENCY RETENTION | MEASURED only with matched capital, order flow and gas against one reserve and isolated vaults on synthetic traces. No evaluation or holdout world is used |

## 8. Out of scope here (and stated so)

- Economic equivalence to D3: **not claimed**.
- Production design:
  - size limits;
  - governance of the hook registry;
  - price source;
  - fees;
  - ERC-4626 yield;
  - guarantee fees.
- Transfers of LP balances between LPs: the frozen model's `transfer` is not ported. A move between shards is an
  exit plus a deposit.
