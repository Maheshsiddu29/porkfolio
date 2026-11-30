# P3B-0b: floors-with-dust rounding and sybil fragmentation

Date: 2026-11-30. Rule: `P3B0B_EPOCH_SPEC.md` section 11 (version 1, amendment 1). **No rounding policy is approved
for production.** This document answers the brief's Phase 3 questions for that research rule, with measurements from
`simulations/p3b0b/be_check.py` (every operation of 19 scenarios and 2,000 random sequences) and
`simulations/p3b0b/be_stress.py` (`docs/engineering/data/P3B0B_STRESS.json`).

**Verdict: DUST SAFETY: PASS (research rule).**
- Dust is non-negative after every operation in every run.
- It is physically held.
- It funds nothing and is credited to no LP.
- No LP is ever credited above its exact entitlement.
- Quote size is never reduced below the request.
- No LP was found able to gain from rounding.

## 1. The rule in one paragraph

LP entitlements are kept in fixed point (1 raw unit = 1e18 fp). Quotes are split by per-unit ratios against the
cohort's proven base-sum bounds:
- contributions per unit `sigma = ceil(q / Blo)`, against the lower bound;
- results per unit `rho = floor(pool / Bhi)`, against the upper bound.

Every LP valuation term floors balances and ceils commitments. Payouts are whole raw units from the LP's floored
balance, and the fp remainder stays with the LP. There is no largest-remainder scan. What no LP is credited with is
**dust**: holdings minus open pools minus LP balances.

## 2. The brief's questions

| Question | Answer | Evidence |
| --- | --- | --- |
| **Who owns the dust?** | A designated non-LP **dust account**: the residual of the vault's holdings over every LP balance and open pool. It is not an LP: it never funds a quote, never counts as capacity or reserve backing, and has no withdrawal path in spec v1 | Spec section 11 |
| **Is dust physically funded?** | Yes. It is defined as tokens the vault holds and no LP is credited with. Proof P2 (`P3B0B_ACCOUNTING_PROOF.md`): contributions round up against a lower bound, results round down against an upper bound, balances floor. So the sum of LP balances never exceeds holdings minus pools. There is no seed and no unfunded credit | Dust >= 0 after all 248,982 random operations and every scenario; the same identity is checked exactly in the Solidity prototype on 27 fixtures |
| **Must executable quote size decrease?** | No. A quote moves exactly q raw. The only effect is at the capacity limit: the largest admissible quote is at most **1 raw unit** below the exact capacity, because a quote using the exact last unit is refused | Stress: exact capacity 682,000,000 raw, largest admitted 681,999,999 (0, 10, 200, 2,000 and 10,000 sybils); S5 |
| **How are proceeds attributable to dust assigned?** | Dust never funds, so no result is attributable to it as a funder. Three things fall to it: the members' over-contribution beyond q (it stays in the vault when the quote is funded), the part of each result not credited because results are normalized by Bhi, and the fp parts lost to floors. It is not a share in any quote | Spec sections 7, 11 |
| **Does sybil fragmentation cause quote starvation?** | No, at any tested size. Each extra LP widens the bounds by about C fp units per boundary (C about 2 x open cohorts + open quotes + 3). Funding is refused for bounds only if Blo <= 0, which needs members whose average base is below about C fp units (about 1e-17 raw). Any LP holding 1 raw unit has a base of 9e17 fp | Table, section 3 |
| **How is dust settled and recovered?** | Not in spec v1. It accumulates in the vault: USDC dust after the scenarios is 4 to 1,553 fp, and 5.4e6 fp (5.4e-12 raw) with 10,000 sybils over 20 epochs. A recovery path (for example a governed sweep of exactly holdings minus pools minus LP balances) would be a production decision | Section 3 |
| **Can LPs manipulate rounding through deposits, exits or epoch boundaries?** | No gain path was found (section 4). Every rounding an LP is subject to is against it. Its own extra realizations change nothing. Splitting into many accounts costs the splitter. The epoch boundary changes timing, which is an economic question, not a rounding one | Checked after every operation: no LP's floored balance exceeds its exact B-E balance; realization-frequency independence on every run |

## 3. Measurements

### 3.1 Sybil fragmentation

`be_stress.py`, epoch 100 s, 20 epochs:
- one honest LP with 1,000 USDC plus n sybils of 2 raw USDC each;
- each epoch, a 200 USDC quote (alternately +/-10%) and a 1-raw quote.

| Sybils | LPs | Refused | Bound width / base sum | Over-contribution (sum / Blo - 1) | Dust (raw USDC) | Honest LP minus exact (raw) | Largest quote minus exact capacity (raw) |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 0 | 1 | 0 | 3.3e-25 | 1.6e-25 | 6.4e-16 | -6.4e-16 | -1 |
| 10 | 11 | 0 | 3.1e-24 | 1.5e-24 | 6.1e-15 | -5.9e-15 | -1 |
| 200 | 201 | 0 | 5.5e-23 | 2.6e-23 | 1.1e-13 | -1.1e-13 | -1 |
| 2,000 | 2,001 | 0 | 5.5e-22 | 2.6e-22 | 1.1e-12 | -1.1e-12 | -1 |
| 10,000 | 10,001 | 0 | 2.7e-21 | 1.3e-21 | 5.4e-12 | -5.3e-12 | -1 |

**Tiny-only cohorts** (every LP holds 2 raw USDC; 11 and 1,001 LPs):
- relative width 1.3e-16, over-contribution 6e-17;
- no refusal;
- largest quote 0.8 raw below exact (exact capacity is not an integer).

**Randomized sequences:** the largest relative width over 248,982 operations was 1.2e-7, and the largest
over-contribution 6.2e-8. Both occur in cohorts whose whole base is a sub-raw remainder (an LP left with a fraction of
a raw unit after losses). There the absolute amounts are fractions of an fp-scaled raw unit.

### 3.2 One-unit precision (S7)

LPs hold 5, 4 and 4 raw USDC (capacities 4, 3, 3), with 1-raw and 9-raw quotes:
- conservation is exact and dust is 11 fp;
- the exact reference agrees within $8.7e-24.

Rule X gives a remainder unit to one LP (largest remainder). B-E gives every LP its exact fp share and leaves
sub-fp dust; no LP receives a whole unit it did not fund.

## 4. Manipulation analysis

| Lever | Effect | Can it produce a gain? |
| --- | --- | --- |
| Many small accounts (sybils) | Each account is rounded against itself, so the splitter loses up to about C fp per account per boundary, plus up to 1 raw unit per payout. Honest LPs over-contribute by the bound width: 1.3e-21 relative at 10,000 sybils | No. Cost to the attacker: one deposit per account (the spec has no minimum deposit; a production design should have one) |
| Exit or claim timing | Payouts floor to raw units, and the fp remainder stays with the LP: payout timing loses nothing beyond the floor and gains nothing. Realizing more or less often changes nothing (I-7) | No |
| Deposits just before a boundary | A deposit made at least 12 s before a boundary is active from it, and one made later only from the next boundary (S12). Choosing when to join is timing, not rounding | Not a rounding gain; the timing exposure is for the economic evaluation |
| Exits that land the formula at zero | Rounding can decide whether a tiny exit pays anything. Under change 2 that decides whether the LP is detached for the rest of the epoch (finding F-2). The LP controls this only for itself; others are affected only through the capacity the LP withdraws, as with any exit | No rounding gain; an economic sensitivity (F-2) |
| Base rounding | Bases floor (at most C fp below exact). Exposure is reduced in both directions, gains and losses alike | No systematic gain |

## 5. What is not settled

- **Dust recovery** (who may sweep it, when, and whether it should be rebated to LPs): a production decision.
- **Minimum deposit and live-lot cap**, against cheap sybils and O(lots) exits (finding F-5).
- **Whether fixed point 1e18 per raw unit is the right scale.** It keeps every measured rounding effect below 1e-11
  raw unit per LP. A production version would also need the overflow analysis of finding F-7.
