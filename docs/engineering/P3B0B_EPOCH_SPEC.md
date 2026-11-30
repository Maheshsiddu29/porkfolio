# P3B-0b: B-E research specification (epoch-batched compounding)

**Status:** prospective research specification, version 1, written on 2026-11-30 before any B-E model or prototype
code. This file is immutable once committed. Corrections go in a dated amendment section at the end; earlier text is
never edited.

**B-E is not rule X.** It is a different entitlement rule, designed so that quote funding and settlement do not visit
LPs. Section 14 lists every difference from the frozen rule X (`claims.py` at `2778d87`, P2-6). No result here is an
economic evaluation. No rounding policy is approved for production.

## 1. Scope

| In scope | Not in scope |
| --- | --- |
| One vault; one funded asset (index 0, USDC in the research); one counter asset (index 1) | Two-asset funding |
| Quotes funded at request, filled once in full, settled by recycle, lapse or terminal recovery (as in rule X) | Partial fills |
| Deposits, instant exits, queued exits (locks), completion, leaver release, leaver claim | Transfers between LPs (P3A AD-4: non-transferable accounts) |
| 86,400 s deposit lots with the rule-X value floor | Fees, guarantees, lending, yield adapters |
| Floors-with-dust rounding (section 11), as a research rule | Any production rounding approval |

## 2. Units and parameters

| Symbol | Meaning | Value in this research |
| --- | --- | --- |
| raw | Token's smallest unit | — |
| `T` | Entitlement fixed point: 1 raw unit = `T` entitlement units (fp) | 1e18 |
| `P` | Scale of per-unit-of-base ratios | 1e36 |
| `U`, `PPM` | Utilization cap u in ppm, and 1e6 | 900,000; 1,000,000 |
| `E` | Epoch length, seconds | Parameter (the prototype uses 3,600; evaluation grid to be preregistered later) |
| `DELAY` | Minimum time from a join or deposit request to its activation boundary, seconds | 12 (rule X's activation delay) |
| `TENURE` | Deposit-lot holding period, seconds | 86,400 |
| `EXIT_MATURITY` | Queued-exit maturity, seconds | 3,600 |
| `RELEASE_AFTER` | Leaver release eligibility after a full exit, seconds | 3,600 |
| `PX` | Reference values for the lot floor, per raw unit | (1e18, 3e9), as in rule X |

**Rounding helpers.** `floorDiv(a, b)` rounds toward minus infinity. `ceilDiv(a, b)` rounds toward plus infinity
(b > 0). Every rounding in this specification is chosen so that an LP never receives more than its exact rational
entitlement under B-E (section 11).

## 3. Epochs, boundaries and activation

- Epoch index: `epoch(t) = floor(t / E)`. Boundary of epoch e: `e * E`.
- An epoch is **active** once some vault operation occurs in it. The vault keeps a linked list of active epochs.
- Epochs with no operation have no state. Nothing an LP is entitled to changes in them: no quote is funded or
  settled.
- **Rollover.** The first operation in a new active epoch e' first rolls the vault over from the previous active
  epoch e (section 9). Cost: O(1) plus at most two activation buckets.
- **Activation epoch** of a request made at time t: `act(t) = ceil((t + DELAY) / E)`, the first boundary at least
  `DELAY` seconds later.

## 4. LP states and transitions

| State | Funds quotes in the current epoch | Base at the next boundary |
| --- | --- | --- |
| **member** (of the current epoch) | Yes, with base b | Yes (rolls automatically) |
| **detached** | No | Yes (rejoins automatically at the next boundary) |
| **joining** (from epoch a) | No | Yes, from epoch a |
| **clipped** | No | No, until a rejoin request (own event or permissionless poke) |
| **leaver** | No | No; its entitlement is claimable by anyone on its behalf |
| **idle** | No | No (no capital) |

"Rolling" means member, detached, or joining with a <= next boundary.

### 4.1 Transitions

**Deposit** of (d0, d1) raw at t:
- Tokens are added to the LP's free balance at once and form a new lot (expiry t + TENURE).
- d0 is pending until boundary act(t). Pending USDC is excluded from capacity, but can be exited.
- If the LP is rolling: its activation adds exactly `U * d0 * T / PPM` fp to the base aggregate of boundary act(t).
- If the LP is idle (no positions or explicit stakes): it becomes joining from act(t).
- If the LP is clipped or a leaver: the deposit is a rejoin request (below), evaluated with d0 included.
- A leaver that deposits stops being a leaver.

**Instant exit** of a fraction (ppm) of the LP's unlocked free tokens at t:
- Paid in raw units, limited by the lot floor exactly as in rule X (section 10).
- If anything is paid, the LP leaves membership:
  - **leaver**, if the fraction is 1e6 and its lot floor is zero;
  - else **clipped**, if its accounted formula F (section 5) is <= 0;
  - else **detached**.

**Lock** (queued exit): locks the limited amounts and moves the LP exactly as an instant exit does (the locked amount
is no longer unlocked).

**Complete**: pays a matured lock. No state transition and no realization needed; the locked amounts were already
outside capacity.

**Rejoin request** (clipped or leaver LP, own event or permissionless `poke`):
- Accepted only if F (with any deposit being made) is > 0.
- Accepted only if t <= boundary(cur + 1) - DELAY. Otherwise the request must be repeated in the next epoch.
- The LP becomes joining from cur + 1.

**Realization** (permissionless, chunkable):
- Brings the LP's checkpoint forward one active boundary at a time (section 9.2).
- Must be complete before any own event, except completion.
- Changes nothing any LP is entitled to. It only caches canonical values (section 12, I-7).

## 5. Capacity and the individual limit

**Canonical valuation** of LP o at time t (or at a boundary), with:
- **positions** (g, b_g): cohort memberships;
- **explicit stakes** (k, b): quote-level stakes created when the LP detached in the epoch that funded k;
- **own** = (own0, own1): its own fp balances.

```
usdc(o)  = own0 + sum_pos floorDiv(b_g * dU_g', P) + sum_expl,settled floorDiv(b * rho0_k, P)
weth(o)  = own1 + sum_pos floorDiv(b_g * dW_g', P) + sum_expl,settled floorDiv(b * rho1_k, P)
E(o)     = sum_pos ceilDiv(b_g * Eg_g', P) + sum_expl,open ceilDiv(b * sigma_k, P)
un(o)    = usdc(o) - locked0(o) - pendingUSDC(o)            (pending = not activated by the boundary in question)
F(o)     = floorDiv(U * un(o) - (PPM - U) * E(o), PPM)        (accounted capacity, fp)
F*(o)    = the same expression with exact rationals in place of every floorDiv / ceilDiv
```

- `dU_g, dW_g, Eg_g` are cohort g's per-unit vector (section 6).
- Primes denote the vector with the LP's released quotes removed (section 10.3).
- Each floor or ceil term errs by less than one fp unit and enters F with a weight below 1. So
  `F*(o) - c_o < F(o) <= F*(o)`, with `c_o = 2 * |positions| + |explicit open| + 1`.

**Base.** At a boundary, a rolling LP's base for the new epoch is `b = max(0, F(o))`, with every deposit activated by
that boundary counted in un.

**Individual limit.** Rule X's 90% rule `E <= u (un + E)` is `F* >= 0`. B-E keeps it exactly, in exact rational
terms, for every member at every moment (proof obligation I-4):
- funding only lowers capacity by alpha times the per-unit capacity;
- admission requires per-unit capacity to stay >= 0;
- every settlement credit is >= 0;
- a member's base never exceeds its F*.

Clipped LPs may exceed 90% through their own exits, as in rule X, but they never fund.

## 6. Cohorts and funding: how a quote identifies its funders

The **cohort** of epoch e is its member set. Per cohort, the vault keeps:

| Field | Meaning |
| --- | --- |
| `Blo, Bhi` | Proven lower and upper bounds on the sum of current members' bases (section 12) |
| `n` | Member count |
| `dU, dW, Eg` | Per-unit vector (P-scaled, signed for dU): USDC per unit of base returned minus contributed; counter asset returned; USDC per unit committed in open quotes |
| `Rlo, Rhi` | After the epoch ends: bounds on the bases of its end-of-epoch members that are still rolling |
| Open quote list and count | Used for detach conversion and maturity |

**Per-unit capacity.** In the current epoch e:

```
I(e) = P + (U * dU_e - (PPM - U) * Eg_e) / PPM
```

with `I_lo = floor` and `I_hi = ceil`. A member's exact capacity is `b * I(e) / P` plus pending deferred credits
(section 8).

**Funding** of quote k for q raw at t, after any rollover. Cohort e = cur.

1. Refuse if `n == 0`, `Blo <= 0`, or `sigma > I_lo`, where `sigma_k = ceilDiv(q * T * P, Blo)`.
2. Otherwise:
   - `dU_e -= sigma_k`, `Eg_e += sigma_k`;
   - the quote stores `(g = e, sigma_k, q, Bhi_k = Bhi_e, pool = [q, 0])`;
   - the quote joins the cohort's open list.
3. No LP is visited.

**Funder identification.** The funders of k are exactly the members of cohort g(k) at k's funding time. Member o's
stake is `b_o * sigma_k / P` fp. This is recoverable from immutable records: the quote's (g, sigma_k), each LP's
base b_o^g, and the time it detached (if it did).

## 7. Fills and settlement in any order

- **Fill:** the reserved q raw leaves the vault and a raw of counter asset enters. Pool = [0, a]. No accounting
  change.
- **Settlement:** recycle (pool = [back, 0]), lapse (pool = [q, 0]) or terminal recovery (pool = [0, a], in kind).
  It may happen in any epoch, in any order.

Settlement of quote k (cohort g), with `Bk = Bhi_k - released_k`:

```
rho_i = floorDiv(pool_i * T * P, Bk)       (per unit of funder base, i = 0, 1)
cohort g: dU += rho_0, dW += rho_1, Eg -= sigma_k        (also added to the table dV[g][cur])
credit per unit  cr_k = (U * rho_0 + (PPM - U) * sigma_k) / PPM   (>= 0; exact rational)
```

Deferred capacity, accumulated for the next boundary:
- If g < cur (cross-epoch): `NLo += floor(Rlo_g * cr_k / P)` and `NHi += ceil(Rhi_g * cr_k / P)`.
- For quote k's rolling explicit holders: `NLo += floor(D_k * cr_k / P)` and `NHi += ceil(D_k * cr_k / P)`.
- If g == cur, members receive the credit through I(e) at once. This is same-epoch compounding, as in rule X.

No LP is visited.

## 8. Proceeds and losses

- A funder's share of a quote's result is `b * rho_k / P` per asset, so proportional to its base, therefore to its
  stake. Losses are results below cost and need no separate rule. Nobody owes more than its stake.
- **Same-epoch compounding:** a quote funded and settled in the same epoch raises every member's capacity through
  I(e) immediately.
- **Deferred compounding:** a quote settled in a later epoch credits its funders' tokens at once (readable, and
  exit-able if unlocked). Its effect on funding capacity waits for the next boundary (change 1, section 14).

## 9. Rollover and realization

### 9.1 Global rollover from active epoch e to the next active epoch e' (O(1) + activation buckets)

```
C(e')  = 2 * (openCohorts + 1) + openQuotes + 1        (bounds every LP's c_o at e')
Slo    = floor(Blo_e * I_lo(e) / P) + NLo + PRlo + sum_{a <= e'} Jsum[a]
Shi    = ceil(Bhi_e * I_hi(e) / P) + n_e * C(e) + NHi + PRhi + sum_{a <= e'} Jsum[a]
n_e'   = n_e + nDetached + nRejoin + sum_{a <= e'} Jcount[a]
Blo_e' = Slo - n_e' * C(e');   Bhi_e' = Shi
cohort e: ended; Rlo, Rhi := Blo_e, Bhi_e; matured when it has no open quote
```

`PRlo/PRhi` hold, for each detached or rejoining LP, its accounted F at its event, and F + c_o. `Jsum[a]` is the
exact activation capacity of boundary a. `Jcount[a]` counts new joiners.

### 9.2 Realization of one LP, one active boundary at a time

At each boundary e' after its checkpoint:
1. Advance each position's vector by `dV[g][e_prev]`.
2. Convert explicit stakes settled before e', and positions in cohorts matured before e', into own balances, with
   the same floor terms.
3. Activate pending deposits with act <= e'.
4. If rolling: base `b = max(0, F)`, then add position (e', b), and the LP is a member of e'.

Each step reads O(|positions|) table entries. A realization of K boundaries costs O(K * |positions|).
|positions| <= cohorts with open quotes + 1.

### 9.3 Status changes mid-epoch (own events)

Before the event, the LP's whole current contribution to the next boundary is removed from the aggregates. All terms
are exact per LP:
- its base from `Blo/Bhi` and `n`;
- its cross credits received this epoch, from NLo (by their ceil) and NHi (by their floor);
- its explicit-holder credits this epoch, likewise;
- its PR entry.

After the event, the new state's contribution is added. Members that detach convert their current-epoch position into:
- own balances, `floorDiv(b * dU_e, P)` and `floorDiv(b * dW_e, P)`;
- explicit stakes, `(k, b)` for each open quote of the current cohort, with `D_k += b` while rolling.

Clipped LPs and leavers also leave R (`Rlo_g, Rhi_g -= b_g`) and D (`D_k -= b`).

## 10. Withdrawals

1. **Instant exit**, exactly as in rule X, on raw values:
   - `unlocked_raw = floor(usdc_fp / T) - locked0`, and the same for asset 1;
   - want = the fraction of unlocked;
   - lot-floor headroom: `h = V(unlocked) + floor(E_fp / T) * PX0 - T_lots(t)`;
   - pay want if V(want) <= h, nothing if h <= 0, else `floor(want_i * h / V(want))`.
   - Committed capital never leaves by exit.
2. **Lock and complete:** locks pay exactly the locked raw amounts at maturity (3,600 s). Completion is independent
   of epochs and of realization.
3. **Leaver release** of quote k (filled, at least RELEASE_AFTER after the full exit), for a leaver with base b in k
   (position or explicit):
   - pays `floorDiv(pool_i * b, Bk)` raw;
   - pool -= part; `released_k += b`;
   - the leaver removes k from its valuation: it keeps the contribution and drops k's commitment and result.
4. **Leaver claim** (anyone may call): pays a leaver's free balance in whole raw units; the fp remainder stays
   recorded.

## 11. Rounding and dust

- Contributions use `sigma = ceilDiv(q * T * P, Blo)` with `Blo <= sum of bases`, so the members' exact
  contributions sum to at least q.
- Results use `rho = floorDiv(pool * T * P, Bk)` with `Bk >= sum of the funders' bases`, so the funders' exact
  shares sum to at most the pool.
- Every LP valuation term floors balances and ceils commitments.
- **Dust** = physical holdings minus open pools minus the sum of LP fp balances. It is owned by a designated non-LP
  **dust account**:
  - it never funds a quote and is never counted as LP capacity or reserve backing;
  - it has no withdrawal path in this specification.
- No dust is credited to anyone without being physically held. Proof obligation I-2: dust >= 0 after every
  operation.
- Executable quote size is never reduced: the quote moves exactly q raw.

## 12. Invariants (proof obligations, tested in P3B-0b)

| Id | Invariant |
| --- | --- |
| I-1 | Conservation, per asset, in fp: holdings x T = sum of open pools x T + sum of LP fp balances (usdc, weth) + dust |
| I-2 | dust >= 0 per asset |
| I-3 | Bounds: at every boundary, Blo <= sum of members' bases <= Bhi |
| I-4 | Individual limit: every member's F* >= 0 at all times |
| I-5 | Attribution: an LP's result from quote k is non-zero only if it was a member of k's cohort at k's funding; it never exceeds b * pool / (sum of funder bases) |
| I-6 | No double use: a stake is settled, released or converted once; a lock is completed once; a quote is settled once |
| I-7 | Realization-frequency independence: realizing any LP at any extra time changes no entitlement |
| I-8 | Hot path: fund, fill and settle read and write O(1) storage independent of LP count; rollover O(1) + activation buckets |

## 13. Complexity targets

| Operation | Target |
| --- | --- |
| Fund, fill, settle | O(1) |
| Rollover | O(1) + <= 2 activation buckets |
| Realization | O(K * W) for K active boundaries since the checkpoint and W <= open cohorts + 1; permissionless and chunkable |
| Exit or lock | O(W + own open explicit stakes + own lots), after realization |
| Complete | O(1) |
| Release | O(1) |
| Claim | O(1) |
| Detach conversion | O(open quotes of the current cohort) |

## 14. The five changes from rule X (and nothing else)

| # | Rule X (frozen) | B-E |
| --- | --- | --- |
| 1 | Settlement returns become capacity at once | Same-epoch quotes: at once. Cross-epoch quotes: tokens at once, capacity at the next boundary |
| 2 | A partial exit, lock or transfer leaves the LP's remaining capacity funding | The LP is detached for the rest of the epoch (rejoins at the next boundary unless clipped or leaving). Transfers are not supported |
| 3 | Deposits activate 12 s later; pending deposits still raise active capacity through min(a, un - pending) | Deposits activate at the first boundary at least 12 s later; pending USDC is excluded from capacity entirely |
| 4 | A clipped LP funds again from the settlement that restores its capacity | A clipped LP rejoins only through its own event or a permissionless poke, from the next boundary at least 12 s later |
| 5 | Floor plus largest remainder, every split exact to the raw unit | Fixed point (1e18 per raw unit) with LP-disadvantaging floors and ceilings, sigma from Blo and rho from Bhi; residual to a dust account |

Supporting mechanical differences:
- leaver payouts are claimable rather than pushed at settlement;
- leaver release pays `floor(pool * b / Bk)` instead of `floor(pool * f / q)`.

Both are consequences of change 5 and of lazy accounting.

## 15. What P3B-0b must show before any economic evaluation

Model and adversarial tests of every invariant in section 12, over the scenarios in the brief. If any invariant fails
in a way that cannot be repaired within this specification, P3B-0b stops and reports it.

## Amendments

### Amendment 1 (2026-11-30, during P3B-0b Phase 2): the clip test counts deposits that activate by the next boundary

**Problem.** Section 4.1 makes an LP clipped "if its accounted formula F (section 5) is <= 0" after an exit or lock.
Section 5 computes un "with pending = not activated by the boundary in question", but section 4.1 does not say which
boundary that is.

Both P3B-0b models read it as the current epoch. Under that reading, an LP whose free USDC is all freshly deposited
(pending) is clipped by any exit, however small, although it rejoins the next boundary with that deposit active. It
then waits for a poke. Rule X never clips such an LP: its capacity counts pending USDC for the 90% headroom.

Randomized seed 279 showed the effect: a 1-ppm exit, plus a 2-fp rounding difference between the indexed model and the
exact reference, flipped detached versus clipped for one LP.

**Amendment.** The clip test after an exit or lock uses F with pending deposits that activate by the next boundary
(cur + 1) counted in un. This is the same evaluation point as the rejoin test of section 4.1. Nothing else changes:
- a detached LP's PR entry still excludes pending deposits;
- its pending deposits still enter through J.
