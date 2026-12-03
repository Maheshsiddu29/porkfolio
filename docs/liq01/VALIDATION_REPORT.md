# LIQ-01 validation report

**PARTIAL overall.** The existing regressions reproduced the funding cap, accounting and conditional withdrawal behavior. The reference-value maturity check has a reproduced market-value counterexample. The three public deposit timestamps are confirmed. A public withdrawal was outside this run.

Reviewed `161f8b405c8dcca6371c63f9ba8c96af8db7b338` in the canonical checkout on `feat/live02-deployment-readiness`. The worktree already held LIVE-02 evidence and one manifest-schema edit. The work added these two documents and evidence under `data/liq01/`. There were no source or test changes, no architecture change and no local commits. The [preservation inventory](../../data/liq01/live02-preserved.sha256) records 138 files from the public cache, the public evidence directory and the local schema before validation.

## Guarantee results

| Guarantee | Status | What the existing tests establish |
| --- | --- | --- |
| Active capacity, 90% maximum at funding, shared reserve | PASS | `Live01TwoHookTest` filled A and B from a single shard, accepted B at the exact remaining capacity and rejected one raw unit above it. The failed attempt preserved the shard snapshot, router pass and B's nonce. The interleaving fuzz ran 1,000 cases and checked backing, attribution and exposure. |
| Admission, active versus pending and rounding | PASS | `Gas01LedgerTest` exercised the one-unit pending boundary and fast-path/model parity. `Gas01BoundaryTest` checked packing, slot reuse and tranche bounds. `Rc2RouterTest` exercised new pending capital while a commitment was open, including router weight without equivalent active capacity. `Live01AdversarialTest` reproduced B's size refusal one raw unit over 47,500 pUSD. The exact 47,500-pUSD boundary was checked through `edgeOf`. |
| Unmatured LP protection | PARTIAL | The pUSD-only recycled case kept the original principal behind the reference floor. With in-kind pETH, the same floor allowed $3,314.412177 of market-valued assets to leave at a $1,662 reference-feed market. The original deposit was 10,000 pUSD. The $3,000 and $4,500 cases paid $50.066696 and $0 respectively. These are controlled-price tests. |
| Matured partial, full and queued exits | PASS | `RcIntegrationTest` paid 15,000 pUSD immediately, then locked and paid 17,500 pUSD, for 32,500 pUSD total. `Live01TwoHookTest` exercised the full eligible claim payout, its token conversion, and a queue that refused premature completion. Both currency orders passed the pinned demo lifecycle. |
| Withdrawals with outstanding original-funder parts | PASS for exercised paths | `RcIntegrationTest` exercised a full exit of the unlocked 17,600 pUSD with its part still open. A separate release and claim paid exactly 0.8 W out of the 4 W pool. Other regressions cover ordinary recycle, lapse and recovery. Combined sequences of high utilization, withdrawal and re-deposit before settlement are outside this evidence. |
| Router synchronization after exits | PARTIAL | Code shows the immediate ledger weight update and lazy router-tree refresh. Existing router tests cover fresh weights, dormant-member wake-up after recycle, eligibility and stale snapshots. The pinned lifecycle tests assert exits and backing, with no dedicated router-tree assertion immediately after LP1 and LP2 withdrawals. |
| Settlement conservation and replay | PASS for exercised paths | Both hooks settled to original funders. Fork tests used canonical v4 and the UniversalRouter. Local integration rejected duplicate fill and recycle, checked early lapse/recovery refusal, and paid in-kind recovery. Six RC/RC2 invariants ran 64 × 64 calls each with zero handler reverts. The exact supported operations and expiry inequalities are in the guarantee specification. |
| Restart safety | PASS for guard logic | The existing 16-case ledger guard test passed. A recorded redeem is recognized, pending claim conversion can resume and a completed stage is refused. The historical private rehearsal reproduced a second redeem when guards were bypassed. This run exercised the Python guard suite without rerunning the Anvil broadcast rehearsal. |
| Oracle outage behavior | PARTIAL | Existing tests refused both sells with stale, divergent or unusable inputs, and tested sequencer failure in the local configuration. The source shows both recycle paths also read the adapter and the shard's withdrawal and expiry operations are independent of it. The reproduced suites contain no full outage matrix across those actions. |
| Public maturity and withdrawal availability | PASS for timestamps, PARTIAL for availability | Confirmed receipt and block data establish the exact lot maturity. A fresh state check and separate owner authorization are required for public execution. |

## Measured balances

All token amounts in the following tables are raw. The local test tokens use the same six and 18 decimal places as pUSD and pETH.

| Local contention trace | Shard U claims | Shard W claims | Active fundable U | Open quotes |
| --- | ---: | ---: | ---: | ---: |
| Fully activated, before sales | 60,000,000,000 | 0 | 54,000,000,000 | 0 |
| After A sells for 40,000,000,000 U | 20,000,000,000 | 13,444,270,000,149,208,977 | 14,000,000,000 | 1 |
| After B requests 14,000,000,001 U | 20,000,000,000 | 13,444,270,000,149,208,977 | 14,000,000,000 | 1 |
| After B fills 14,000,000,000 U | 6,000,000,000 | 18,150,028,005,048,363,932 | 0 | 2 |

At the boundary, the three LPs held 1,000,000,000, 2,000,000,000 and 3,000,000,000 U unlocked and 9,000,000,000, 18,000,000,000 and 27,000,000,000 U committed. The funded totals and retained U sum to the original 60,000,000,000. The two actual W inputs sum to the shard's W claims. In the separate tenure trace, LP1 received 8,324,546 U above the floor, then zero on a repeat before maturity, then 10,000,000,000 U at the matured exit. It converted all 10,008,324,546 U claims to tokens. LP2's half exit locked and later paid 10,008,324,545 U at the queue boundary. [Local traces](../../data/liq01/liquidity-traces.log)

The pinned fork starts from Ethereum Sepolia block 12,255,388. The harness checks the chain and parent, uses the network's PoolManager, UniversalRouter, Permit2 and real price feeds, and creates test-local demo token balances through transfers. The test moves time only inside the fork. After two normal recycles and a third quote recovered in kind, every LP cashed its claims to tokens. Both forks ended with zero shard backing, zero open commitments, zero owed and zero physical shard claims.

| Pinned fork lifecycle | Initial pUSD | Initial pETH | Withdrawn pUSD | Withdrawn pETH |
| --- | ---: | ---: | ---: | ---: |
| pUSD as currency0 | 60,000,000,000 | 0 | 58,512,567,328 | 903,395,510,532,241,638 |
| pETH as currency0 | 60,000,000,000 | 0 | 58,512,567,346 | 903,391,138,108,551,933 |

These are totals of the per-LP payouts recorded in the [fork log](../../data/liq01/sepolia-fork.log). They describe test balances and in-kind conversion, with no inference about current Sepolia transaction gas.

The earlier LIVE-02 public acceptance recorded 126,450,089,411 raw pUSD and 2,272,942,921,196,593,689 raw pETH physically held, 113,805,080,469 raw pUSD fundable and zero open commitments at block 12,262,569. Compared with the original 130,000,000,000 raw pUSD and zero pETH, the inventory change was −3,549,910,589 raw pUSD and +2,272,942,921,196,593,689 raw pETH. The final two normal recycles added 7,728,625 raw pUSD net to LPs with zero net change in trial pETH. The preserved public manifest records 57 receipts, including 54 successes and three reverted transactions. The pETH balance is the exact integer recorded in the acceptance and final receipt reconciliation JSON. [Public acceptance record](../../data/live02/public/execution/normal-recycling-50bps-acceptance.json) · [Manifest](../../data/live02/public/execution/manifest.json)

## Public maturity from confirmed deposits

Read-only Ethereum Sepolia RPC returned the successful receipts for all three `deposit(uint256,uint256)` calls and the matching block headers. Each receipt's shard `Deposited` event identifies the LP and raw amounts. The receipts match the sender, shard, block number and hash recorded in the manifest. The provider's observed finalized head, block 12,262,550 at 2026-12-03 10:35:00 UTC, was past all three deposit blocks and before their maturity times. Each maturity below is the matched block's timestamp plus 86,400 seconds, inclusive under the ledger's lot check. [RPC responses](../../data/liq01/public-deposits.json)

| LP | Deposit block | Deposit pUSD | Confirmed deposit time UTC | Maturity UTC | Maturity Los Angeles (PST) | Maturity Unix seconds |
| --- | ---: | ---: | --- | --- | --- | ---: |
| LP1 | 12,261,152 | 10,000 | 2026-12-03 05:12:00 | 2026-12-04 05:12:00 | Dec 3, 21:12:00 | 1796361120 |
| LP2 | 12,261,525 | 20,000 | 2026-12-03 06:38:12 | 2026-12-04 06:38:12 | Dec 3, 22:38:12 | 1796366292 |
| LP3 | 12,261,540 | 100,000 | 2026-12-03 06:41:24 | 2026-12-04 06:41:24 | Dec 3, 22:41:24 | 1796366484 |

Existing LIVE-02 intent is LP1 at 1,000,000 ppm, LP2 at 500,000 ppm, and LP3 retained for judging. Eligibility and raw payouts depend on each signer's current state at execution, including lots, locks, holdings and any commitments. A later, separately authorized session must confirm maturity at a real chain timestamp, reconcile the latest receipts and any claims already waiting, and calculate proceeds from the current balances. See [LIVE-02 Session 2](../live02/TRANSACTION_PLAN.md#5-session-2--withdrawal-demonstration--86400-s-after-the-last-deposit-row-15).

To recheck the timestamps, substitute a deposit receipt hash from the [RPC evidence](../../data/liq01/public-deposits.json). Pass the returned block hash to the second command and add 86,400 to its decoded `timestamp`.

```sh
cast rpc --rpc-url https://ethereum-sepolia-rpc.publicnode.com eth_getTransactionReceipt <deposit-tx-hash>
cast rpc --rpc-url https://ethereum-sepolia-rpc.publicnode.com eth_getBlockByHash <deposit-block-hash> false
```

## Reproduction commands and limitations

| Command | Observed result |
| --- | --- |
| `forge fmt --check` | Exit 0. [Formatter log](../../data/liq01/formatter.log) |
| `forge build` | Exit 0 with the existing build cache and lint warnings. [Build log](../../data/liq01/build.log) |
| `forge test -vvv` | Exit 0. 1,121 passed, 0 failed, 131 skipped across 145 suites. Skips include RPC-dependent and opt-in tests. [Default test log](../../data/liq01/forge-test.log) |
| `forge test -vvv --match-contract 'RcInvariantTest\|Rc2InvariantTest'` | Exit 0. Six invariants passed, 4,096 calls and zero handler reverts each. [Invariant log](../../data/liq01/invariants.log) |
| `forge test -vvvv --match-contract 'Live01TwoHookTest\|RcIntegrationTest' --match-test 'test_crossHookContentionCannotExceedCapacity\|test_withdrawAfterTenure_claimsToTokens\|test_partialWithdrawals\|test_leaverReleasesItsPart'` | Exit 0. Four trace replays passed. [Local traces](../../data/liq01/liquidity-traces.log) |
| `ETHEREUM_SEPOLIA_RPC_URL=https://ethereum-sepolia-rpc.publicnode.com forge test -vvv --match-contract 'Live01DemoEthereumSepolia(ForkTest\|ReversedForkTest)'` | Exit 0. Six passed, zero failed or skipped across both currency orders. [Fork log](../../data/liq01/sepolia-fork.log) |
| `GAS01_BENCH=true FOUNDRY_GAS_LIMIT=9223372036854775807 forge test --match-path test/gas01/Gas01Lifecycle.t.sol --isolate -vv` | Exit 0. Eight lifecycle tests passed, zero failed and five inherited benchmarks skipped. [Lifecycle log](../../data/liq01/gas01-lifecycle.log) |
| `python3 -I test/live02/ledger_guard_test.py` | Exit 0. 16 checks passed. [Guard log](../../data/liq01/ledger-guard.log) |
| `python3 -I script/live02/ledger.py validate --manifest cache/live01/live02-public/manifest.json --schema docs/live02/manifest.schema.v3.json` | Exit 0. Valid against the preserved working-tree schema. [Schema validation](../../data/liq01/manifest-validation.log) |
| `shasum -a 256 -c data/liq01/live02-preserved.sha256` | All 138 preservation checks passed. |

The local test and trace suites use the pinned v4 implementation with test tokens and local oracle fixtures. The fork uses historical feeds and controlled test time. Unichain forks, the deep invariant profile, optional model replays and the private restart rehearsal were outside this reproduction. Foundry reported a local signature-cache write warning on several commands. All recorded assertions ran to completion.

The source enforces raw-asset conservation and per-funding exposure. Remaining availability depends on free inventory, maturity, chain access, oracle data for priced actions, router eligibility and transaction inclusion. The fixed pETH valuation remains the documented LIVE-02 production blocker. [Production readiness](../live02/PRODUCTION_READINESS.md)

**Next action requiring owner authorization.** Execute the public withdrawals only in a separately approved session after genuine maturity and refreshed chain checks.

STOPPED: no push, merge, PR, deployment, or publication performed.
