# P3B-0b decision: is B-E ready for an economic evaluation?

Date: 2026-11-30. Inputs:
- `P3B0B_EPOCH_SPEC.md` (v1 and amendment 1);
- `P3B0B_ACCOUNTING_PROOF.md`;
- `P3B0B_ROUNDING_AND_SYBIL_ANALYSIS.md`;
- `P3B0B_GAS_BENCHMARK.md`.

No alternative was evaluated economically. This document compares feasibility only.

## 1. Final verdicts

```
ACCOUNTING INTEGRITY:              PASS
ORIGINAL FUNDER ATTRIBUTION:       PASS
LP-COUNT-INDEPENDENT HOT PATH:     PASS
WITHDRAWAL AND ROLLOVER LIVENESS:  FAIL   (spec v1 as prototyped; fixable, fixes not specified or tested)
DUST SAFETY:                       PASS   (research rule; no rounding policy approved for production)
READY FOR ECONOMIC EVALUATION:     NO
```

**Why NO, although the accounting holds:**

1. **Liveness.** In spec v1, a member's exit or lock costs O(open quotes in the epoch) in one non-chunkable call: 7.8M
   gas at 100 open quotes, about 4M at the 49 the inspected val3 world reached. Spec v1 bounds neither the open quotes
   nor the lots read by an exit. The brief requires work moved off the hot path to stay bounded. That fails until the
   specification changes. The fixes (section 3) do not change any entitlement, but they change the specification an
   evaluation would freeze.
2. **An unresolved economic choice inside the rule** (finding F-2). Change 2 detaches an LP on *any* paid exit, even a
   counter-asset-only exit that does not affect capacity, or a 1-ppm exit. The randomized runs show the consequence:
   an LP can lose a whole epoch's exposure through a dust-sized exit, and outcomes become sensitive to sub-raw
   rounding. Preregistering an evaluation of a rule the owner may want to change would waste the evaluation.

No fundamental contradiction was found. Every invariant held on every operation of every run, and the prototype
equals the model exactly. The stop rule did not trigger.

## 2. Comparison (feasibility only)

| | A. Frozen exact rule X | B-V. Bounded vaults, exact rule X in each | C. Off-chain exact computation, on-chain proofs | B-E. Epoch-batched compounding (this work) |
| --- | --- | --- | --- | --- |
| Entitlement | The evaluated rule | Exact per vault. Each quote is funded by one vault's LPs: fragmentation and routing not evaluated | Exact | Not rule X: five listed changes (spec section 14). Per-quote attribution exact under its own rules |
| Hot path in LPs | O(N) per quote: at least about 27.7k gas per eligible LP per funding (P3B-0 floor), 88k in the model | O(N_vault): at 5M gas per quote, about 45 to 90 LPs per vault | O(1) on-chain plus proof verification | **O(1)**, measured flat from 1 to 1,000 LPs and with 1,000 sybils: fund 347,738 gas, settle 143,674 (same epoch) / 228,382 (cross epoch), rollover 220,000 to 240,000 |
| LP-side work | O(own lots) | O(own lots) | Merkle proofs against a proven root | Realization O(boundaries x positions): about 37k gas per inactive boundary, chunkable. Exits O(open quotes) in v1 (F-4) |
| Liveness | Bounded by N | Bounded by the vault cap | Depends on provers; needs an escape hatch; exits wait for proofs or pay a provable lower bound | Rollover O(1); realization chunkable; **exit conversion unbounded in v1** |
| Trust beyond the chain | None | None | Proof system, circuit and verifier correctness | None |
| Evidence so far | P2-6 evaluation; P3A differential | Same rule as A | None | Spec, two independent models, 2,000 randomized sequences, a differential Solidity prototype, a benchmark |
| What it still needs | Accept an LP bound (rejected as permanent) | Economic evaluation of single-vault funding | A large research and engineering programme | Spec v2 (liveness fixes), an owner decision on F-2, then an economic evaluation |

## 3. Path to READY FOR ECONOMIC EVALUATION: YES (recommended; needs owner approval)

### P3B-0c, engineering: specification v2 with entitlement-neutral fixes, re-proved and re-measured

- **F-4:** represent a detached member's stakes as (cohort, base, funding-index limit), with per-cohort prefix sums
  over funding order for results and capacity credits. Target: O(log m) per detach and per settlement.
- **F-5:** prune expired lots, and cap live lots per LP (P3A AD-3). The cap is a rule; the pruning is not.
- **F-6:** an index map for the open-quote list. Settlement becomes O(1).
- **F-7:** state magnitude limits, or use 512-bit products throughout.

Re-run `be_check.py` (with the model updated), the Solidity differential and the benchmark. The liveness verdict must
become PASS with an attacker-controlled number of open quotes.

### Owner decisions before preregistration (economic)

- **F-2:** keep "any paid exit detaches", or detach only when the exit leaves the LP's formula below its epoch
  capacity. The latter keeps the hot path O(1) with an exact adjustment of the next-boundary aggregates. Argued, not
  proven.
- **Epoch length grid** for the evaluation: the prototype used 3,600 s; the checks used 100 s.
- **Minimum deposit**, and whether dust is ever swept.

### Then: a preregistered V4SIM evaluation

B-E (as frozen after the steps above) against the frozen rule X on development and validation worlds only: no
evaluation, adversarial or holdout data before the preregistration. Use the P2-6 acceptance metrics plus the B-E
specific measures:
- capital idling from deferred cross-epoch compounding;
- exposure lost to detaches;
- activation delays at boundaries.

## 4. Recommendation

- Keep B-E as the research candidate. It is the only option measured to scale with LP count while keeping exact
  per-quote attribution, and its accounting held under every test.
- Do not start its economic evaluation yet. Approve P3B-0c first and decide F-2.
- Keep B-V as the fallback if B-E fails P3B-0c or its evaluation.
- Leave C as a longer-term research alternative.

## 5. Next actions requiring owner approval

1. Approve or reject P3B-0c (specification v2 with the liveness fixes; test-only, no production code).
2. Decide F-2 (detach rule), the epoch-length grid, the minimum deposit and the dust policy. Or defer them to the
   preregistration.
3. Review spec amendment 1 (clip-test boundary).
