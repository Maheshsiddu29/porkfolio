# P3B-0c: B-E research specification, version 2

**Status:** prospective research specification, written 2026-11-30 before any v2 model or prototype code. Immutable
once committed; corrections go in dated amendments at the end.

**Base.** `P3B0B_EPOCH_SPEC.md` version 1 with amendment 1 (sha256 `2b033b8c...`). Everything in v1 holds unless a
section below replaces it. B-E is not rule X.

This version changes no economic parameter. Epoch lengths (300, 900, 3,600 s) and the 32-lot cap are provisional test
values, not selections.

## 1. Units and enforced arithmetic bounds (F-7)

| Symbol | v2 value | Change |
| --- | --- | --- |
| `T` | 1e18 fp per raw unit | Unchanged |
| `P` | 1e27 (was 1e36) | Leaves headroom for the bounds below |

**Enforced input bounds.** Each violation is rejected, fail closed, before any state change:

| Bound | Enforced on |
| --- | --- |
| A1. Every raw amount < 2^96 | Deposit amounts, quote size q, fill amount a, recycle result back |
| A2. sigma <= P | Funding: a quote may not exceed the cohort's proven base sum (`q x T <= Blo`). New refusal rule (change 6, section 9) |
| A3. Per-unit capacity at funding <= 2^40 x P | Funding is refused above it; settlement and exits never are |
| A4. Quotes per cohort < 2^32 | Funding |

**Derived bounds** (proof in `P3B0C_LIVENESS_PROOF.md` section 5):
- fp balances < 2^156;
- every per-unit value (sigma, rho, cohort vectors, prefix sums) < 2^219;
- every product of two stored values is formed in 512 bits (`FullMath.mulDiv`), and every stored sum fits int256.

## 2. Capacity-sensitive detach (replaces v1 rule "any paid exit detaches"; resolves F-2)

A **member** (base b in the current epoch e) makes an exit or lock. Notation:
- `(x0, x1)`: the raw amounts paid or locked;
- `s_p`: the pending (not yet active) USDC removed by the pending-shrink rule.

```
Delta  = U x (x0 - s_p) x T / PPM                      exact integer (T / PPM is an integer): the fall in F
cap    = ceilDiv(b x I_hi, P)                          I_hi = P + ceilDiv(U dU_e - (PPM - U) Eg_e, PPM)
F_pre  = F of the LP just before the exit (accounted, pending excluded, current time)
```

The member **stays a member** if `Delta == 0`, or if `F_pre - Delta >= cap`. Otherwise it detaches exactly as in v1:
- clip test per amendment 1;
- its current-epoch position becomes a range (section 3).

If it stays:
- no conversion or status change;
- the next-boundary aggregates fall by exactly Delta (`NLo -= Delta`, `NHi -= Delta`);
- J entries of the pending USDC it removed fall by exactly `s_p x U x T / PPM`.

Detached (non-member) rolling LPs and clipped LPs follow v1.

**Claims** (proved in `P3B0C_DETACH_AND_DUST.md` section 1):
1. A counter-asset-only exit has `Delta = 0` and never detaches.
2. Rounding can only make a member detach when its exact slack lies within `c_o + 1` fp of Delta, while Delta is a
   multiple of 9e17 fp (one raw USDC). The effect is only on the exiting LP, and only toward detaching.
3. A member that stays keeps F* >= b I / P, so it cannot retain funding eligibility beyond its capacity.
4. Existing stakes, cohort vectors and quotes are untouched.
5. Next-boundary capacity falls by exactly Delta.
6. The work is O(the LP's own positions); the hot path is unchanged.

## 3. Ranges replace per-quote explicit stakes (F-4)

**Range.** A detached member's current-epoch position becomes one **range** `(g, b, j)`, where `j` is the number of
quotes funded in cohort g at the detach. A range holds stake `b x sigma_k / P` in every quote of g with funding index
`< j`.

**Valuation**, with S(< j) a prefix sum over funding index < j, and settled meaning settled before the valuation point:

```
usdc  += floorDiv(b x (-S_sigma(< j) + S_rho0_settled(< j)), P)
weth  += floorDiv(b x S_rho1_settled(< j), P)
E     += ceilDiv (b x (S_sigma(< j) - S_sigma_settled(< j)), P)
```

A position is the range with `j` = all quotes of g. Converting position to range at a detach therefore changes no
value and needs no rounding.

**Capacity credits of rolling range holders.** At settlement of quote k (index i in g), the next-boundary aggregates
add `cr_k` times `D(k)`, where `D(k)` is the sum of b over rolling range holders of g with `j > i` (a suffix sum).

**Leavers** convert every position to a range `(g, b, j = quotes funded in g so far)`.

**Leaver release** (replaces v1 per-quote release): one call releases all of the leaver's ranges.
- **When:** at least RELEASE_AFTER after the full exit.
- **Rejected** if any quote in any of its ranges is still reserved (not filled and not settled): lapse or fill it
  first.
- **Pays** for each range `floorDiv(b x VO(< j), P x T)` raw of the counter asset, where VO is the prefix sum over
  filled, open quotes of `v_k = floorDiv(a_k x T x P, Bhi_k)`, fixed at fill.
- **Then** the range is finalised into own balances (its contribution and settled results so far) and removed. Each
  released quote's released base grows by b: `rel(k)` = suffix sum over the cohort's released j > i.
- **Remaining pool** of quote k at settlement: `a - ceilDiv(rel(k) x v_k, T x P)`. Remaining funders' result per unit
  uses `Bk = Bhi_k - rel(k)`.

This matches rule X's engine, which releases a leaver's filled commitments together after RELEASE_AFTER, and
reservations live at most 600 s.

**Data-structure obligation** (prototype, not part of the rule): prefix and suffix sums over funding index in
O(log m) per update and query; historical prefix values (as of a past boundary) in O(log m log h), for realization.
Cohorts with no range need none of it: before a cohort's first detach every settled quote has index below any future
j.

## 4. Open-quote list (F-6)

Each open quote stores its index in its cohort's open list. Removal swaps the last entry in and updates its index:
O(1). Rejected:
- a removed or unknown index;
- a second settlement;
- a quote key reused after settlement.

## 5. Deposit lots (F-5)

- Lots are kept in expiry order. A lot with `expiry <= t` is pruned (it no longer affects any floor) by any deposit,
  exit or lock, and by a permissionless `pruneLots`.
- **Provisional cap: 32 live lots per LP.** A deposit that would create a 33rd live lot is refused. Withdrawals,
  settlements, recoveries, realization, releases and pruning never depend on the cap.
- Lots are never merged.
- A deposit of (0, 0) creates no lot and is a no-op.

## 6. Realization and dormant accounts (dormant-LP gate)

**Canonical values.** Unchanged from v1: each boundary's base is `max(0, F)` from boundary values. A position's value
is its base times its cohort's cumulative vector at that boundary; a range's value is its prefix sums at that boundary.

**Work per boundary.**
- Each epoch records the list of cohorts whose vector changed in it (with the cumulative vector after the epoch), and
  which cohorts matured in it.
- An LP's realization per boundary reads that list and only the positions it names.
- The LP's running sums of its floor and ceil terms are updated in place.
- The base comes from the running sums in O(1).
- Positions live in memory during a realization call and are written back once per call.

**Permissionless and resumable.** `realize(o, maxSteps)`:
- any caller;
- at most `maxSteps` boundaries per call;
- the checkpoint is stored after each call.

**Exit path for a dormant LP.** Calls to `realize`, then the exit, which needs the checkpoint at the current epoch. A
matured lock is paid without realization.

**Completion bound.** With S boundaries per call and calls at least once per interval Delta_t, the boundaries left
after n calls are at most `K0 - n x (S - ceil(Delta_t / E))`. Completion is guaranteed whenever `S > Delta_t / E`.

**Practicality criterion, fixed before measurement.** DORMANT LP WITHDRAWAL LIVENESS passes only if all of these hold:
1. Every combination of inactivity in {1, 7, 30, 180} days and E in {300, 900, 3,600} s completes in **at most 64
   calls of at most 15M gas each**.
2. Every combination with E >= 900 s or inactivity <= 30 days completes in **at most 10 such calls**.
3. Completion is guaranteed by the bound above.
4. No funds are trapped.

The criteria are measured with every epoch active and quotes open across epochs.

## 7. Residual (dust) ownership

**Classes of value:**

| Class | Owner | Status |
| --- | --- | --- |
| (i) Unallocated capacity: an LP's formula above its floored base, or above its funded share | The LP: these are its own tokens, never moved | Owned |
| (ii) Funded assets: open pools, and every LP balance | Their stake holders, through per-unit records | Owned |
| (iii) Unattributed residual: holdings minus pools minus LP balances | — | **Owner required** |

Class (iii) arises from rounding contributions up against `Blo` and results down against `Bhi`, and from per-term
floors. v2 does not sweep it to any treasury, curator, keeper or adapter.

**Obligation for P3B-0c:** show either a rule that assigns every unit of class (iii) to LPs, computable without
visiting all LPs, or the smallest counterexample showing that no such rule exists for B-E.

## 8. Deposits of the smallest sizes

There is no minimum deposit.
- A deposit of 1 raw USDC is accepted: capacity `0.9 x T` fp.
- A deposit that leaves an LP's formula <= 0 (a clipped LP's top-up) is accepted as tokens and does not rejoin.
- A counter-asset-only deposit adds tokens and no capacity.

Each non-zero deposit stores one lot and, if it contains USDC, one pending entry, which disappears at activation.

## 9. Changes from rule X after v2

- v1 changes 1, 3, 4 and 5 stand.
- Change 2 is narrowed by section 2: only exits that cut into the LP's committed epoch capacity detach.
- **Change 6:** a quote larger than the cohort's base sum is refused (A2), and so is funding above 2^40 per-unit
  capacity (A3).
- **Change 7:** live lots per LP are capped at 32 (provisional). Rule X has no cap.
- **Leaver release** releases all filled commitments at once, which rule X's engine already does.

## 10. Verdict gates

| Gate | Passes when |
| --- | --- |
| ACCOUNTING INTEGRITY, ORIGINAL FUNDER ATTRIBUTION, LP-COUNT-INDEPENDENT HOT PATH | As in P3B-0b, re-run on v2 |
| OPEN-QUOTE LIVENESS | No operation iterates over open quotes. Measured flat or logarithmic at 1, 10, 49, 100, 400 and 1,000 open quotes |
| DORMANT LP WITHDRAWAL LIVENESS | The section 6 criterion |
| DUST OWNERSHIP AND SAFETY | Backing (dust >= 0) **and** section 7's ownership obligation met |
| READY FOR ECONOMIC PREREGISTRATION | Only if every gate passes |

## Amendments

### Amendment 1 (2026-11-30, during P3B-0c model checks): a member's exit adjustments are restored when it changes state

**Problem.** Section 2 lowers the next-boundary aggregates by Delta when a member stays after an exit. If the same
member later changes state in the same epoch (detach, clip, leave), v1 section 9.3 removes its member contribution and
adds its new one: a detached LP's PR entry is its formula after every exit so far. The earlier Delta adjustments then
count twice, and Bhi falls below the members' base sum. Randomized seed 22 failed I-3 by exactly one such Delta
(1,771.2 raw units).

**Amendment.** Each member keeps the sum of the Delta it removed in the current epoch. When it leaves membership
mid-epoch, that sum is added back to `NLo` and `NHi` before its new contribution is added. Nothing else changes.

**Same amendment, second case** (randomized seed 23). A member that detaches turns its current-epoch position into a
range. Settlements of quotes in that range earlier in the epoch credited the member through the per-unit capacity I,
not through the next-boundary accumulator N. The LP's credit baseline (v1 section 9.3) is therefore reset to the new
range's credits at the detach, so a later state change does not remove credits that N never received.

### Amendment 2 (2026-11-30, during the P3B-0c arithmetic proof): bound on a recycle's per-unit result

**Problem.** Section 1 states that per-unit values are below 2^219. The result per unit of a recycle is
`floor(back x T x P / Bk)` with `Bk = Bhi_k - rel(k)`. When nearly every funder of a quote has been released, Bk can
be tiny while `back` (bounded only by A1) is not. In-kind recovery is always bounded: the remaining counter asset
shrinks with Bk.

**Amendment (A5).** A recycle whose result per unit would reach 2^200 is rejected before any state change. The quote
stays filled and can be settled by terminal recovery in kind, which A5 never blocks. No other operation changes.
