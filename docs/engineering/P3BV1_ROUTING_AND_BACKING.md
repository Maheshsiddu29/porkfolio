# P3B-V1: routing, backing and ownership across shards

Date: 2026-11-30. Code: `test/p3bv1/` (test-only). Tests named here are in:
- `RuleXLedger.t.sol`;
- `ShardFlow.t.sol`;
- `ShardAdversarial.t.sol`.

Design and budgets: `P3BV1_ARCHITECTURE.md` (committed before measurement).

## 1. Exact Rule X inside each shard

| Evidence | Result |
| --- | --- |
| `test_replayResearchFixture` | The shard ledger replays all 17,635 records of the P3A research fixture (P2-5B val3 CORR ρ 0.5 TTL 12 s0; inspected, not evaluation data). Every recorded output equals the frozen book: 5,401 funding splits, 5,396 settlement splits, every exit, lock and completion. The full state equals `ClaimsBookModel` at 53 checkpoints |
| `test_randomizedDifferential` | 60 sequences, 15,000 operations, 2 to 10 LPs. Equal outputs and equal state (every LP's free, locked, committed, leaver flag, lot floor, active and pending capacity; backing, pool sums, open count) after every operation. 4,607 deposits refused by the 32-lot cap; the model's deposit is then not applied (admission rule) |
| `test_replayDetectsOneUnitChange` | A one-raw-unit change in a recorded exit is caught |

**What differs from the frozen model** (none changes an accepted operation's outcome; all are admission rules or
storage):
- **Slots:** accounts live in 1..cap slots. Empty accounts (no tokens, commitments, locks or unexpired lots) can be
  vacated and the slot reused. A returning LP ranks as a new owner, as in the research, where a new owner gets a new
  id.
- **Ties:** the largest-remainder split breaks ties by admission sequence (the research: owner id). It is selected
  with a heap: O(n + short log n) instead of O(n·short).
- **Lots and tranches:** stored in 32-entry rings. Expired lots are dropped from the head, which is exact because
  expiries are pushed in order. A 33rd unexpired lot is refused.
- **Bounds:** raw amounts below 2^96.
- **Not ported:** the research's transfers between LPs and its explicit-expiry "matched-control" lots.

## 2. Backing: six layers, reconciled on-chain

Each shard enforces, after every inflow, **physical ERC-6909 claims ≥ accounted backing + unclaimed leaver payments**
(`_reconcile`, error `Unbacked`).

| Layer | Representation | Enforced by |
| --- | --- | --- |
| Physical claims | `PoolManager.balanceOf(shard, id)` | ERC-6909: only the shard can move them (no operator, no allowance granted) |
| Accounted backing | `backing[2]` | Ledger conservation: Σ LP free + Σ open pools = backing (checked after each of 2,400 randomized multi-shard operations) |
| Committed capital | `E` per LP; pools per commitment | Moved free → committed at funding; back at settlement |
| Pending withdrawal obligations | `lock0` / `lock1` inside free | Paid exactly at `complete` |
| Available execution capacity | Recomputed on-chain at every funding | Router previews are never trusted |
| Per-quote funder entitlements | Packed (slot, part) list per commitment key keccak(hook, k) | Written once at funding; only `_settle` and `_release` consume it |

**The hook cannot take USDC without paying in first.** A registered hook that calls `fundFill` without having minted
the counter asset to the shard reverts `Unbacked` (`test_duplicateAndUnpaidFundingRejected`, with an EOA registered as
a hook). In a swap, the hook mints the counter asset to each shard **before** the shard releases USDC, and the
PoolManager's delta accounting must net to zero at `unlock` end. A swap can therefore not leave any shard short.

## 3. Multi-vault backing safety

| Property | Contract-enforced? | Evidence |
| --- | --- | --- |
| A unit cannot fund two commitments | Yes. Funding moves free → committed in the same shard; capacity is recomputed from the moved balances | `test_twoHooksCompeteForTheLastUnits`: hook A takes all but 3 units, hook B cannot take 6, takes the last 3; afterwards `fundable` = 0 |
| A shard's capacity is never summed with another's | Yes. No shard reads another shard; each leg is funded by its own shard | Overlapping selections (A on s2+s3, then B on s3+s2): B's leg beyond s3's exact remainder (9,000e6) reverts; the exact remainder succeeds |
| A failed leg leaves every shard unchanged | Yes (EVM atomicity: the leg's revert unwinds the whole `unlock`) | `test_failedLegRevertsEveryShard`: the hash of totals and physical balances of both shards is unchanged |
| A failing leg in a multi-shard recycle cannot settle the other leg alone | Yes | `test_multiShardSettlementFailureAndRecovery`: shard 2 revokes the hook; the recycle reverts; shard 1 is unchanged; both legs are recovered in kind after the deadline |
| Physical ≥ accounted in every shard, every step | Yes (checked at every inflow by the shard; checked externally after every step in tests) | `test_randomizedMultiShardBacking`: 20 × 120 operations over 2 hooks and 4 shards (297 sells succeed, 674 refused; recycles at moving prices, recoveries, exits, locks, completions, deposits, time jumps) |
| Duplicate legs, duplicate keys | Yes | Same shard twice → `BadLegs`; the same (hook, k) twice → `BadState` |
| Fake shards | Yes (`factory.isShard`, O(1)) | `test_emptyPausedNonAcceptingAndFakeShards`: a look-alike contract is refused and never called |

**MULTI-VAULT BACKING SAFETY: PASS** against the criterion in the architecture (section 7). No counterexample was found.

## 4. Original-funder ownership

| Property | Evidence |
| --- | --- |
| Parts fixed at funding, by exact Rule X | `test_sellRecycleSettlesToFunders`: 1:3 capacity → parts 750e6 : 2,250e6 |
| A joiner after funding owns nothing of the quote | The same test: an LP that joins after funding gains 0 from a 10% gain; the funders gain exactly 10% of their parts |
| A new shard cannot touch an existing quote | `test_newShardServesExistingHooks` |
| Settlement only to funders; leaver release once; recovery once | `test_releaseAndRecoveryOnce`, `test_recoverAfterDeadlineInKind` |
| Per-leg ownership in multi-shard quotes | Each leg is an ordinary commitment in its own shard under the same quote identity (hook, k). The counter asset is split across legs by funded USDC (largest remainder, ties to the lower shard address: not caller-controlled) |
| Tenure cannot be bypassed by migrating | `test_migrationCannotBypassTenure`: a 1-hour-old lot pays 0; after maturity, the new shard's deposit starts a fresh 86,400 s lot |

**ORIGINAL FUNDER OWNERSHIP: PASS.** **EXACT RULE-X WITHIN EACH VAULT: PASS.**

## 5. Routing

### 5.1 What the contracts enforce, and what they leave to routers

| Concern | Contract-enforced | Router assumption |
| --- | --- | --- |
| Shard is genuine | `isShard` (O(1)) | — |
| Shard accepts the hook; not paused | Shard checks, O(1) mask | — |
| Capacity, backing, ownership, price | Shard (Rule X) and hook (price) | None trusted from hookData |
| Leg amounts sum to the quote | Hook | — |
| Which shard funds a quote | **Not enforced** | The router or swapper chooses |
| Fair spread of profitable quotes across shards | **Not enforced** | Counterexamples CE-1 and CE-3 |
| Discovering a feasible shard | **Not enforced** | Off-chain previews (`fundable`, O(LPs in shard) view) |

### 5.2 Shard states and outcomes (all tested)

| State | Outcome | Test |
| --- | --- | --- |
| Full (capacity < leg) | Leg reverts; the whole swap reverts | `test_twoHooksCompeteForTheLastUnits` |
| Empty | Same | `test_emptyPausedNonAcceptingAndFakeShards` |
| Paused | `Paused`; exits, settlement and recovery stay open | Same |
| Hook not accepted | `HookNotAccepted` | Same |
| Under withdrawal (preview stale) | The stale size reverts; the re-previewed size succeeds, and only remaining LPs fund | `test_withdrawalBetweenPreviewAndSwap` |
| Missing the counter asset at recycle | Not possible: the pool holds exactly the counter asset bought; a release reduces it before the recycle reads it | — |
| Competing request (another hook) | First executed wins; the second reverts or is re-sized | `test_twoHooksCompeteForTheLastUnits` |

There is **no on-chain fallback** to another shard: it would need a scan. A refused quote is a reverted swap. The
router must retry with a new selection.

### 5.3 Liveness

- **Contract-enforced:** any quote that some accepted shard (A), or some ≤4-shard combination (B), can fund at
  execution time is executable with that selection. No other shard, hook or LP can block it. Stale or dishonest
  previews cause reverts only, never loss.
- **Not established:**
  - that a router finds such a selection: discovery is off-chain and O(shards);
  - that a router is not adversarial: CE-1, CE-3;
  - that quotes larger than any 4 shards' combined capacity can be served at all.

  Under contention, a selection can be invalidated between preview and inclusion, and nothing bounds the number of
  retries.
- **ROUTING LIVENESS: UNPROVEN.** Safety holds without router trust; liveness depends on router behaviour the
  contracts cannot enforce.

### 5.4 Counterexamples recorded (smallest instances)

| Id | Claim that fails | Smallest instance | Test |
| --- | --- | --- | --- |
| CE-1 | "Identical LPs earn alike regardless of shard" | 2 shards, 1 LP each (10,000 USDC), 1 quote routed to one shard, +10%: one LP +300 USDC, the other 0 | `test_CE_routerChoosesWhichIdenticalLpEarns` |
| CE-2 | "A shard's LP cap cannot be exhausted cheaply" | A cap-1 shard and one 1-raw deposit: an honest 10,000 USDC LP is refused (`ShardFull`). It creates its own shard at once (onboarding not blocked protocol-wide) | `test_CE_dustAccountsFillAShard` |
| CE-3 | "A curator cannot steer flow to its own shard" | The curator is also the swapper and names its shard, although another shard has more capacity. Indistinguishable on-chain | `test_CE_curatorRoutesToOwnShard` |

CE-1 and CE-3 follow from caller-supplied routing. Rule X is exact inside each shard; nothing equalises across
shards. CE-2 follows from counting accounts rather than capital: there is no minimum deposit.

## 6. Onboarding

| Question | Finding |
| --- | --- |
| Can anyone create a shard? | Yes: `createShard` is permissionless (measured gas in `P3BV1_GAS_FEASIBILITY.md`) |
| Can a new shard serve existing hooks? | Yes, with no governance step if created with `acceptAll`. With a mask, its own curator sets it (`test_newShardServesExistingHooks`) |
| Does a full shard block the protocol? | No: the refused LP creates or joins another shard (CE-2 test) |
| Does a new shard receive flow? | **Not by any contract rule.** Only if routers select it. A new, small shard is selected by a max-capacity router only when it is the largest. Its LPs may get no flow (CE-1) |
| Hook authorization | One global step (factory registry, admin-governed). Each shard's curator can restrict |
| Empty or inactive shards | Cost nothing on the hot path (measured: 1,000 extra empty shards). They stay in the registry; recovery is unnecessary because an empty shard holds nothing. An inactive shard with LPs keeps their claims; every exit path is permissionless and is not blocked by pause |
| Movement between shards | Exit (limited by the lot floor) plus a deposit (a new 86,400 s lot). No automatic migration |

**PERMISSIONLESS GLOBAL LP ONBOARDING:** the contracts permit it. Whether a new shard's LPs actually participate depends
on routing (not enforced). See the decision report for the verdict.
