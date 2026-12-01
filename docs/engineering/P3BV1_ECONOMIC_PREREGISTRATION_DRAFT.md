# P3B-V1: economic study design for sharded Rule X (DRAFT, specification only)

Date: 2026-11-30. Status: **draft for owner review; nothing here has been run.**
- No evaluation, adversarial or holdout world was accessed.
- No parameter was tuned on any research world.
- The frozen V4SIM state (`37f8c40`) is unchanged.

**Economic equivalence of B-V to the frozen D3 is not assumed.** The purpose of the study is to measure the
difference.

## 1. Question

How much of D3's measured advantage over isolated vaults (P2-6: D3 − D1\* = +$174.5k per world-week on eval) survives
when the shared reserve is replaced by bounded shards and a router? At what gas cost? With what fairness to LPs in
different shards?

## 2. Designs compared

| Design | Definition | Role |
| --- | --- | --- |
| D3 | Frozen exact Rule-X single reserve, P2-5B configuration `2778d87` | Reference. On-chain it is infeasible beyond a few dozen LPs (P3B-V1 gas: 3.6M gas per swap at 128 LPs), so it stands for the economic ceiling, not a deployable design |
| B-V | Shards of at most P LPs, each exact Rule X (bit-equal to D3 when P ≥ all LPs and there is one shard). A preregistered router policy chooses 1 to L shards per quote | Candidate |
| D1\* | Calibrated isolated vaults, one per hook, as frozen in P2-5B | Control |
| D2 | Centralized allocator, as frozen | Explanatory upper comparator only |

### 2.1 B-V parameters (fixed before any run; owner to confirm)

| Parameter | Values | Source of the bound |
| --- | --- | --- |
| Shard size P | 16 (meets the practical budget B1 = 1M gas per swap); 32 and 64 as sensitivity | P3B-V1 gas matrix: max measured P with a declared-worst-case swap ≤ 1M is 16 |
| Legs per quote L | 1 (design A) and 4 (design B) | Measured: 4 legs × 64 LPs = 7.4M gas |
| Router policies | R1 max-fundable single shard; R2 greedy over shards by fundable, up to L legs; R3 round-robin over feasible shards; R4 adversarial: an LP-owning router that prefers its own shard when feasible | R4 measures CE-1 and CE-3 |
| LP-to-shard assignment | S1 fill-first in arrival order; S2 uniform random with a fixed seed; S3 adversarial clustering of informed LPs | The research has no notion of shards; these are the uncontrolled degrees of freedom |
| Gas | Each executed quote is charged the measured P3B-V1 gas for its (P, legs) cell, in value units at a preregistered gas price. Settlement transactions likewise | `P3BV1_BENCHMARK.json` rows; no unmeasured cell may be used |

## 3. Matching (controlled)

The same values across all designs, per world:
- total backing and asset inventory: the same LP population and deposits, partitioned only by shard assignment;
- demand: the same quote sequence, arrival times, sizes, TTLs and fills;
- policy constraints: 90% individual exposure, 86,400 s lots, 12 s activation, 3,600 s queued exits.

## 4. Differences that cannot be controlled (stated, not hidden)

1. **Shard assignment.** It changes which LPs can fund a quote. No assignment reproduces D3's pro-rata over all LPs.
2. **Routing.** D3 needs none. B-V outcomes depend on a policy the contracts do not enforce (P3B-V1 CE-1, CE-3).
3. **Quote size ceiling.** B-V cannot fund a quote larger than the sum of L shards' capacity. D3 can fund up to 90% of
   all capital.
4. **Gas.** D3's on-chain gas at research LP counts is outside any budget, so a "gas-adjusted D3" is hypothetical.
5. **Per-LP storage limits.** A 32-live-lot cap per LP, and an LP cap per shard (admission rules absent from the
   research).
6. **Recycle price source.** B-V uses the hook's price; the research uses the tape. Both must use the same tape in the
   study.

## 5. Metrics (all per world, then pooled; definitions fixed now)

| Metric | Definition |
| --- | --- |
| Funding rate | Funded quotes / requested quotes; also by volume |
| Fill rate | Filled / funded |
| Fragmentation loss | Volume refused by B-V that D3 funds in the same state, and its LP income |
| Stranded capital | Time-integrated capacity in shards that no feasible routing could use while quotes were refused |
| Partial execution | Share of quotes needing more than one leg; refusals for exceeding L legs |
| Gas-adjusted LP contribution | LP income minus the gas of funding, settlement and exits, at the preregistered gas price |
| Per-LP capital-time | USDC-seconds committed per LP, and its dispersion across identical LPs in different shards (the CE-1 effect) |
| Selection incentives | Income difference between shards under R1–R3 versus R4; income of the router-owning shard |
| Withdrawal experience | Time to full exit for legitimate LPs; share of exit requests limited by lots |
| Incumbent dilution | Income change of existing LPs when new shards open, compared with joining an existing shard |
| Tail risk | Worlds where any LP group loses > 10% against its matched control, as in P2-6 |

## 6. Partitions and access

- **Design and debugging:** development and validation worlds already inspected (dev3 and val3), and synthetic
  traces only.
- **Evaluation:** a new authorization, as in P2-6, before any eval world is opened.
- **Sealed holdouts:** not used by this study.
- No tuning on eval.

## 7. Gates before any economic run

1. **Simulator differential.** B-V with one shard and P = all LPs reproduces D3 bit-exactly on the inspected val3
   world (the same records as the P3A fixture).
2. **Solidity parity.** The simulator's shard ledger equals `test/p3bv1/RuleXLedger.sol` on the P3A fixture and on
   randomized sequences (as P3B-V1 shows for the ledger against the model).
3. **Gas table.** Every (P, legs) cell used is a measured row in `P3BV1_BENCHMARK.json`.
4. **Owner approval of:**
   - P, L, R1–R4, S1–S3;
   - the gas price;
   - the acceptance rule below.

## 8. Proposed acceptance rule (owner to set the thresholds)

B-V is worth production engineering only if, on eval, with R1–R3 (non-adversarial routing):
- (a) B-V − D1\* gas-adjusted LP contribution is positive in at least X% of worlds;
- (b) B-V retains at least Y% of D3 − D1\*;
- (c) the R4 router-owner advantage is at most Z% of a shard's income;
- (d) no new tail exception beyond the P2-6 rule.

X, Y and Z must be fixed before the evaluation is opened. **Proposed defaults, for discussion only:** X = 75%,
Y = 50%, Z = 10%.

## 9. What P3B-V1 already shows (synthetic; not an evaluation)

On a synthetic 4-hook trace with matched capital (64 LPs × 10,000 USDC), `P3BV1_GAS_FEASIBILITY.md` section 6 shows:
- **Light load:** every topology funds everything.
- **Heavy load:**
  - single-leg routing over 16 shards of 4 LPs retains only about 65% to 72% of the single reserve's filled volume,
    no better than isolated vaults;
  - multi-leg routing (up to 4 legs) retains about 97% to 102%.

These figures motivate including L = 4 and P ≥ 16 in the study. They are not evidence about LP income.
