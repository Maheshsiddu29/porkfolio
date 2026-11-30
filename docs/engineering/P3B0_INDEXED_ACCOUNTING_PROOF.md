# P3B-0: can rule X be computed with global indexes?

Date: 2026-11-30. Branch `impl/p3b0-indexed-accounting`, from the P3A baseline `fd7bd39`. Companion documents:
`P3B0_COUNTEREXAMPLES.md`, `P3B0_GAS_BENCHMARK.md` and `P3B0_ARCHITECTURE_DECISION.md`.

The question: can the evaluated rule-X entitlement be computed without iterating over every LP on every quote? That
means proportional funding by admissible risk capacity and per-quote LP ownership, with funding and settlement in
O(1) or O(log N) in the number of LPs N.

**Answer in short:**

- **Exact equality with rule X is impossible for any design whose per-quote work is independent of N.** The
  integer split (floor plus largest remainder) depends on every eligible LP's individual capacity.
- **Allowing rounding differences does not make it practical.** The exact rational form of rule X can be computed
  without touching passive LPs, but only by moving the work into each LP's own realization. That work grows with
  the number of simultaneously open quotes (up to 49 in the inspected world) or with the quote history since the
  LP last acted (up to 36,804 log entries). Neither is bounded.
- **Index forms that are cheap change the economics.** A transplant of Liquity's index misattributes quote results.
  A funding-indexed form keeps per-quote ownership exact but refuses quotes that rule X funds.

Everything below is either proved, executed (Python probe, Solidity tests) or labelled as an assumption.

## 1. Verdicts

| Verdict | Result | Basis |
| --- | --- | --- |
| EXACT RULE-X EQUIVALENCE | **REFUTED** | Section 4.1, B1 and B2: largest remainder and integer floors. Smallest counterexample: 3 LPs, one quote of 1 raw unit (`test_B1_largestRemainderDependsOnEveryOtherOwner`) |
| PER-QUOTE OWNERSHIP | **PASS** (as a representable property, in exact rationals) | Section 3.3: funding-time snapshots give every quote's result to exactly its funders, joins after funding excluded, out-of-order settlement correct. Holds on all 8 traces (IF, IO). Liquity's settlement-time sum fails it (IN, T1: the late joiner gains $474.37). Not implemented in Solidity |
| LP-COUNT-INDEPENDENT HOT PATH | **FAIL** | For exact rule X, by B1. For rational rule X: passive LPs cost nothing on the hot path (IO), but per-LP realization is O(backlog) or O((2 + m)² log Q). That is unbounded and impractical at the measured m = 49 and backlog = 36,804. Sections 4.2 and 5 |
| ADVERSARIAL GAS LIVENESS | **FAIL** | Any exact implementation pays at least about 27.7k gas per eligible LP per funding (measured lower bound); sybils with one raw unit of capacity are eligible. The reference model's funding takes 145M gas with 1,000 sybils. IO's clipped-funder and activation-window work is attacker-inflatable. `P3B0_GAS_BENCHMARK.md` |
| READY FOR P3B-1 | **NO** | `P3B0_ARCHITECTURE_DECISION.md` |

Following the brief ("if the indexed mechanism cannot preserve exact entitlement, record the smallest
counterexample and STOP"), no optimized Solidity ledger was written. The Solidity added here is test-only:
- counterexample replays;
- fixture statistics;
- gas measurements of cost floors.

## 2. Rule X, as evaluated

Source: `simulations/v4sim/p2/claims.py` at the P2-5B freeze `2778d87`, funding rule "proportional", with
- u = 900,000 ppm;
- a 12 s activation delay;
- 86,400 s deposit lots.

The P3A Solidity port is `test/model/ClaimsBookModel.sol`. It equals the frozen book on 60,148 records of an
inspected val3 world, and on the 8 P3B-0 traces (`P3B0Counterexamples.t.sol`, section 1 of that file).

State per LP o (raw token units):
- `un_o`: unlocked free USDC;
- `w_o`: free counter asset;
- `E_o`: USDC committed to open quotes, at cost;
- lots and pending tranches.

State per quote k:
- `q_k`;
- the pool (both assets);
- the funding map `f_{o,k}`.

**Capacity.**

```
a_o = max(0, floor((u * un_o - (1e6 - u) * E_o) / 1e6))
active capacity ac_o = min(a_o, un_o - pending_o)
```

`a_o` is the largest f with E_o + f <= 0.9 (un_o + E_o). In `ac_o`, `pending_o` is USDC deposited less than 12 s ago.

**Funding** of q at t:
- if q > A = sum_o ac_o, refuse;
- otherwise split q pro rata to ac_o: floor, then +1 to the largest remainders, ties to the smaller id;
- refuse if any part breaks the owner's limit.

**Settlement** (recycle, lapse, terminal recovery): every asset of the pool is split pro rata to `f_{o,k}` by the
same floor-plus-largest-remainder rule. Each part is credited to the LP's free balance, or paid out to a leaver.

**Leaver release** pays `floor(pool_i * f / q)` early and shrinks q and the pool.

**Exits, locks and transfers** move only the LP's own unlocked free tokens. They are limited by the value floor of
its unexpired lots.

## 3. What an index can represent exactly (rational arithmetic)

Throughout this section, divisions are exact (rationals). "RXR" is rule X with exact division: the best any index
could achieve numerically. The probe asserts that the operator construction of section 5 equals RXR LP by LP and
quote by quote on every trace.

### 3.1 Funding is a common scaling

With f_o = alpha a_o and alpha = q / A:

```
a_o' = (u (un_o - f_o) - (1 - u)(E_o + f_o)) / 1e6 = a_o - f_o = (1 - alpha) a_o
```

Every eligible LP's capacity is multiplied by the same factor. A running product P (P <- P (1 - alpha)) and a
per-LP checkpoint (a_o at the checkpoint, P at the checkpoint) therefore give every LP's capacity exactly between
its own events. This holds as long as only fundings happen.

The 90% limit holds automatically, because f_o = alpha a_o <= a_o. The case alpha = 1 (q = A) sends P to 0; Liquity
handles that with epochs. In the inspected val3 log, the largest alpha was 0.26 and no funding had alpha = 1.

### 3.2 The aggregate capacity is O(1)

A settlement of quote k returns r_0 USDC and r_1 counter asset per unit of stake (r = pool / q). A funder's capacity
then changes by gamma_k s, where:

```
gamma_k = (u r_0 + (1e6 - u)) / 1e6     (returned USDC re-enters un; the stake leaves E; the counter asset does not
                                          count toward capacity)
```

Summed over the funders that are in the linear regime ("attached", section 5):

```
A <- A - q_k                                      at funding
A <- A + gamma_k * (attached stake in k)          at settlement
```

Both updates are O(1), given one aggregate per open quote.

### 3.3 Per-quote ownership: snapshot at funding, not at settlement

Store sigma_k = alpha_k P(just before k) at funding. An LP checkpointed before k holds stake
(a_o / P_o) sigma_k in k. An LP checkpointed after k holds none, and keeps explicit stakes only for the quotes open at
its checkpoint (at most m of them).

The result of k is then credited to exactly its funders, in proportion to their funding. This holds whatever order
the quotes settle in, for joins after funding, for multiple hooks, and for losses. Leaver release does not change
the others' per-unit result: (pool - part) / (q - f) = pool / q.

Liquity's stability pool accrues each result through a sum S at settlement time, to the deposits present then. That
credits late joiners and spares leavers, which recreates the rejected rule D. Executed as candidate IN:

- T1: the LP that joined after quote 1 was funded ends $474.37 better off than under rule X, and the two funders
  end $118.59 and $355.77 worse off.
- T7: +$820.40 and -$546.93.

Candidate IF uses the funding-time snapshot. It never misattributes a result; its deviations come from section 4.2.

### 3.4 Activation and lots are per-LP or bounded

- **Pending deposits** become active 12 s later. That is a bounded cohort per activation second, merged into the
  index at the first funding after it (the probe's IF merges cohorts this way).
- **Lots** are per LP. The value floor reads only the LP's own lots, so the exact 86,400 s maturity costs O(own
  lots) on the LP's own exit (P3A AD-3) and does not depend on N. All 8 traces give identical exit amounts under
  RX, RXR, IF and IO wherever the LP's state agrees (T5).

## 4. Barriers

### 4.1 Integer rule X: refuted

**B1. Largest remainder.** For a quote q over capacities (ac_o), the parts are floor(q ac_o / A). Then short =
q - sum floor units go, one each, to the LPs with the largest remainders (q ac_o mod A), ties to the smaller id.

*Claim.* Under per-LP lazy checkpoints, deciding whether LP o receives a remainder unit requires each other eligible
LP's capacity at that quote.

*Proof.*
- The decision is a comparison of o's remainder against every other eligible LP's remainder.
- In a lazy ledger, a passive LP's capacity at quote k exists only implicitly: its checkpoint plus the global
  history. An unread LP can be given the largest remainder (adversary argument), so every eligible LP must be
  evaluated.
- No aggregate determines the outcome. Executed counterexample (`test_B1_largestRemainderDependsOnEveryOtherOwner`):
  - both worlds: 3 LPs, total free USDC 13, total capacity 10, quote 1 raw unit, and LP 1 identical (5 free,
    capacity 4);
  - world A: capacities 4, 3, 3, so LP 1 receives the unit;
  - world B: capacities 4, 5, 1, so LP 2 does.
- Matching any further fixed set of aggregates only takes more LPs.

So exact rule-X funding is Omega(eligible LPs) per quote. The same argument applies to every settlement split,
which uses the same rule over a quote's funders.

Scope of the claim:
- It covers every design in which an LP's capacity is available only through that LP's own state, which includes
  every checkpoint/index design the brief asks about.
- It does not rule out a precomputed structure that orders LPs by (q ac_o mod A) for arbitrary q. None is known;
  such an order changes with every q.

**B2. Integer path.** Even with floors only, an LP's integer capacity after several quotes is the result of its own
sequence of floors. Executed (`test_B2_integerPathIsNotAProductOfFactors`):

| | Quote 1 (q = 5, capacities 7 and 3) | Quote 2 (q = 2) |
| --- | --- | --- |
| Rule X stakes | 4, 1 | 1, 1 |
| Rational stakes (what a product index gives) | 10/3, 5/3 | 4/3, 2/3 |

LP 2 carries half of quote 2 against a rational share of one third.

**Size of the integer difference.** Each rule-X part is within one raw unit of its rational value on the same state
(the research reference `claimref.py` asserts this on every split). Over the 8 traces, the largest stake difference
between RX and RXR was 0.651 raw units, and the largest final-value difference was below $0.000001 per LP.

The difference is small but not zero, so EXACT RULE-X EQUIVALENCE is **REFUTED**. Accepting it would make the target
"rule X on rationals with a documented rounding rule": a new rule needing owner approval, though not a new economic
evaluation if its rounding is conservative and bounded.

### 4.2 Rational rule X: what still requires per-LP work

**B3. Compounding with overlapping quotes.** Returned capital re-enters capacity immediately and funds later quotes.
An LP's capacity therefore depends on which quotes were open when it last acted. Those are its "class".

*Rank probe* (`indexed_probe.py`, `rank_probe`):
- infinitesimal passive LPs join at successive epochs;
- one quote is funded per epoch, with alpha uniform in [1%, 20%];
- the quote funded at epoch i settles at epoch i + lag, with a USDC result per unit in [0.70, 1.30].

The table gives the exact rank of the matrix capacity[class][time], over the times after the last join:

| Overlap (quotes open at once) | 3 classes | 6 | 12 | 24 |
| ---: | ---: | ---: | ---: | ---: |
| 0 (each quote settles before the next) | 1 | 1 | 1 | 1 |
| 1 | 2 | 2 | 2 | 2 |
| 2 | 3 | 3 | 3 | 3 |
| 4 | 3 | 5 | 5 | 5 |

The rank is 1 + (open quotes), capped by the number of classes. It is independent of the number of LPs.

Consequences:

- A scheme in which an LP's capacity is a fixed bilinear form of a d-number snapshot and a D-number global
  accumulator has rank at most min(d, D).
  - Liquity's product/sum has d <= 2, so it cannot represent rule X once two quotes overlap with an LP event between
    them.
  - A one-product index (d = 1) fails with any overlap.
- An exact rational index needs per-LP state of dimension at least 1 + m, where m is the number of simultaneously open
  quotes.
  - The inspected val3 log reaches m = 44 in the committed prefix and m = 49 in the full log (`P3B0FixtureStats`).
- Deferring compounding until the LP's next event (candidate IF) removes the problem, but it is a different rule.
  Settled capital stops funding until the LP acts, so fundable capacity falls with every quote.
  - The probe's IF refuses quotes that rule X funds: T2 (2 quotes), T3, T4, T8.
  - It shifts final values by up to $160.10 per LP (T3).

**B4. Zero-clip crossing.** An LP whose own exit drives its capacity to zero or below stops funding, and is outside
the linear regime. A later settlement of a quote it funded can make its capacity positive again; rule X then counts
it immediately.

Executed (`test_B4_clipCrossingDependsOnFunderState`): two worlds agree on every quote-level aggregate, including
fundable capacity before and after the exit (100 USDC). After the identical settlement, fundable capacity is
1,782 USDC in one world and 1,719 USDC in the other.

So settlement must read each clipped funder's state, which is per-funder work. An attacker can multiply clipped
funders: sybils that fund and then exit.

In the inspected val3 log: 0 clipped funders at any settlement and 0 crossings, over 18,402 settlements.

**B5. Activation window.** While a deposit is pending, active capacity is min(a, un - pending). A settlement inside
the window raises it one for one, not by gamma.

Executed (`test_B5_activationWindowSettlementIsNotLinear`): +60 USDC, where a linear index credits 59.

Window LPs must be handled one by one at fundings and settlements during the window, which is at most 12 s (or one
block under P3A AD-6). In the val3 log: 6 such visits in the prefix and 10 in the full log.

**B6. Leavers.** A leaver's settlement parts are paid out, not re-credited as capacity. The LP leaves the linear
regime by its own event, an O(own open quotes) move of its stakes to explicit records. Settlement then pays it from
the quote's per-unit result. This is not a barrier. In the val3 log: 1 leaver visit in the prefix, 5 in the full log.

## 5. The exact rational construction (IO) and its cost

`Operators` in `simulations/p3b0/indexed_probe.py`.

**Attached LPs.** An LP is attached when:
- its capacity is positive;
- it has no pending deposit;
- it is not leaving.

**State.** An attached LP's state is x = (un, w, s_k for open quotes k).

**Global maps.** Between the LP's own events, x evolves by maps that are the same for every attached LP:

```
fund k (alpha = q / A):     f = alpha (u un - (1 - u) sum_k s_k) / 1e6;  un -= f;  s_k = f
settle k (r = pool / q):    un += r_0 s_k;  w += r_1 s_k;  s_k = 0
```

Both maps keep capacity positive, so an attached LP stays attached until its own next event. Its state now is the
composition of the maps since its checkpoint, applied to its checkpoint state.

**Detached LPs** (clipped, in the activation window, leaving) are handled one by one. These are B4, B5 and B6.

**Aggregates.** A (attached capacity), and attached and detached stake totals per open quote, are O(1) per event.

The probe asserts that IO equals RXR exactly, LP by LP and quote by quote, on all 8 traces:
- T3 exercises a clip crossing (1 detached settlement visit);
- T8 exercises the activation window (1 window funding visit, 1 detached settlement visit).

Cost:

| Part | Work | Measured or derived (`P3B0_GAS_BENCHMARK.md`) |
| --- | --- | --- |
| Funding, settlement (hot path) | O(1) + one visit per detached funder (B4, B6) + one per LP in its activation window (B5) | Not implemented; detached visits attacker-inflatable |
| Realization by replay of the map log | O(maps since the LP's checkpoint) | 2,809 gas per map (measured, cold storage). The largest val3 backlog, 36,804 maps, is about 103M gas, a linear extrapolation of the measured per-map cost |
| Realization by a segment tree over the map log | O(log Q) dense (2 + m) x (2 + m) nodes per realization; one node write per map, amortized | m = 49: node write 58.1M gas, node apply 6.7M gas (measured). About 16 nodes per realization at Q = 36,804 |

So the rational construction is independent of the number of passive LPs, but not bounded. Its per-LP work grows
with the quote history or with the number of open quotes, and at the measured m = 49 both forms exceed practical
gas.

It also inherits B1: it is rule X on rationals, not rule X. On-chain fixed point would add a rounding rule, with
error accumulating through compositions; that bound is not established. **LP-COUNT-INDEPENDENT HOT PATH: FAIL.**

## 6. The brief's checklist

| Property | Exact integer rule X under an index | Rule X on rationals under an index |
| --- | --- | --- |
| Proportional funding by remaining admissible capacity | No (B1, B2) | Yes: running product (3.1) |
| Per-owner 90% exposure limit | Only through per-LP checks of integer parts (rule X refuses a split whose +1 breaks a limit) | Yes: f = alpha a <= a |
| Quote-specific ownership of profit and loss | Up to < 1 raw unit per part | Yes: funding-time snapshot (3.3) |
| Multiple open quotes settling out of order | As above | Yes for ownership; compounding needs (1 + m)-dimensional LP state (B3) |
| Deposits joining after a quote was funded | As above | Yes (3.3; T1, T2, T7) |
| Withdrawals and commitments overlapping | Per-funder work (B4) | Per-funder work for clipped funders (B4) |
| Exact 24-hour deposit-lot maturity | Yes, per LP, O(own lots) | Yes, per LP, O(own lots) |
| Leaver release and terminal recovery | Release floor leaves remainders with the others: integer coupling (B1) | Yes (B6; T3 release, T7 recovery) |
| Integer rounding, largest remainder, conservation | **No** (B1) | Rationals conserve exactly; fixed point needs a dust rule (not designed) |

## 7. What was run

| Command | Result |
| --- | --- |
| `python3 -I -B simulations/p3b0/indexed_probe.py ../Piggybank-v4sim` | Frozen `claims.py`/`core.py` extracted at `2778d87` and checked by git blob id; 8 traces through RX, RXR, IN, IF, IO; IO == RXR asserted; trace logs written to `test/fixtures/p3b0/`; `docs/engineering/data/P3B0_PROBE.json` |
| `cache/p3b0/mt.sh --match-contract P3B0Counterexamples` | 12 passed: 8 trace replays (model == frozen book), B1, B2, B4, B5 |
| `P3A_FULL_FIXTURE=1 cache/p3b0/mt.sh --match-contract P3B0FixtureStats -vv` | 2 passed: prefix and full-log statistics (section 4, benchmark document) |

The simulator was not run. No evaluation, adversarial, validation or holdout world was read. The frozen V4SIM
specification and results are unchanged.
