# P3B-V1 adversarial tests

Date: 2026-11-30. All tests are Foundry tests on a real `PoolManager` (v4-core as pinned in `lib/`), compiled with the
production settings of `foundry.toml`.

```
sh cache/p3bv1/t.sh --match-contract 'ShardAdversarialTest|ShardFlowTest|RuleXLedgerTest' -vv
```

Result: 13 + 4 + 3 = 20 passed, 0 failed.

Legend:
- **CE:** the contracts enforce the property;
- **R:** the property depends on router or swapper behaviour;
- **✗:** counterexample recorded.

| # | Brief item | Test | Result | Enforced |
| --- | --- | --- | --- | --- |
| 1 | Concurrent commitments from independent hooks | `test_twoHooksCompeteForTheLastUnits` | Both hooks fund from one shard; capacity falls by each funding | CE |
| 2 | Two hooks request the last units of one vault | Same | A takes all but 3; B's 6 reverts; B's 3 succeeds; then 0 left | CE |
| 3 | Identical LPs distributed unevenly | `test_CE_routerChoosesWhichIdenticalLpEarns` | ✗ CE-1: the routed shard's LP earns +300 USDC, the identical LP elsewhere 0 | R |
| 4 | Tiny sybil deposits | `test_CE_dustAccountsFillAShard` | ✗ CE-2: a 1-raw account fills a cap-1 shard. Inside a shard, a 1-raw LP has 0 capacity (floor) and receives no part | R (cap); CE (no rounding gain) |
| 5 | Excessive shard creation | `test_3_population_emptyShards` (gas bench) | 1,000 extra empty shards: the measured swap's gas is unchanged (see the gas report) | CE |
| 6 | Tenure bypass by migration | `test_migrationCannotBypassTenure` | Exit of a 1-hour-old lot pays 0; the new shard starts a fresh lot | CE |
| 7 | One vault fails during multi-vault settlement | `test_multiShardSettlementFailureAndRecovery` | The recycle reverts entirely; the other leg is not settled alone; both are recovered after the deadline | CE |
| 8 | Repeated release and recovery | `test_releaseAndRecoveryOnce` | The second release and the second recovery revert; the leaver's payment is claimable once | CE |
| 9 | Curator routes profitable quotes to its own vault | `test_CE_curatorRoutesToOwnShard` | ✗ CE-3: allowed and indistinguishable | R |
| 10 | Withdrawal during routing | `test_withdrawalBetweenPreviewAndSwap` | The stale preview reverts; the new size funds from remaining LPs only | CE (safety), R (retry) |
| 11 | Empty or paused vault selected | `test_emptyPausedNonAcceptingAndFakeShards` | Refused | CE |
| 12 | New vault before and after a quote | `test_newShardServesExistingHooks` | Created after: no part of the quote. Created before (`acceptAll`): serves any registered hook at once | CE |
| 13 | Stale or dishonest router capacity | `test_withdrawalBetweenPreviewAndSwap`, `test_twoHooksCompeteForTheLastUnits`, randomized test (674 refused sells) | Never a loss; only reverts | CE |
| 14 | Malicious or malfunctioning shard | `test_emptyPausedNonAcceptingAndFakeShards`, `test_multiShardSettlementFailureAndRecovery` | Fake: refused, never called. Malfunctioning registered shard (paused or revoked): its leg reverts the swap | CE |
| 15 | Failure in partial multi-shard execution | `test_failedLegRevertsEveryShard` | Both shards' totals and physical balances unchanged | CE |
| 16 | Reentrant or duplicate funding | `test_duplicateAndUnpaidFundingRejected` | Duplicate leg → `BadLegs`; duplicate key → `BadState`; non-hook → `HookNotAccepted`; registered hook that does not pay → `Unbacked` | CE |
| 17 | Hooks competing across overlapping selections | `test_twoHooksCompeteForTheLastUnits` (second part) | B on (s3, s2) beyond s3's exact remainder reverts; the exact remainder succeeds | CE |
| — | Randomized multi-shard backing | `test_randomizedMultiShardBacking` | 2,400 operations; physical ≥ accounted and book = backing in all 4 shards after each | CE |

**Reentrancy.**
- A shard calls only `PoolManager` (`transfer`, `transferFrom`, `balanceOf`). ERC-6909 transfers have no receiver
  callbacks.
- The hook calls shards only from `beforeSwap`, inside the PoolManager's lock.
- A shard cannot call back into a hook.

No reentrant path was found. No dedicated reentrancy-attack contract was written, because no callback surface exists
to attack.

**Not tested:**
- gas-griefing by a shard curator (a curator cannot change shard code: it is a factory clone);
- block-level ordering by builders, beyond the preview/inclusion race shown in #10;
- tokens with transfer fees or callbacks: test ERC-20s only.

ERC-6909 claims isolate the shards from token behaviour, but deposits of real tokens into the PoolManager were not
exercised beyond the test tokens.
