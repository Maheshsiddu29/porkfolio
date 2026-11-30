# P3B-0b: B-E accounting proof and adversarial evidence

Date: 2026-11-30. Branch `impl/p3b0b-epoch-batched`, from the P3B-0 head `175e539`. The rule under test is
`P3B0B_EPOCH_SPEC.md` version 1 (committed `61eed81` before any model code) with amendment 1 (current file sha256
`2b033b8c...`).

B-E is **not** rule X (spec section 14). Everything here concerns B-E's own rules: whether they conserve value,
attribute every quote to its original funders, and can run without visiting LPs. No economic evaluation was done.

## 1. Verdicts

| Verdict | Result | Basis |
| --- | --- | --- |
| ACCOUNTING INTEGRITY | **PASS** | Section 3 (P2, P3, P4, P7). After every operation of 19 scenarios, 2,000 randomized sequences (248,982 operations) and sybil stress up to 10,001 LPs: conservation, dust >= 0, the base-sum bounds, the members' exact 90% limit, and no LP credited above its exact entitlement. The Solidity prototype equals the model exactly on 27 fixtures |
| ORIGINAL FUNDER ATTRIBUTION | **PASS** | Section 3 (P5). A late LP's outcome is identical whether the earlier quote gained or lost 20% (S1). Six settlement orders give identical results (S2). The indexed model stays within $0.0000425 per LP of the independent exact reference, which stores every stake explicitly, in every sequence without a discrete divergence. The 15 divergent sequences start at a payout threshold, not a misattribution (section 4.3) |
| LP-COUNT-INDEPENDENT HOT PATH | **PASS** | Section 3 (P1). Fund, fill and settle never read an LP record (checked by swapping the LP table for a guard during every such call). Solidity gas is flat from 1 to 1,000 LPs and with 1,000 sybils. Settlement scans its cohort's open-quote list: O(open quotes), not O(LPs) (finding F-6) |
| WITHDRAWAL AND ROLLOVER LIVENESS | **FAIL** (as specified in v1) | Rollover is O(1) and realization is bounded per call and chunkable. But an exit or lock by a member converts its current-epoch position into one explicit stake per open quote of the epoch, in one call: O(open quotes), 7.8M gas at 100. The spec has no bound on open quotes. Exits also read every deposit lot ever made: O(lots), 1.27M gas at 400. Both are fixable without changing entitlements (section 5), but neither fix is specified or tested |
| DUST SAFETY | **PASS** (research rule, not approved for production) | `P3B0B_ROUNDING_AND_SYBIL_ANALYSIS.md` |
| READY FOR ECONOMIC EVALUATION | **NO** | `P3B0B_DECISION.md` |

## 2. Starting point verified

**P3B-0 branch `175e539`** (clean working tree), reproduced:
- the probe output (`P3B0_PROBE.json`) is byte-identical on rerun;
- the 12 counterexample tests and the 60,148-record differential pass;
- the isolated gas benchmark gives identical numbers.

No P3B-0 claim needed correction. The B-E sketch in `P3B0_ARCHITECTURE_DECISION.md` section 3 left four things open,
which the specification now fixes:
- base-sum bounds instead of an exact sum;
- removal of clipped LPs from aggregates;
- the 12 s rejoin window;
- the clip-test boundary (amendment 1).

## 3. Proof obligations and why they hold

Notation from the specification: fp balances, cohort per-unit vectors `(dU, dW, Eg)`, `sigma_k`, `rho_k`, bounds
`[Blo, Bhi]`.

### P1. The hot path visits no LP (I-8)

`fund` reads and writes:
- the current cohort (`Blo, n, dU, Eg`, open list);
- one `dV` entry;
- the new quote record;
- two counters.

`fill` touches the quote and the holdings.

`settle` touches the quote, its cohort, one `dV` entry, the counters, and the accumulators `NLo/NHi` (through the
cohort's rolling bounds `Rlo/Rhi` and the quote's explicit-holder base `D_k`).

None reads an LP. `be_check.py` swaps the LP table for an object that raises on any access during every
fund/fill/settle call, over every scenario and random sequence. The Solidity measurements are flat from 1 to 1,000 LPs
(`P3B0B_GAS_BENCHMARK.md`).

Rollover:
- computes the next cohort's bounds from the ending cohort's bounds and per-unit capacity, the accumulators, and at
  most two activation buckets;
- reads no LP.

### P2. Conservation and non-negative dust (I-1, I-2)

**Funding.** `sigma_k = ceil(q T P / Blo)` with `Blo <= sum_o b_o` (P3), so the members' exact contributions are
`sum_o b_o sigma_k / P >= q T`. Each LP's balance carries `-b_o sigma_k` inside `floor(b_o dU / P)`, floor rounding
toward minus infinity, so the LPs' balances fall by at least q x T in total. The quote holds exactly q, and the
difference stays in the vault as dust.

**Settlement.** `rho_k = floor(pool T P / Bk)` with `Bk = Bhi_k - released >= sum of the remaining funders' bases`, so
the funders' exact shares are at most the pool. Their balances floor the shares again.

**Leaver release.** Pays `floor(pool b / Bk)`:
- this is at most the leaver's exact share;
- the remaining funders' per-unit result is computed with `Bk - b`, still an upper bound;
- so released part plus remaining shares is at most the pool.

**Exits, locks, completions, claims.** Move whole raw units out of the LP's own floored balance. The fp remainder
stays recorded for the LP.

Hence after every operation:

```
holdings x T - open pools x T - sum of LP fp balances  >=  0      (per asset)
```

Tested after every operation, everywhere: the minimum dust was 0 or positive in every run. At the end of the
scenarios, USDC dust is 4 to 1,553 fp (at most 1.6e-15 raw); counter-asset dust is at most 3.2e8 fp (3.2e-10 raw).

### P3. The base-sum bounds (I-3)

**Claim.** At every moment, `Blo_e <= sum of current members' bases <= Bhi_e`.

**Per LP.** Every LP's accounted formula F differs from its exact formula F* by `F* - c_o < F <= F*`. Each of the
`c_o - 1` floor or ceil terms errs by less than one fp unit with weight below 1, plus the final floor. The base is
`max(0, F)`.

**Induction over boundaries.** A rolling LP's exact formula at the next boundary is one of:
- (member) `b I_end / P + r + cross credits`, with residue `r in [0, C)`;
- (detached or rejoining) its F at the event plus credits since;
- (joining) its F plus exact activations.

The rollover sums exactly these, with:
- `floor` and `ceil` on the products;
- `n x C` added to Bhi for the residues;
- `n' x C'` subtracted from Blo for the next bases' rounding;
- exact activations;
- removals of exact per-LP amounts when an LP changes state mid-epoch. A member's base leaves both bounds; its credits
  this epoch leave NLo by their ceil and NHi by their floor. The `credx` baseline prevents removing the same credits
  twice.

**Clipped LPs and leavers** are removed from the aggregates altogether (R and D links). This is the reason clipped LPs
rejoin only on request: carried with a negative formula, they would make Blo arbitrarily loose.

**Tested** after every operation (the harness realizes every LP, which changes no entitlement, P6):
- largest relative width `(Bhi - Blo) / sum`: 1.2e-7;
- largest over-contribution `sum / Blo - 1`: 6.2e-8.

Both occur in cohorts whose total base is a tiny fraction of a raw unit. Above 1 raw unit per LP, the measured widths
are 1e-26 to 3e-21 (`P3B0B_ROUNDING_AND_SYBIL_ANALYSIS.md`).

### P4. The individual 90% limit (I-4)

**Admission** requires `sigma_k <= I_lo`, so a member's exact capacity `b I / P` stays >= 0 through every funding.

A member's exact formula is `F* = b I / P + r + (credits >= 0) >= 0`. That is exactly `E <= u (un + E)` on its exact
B-E position, with pending deposits not counted (stricter than rule X).

**Tested:** every member's exact F* >= 0 after every operation. An LP's floored balances are never above its exact
ones, and its ceiled commitment never below. So the accounted position is no more exposed than the exact one.

### P5. Attribution to original funders (I-5)

**Funding.** The funders of quote k are exactly the members of cohort g(k) at k's funding time:
- members are fixed for the epoch except removals (detaches);
- deposits made during the epoch activate only at a boundary.

Each member's stake is `b_o sigma_k / P`.

**A member that detaches** turns its stakes in the current cohort's open quotes into explicit records `(k, b_o)`.
They settle with the same per-unit `rho_k`.

**Settlement** of k changes only cohort g(k)'s vector, one `dV[g(k)][cur]` entry and the accumulators. Sums commute,
so the order in which quotes settle cannot change any LP's result.

**Evidence:**
- **S1:** LP 3 joins after quote 1 is funded. Its final state is identical (2,000 USDC, the same base) whether quote 1
  returns +20% or -20%; the funders' states differ.
- **S2:** five overlapping quotes over two epochs, settled in six different orders (including fully reversed): every
  LP's final state is identical across orders and within $1.1e-23 of the exact reference.
- **Exact reference:** `be_ideal.py` keeps every stake explicitly and pays each settlement pro rata to the stakes, with
  no index. Over all 2,000 sequences without a discrete divergence, the largest per-LP difference is $0.0000425. A
  misattribution (P3B-0's IN index gave late joiners +$474 to +$820) would show as differences of the size of the
  quotes' results.

### P6. Realization-frequency independence (I-7)

Realization only:
- advances position vectors by recorded epoch increments;
- computes each boundary's base from boundary values;
- converts settled explicit stakes and matured positions with the same floor terms the valuation uses.

So the result does not depend on when, or how often, an LP is realized. Every scenario and random sequence runs twice,
with LPs realized only by their own events and with every LP realized after every operation. All LP states and the
cohort bounds are identical at the end.

### P7. No double use (I-6)

Rejected and tested:
- funding a key twice;
- filling twice;
- lapsing a filled quote;
- recycling or recovering an unfilled one;
- settling twice;
- releasing by a non-leaver, twice, or before eligibility;
- completing early or twice;
- claiming for a non-leaver.

See S10 and S11, plus 39,868 rejected calls in the random sequences. Every outcome kind matches between the model and
the prototype (27 fixtures).

## 4. Adversarial evidence

### 4.1 Scenarios (`be_check.py`, epoch 100 s, all operations after the initial lots expire)

| Scenario (brief item) | Ops | Result |
| --- | ---: | --- |
| S1 late entry after a profitable (or losing) quote | 9 + 9 | Late LP identical under +20% and -20%; vs exact $9e-24 |
| S2 overlapping quotes, any settlement order (6 orders) | 20 each | Identical across orders; vs exact $1.1e-23 |
| S3 exits across epoch boundaries (detach mid-epoch, lock before a boundary, cross-epoch settlement) | 14 | Invariants hold; vs exact $2e-6 (one raw-unit payout floor) |
| S4 losing quote (-50%) then a new deposit | 11 | Same-epoch loss lowers capacity at once; the deposit activates at the next boundary |
| S5 individual risk-cap exhaustion | 11 | A quote of exactly the remaining capacity is refused (conservative rounding); a quote 1 raw smaller is admitted (finding F-3) |
| S6 tiny deposits and sybil fragmentation (10 and 200 sybils of 2 raw) | 21, 211 | Over-contribution 2.8e-18; vs exact $1.2e-21 |
| S7 rounding at one-unit precision (capacities 4/3/3 raw, 1-raw quotes) | 13 | Conservation exact; vs exact $8.7e-24 |
| S8 epoch rollover with pending commitments (quotes open across 3 boundaries, recovery in kind) | 16 | Deferred cross-epoch credits; vs exact $4.8e-23 |
| S9 withdrawal maturity during settlement | 11 | Completion at the settlement second pays exactly the locked amounts |
| S10 double-commit and double-release attempts | 15 | All 7 attempts rejected |
| S11 leaver release, clip, poke, rejoin | 16 | Clipped LP does not fund until poked (change 4); second release rejected |
| S12 activation window (deposits 11 s and 12 s before a boundary) | 7 | 12 s: active at that boundary; 11 s: at the next |

### 4.2 Randomized sequences

2,000 seeds, 248,982 operations, 3 to 7 LPs each:
- deposits from 1 raw to 3e9 raw;
- quotes from 1 raw to 2e9 raw;
- results from 0 to about 30x;
- exits, locks, completions, pokes, releases, claims;
- time jumps of an hour or a day.

Of these operations, 10,320 were refused (capacity) and 39,868 rejected (invalid). No invariant failed.

### 4.3 Divergences from the exact reference (explained, not hidden)

15 of 2,000 sequences differ from the exact reference by more than $0.001. The largest is $10,112.51 (seed 872).

**14 start at a payout threshold.** An exit or lock pays a positive amount in one book and zero in the other:
- The two books' balances differ by sub-raw rounding. The indexed model's floored balance is up to about 1 raw unit
  below the exact one, and its headroom for the lot floor differs accordingly.
- So the "nothing to pay" threshold falls on different sides.
- Under change 2 of the specification, any paid exit or lock detaches the LP for the rest of the epoch.
- From then on the books apply the same rules to different states.

Example, seed 1932: a 1-ppm counter-asset exit pays 12,886,597 wei in the indexed model and nothing in the reference.
The LP (base 646M raw) then funds nothing for the rest of the epoch in one book only.

Seeds 731, 872 and 1566 add a harness artifact: a lock created in one book only shifts every later request id, so
later completions refer to different requests.

**One (seed 357, $0.003)** has no discrete divergence: a headroom-scaled partial exit paid a few raw units more in one
book. That is continuous rounding.

None of these is a conservation or attribution error. Each book is internally consistent and satisfies every
invariant. They show **finding F-2**: B-E's change 2 detaches an LP on any paid exit, even of the counter asset (which
does not affect capacity) or of a dust amount. This is harsher than rule X and makes outcomes threshold-sensitive.

### 4.4 Solidity prototype

`test/model/P3B0bEpochLedger.sol` (21,340 runtime bytes, test-only) replays all 27 fixtures:
- 19 scenarios;
- 8 random sequences, 994 operations.

The fixtures come from the model. The test requires equality of:
- every operation's result kind and outputs (sigma, rho, exit, lock, completion, release and claim amounts, poke
  result);
- every LP's status, base, fp balances and payouts;
- the current cohort's bounds and member count;
- holdings and dust.

All 13 replays pass. A negative control shows that one fp unit in an expected balance, or one raw unit in a recorded
exit, fails the replay.

## 5. Findings

| Id | Finding | Severity for the next step | Fix (not done) |
| --- | --- | --- | --- |
| F-1 | Spec v1 section 4.1 did not say which boundary's pending deposits count in the clip test. Found by seed 279; **amendment 1** (next boundary) | Resolved | — |
| F-2 | Change 2 detaches an LP on any paid exit or lock: counter-asset-only exits, 1-ppm exits. An LP loses its exposure for up to one epoch, and outcomes become sensitive to sub-raw rounding at the zero-payment threshold | **Economic**: decide before an evaluation | Keep a member that exits when its remaining formula covers its epoch capacity, with an exact O(1) adjustment of the next-boundary aggregates (`U x / PPM` per raw USDC paid). Argued, not specified or tested |
| F-3 | A quote of exactly the remaining capacity is refused; the largest admissible quote is at most 1 raw unit below exact capacity | Accepted rounding cost | — |
| F-4 | Exit and lock by a member convert its current-epoch position into one explicit stake per open quote of the epoch, in one call: O(open quotes), 7.8M gas at 100; open quotes per epoch are unbounded in v1 | **Liveness FAIL** | Represent a detached member's stakes as (cohort, base, funding-index limit), with per-cohort prefix sums over funding order for results and credits: O(log m) per detach and per settlement. Entitlement-neutral; not specified or tested. Or cap open quotes per epoch (an economic rule) |
| F-5 | Lots are never pruned; an exit reads every lot ever made: O(lots), 1.27M gas at 400 | Liveness | Prune expired lots, and cap live lots (P3A AD-3). Entitlement-neutral apart from the cap |
| F-6 | Settlement removes the quote from its cohort's open list by a linear scan: O(open quotes in the cohort), 378k gas at 100 | Hot path O(m), not O(LPs) | Index map (O(1)) |
| F-7 | The prototype multiplies some values in int256 with checked arithmetic (reverts on overflow); safe for the magnitudes tested (bases up to about 3e27 fp) | Prototype only | 512-bit products or stated magnitude limits in a production design |
| F-8 | During modeling, the first version valued a new base with changes made after its boundary. It was caught by I-3 on the first scenario and fixed before any commit (strict boundary valuation) | Resolved | — |

## 6. Reproduction

```
python3 -I -B simulations/p3b0b/be_check.py 2000     # ~100 s; writes P3B0B_CHECK.json and the fixtures
python3 -I -B simulations/p3b0b/be_stress.py         # ~60 s; writes P3B0B_STRESS.json
cache/p3b0/mt.sh --match-contract P3B0bEpochLedgerTest -vv
cache/p3b0/mt.sh --match-contract P3B0bGasBench --isolate -vv
```

`cache/p3b0/mt.sh` builds only `test/model/[CP]*`. The full suite: `forge test`.
