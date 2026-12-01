# P3B-V1 decision report: sharded exact Rule-X vaults

Date: 2026-11-30. Branch `impl/p3bv1-sharding` (worktree `../Piggybank-p3bv1`) from P3B-0c `d5719be`. Code and
measurements at `f1afd24`. Test-only; no `src/` change; no economic evaluation; frozen V4SIM `37f8c40` untouched.

Inputs:
- `P3BV1_ARCHITECTURE.md`: budgets and criteria fixed before measurement (commit `1838aa4`);
- `P3BV1_ROUTING_AND_BACKING.md`;
- `P3BV1_ADVERSARIAL_TESTS.md`;
- `P3BV1_GAS_FEASIBILITY.md`;
- `P3BV1_ECONOMIC_PREREGISTRATION_DRAFT.md`;
- `data/P3BV1_BENCHMARK.json`.

## 1. Verdicts

```
EXACT RULE-X WITHIN EACH VAULT:        PASS
ORIGINAL FUNDER OWNERSHIP:             PASS
MULTI-VAULT BACKING SAFETY:            PASS
BOUNDED TRANSACTION GAS:               FAIL   (as configured: up to 128 LPs per shard, 4 legs; see 2.4)
PERMISSIONLESS GLOBAL LP ONBOARDING:   UNPROVEN
ROUTING LIVENESS:                      UNPROVEN
LP POPULATION SCALABILITY:             PASS
HOOK-COUNT SCALABILITY:                PASS
MULTI-SHARD EXECUTION SCALABILITY:     FAIL   (as configured; PASS at <= 32 LPs per shard, measured)
CAPITAL-EFFICIENCY RETENTION:          PARTIALLY MEASURED
ECONOMIC EQUIVALENCE TO FROZEN D3:     NOT CLAIMED
READY FOR ECONOMIC STUDY:              YES, conditional (section 4)
READY FOR PRODUCTION:                  NO
```

## 2. Basis

### 2.1 Exact Rule X and ownership

- The shard ledger replays all 17,635 records of the P3A research fixture, with every recorded split and payout equal.
- It equals the frozen model state by state across 60 randomized sequences (15,000 operations).
- The one-unit negative control is caught.
- Ownership:
  - parts are fixed at funding;
  - a late joiner gets nothing of a quote;
  - settlement, release and recovery each happen once;
  - multi-shard quotes keep per-leg funders;
  - tenure cannot be bypassed by migrating.

### 2.2 Backing

- Each shard enforces, on every inflow, physical claims ≥ accounted backing + unclaimed leaver payments.
- A hook cannot take USDC without paying in first: tested with a registered EOA, which gets `Unbacked`.
- Failed legs revert every shard.
- 2,400 randomized multi-shard operations: backing and book balance hold after each.
- No counterexample was found.

### 2.3 Scalability that passed (complete-transaction measurements)

- **Unrelated LPs.**
  - Sell on a 16-LP shard: 747,886 gas with 100 total LPs, 747,810 with 10,000 (625 shards).
  - 64-LP shard: 1,982,593 vs 1,982,706.
  - 1,000 extra empty shards: +18 gas.
  - Largest deviation anywhere: 236 gas (0.26%), within the ±max(1%, 2,000) tolerance.
- **Hooks.** Hook #1's swap is 1,156,374 gas at 2, 8 and 32 registered hooks.
- **LP population.** 10,000 LP accounts across 625 shards of 16. Every shard operation within B1 = 1M: sell 747,810,
  recycle 363,779, exit 90,213.

### 2.4 Failed acceptance criteria (exact)

| Criterion (architecture section 7) | Failure | Smallest counterexample |
| --- | --- | --- |
| BOUNDED TRANSACTION GAS: "No operation exceeds B2 = 15M at the shard cap" | The prototype permits 128 LPs per shard and 4 legs. With 32 pending tranches per LP, a 4-leg sell exceeds B2 | 4 legs × 64 LPs, each LP with 32 deposits in the last 12 s: **25,664,748 gas** (4 × 128: 50,483,372). 4 × 32 under the same attack: 13,269,088 (within) |
| MULTI-SHARD EXECUTION SCALABILITY: "within B2" | Same cells | Same |

Every typical cell is within B2, up to 4 legs × 128 LPs (14,080,749). The fix is a parameter or an admission rule:
- P ≤ 32, which is measured;
- or a cap on pending tranches per LP, which is proposed and not measured.

It is not implemented, so the verdict stands as FAIL for the configuration built.

### 2.5 Unproven

- **Routing liveness.** Safety holds without trusting routers; stale or dishonest selections only revert. But:
  - finding a feasible selection is off-chain and O(shards);
  - nothing bounds retries under contention;
  - the router decides which LPs earn.

  Recorded counterexamples:
  - CE-1: identical LPs in different shards, one gets the profitable quote;
  - CE-3: a curator routes to its own shard.
- **Permissionless onboarding.** Shard creation (173,229 gas) and admission (215,644 gas) are permissionless. A new
  shard serves existing registered hooks at once. A full shard does not block the protocol. But:
  - whether a new shard's LPs receive flow depends on routers;
  - dust accounts can fill a shard's LP cap (CE-2: one 1-raw deposit fills a cap-1 shard).

### 2.6 Capital efficiency: partially measured

Synthetic 4-hook flow, matched capital (64 × 10,000 USDC), real swaps.

| Configuration | Light load | Heavy load (filled volume vs single reserve) |
| --- | --- | --- |
| Shards, ≤4 legs | 100% | 4 shards: 100%; 16 shards of 4 LPs: 97% to 102% |
| 16 shards, single-leg routing | 100% | 64.7% to 72%, no better than isolated vaults (62.6% to 78.7%) |

Not measured:
- LP income;
- research worlds;
- the 10,000-LP scale.

At that scale, 4 legs reach at most 4 shards' capital: 64 LPs at the B1 shard size, about 0.64% of the total.
**Horizontal scaling of LP registration does not give horizontal scaling of the capital one quote can use.**

## 3. Answers to the judge questions (section 10 of the brief)

| # | Question | Answer | Class |
| --- | --- | --- | --- |
| 1 | Can 1,000 to 10,000 total LPs participate? | Yes as accounts: 10,000 across 625 shards of 16 (also 157 of 64 and 79 of 128). Each shard operation is within budget. Each quote reaches at most 4 shards | Foundry local, measured |
| 2 | Do unrelated LPs increase a shard's swap gas? | No: +113 gas from 100 to 10,000 LPs; +18 with 1,000 empty shards | Measured |
| 3 | Do unrelated hooks increase an existing hook's swap gas? | No: identical at 2, 8 and 32 hooks | Measured |
| 4 | What happens when several shards fund one quote? | Atomic. Each leg is an exact Rule-X funding in its own shard. Cost is additive (16 LPs: 745k, 1.34M, 2.52M for 1, 2, 4 legs). Any failing leg reverts all | Measured |
| 5 | Can hooks compete for the same capital without double spending? | Yes. The last units go to exactly one hook. Overlapping selections are re-checked per leg | Measured (tests) |
| 6 | Does it stay usable under concurrent withdrawals? | Yes for safety: a stale preview reverts, a re-sized quote funds from the remaining LPs; swap gas within -12.5% to +3.8%. Retries are a router matter | Measured |
| 7 | What capital-efficiency advantage survives? | On synthetic heavy flow, multi-leg sharding keeps 97% to 102% of a single reserve's filled volume, against 63% to 79% for isolated vaults. Single-leg routing over many small shards keeps 65% to 72% | Measured, synthetic. LP income not measured |

**Unfavourable results included:**
- the practical shard size is only 16 LPs (B1);
- the pending-tranche griefing costs (to 12.7M gas at 128 LPs, single leg);
- B2 is exceeded at 4 × 64 adversarial;
- single-leg routing loses up to 35% of filled volume;
- three fairness and onboarding counterexamples.

## 4. Recommendation

**READY FOR ECONOMIC STUDY: YES, conditional on the owner approving:**
- P ≤ 16 (B1) or ≤ 32 (B2, measured);
- L ≤ 4;
- the router policies R1 to R4 and the assignments S1 to S3 of the preregistration draft;
- the acceptance thresholds X, Y, Z.

The technical gates a study depends on pass: exact Rule X, ownership, backing. The configuration it would use is
measured within budget. The open questions (routing liveness, fairness, capital retention on realistic flow) are what
the study is designed to measure.

**READY FOR PRODUCTION: NO.** Before any production work:
- the pending-tranche cap (or P ≤ 32);
- a router design and its trust analysis;
- a minimum deposit or capital-weighted slot rule (CE-2);
- a price source;
- hook-registry governance;
- a real-token custody review;
- an audit.

## 5. P3B-0c closeout (brief section 9)

### 5.1 Default Foundry suite

`forge test` (whole project, default profile) at `d5719be` in this worktree: **923 passed, 0 failed, 12 skipped**
(935).

| Skipped tests | Reason |
| --- | --- |
| 8 fork tests | No RPC configured |
| 2 dormant benchmarks | Opt-in: `P3B0C_DORMANT_FULL` |
| 2 P3A full-log replays | Opt-in: `P3A_FULL_FIXTURE` |

The earlier "923 passed, 2 failed" was before the opt-in gating. **Clean.**

### 5.2 The 12 B-E divergences

Rerun with request ids aligned per book:
- script: `simulations/p3bv1/closeout_be_divergences.py`;
- result: `data/P3BV1_BE_DIVERGENCE_CLOSEOUT.json`.

| Seeds | P3B-0c difference | Aligned replay | Classification |
| --- | ---: | ---: | --- |
| 368, 829, 849, 934, 1334 | $627, $273, **$6,480**, $20, **$5,400** | ≤ $0.0000072 | **Verified harness artifact.** The harness numbered requests by counting lock ops; a lock that paid in one book only shifted every later request id |
| 364, 931 | $0.030, $0.81 | Unchanged | **Real economic divergence, not an artifact:** a payout falls on different sides of the zero threshold (sub-raw rounding), and the books then differ by these amounts |
| 357, 965, 1225, 1340, 1358 | ≤ $0.003 | ≤ $0.003 | Continuous rounding |

The $6,480 and $5,400 figures are now verified as harness artifacts, not silently assumed. Two small real divergences
remain. B-E is not used by B-V.

### 5.3 Amendments and their relevance to B-V

| Amendment | Effect | Relevant to B-V? |
| --- | --- | --- |
| P3B-0b amendment 1 | B-E clip test counts deposits that activate by the next boundary. Changed outcomes in seed 279 (clipped → detached) | No. Rule X has no epoch boundary. Activation is the frozen 12 s tranche rule, kept unchanged |
| P3B-0c amendment 1 | B-E: restore a member's exit adjustments and reset its credit baseline when it changes state (fixes double counting, seeds 22 and 23) | No: B-E aggregates only |
| P3B-0c amendment 2 | B-E: reject a recycle whose per-unit result ≥ 2^200 | No per-unit indices in B-V. The analogous protection is the < 2^96 bound on every raw input (recycle `back` included), enforced with `TooLarge` |

No B-E economic rule was imported into Rule X.

## 6. Next actions requiring owner approval

1. Accept or reject the verdicts. In particular, decide whether to fix P ≤ 32 or to adopt the pending-tranche cap, and
   re-measure.
2. Approve, amend or reject `P3BV1_ECONOMIC_PREREGISTRATION_DRAFT.md`:
   - parameters P, L, R1 to R4, S1 to S3;
   - gas price;
   - thresholds X, Y, Z;
   - a new evaluation authorization.
3. Decide on router design work (trust, fairness, liveness) as its own study.

Nothing in P3B-V2 or production engineering is started.
