# P3B-0c: capacity-sensitive detach, amendment 1, lots and dust

Date: 2026-11-30. Rule: `P3B0C_SPEC_V2.md` with amendments 1 and 2. Models:
- `simulations/p3b0c/be2_lazy.py` (canonical);
- `be2_ideal.py` (independent exact reference);
- `test/model/P3B0cEpochLedger.sol`, equal to the canonical model on every fixture.

Scenario results: `docs/engineering/data/P3B0C_CHECK.json`.

## 1. Capacity-sensitive detach (resolves F-2)

### 1.1 The rule, in the model's units

A member with base b (fp) in the current epoch e pays or locks (x0, x1) raw. The pending-shrink rule removes s_p raw of
its not-yet-active USDC.

```
Delta = U x (x0 - s_p) x T / PPM          fp, an exact integer (U T / PPM = 9e17 per raw USDC)
I_hi  = P + ceilDiv(U dU_e - (PPM - U) Eg_e, PPM)              per-unit capacity of cohort e now, rounded up
cap   = ceilDiv(b x I_hi, P)              fp: an upper bound on the funding capacity the LP holds in the epoch
F_pre = floorDiv(U x un - (PPM - U) x E, PPM)   accounted formula before the exit (pending excluded)
```

The member **stays** if `Delta == 0` or `F_pre - Delta >= cap`. Otherwise it detaches, with v1's clip test and
amendment 1.

When it stays:
- the next-boundary aggregates fall by exactly Delta;
- Delta is remembered for this epoch (spec v2 amendment 1, which restores it if the member later changes state).

`F_pre - Delta` is exactly the accounted formula after the exit: un falls by `x0 - s_p` raw, and `U x T / PPM` is an
integer. The model asserts this identity on every such exit.

### 1.2 Proofs

| Claim | Proof | Evidence |
| --- | --- | --- |
| A counter-asset-only exit cannot detach | x0 = 0, so s_p = 0 (the shrink keeps pending <= unlocked USDC, which did not fall) and Delta = 0. Capacity counts only USDC. Exits paid only from not-yet-active USDC (x0 = s_p) also have Delta = 0 | C1: an exit and a lock of 1e15 and 9.99e14 wei; both stay (2 of 2, `f2_counter_only` = 2) |
| Tiny exits cannot manipulate epoch participation through rounding | The accounted test implies the exact one: `F_after <= F*_after`, `cap >= b I / P`. So staying is never wrong. Rounding can only detach a member whose exact slack after the exit lies in `[0, c_o + 2)` fp (about 1e-17 raw), while Delta moves in steps of 9e17 fp. The error falls only on the exiting LP, and only toward detaching; others are affected only through capacity the LP itself withdraws | C3: 1-ppm USDC exits at zero slack detach (2 of 2). In the randomized runs, no discrete divergence from the exact reference, which applies the rule on exact values |
| No excess eligibility after withdrawing | Staying requires `F*_after >= cap >= b I / P`. Later fundings lower `F*` and `b I / P` by the same exact amount; credits only add. So the member's exact formula stays >= 0 (I-4) for the rest of the epoch | I-4 checked after every operation in every scenario and every random sequence |
| Existing quote ownership unchanged | The stay path touches only the LP's own balances, lock, pending list and J entries, plus `NLo`/`NHi`. No quote, cohort vector, position or range changes | Code; differential replays |
| Future capacity updated correctly | The member's formula at the next boundary is `b I_end / P + r + credits - sum(Delta)`, and the aggregates subtract exactly `sum(Delta)`. If the member later detaches, its detach entry already contains the exits, so amendment 1 adds `sum(Delta)` back | I-3 bounds after every operation. Seeds 22 and 23 failed before amendment 1 and pass after |
| No LP-count-dependent hot path | The rule runs only in the LP's own exit or lock: O(own positions and ranges) | Fund and settle code unchanged by the rule. LP-count benchmark flat (`P3B0C_GAS_BENCHMARK.md`) |

**What the rule does not change.** A member's epoch capacity is its whole formula at the boundary. A USDC exit at the
start of an epoch therefore still detaches the member (C3). Only exits covered by slack earned since the boundary
avoid detaching: cross-epoch settlements of its stakes, which return capital before the next boundary (C2: a 1%
exit stays, a 90% exit detaches). That is the brief's definition, applied exactly.

The rule is exact under its own definitions. The stop condition ("if this rule cannot be implemented exactly") is
not met.

## 2. Amendment 1 (P3B-0b) reviewed

**Diff** (`61eed81` to `900eef9`, `P3B0B_EPOCH_SPEC.md`). One appended section; v1 text unchanged.

**What it fixes.** v1 section 4.1's clip test did not say which boundary's pending deposits count. The amendment
counts deposits active by the next boundary (cur + 1), the same point the rejoin test uses.

**Boundary test.** A1, in the epoch starting at boundary beta = 86,600 (after the 86,400 s shift):
- three members with fully committed capacity deposit 50 USDC at beta - 13, beta - 12 and beta - 11 s;
- each then exits 10%.

| Deposit time | Activates at | Counted in the clip test | Outcome |
| --- | --- | --- | --- |
| beta - 13 s | beta (13 >= 12) | Yes | Detached, rejoins at beta |
| beta - 12 s | beta (exactly 12 s) | Yes | Detached |
| beta - 11 s | beta + E | No | Clipped |

**No retroactive effect.** A later deposit never changes a funded quote: sigma is fixed at funding, and deposits never
touch quotes. A1 asserts quote 1's sigma is identical before and after the later deposits.

**Outcome change or only ambiguity.** Both. It resolves an ambiguity in the v1 text. Relative to the reading
P3B-0b's models first used (current epoch), it changes outcomes: in randomized seed 279, an LP whose free USDC was all
freshly deposited was clipped under the old reading and is detached under the amendment. Deposits already active
before the exit are counted either way.

## 3. Deposit lots (F-5)

- Expired lots are pruned by deposits, exits and locks, and by a permissionless `prune`.
- Lots keep expiry order, and are never merged.
- Cap: 32 live lots.

| Test | Result |
| --- | --- |
| L1: 40 deposits within one lot period | 32 accepted, 8 refused; then a funding, an exit (pays at the cap), a `prune` |
| L1 continued: after the 86,400 s expiry | `prune` removes 32, a new deposit is accepted, a full exit pays |
| Benchmark: 1, 32, 100 and 400 historical lots (at most 32 live) | `P3B0C_GAS_BENCHMARK.md`: an exit prunes each expired lot once (amortized O(1) per lot), then reads at most 32 |
| At the cap | Exits, locks, completions, releases, claims, settlements, recoveries and realization never depend on the cap. Only the 33rd deposit is refused |

**Economic consequence of the cap (to be evaluated, not decided).**
- An LP can hold at most 32 deposits younger than 86,400 s: more than one deposit per 45 minutes on average, and
  bursts of up to 32.
- A deposit refused at the cap must wait for the oldest lot to expire, or be made as fewer, larger deposits.
- The cap changes only how often an LP can add capital, not its tenure or exit rights. Rule X has no cap (spec v2
  change 7).

## 4. Smallest deposits (spec v2 section 8)

| Deposit | Accepted | Effect (Z1, B1) |
| --- | --- | --- |
| 1 raw USDC | Yes | Capacity 0.9 x T fp. Funds a 1-raw quote (Z1: LP 2) |
| 1 raw USDC by a clipped LP whose formula stays <= 0 | Yes | Tokens added, no rejoin. A later poke rejoins it once its formula is positive |
| Counter asset only (1 wei) | Yes | Tokens, a lot, no capacity, no pending entry |
| (0, 0) | No-op | No lot, no LP record |
| 2^96 - 1 raw | Yes | Bound A1; B1 runs a quote of 2^95 raw, a fill and a recycle of 2^96 - 1 raw, and full exits |
| 2^96 raw | Rejected | Bound A1 |

Storage per non-zero deposit:
- one lot, pruned after 86,400 s;
- if it holds USDC, one pending entry, removed at activation;
- one J entry (shared per activation epoch).

## 5. Dust: backing holds, ownership fails

### 5.1 Classes of value

| Class | Where | Owner | Status |
| --- | --- | --- | --- |
| Unallocated capacity | An LP's formula above its floored base, or above the capacity it funds | The LP. These are its own tokens: base rounding changes funding weight, not balances | Owned |
| Funded assets | Open pools (reserved q, or filled `a - ceilDiv(rel x v, T x P)`) | Their funders through per-unit records; released leavers' parts already paid | Owned |
| LP balances | Own balances plus position and range terms (floored) | The LP; payouts floor to raw units and the fp remainder stays the LP's | Owned |
| Unattributed residual | holdings x T - pools x T - sum of LP balances | **None** | See 5.3 |

### 5.2 Backing

The residual is >= 0 after every operation:
- every scenario;
- 37,342 randomized operations (300 seeds) and the 2,000-seed run (`P3B0C_LIVENESS_PROOF.md` section 6);
- every Solidity fixture.

The proof is P3B-0b's P2, unchanged by v2:
- contributions round up against `Blo`;
- results round down against `Bk >= remaining funder bases`;
- a released quote's remaining pool rounds down;
- every LP term floors.

Measured residual at the end of the scenarios:
- typically 3 to 2,217 fp of USDC (at most about 2e-15 raw);
- 0.9M fp with 400 open quotes;
- 4.37e19 fp (43.7 raw units, $0.0000437) in B1 at the 2^96 magnitude limit, where one unit of sigma (1/P per unit of
  base) is worth up to 2^96 x T / P fp, about 79 raw.

There is no unfunded credit, sweep or treasury path.

### 5.3 Ownership: counterexample

**Obligation** (spec v2 section 7): a rule that assigns every unit of the residual to LPs without visiting every LP,
or the smallest counterexample.

**Counterexample** (`simulations/p3b0c/be2_dust.py`, `docs/engineering/data/P3B0C_DUST_COUNTEREXAMPLE.json`):
- Two worlds of ten members each.
- Identical in everything the vault stores globally: cohort bounds, member count, per-unit vector, accumulators,
  holdings, and the total of members' balances.
- Members' fp balances differ by at most 9 fp each, with the same total. Their floored bases therefore sum to 9 fp
  less in world B.
- Such residues arise in normal operation from every `floor(b x dU / P)` term.

The same 8,999 USDC quote is funded in both:

| | World A | World B |
| --- | ---: | ---: |
| Sigma | 999,888,888,888,888,888,888,888,895 | Same |
| Sum of members' bases (fp) | 9,000,000,000,000,000,000,000,000,000 | 8,999,999,999,999,999,999,999,999,991 |
| Residual after the quote (fp) | 1,000,000,000,000,000,060 | 1,000,000,000,000,000,051 |
| Part computable from global state (`sigma x Blo / P - q x T`) | 5 | 5 |

**Why no LP-count-independent rule works:**
- A rule computed from global state cannot tell how much residual exists: equal inputs, different residuals.
- No single LP can compute its own share either. Its fair contribution is `b x q / sum(b)`, and `sum(b)` depends on
  every other member's floored base.
- Exact attribution needs the exact sum of members' bases. That means reading every member's base at every boundary
  that matters: O(N) per epoch, or a census of all LPs before any residual can be assigned.
- Assigning the residual to a fixed party (treasury, curator, keeper, adapter, or "the last LP to leave") is excluded
  by the brief, or is not ownership by entitlement.

The residual is backed, bounded and tiny in every measurement. But under the brief's definition ("an unowned
permanent dust balance is not an acceptable substitute"), **DUST OWNERSHIP AND SAFETY: FAIL**.

**Where it comes from.** B-E needs per-LP rounding of bases at each boundary: that rounding is what collapses the
P3B-0 compounding classes. The price is that the sum of bases is known only within proven bounds, so contributions
and results normalised by those bounds leave a residual no one can own exactly. This is structural to B-E, not to
this prototype.

### 5.4 Sybil fragmentation and rounding manipulation

- **Sybils:** 200 one-unit sybils (S6), randomized fragments and Z1 show:
  - honest LPs' over-contribution stays below 5e-18 relative;
  - no quote starvation;
  - no LP credited above its exact entitlement (checked after every operation).
- **Rounding direction:** every rounding an LP is subject to runs against it. Realization frequency changes nothing
  (I-7, checked on every run). Splitting capital across accounts costs the splitter.
- **Detach rule:** rounding cannot be used to stay eligible (section 1.2).

None of this changes the ownership result.
