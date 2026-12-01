# P3B-V1.1 decision report: routing and scalability closure

Date: 2026-12-01. Branch `impl/p3bv11-routing`; measured code at `9b14c06` (worktree `../Piggybank-p3bv11`) from P3B-V1 `b3da953`.
- Test-only.
- No `src/` change.
- No economic evaluation; no evaluation, adversarial or holdout world opened.
- Frozen V4SIM untouched.

The P3B-V1 verdicts stand as accepted (PARTIAL). Nothing here changes them.

**Inputs, with the rules fixed before measurement:**
- `P3BV11_ARCHITECTURE.md` (commit `2936554`);
- `P3BV11_GAS_AND_ADMISSION.md`;
- `P3BV11_ROUTER.md`;
- `P3BV11_ONBOARDING.md`;
- `P3BV11_USEFUL_CAPITAL.md`;
- `P3BV11_JUDGE_DEMO.md`;
- `P3BV11_PREREGISTRATION_REVIEW.md`;
- `data/P3BV11_BENCHMARK.json`.

## 1. Verdicts

```
EXACT FUNDER OWNERSHIP:          PASS
MULTI-VAULT BACKING:             PASS
SHARD ADMISSION SAFETY:          PASS
FULL TRANSACTION GAS:            PASS   (deployable build, shard at 2,000 optimizer runs; P = 16 for B1)
ROUTER SAFETY:                   PASS
ROUTER FAIRNESS:                 FAIL   (CE-5: the draw is public and can be waited or burned for)
ROUTING LIVENESS:                PASS   (predeclared scope: quotes that <= 3 known shards can fund)
PERMISSIONLESS ONBOARDING:       UNPROVEN
USEFUL CAPITAL SCALABILITY:      FAIL   (10,000 imbalanced, Q-mixed: 14.56% refused while idle capital existed)
READY FOR ECONOMIC EVALUATION:   YES by the predeclared rule, with the qualifications of section 4
READY FOR PRODUCTION:            NO
```

## 2. Basis

| Verdict | Evidence | Report |
| --- | --- | --- |
| Exact funder ownership | `RuleXLedger11` equals the frozen `ClaimsBookModel` on 15,000 randomized operations: every output and every state, with merges, the pending cap (2,024 refusals), the lot cap (2,239) and fund-up-to (1,708 calls), plus the maintained capacity sum. It also equals it on the 17,635-record research fixture at K = 2 (no refusal). Per-leg ownership of routed quotes; a late joiner gains nothing. Displacement pays exactly the model's full redeem | Gas and admission §3; router §2 |
| Multi-vault backing | Physical ≥ accounted + owed after every one of 1,000 randomized routed operations in 5 shards. Every failed swap leaves every shard unchanged. `Fragmented` reverts leave shards, router total and draw nonce unchanged | Router §2 |
| Shard admission safety | Cap ≤ 32. maxPending ≤ 2 in all 108 mitigated cells. Displacement only under its precondition. No accepted outcome changed. Slot-holding cost measured (CE-4) | Gas and admission §3, §8 |
| Full transaction gas | W1 = **921,760** ≤ 1,000,000. The heaviest P = 16 single-leg routed cell is 983,636. The E2 maximum is **5,748,994**, headroom **9,251,006**. The same pending attack on the unmitigated P3B-V1 shard: 13,272,025 at 4 × 32. P = 32 is over B1 (1,394,068) | Gas and admission §4 to §6 |
| Router safety | No counterexample over candidates, order, duplicates, fake shards, gas limits (291 tried; 0 served by a candidate), stale weights, paused and non-accepting shards | Router §2 |
| Router fairness | Criterion (a) fails: CE-5. Criterion (b) holds: R-H probe capital-time CV 0.145 (small) and 0.049 (large); R-O 1.73 on small quotes | Router §4 |
| Routing liveness | Argument; 120/120 randomized states; 0 such refusals in all 19 R-H experiment runs | Router §3 |
| Permissionless onboarding | All three routes are open to anyone; a new shard costs 658,701 gas. The drawn leg reaches a new shard by contract. The newcomer's share was ×1.31 and ×0.60 of its weight share, outside the predeclared ±25% | Onboarding §5 |
| Useful capital scalability | R-H at 10,000 LPs: 0% refused-idle except imbalanced Q-mixed (14.56%). One quote reaches 576,000 USDC (0.64% of idle) at any LP count | Useful capital §6 |

## 3. Counterexamples and findings (smallest instances)

| Id | Claim that fails | Instance | Evidence |
| --- | --- | --- | --- |
| F-1 | "The P3B-V1.1 shard is deployable at the project's default optimizer setting" | 27,689 runtime bytes > 24,576 (EIP-170). Foundry did not flag it. At 2,000 runs: 23,198 bytes, +0.5% to +1.0% gas | Gas and admission §2 |
| CE-4 | "A slot below M can always be reclaimed" | A 1 USDC account renews a 10 ppm queued exit within each hour: 80,682 gas per renewal, about 1.94M gas per slot per day | `test_CE_rollingLockHoldsASubMinimumSlot` |
| CE-5 | "A submitter cannot choose the drawn shard" | Shard with 1/3 of the weight; the curator reads `peek()` and burns draws (23 minimal swaps) or waits (89 blocks for 10 quotes): 20/20 and 10/10 own-shard hits | `test_CE_grindingSteersTheDrawnLeg`; demo step 7 |
| CE-6 | "All routed flow is contract-placed" | A 24,999 USDC quote; the drawn shard funds 9,000, and the caller-chosen candidate takes 15,999 (64%) | `test_CE_callerChoosesTheRemainder` |
| CE-7 | "R-H serves every quote that 4 shards can fund" | 1,000 uniform LPs, Q-mixed: 1 quote within the 4 largest shards' capacity refused, because the draw took a leg slot. 10,000 imbalanced: 3 such quotes | Useful capital §3 |
| F-2 | "Router weights are current" | Caller-named (mode 0) sells do not re-sync: weight 60,000 on a 0-capacity shard until anyone syncs (86k gas) | Demo step 7 |
| F-3 | "W1 is the heaviest P = 16 single-leg state" | 983,636 against W1's 921,760: W1's funding drains every LP's capacity to zero, which earns storage refunds | Gas and admission §5 |
| P3B-V1 normalisation | "97% to 102% of filled volume" | These are ratios to the single reserve, not shares of demand. Shares of demand under heavy load: single 70.3% to 76.8%; 16 shards ≤4 legs 72.0% to 75.4% | Useful capital §5 |

**No accounting or atomicity contradiction was found.**

## 4. Recommendation

### READY FOR ECONOMIC EVALUATION

**YES, by the rule fixed before measurement.** That rule needs exact ownership, backing, admission, gas and router
safety to PASS, liveness not to FAIL, and a revised preregistration. All hold.

The owner should weigh three qualifications before authorizing anything:
1. **ROUTER FAIRNESS FAILS in a way no atomic router can fix.** Any study must include the steering scenarios
   (preregistration review §2.2, R4a and R4b). Otherwise it overstates what LPs in small or new shards receive.
2. **USEFUL CAPITAL SCALABILITY FAILS.** One quote never reaches more than 4 shards. Under imbalance, R-H refuses some
   quotes R-O would serve. Heavy-tailed real quote sizes would make this worse. The study's refused-while-idle metric
   (W) is the place this would show.
3. **Gas numbers are for the 2,000-run build.** The default build cannot be deployed.

### Alternatives for the owner

- (a) Authorize the study with the revised preregistration.
- (b) First try one of these, as a separate test-only step: a draw that does not consume a leg slot (5 shard calls,
  measured within B2), or larger P with fewer legs.
- (c) Stop the sharded design, if per-quote reach of 4 × 16 LPs is judged insufficient.

This report does not choose among them.

**READY FOR PRODUCTION: NO.** Outstanding:
- unpredictable selection randomness, or acceptance of CE-5;
- a fix for or an acceptance of CE-4;
- a deployable build decision (F-1);
- a price source;
- hook-registry governance;
- a real-token custody review;
- an audit.

## 5. Validation (commands and observed results)

| Command | Result |
| --- | --- |
| `sh cache/p3bv11/t.sh` (default, no bench flag) | **31 passed, 0 failed, 14 skipped** (bench-only). Suites: RuleXLedger11 3, ShardAdmission11 10, Router11 17, Demo 1. Skipped: GasBench 6, PendingBaseline 2, Fairness 2, Scalability 4 |
| Gas bench, prod and deployable (`--isolate`) | 6 + 6 passed. `test_3_worstRouted` passed after the seed-search fix (section 6) |
| Pending baseline (`P3BV1_BENCH=true`, `--isolate`) | 2 passed |
| Fairness (deployable, `--isolate`) | 2 passed |
| Scalability (deployable, `--isolate`) | 4 passed, 997 s |
| Demo (deployable, `--isolate`) | 1 passed |
| `forge fmt --check test/p3bv11` | clean |
| Full project `forge test` (default profile, default `out/`) | **974 passed, 0 failed, 47 skipped** (109 suites). Skips are the opt-in benchmark, fork and fixture suites. Running with an overridden `FOUNDRY_OUT` fails 73 `test/bench` set-ups that load `./out` artifacts by path; that is a harness constraint, not a regression |

## 6. Process notes (stated, not hidden)

- **Seed search.** The first gas-bench run failed `test_3_worstRouted` in the 4-draw variant: draws hit filler shards,
  so the quote correctly reverted `Fragmented`. The fix skips such seeds; the measured cell is unchanged in shape.
- **Baseline matrix.** The first baseline run hit the P3B-V1 shard's own 32-lot cap at k = 32 and was rerun with
  k ≤ 31, the attack's maximum.
- **Liveness counter.** The useful-capital "within-top3" counter double-counted when fewer than 3 shards had capacity
  (100-LP runs). It was corrected and the whole suite rerun; every other number was unchanged. The corrected values
  are the ones reported.
- **Single seed.** The fairness simulation ran one seed per workload, as declared. It was not rerun to improve the
  newcomer result.
