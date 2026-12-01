# P3B-0c decision: is B-E ready for economic preregistration?

Date: 2026-11-30. Inputs:
- `P3B0C_SPEC_V2.md` (with amendments 1 and 2);
- `P3B0C_LIVENESS_PROOF.md`;
- `P3B0C_DETACH_AND_DUST.md`;
- `P3B0C_GAS_BENCHMARK.md`.

No economic calibration or evaluation was run. No evaluation or holdout data was read.

## 1. Final verdicts

```
ACCOUNTING INTEGRITY:                PASS
ORIGINAL FUNDER ATTRIBUTION:         PASS
LP-COUNT-INDEPENDENT HOT PATH:       PASS
OPEN-QUOTE LIVENESS:                 PASS
DORMANT LP WITHDRAWAL LIVENESS:      FAIL
DUST OWNERSHIP AND SAFETY:           FAIL
READY FOR ECONOMIC PREREGISTRATION:  NO
```

**What P3B-0c fixed** (all under test, model and prototype equal):
- **F-2:** the detach rule is exact. Counter-asset exits never detach; exits covered by slack stay.
- **F-4 and F-6:** no operation iterates over open quotes. Ranges over growing Fenwick trees; indexed open list.
- **F-5:** lots are pruned and capped at 32 live per LP, and withdrawals still work at the cap.
- **F-7:** full-precision products and enforced input bounds, tested at the 2^96 limit.

**Two blocking gates fail.**

1. **Dust ownership, structural to B-E.** The residual left when quotes are normalized by proven bounds is backed but
   unowned. Two worlds with identical global state and the same quote leave different residuals (9 fp apart).
   Attributing it requires the exact sum of members' floored bases, which needs every member: O(N). B-E's
   per-boundary rounding of bases is what makes the hot path independent of LP count, so this cannot be fixed inside
   B-E.
2. **Dormant liveness, a cost result.** Realization costs about 47k gas per active boundary. With short epochs and
   long dormancy, the spec's practicality criterion (fixed before measurement) is not met (section 2). No compression
   preserves exactness: each boundary's base depends on the previous one through a per-LP floor.

## 2. Dormant matrix against the criterion

Calls of at most 13.5M gas (`P3B0C_GAS_BENCHMARK.md` section 4). Criterion: all <= 64 calls; <= 10 calls when
E >= 900 s or inactivity <= 30 days.

| Inactivity | E = 300 s | E = 900 s | E = 3,600 s |
| --- | --- | --- | --- |
| 1 day | 2 | 2 | 1 |
| 7 days | 8 | 4 | 2 |
| 30 days | **31** (> 10) | **11** (> 10; 10 projected at 15M) | 4 |
| 180 days | **181** (> 64) | **61** (> 10) | **16** (> 10) |

The failure does not depend on the 1.5M margin: at the full 15M, four cells still fail (28, 55, 14 and 165 calls).

## 3. Options for the owner (feasibility only, not evaluated)

| Option | Dust ownership | Dormant liveness | Hot path in LPs | Economic change vs rule X |
| --- | --- | --- | --- | --- |
| **B-E v2** (this work) | FAIL (backed, unowned residual) | FAIL for short epochs, long dormancy | O(1) | Seven listed changes |
| B-E v2 with a relaxed dust policy (an explicit, backed residual of measured size) | Policy decision; contradicts the brief's current rule | Unchanged | O(1) | Same |
| B-E v2 with longer epochs or a dormancy limit (for example, LPs inactive beyond H epochs stop rolling) | Unchanged | Could pass; a dormancy limit needs a non-LP-count-dependent removal rule, which section 4.4 of the liveness proof shows is not available | O(1) | New rule |
| **B-V:** bounded independent vaults, exact rule X in each | Exact: integer rule X has no residual | Exact rule X needs no realization history | O(LPs per vault), bounded by a cap | Fragmentation and routing across vaults |
| **C:** off-chain exact computation with on-chain proofs | Exact | Depends on provers and an escape hatch | O(1) on-chain | Admission and exit timing during proof lag |

## 4. Recommendation

- **READY FOR ECONOMIC PREREGISTRATION: NO.** Do not preregister B-E.
- The dust failure is structural. B-E cannot meet the brief's ownership rule without either an O(N) census or giving
  up the bounds that make its hot path O(1).
- The owner should decide one of:
  - **(a)** Relax the dust rule to "backed, bounded, LP-disadvantaging residual, measured and disclosed". Then
    reconsider B-E with a longer minimum epoch or a dormancy policy, which needs its own design.
  - **(b)** Keep the rule. Then return to B-V (exact rule X per bounded vault) as the production path, and C as
    long-term research.
- Engineering recommendation: **(b)**. B-V is the only option measured to meet every integrity requirement exactly
  today; its open question (single-vault funding economics) is an evaluation question, not a correctness one.

## 5. Next actions requiring owner approval

1. Choose (a) or (b) in section 4.
2. If (a): approve a dust disclosure policy and a dormancy or epoch design study (test-only).
3. If (b): approve a B-V preregistration design: per-vault LP cap, routing rule, evaluation on development and
   validation worlds only.
4. Review spec v2 amendments 1 and 2, and the P3B-0b amendment 1 review.

## 6. Validation record

| Command | Result |
| --- | --- |
| `python3 -I -B simulations/p3b0c/be2_check.py 2000` | 30 scenarios, 2,000 sequences (248,982 operations), no invariant failure; 12 explained divergences (`P3B0C_LIVENESS_PROOF.md` 6.2); fixtures identical to the 300-seed run |
| `python3 -I -B simulations/p3b0c/be2_stress.py` | Up to 10,001 LPs; honest loss at most 8e-12 raw; no refusal |
| `python3 -I -B simulations/p3b0c/be2_dust.py` | Counterexample: identical global state, residuals 1,000,000,000,000,000,060 and ...051 fp |
| `python3 -I -B simulations/p3b0b/be_check.py 2000` (P3B-0b, unchanged) | Reproduces its committed results exactly; tracked files unchanged |
| `python3 -I -B simulations/p3b0/indexed_probe.py ../Piggybank-v4sim`, `simulations/p3a/export_claims_fixture.py ../Piggybank-v4sim` | Run cleanly; tracked files unchanged |
| `sh cache/p3b0/mt.sh --no-match-test 'test_dormant_(30\|180)d'` (P3A, P3B-0, P3B-0b, P3B-0c model suites) | 83 passed, 0 failed, 2 skipped |
| `P3B0C_DORMANT_FULL=true FOUNDRY_GAS_LIMIT=9223372036854775807 sh cache/p3b0/mt.sh --match-contract P3B0cGasBench --isolate -vv` | 15 passed (6,762 s) |
| `forge build` | Exit 0 (lint notes only) |
| `forge test` (whole project, default profile) | 923 passed, 2 failed, 10 skipped before gating. The 2 failures were the 180-day dormant cases, whose setup exceeds the default test gas limit. They are now opt-in (`P3B0C_DORMANT_FULL`) and report as skipped |
| `forge fmt --check test/model/P3B0c*.sol` | Clean |

No `src/` file, frozen V4SIM file (`../Piggybank-v4sim` at `37f8c40`, clean) or evaluation/holdout data was changed or
read.
