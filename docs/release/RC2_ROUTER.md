# RC2 fair router: design, guarantee and residuals

Code: `src/rc2/FairRouter.sol` and `src/rc2/FairShardHook.sol`. Tests: `test/rc2/Rc2Router.t.sol`,
`Rc2Invariant.t.sol`, `Rc2Fairness.t.sol` and `Rc2Useful.t.sol`. Preregistration:
`docs/release/RC2_PREREGISTRATION.md`, with amendments A-1 and A-2.

## 1. What changed relative to RC1

| | RC1 (`CapitalRouter` + `RoutedShardHook` mode 3) | RC2 (`FairRouter` + `FairShardHook` mode 3) |
| --- | --- | --- |
| Who chooses legs | 1 contract draw, then caller candidates in caller order | The router, in minimum-pass order. hookData is exactly the 32-byte mode word |
| Selection input | keccak(prevrandao, nonce) over stored weights | Passes and positions only |
| Stored weights | Yes (Fenwick tree), stale between syncs | None. Weight is read from the shard when it is used |
| Caller-named sells (mode 0), admin reservations (mode 2) | Present | Removed |
| Price | `setPrice` by an admin | Fixed G04 `PriceRiskAdapter`, band edges, cap on uncertainty |
| Funded legs per quote | ≤ 4 | ≤ `maxLegs` (RC2 default 8), ≤ `maxVisits` shard calls (12) |

## 2. Rule

**Passes.** Each member has a pass, in units of 1e6 per full capacity.
- A leg of a quote with unfunded remainder `rem` charges the funding shard `ceil(min(rem, w) * 1e6 / w)`, where `w` is
  its `routerWeight()` read in the same transaction.
- The funded amount is read from the shard (`commitmentOf(hook, k)`), never taken from the hook.

**Legs** go to active members in increasing (pass, position) order. A member already used by the quote is hidden in
transient storage.

**Members are active or dormant.**
- A member whose weight is below `minWeight` (1,000 USDC) is dormant. This happens when a route finds it there (no
  charge), when it is left there after funding, or by `evict`.
- A dormant member keeps its position and pass.
- `poke` (anyone) re-activates it at max(its pass, V). The hook pokes every shard it recycles.

**Joining and leaving.**
- `join` sets max(stored pass, V), where V is the minimum active pass.
- `evict` removes a member below the minimum and frees its position.

**Atomicity.** A quote not funded within the limits reverts `Fragmented`. Its charges, exclusions and every shard change
are undone. A route is opened, used and closed within the hook's `beforeSwap`. A route that is never closed (only a
faulty registered hook could do this) writes nothing persistent.

## 3. Guarantee (C-F)

**V (virtual time).** V is the running maximum of two things: the pre-charge pass of every leg, and the minimum active
pass after every `close` and `evict`. V never decreases, even while no member is active. Joins and wakes are at
max(own pass, V).

**Claim.** If every selected member delivers min(rem, w), then after every operation every active pass lies in
**[V, V + 1e6]**. Hence any two active members' passes differ by at most one full capacity.

**Proof** (induction over routed quotes; the router's NatSpec gives the same argument).
- A quote's legs go to active members with passes p_1 ≤ … ≤ p_L; every other active member has pass ≥ p_L.
- Each leg but the last funds its whole capacity with rem > w, so it is charged exactly 1e6. The last is charged
  c ≤ 1e6.
- Afterwards V ≥ p_L. Unused active members are ≥ p_L, since members found below the minimum leave the active set.
  Used members are ≤ p_L + 1e6.
- A joining or waking member gets max(own, V), and its own pass is ≤ (V at its last charge) + 1e6 ≤ V + 1e6.

**History.** Two earlier versions failed this claim and were corrected (amendments A-2 and A-3):
- the first version removed fully committed members;
- the second let V fall back when the active set emptied.

The deep invariant campaign found the second. The counterexample is kept and replayed in `Rc2InvReplay.t.sol`.

**Consequence.** For two continuously active members with constant weights, the normalised routed volumes
(Σ funded / weight) differ by at most one full capacity, plus under 1e-6 capacity of rounding per leg. This holds for
**every** sequence of quotes, sizes, timings, gas limits and submitters, including colluding submitters and
block-builder ordering. A member that under-delivers (pending deposits counted in its weight) is charged as declared,
so the deviation runs against it.

**Evidence.**

| Check | Result |
| --- | --- |
| `invariant_passSpreadBound` (every active pass in [V, V + 1e6]), default profile (64 × 64) and deep (1,000 × 256, three seeds in the gates) | No violation. Random deposits, exits, locks, sells through two hooks (8 and 4 legs), buy-backs, recoveries, pauses, joins, pokes and evictions over 6 shards. Sells are sent after deposits activate, as the claim requires |
| `invariant_treeConsistent` | Every active leaf = pass << 16 \| pos; dormant leaves empty; root = minimum |
| `test_fragmentedIsAtomic` | Passes, leaves and shards unchanged after `Fragmented` |
| `test_sybilSplitGainsNothing` | Over 60 quotes, the honest shard received 132,950 USDC against one curator shard and 128,086 against four Sybil shards of the same capital: within one capacity (72,000) |
| `test_twoHooksSameBlockShareOneOrder` | Spread ≤ 1e6 after every quote of two hooks in one block |

## 4. Threat model and CE-5

**T1** (preregistered). Submitters control hookData, timing, order, sizes, the gas limit, burn swaps, Sybil shards,
joins and evictions, and whether permissionless calls are made.
- **No volume steering beyond one capacity** (C-F above).
- **CE-5 replay** (`test_CE5_replay_noVolumeAdvantage`). The curator's shard holds 1/3 of the weight. The curator
  peeks, waits over 100 prevrandao values and blocks per round (no effect), and burns with 1,000 USDC swaps until its
  shard is next.
  - It needed 760 burns for 20 rounds.
  - Its shard received 344,827 ppm of all routed volume, against a bound of 333,333 + 36,000 / 1,160,000 =
    364,368 ppm.
  - In RC1 the same attack produced 20/20 own-shard hits with 23 burns of minimal swaps.
- **Selection is independent of submitter, gas limit and randomness.** Over 61 gas limits from 300k to 1.5M, each with
  a new prevrandao and block, every served quote went to the minimum-pass shard (57 served, 4 reverted). None went to
  another shard.
- **No caller-chosen leg (CE-6).** RC1-style candidate lists, reordered or with omissions, mode-0 legs, mode-2 payloads
  and trailing bytes all revert.

**T2** (reported). The submitter has private information on which of its quotes are valuable to LPs.
- **Smallest counterexample** (`test_T2_compositionCounterexample`): two equal shards, two equal quotes.
  - The submitter sends the neutral quote while the other shard is next, and the valuable quote when its own shard is
    next.
  - Both shards receive the same volume. The own shard receives the chosen quote with certainty, where a hidden random
    draw would give it with probability 1/2.
- The CE-5 replay shows the same: 20/20 of the attacker's 20,000 USDC quotes landed whole in its shard. Each one cost
  about 38 burn swaps (about 38,000 USDC of other shards' fair-share volume), and the shard's volume share stayed
  inside the bound.
- **Composition steering is not removed.** Any selection computable at submission time is predictable. Removing it
  needs randomness unknown at submission (commit-reveal across blocks or a VRF), which RC2 does not have.
- **Buy-backs (mode 1)** name quote k. The caller chooses which open quote to settle at the current price: the same
  composition residual on the settlement side. Volume is unaffected.

## 5. Gas (complete call-frame of `PoolSwapTest.swap`, `--isolate`, `data/rc2/RC2_GAS.json`)

| Cell | RC1-RH | RC2-FP |
| --- | ---: | ---: |
| W1, local, price without feeds (RC1 admin price; RC2 fixed-reading adapter) | 947,735 | **921,363** |
| W1, local, G04 adapter on mock feeds | — | 975,259 |
| W1, Unichain fork, RC1 admin price | 959,835 | — |
| W1, Unichain fork, fixed-reading adapter | — | 933,463 |
| **W1, Unichain fork, live G04 adapter** (5 feeds cold) | — | **1,017,912 (> B1 = 1,000,000)** |
| 2 / 4 / 8 legs, P = 16 (mock feeds) | 1,632,576 / 3,007,665 / — | 1,698,628 / 3,140,919 / 6,047,347 |
| 1 / 2 / 4 / 8 legs, P = 32 (mock feeds) | 1,440,191 / 2,614,062 / 4,966,806 / — | 1,468,103 / 2,681,562 / 5,097,221 / 9,952,259 |
| Recycle of an 8-leg quote, P = 16 | — | 3,150,387 |
| Router occupancy 2 → 1,024 members (1 member: 725,962, which includes the first V write) | — | 706,068 → 707,580 (+0.21%) |

**Router cost in W1.**
- RC2: `open` + `next` + `close` = 81.5k in the A-2 fork trace, plus about 2.5k for the A-3 virtual-time bookkeeping (the measured W1 increase).
- RC1: `draw` + `sync` = 120.5k.
- The live adapter read costs 95.5k: five cold feed reads plus the bracket arithmetic.

## 6. Useful capital (`data/rc2/RC2_USEFUL.json`; same populations, quote sequences and seeds as P3B-V1.1)

| Cell (10,000 LPs) | RC1-RH: fill, refused-while-idle | RC2-FP8: fill, refused-while-idle | RC2-FP4 |
| --- | --- | --- | --- |
| uniform, Q-small / Q-mixed | 100%, 0% / 100%, 0% | 100%, 0% / 100%, 0% | 100%, 0% / 100%, 0% |
| skewed, Q-small / Q-mixed | 100%, 0% / 100%, 0% | 100%, 0% / 100%, 0% | 100%, 0% / 100%, 0% |
| **imbalanced, Q-mixed** | 85.4%, **14.56%** | 100%, **0.00%** | 48.5%, 51.46% |
| imbalanced, Q-small | 100%, 0% | 100%, 0% | 100%, 0% |

- RC1-RH in this harness equals P3B-V1.1's published table in every cell.
- **FP4 is worse** than RC1-RH on large quotes. With 4 legs in pass order, its reach is about 4 × the average shard
  capacity rather than the 4 largest shards. Width is what recovers the reach.

**Maximum admitted quote at the end** (FP8 against RH):
- higher in 10 of 12 cells (for example 1,151,997 against 574,481 at 10,000 uniform Q-mixed);
- equal in 1;
- lower in 1: 540,000 against 549,000 at 10,000 imbalanced Q-mixed, the preregistered CE-4 cell.

**Architectural lower bound** (from the cells above).
- An extra leg costs about 725k gas at P = 16 and about 1.21M at P = 32.
- Within B2 = 15M, one quote can fund about 20 legs × 16 LPs (320 accounts) or 12 legs × 32 LPs (384 accounts).
- With u = 90%, one quote reaches at most about 0.9 × (the sum of the free USDC of about 384 LP accounts). At
  10,000 USDC per LP that is about 3.5M USDC.
- The bound is set by exact per-funder attribution: about 31k gas per funding LP at the margin. It does not depend on
  routing.
