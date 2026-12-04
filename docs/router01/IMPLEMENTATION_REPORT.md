# ROUTER-01B implementation report

**Status: PARTIAL.** The local candidate clears ordinary W1 and the measured scaling gate at **128 positions**. Both hooks cross the 15M call-frame gate at 256. The full offline suite and pinned fork runs passed. Physical shard backing and priority order reconciled throughout the 256,000-call candidate invariant campaign. The proposed depth-seven configuration awaits owner approval and independent review. [Validation](VALIDATION_REPORT.md) · [Gas comparison](PERFORMANCE_COMPARISON.md)

The candidate implements the legacy-compatible route evaluated in ROUTER-01A. It replaces the early park stop with a search bounded by the configured number of positions. A check below the weight floor consumes neither a funding visit nor a pass charge. This lets a trade reach the eligible prefix even if a previous failed trade rolled back its dormancy updates. Local validation uses the existing v4 PoolManager, factory, shard and hook entry points. [Option 3](REMEDIATION_OPTIONS.md) · [Candidate](../../src/rc2/LegacyScanRouter.sol)

## Selection and settlement

1. The existing factory authenticates membership and registered hooks. The router starts one transient route with the quote ID and raw funded amount. It orders awake leaves by ascending service pass, then ascending one-based position.
2. It reads the selected shard's current `routerWeight()` and hides the position for the remainder of the route. Weight is the shard's advertised Rule-X capacity, gated by pause and `acceptAll`. A qualified shard can still deliver less because unactivated funded deposits contribute to weight but are unavailable to reserve.
3. The hook calls the existing `reserveUpTo`. The router checks the actual reservation under the opening hook and quote ID and charges the legacy upward-rounded `ceil(min(remaining, weight) × 1,000,000 / weight)` pass ticks, including when a qualified visit delivers zero. The actual funded amount reduces the remainder. The deployed Hook A and Hook B trade profiles each limit visits to 12 and funded legs to eight.
4. On close, the router writes touched passes, parks below-floor leaves and advances its virtual floor. The hooks still require complete funding before fill. The PoolManager checks net currency deltas at the end of unlock, so later trade or payment failure rolls back the router, shard and hook state together. Successful eligibility repairs may persist after close. Failed trades can retry the same bounded search.

[Legacy pass rule](../../src/rc2/FairRouter.sol) · [Shard capacity](../../src/rc/RuleXShard.sol) · [Hook A](../../src/rc2/FairShardHook.sol) · [Hook B](../../src/rc2/ImpactShardHook.sol) · [Pinned PoolManager](../../lib/v4-periphery/lib/v4-core/src/PoolManager.sol)

The constructor accepts depths 2 through 8. Internally each tree word holds four lanes, each with a 48-bit pass and a nine-bit position. This represents position 256 and leaves the high-bit transient marker outside the occupied bits. The compatibility view still returns `pass << 16 | position`. A route checks at most `size` distinct awake positions, each with a walk of at most four tree levels. The router allows 16 funding visits independently of classification reads and the hooks impose their own smaller profile limit. Closing rereads the weight only for returned shards. The bounds describe work in the router. The rest of swap gas depends on the visited shard books, live adapter and settlement. [Candidate constants and search](../../src/rc2/LegacyScanRouter.sol)

Rule-X parts, account exposure, LP ownership, maturity and withdrawal eligibility, lending balances, oracle rules, and custody stay in the existing contracts. Pause, exits and recovery have no router callback. Dormant shards whose weight recovers still use the existing permissionless `poke`, which built-in recycle calls for its named legs. `peek()` and `isActive()` expose the stored index. Selection uses current weight. [Eligibility transitions](ELIGIBILITY_STATE_MODEL.md) · [Deployment implications](DEPLOYMENT_IMPLICATIONS.md)

## Worktree and files

The candidate and its first two test files were present as untracked work at intake. Their SHA-256 hashes match the intake hashes. Validation used the canonical checkout, branch `feat/live02-deployment-readiness`, HEAD `89a0ec0166fefb85813a16e2f8c392a9a395a0dc`. There are no local commits for this turn. [Provenance checks](../../data/router01/test-results/provenance.log)

| File | Role |
| --- | --- |
| [LegacyScanRouter.sol](../../src/rc2/LegacyScanRouter.sol) | Existing local implementation candidate |
| [LegacyScanRouter.t.sol](../../test/router01/LegacyScanRouter.t.sol) and [LegacyScanGas.t.sol](../../test/router01/LegacyScanGas.t.sol) | Existing local correctness tests and original opt-in benchmark |
| [LegacyScanFork.t.sol](../../test/router01/LegacyScanFork.t.sol) | Matching pinned W1 with the candidate compiled at both optimizer profiles |
| [LegacyScanComparison.t.sol](../../test/router01/LegacyScanComparison.t.sol) | Bounded membership, local GAS-01 comparison and matched LP maintenance checks |
| [LegacyScanInvariant.t.sol](../../test/router01/LegacyScanInvariant.t.sol) | Candidate accounting and pass invariant, Hook B recycle and local lending transition |
| [Performance comparison](PERFORMANCE_COMPARISON.md), [validation report](VALIDATION_REPORT.md), [deployment implications](DEPLOYMENT_IMPLICATIONS.md) and this report | Findings and owner review package |
| [Benchmark logs](../../data/router01/benchmarks/) and [validation logs](../../data/router01/test-results/) | Commands and observed results |

Independent review should check the transient tree across reverted and consecutive routes, the fairness floor with short delivery and eviction, state and gas at full occupancy, and coexistence of the two routing domains. Approval of the capacity profile is the next owner decision. [Performance comparison](PERFORMANCE_COMPARISON.md) · [Validation and remaining gates](VALIDATION_REPORT.md)

STOPPED: no push, merge, PR, deployment, or publication performed.
