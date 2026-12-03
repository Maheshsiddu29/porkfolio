# MAINNET-01 validation report

**PASS for the existing Unichain mainnet fork suites.** Every suite that forks Unichain (chain 130) passed on the LIVE-02 source tree. Nine current-source tests passed and five opt-in gas cells stayed skipped. The eight older `test/fork` tests, which AUDIT-01 had not run, passed at the repository pin. Nothing was broadcast.

This is local-fork evidence. The contracts under test were deployed into the fork with `deal` balances. They are not the Ethereum Sepolia deployment, and these runs do not move the public LIVE-02 shard. **A01-H1 is not resolved.** None of these tests joins nine paused shards, and a passing fork does not close that liveness gap. The independent review and its local proof remain the evidence for it. [Review](../audit/AUDIT01_INDEPENDENT_REVIEW.md#a01-h1) · [PoC](../audit/poc/AUDIT01_RouterParkDoS.t.sol)

## What was run, and what was not

The compiled source is the LIVE-02 tree. `git diff 161f8b405c8dcca6371c63f9ba8c96af8db7b338 HEAD -- src lib foundry.toml foundry.lock remappings.txt .gitmodules` is empty. HEAD is `942e8b90c0c377e227279db5af791a9d4ee36663`, which only adds the later docs and evidence commits. Forge is 1.7.1 (`4072e487`). The profile is `solc 0.8.26`, Cancun, via-IR, optimizer 44,444,444, except `RuleXShard` and `SharedCommitmentVault`, which stay at 200 runs. The RPC was the public read-only endpoint `https://mainnet.unichain.org`. Foundry reused its local cache of the pinned blocks; the pin checks still executed.

| Suite | Generation | Pin | This run |
| --- | --- | --- | --- |
| `Rc2UnichainForkTest` | Current source: `FairRouter`, `FairShardHook`, `PriceRiskAdapter`, `RuleXShard`. No `ImpactShardHook`, no `ClaimGateway`. | 64,201,758, parent `0x41d76ec5991bbee468de35992f0949f1c94ead8f517003efb14f78ed90926e08` | 5 passed, 5 skipped |
| `RcUnichainForkTest` | Current `RuleXShard` and `LendingSleeve`, RC1 router and hooks, mock vault over real USDC | same pin | 2 passed |
| `RcUnichainVaultForkTest` | Same RC1 path against Euler eUSDC-1 | 65,368,411, parent `0x3a36e471d61565114bd6ac0e4d3f5b2b171190675d85222af4f2cdffa4dfbdc9` | 2 passed |
| `UnichainOraclesForkTest` | Older suite. Deploys the current `PriceRiskAdapter` on the live feeds | 64,201,758, set with `UNICHAIN_FORK_BLOCK`. This suite does not re-check the parent hash | 5 passed |
| `UnichainIntegratedSwapForkTest` | Legacy share vault, `HookA_DynamicFee` and `HookB_BoundedImpact`, on the real PoolManager and feeds | same | 3 passed |

There is no existing Unichain mainnet test for `ImpactShardHook` or `ClaimGateway`. LIVE-02's public activity uses both, on Ethereum Sepolia. The Unichain Sepolia fork suites (`Live01UnichainSepoliaForkTest`, `Live01DemoUnichainSepoliaForkTest`, 5 tests, chain 1301) are a different network and were not run.

The five skips are `test_rc1Cells`, `test_rc2Cells`, `test_rc2Independence`, `test_rc2Occupancy` and `test_rc2Recycle8`. `Rc2UnichainForkTest` inherits them from the local gas bench, and they skip unless `RC2_BENCH=true`. They are not failed integrations.

## PoolManager, oracle and Euler

`RcForkPin` and the vault fixture require chain 130, the pinned block and that block's parent hash. The RC suites also require code at the canonical PoolManager `0x1F98400000000000000000000000000000000004` and 6/18 decimals on Circle USDC `0x078D782b760474a361dDA0AF3839290b0EF57AD6` and WETH9 `0x4200000000000000000000000000000000000006`. Swaps, claims and the lending sleeve's USDC movements go through that PoolManager. The traces show `sync`, `settle`, `take` and ERC-6909 `mint` on that address.

At block 64,201,758 the live adapter reported both sources live, uncertainty **8,082 pips**, valid for **4,487 seconds**, and an integer mid of **1,800 USD per ETH**. A one-WETH sell quoted **1,786,008,568** raw USDC and the recycle quoted **1,814,994,273**. The config hash was `0x4c47a57fb935fb4729ea110f8cf0fb2e990986afba2d65f8980fe067b10addd2`. The older oracle suite read the same feeds in the same block:

| Feed | Answer as logged | Age |
| --- | ---: | ---: |
| Chainlink ETH/USD `0xBcE70e194940a157f3A80566505a7E96f5238CCa` | 1,800,496,824,024,007,500,000 | 877 s |
| Chainlink USDC/USD `0xbd1cD1518eFB92a92100da62D4C488c810dFd75b` | 999,806,758,648,046,100 | 81,565 s |
| RedStone ETH `0xe8D9FbC10e00ecc9f0694617075fDAF657a76FB2` | 179,626,893,415 | 331 s |
| RedStone USDC `0xD15862FC3D5407A03B696548b6902D6464A69b8c` | 99,982,958 | 8,113 s |
| Sequencer `0x495639D9914e7D270c5dCC641BfB1d807423F813` | 0 | 16,936 s |

`currentReference` used **75,895** gas with those feeds cooled and **23,955** warm, inside the same test transaction. Pyth's stored ETH/USD at `0x2880aB155794e7179c9eE2e38200202908C17B43` was **11,970,315 seconds** old. The adapter does not use it, and the test records that a stored Pyth price is not a same-transaction reference. The Uniswap v3 WETH/USDC 0.3% pool returned a 30-minute TWAP tick of **201,370**, inside the test's 190,000–210,000 band. That is a coarse cross-check, not a quote.

Euler eUSDC-1 is `0x6eAe95ee783e4D862867C4e0E4c3f4B95AA682Ba`. At block 65,368,411 the test required its asset to be Circle USDC. The trace shows implementation `0x71d7250732591C41D1BdeB1EA0Ee730E138E0c8b` behind factory `0xbAd8b5BDFB2bcbcd78Cc9f1573D3Aad6E865e752`. Cash was **26,876,398,726** raw USDC before the sleeve deposit and **66,376,398,726** after it. The fork timestamp was 2026-12-01 09:19:43 UTC. The 30-day warp moved the fork clock to 2026-12-31 09:19:43 UTC. That interest is Euler's model on warped fork state. It is not a historical 30-day return and not income of the Sepolia deployment, which has no sleeve.

## LP deposits and withdrawals

Amounts are raw token units. USDC has 6 decimals and WETH has 18. `totals()` is `(backing[2], pools[2], owed[2], open commitments, LP count)`. At every reconciliation below, the PoolManager's ERC-6909 balance of the shard equalled `backing + owed` for both currencies. Owed was zero throughout these checkpoints.

**Current-source routed sell** (`test_fork_routedSellAndRecycle`, block 64,201,758). Three deposits, no `redeem`. Shard A received 20,000 USDC. Shard B received 30,000 and then 10,000. The live-feed sell reserved 18,000 USDC on A and 12,000 on B. A dropped out of the router. The recycle woke it.

| Point | Shard A USDC claims | Shard A WETH claims | Shard B USDC claims | Shard B WETH claims |
| --- | ---: | ---: | ---: | ---: |
| After the sell | 2,000,000,000 | 10,078,339,103,096,543,546 | 28,000,000,000 | 6,718,892,735,397,695,698 |
| After the recycle | 20,292,127,740 | 0 | 40,194,751,826 | 0 |

The two shards started from 60,000 USDC and no WETH. After the round trip they held **60,486,879,566** raw USDC and no WETH, **486,879,566** raw USDC more than the deposits. That difference is the sell/recycle spread on this quote. The test does not withdraw an LP, so it does not show an exit.

**RC1 lifecycle** (`test_fork_fullLifecycle`, same pin, mock vault). The lending shard is deposited 50,000, 30,000 and 20,000 USDC by A, B and C. A second shard is deposited 40,000 USDC. At every traced reconciliation, including the routed sell that names both shards, that second shard still held exactly 40,000 USDC and no WETH. After the trades, the mock-vault recall and both recycles, the lending shard's claims were **70,000,000,000** USDC and **10 WETH**, matching backing, with one commitment still open. C then called `redeem(1_000_000)`. One million parts per million is the whole unlocked balance. C was paid **14,000,000,000** raw USDC and no WETH. Its claim balance rose from 0 to that amount. The shard's claims fell to **56,000,000,000** USDC and stayed at 10 WETH, still equal to backing. The open commitment is why the WETH did not leave.

## Lending

The Euler test lends **39,500,000,000** raw USDC. `previewDeposit` and the measured share balance were both **35,645,772,567**. `valueOf` at entry was **39,499,999,999**, one raw unit under principal. After the warped 30 days, `valueOf` and the logged figure were **39,504,663,789**, and `maxRedeem` was still the full share balance. A funded sale of 9,000 USDC for 3 WETH settled while the shares were outstanding. LP B then exited its own shares. The controller recalled the rest. The vault had the cash to pay both.

| LP | USDC principal | Shares | USDC returned to the shard | Realized (returned − principal) |
| --- | ---: | ---: | ---: | ---: |
| A | 19,750,000,000 | 17,822,886,284 | 19,752,331,895 | +2,331,895 |
| B | 11,850,000,000 | 10,693,731,770 | 11,851,399,136 | +1,399,136 |
| C | 7,900,000,000 | 7,129,154,513 | 7,900,932,758 | +932,758 |
| Total | 39,500,000,000 | 35,645,772,567 | 39,504,663,789 | +4,663,789 |

B's credit was pending. A's and C's were active. Sleeve shares, principal and factory exposure ended at 0, and the sleeve held no ERC-20 USDC.

Physical shard claims around that lend:

| Point | USDC claims | WETH claims | Sleeve shares | USDC principal |
| --- | ---: | ---: | ---: | ---: |
| After the lend, before the sale | 60,500,000,000 | 0 | 35,645,772,567 | 39,500,000,000 |
| After the 9,000 USDC sale | 51,500,000,000 | 3,000,000,000,000,000,000 | 35,645,772,567 | 39,500,000,000 |
| After B's exit | 63,351,399,136 | 3,000,000,000,000,000,000 | 24,952,040,797 | 27,650,000,000 |
| After the recall | 91,004,663,789 | 3,000,000,000,000,000,000 | 0 | 0 |

The second test does not warp. It redeems all **35,645,772,567** shares for **39,499,999,999** raw USDC. The one-unit gap is the vault's preview at entry. Shard USDC claims were then **99,999,999,999**, again equal to backing. The RC1 lifecycle's lend uses `MockLendingVault`, not Euler: 39,500 USDC left the PoolManager, an illiquid recall reverted with `Illiquid` and changed nothing, a 10,000 USDC partial recall returned within 1 raw unit, and the full recall returned the principal within 3 raw units.

## Gas, by the way it was measured

Call-frame gas is `gasleft` around one `PoolSwapTest.swap`. It excludes the 21,000 intrinsic gas, calldata and refunds. `--isolate` gives each top-level call a cold transaction, which is the measurement GAS-01 published. Without `--isolate`, setup and the swap share one transaction, so the same call sees warm storage and a lower number. The two columns are the same source and the same pin. They are not two versions of the protocol.

| Cell | `--isolate` | Shared test transaction |
| --- | ---: | ---: |
| W1, RC2 fair router, live adapter, 1 leg | **727,766** | 494,366 |
| W1, RC2 fair router, fixed-price adapter | 643,317 | 471,905 |
| W1, RC1 router and hook, admin price | 670,113 | 476,269 |
| RC2 routed sell, 2 legs, live adapter | 802,630 | 592,718 |
| RC2 recycle, 2 legs, live adapter | 463,460 | 237,360 |

727,766 matches the GAS-01 Unichain-fork record. It is a Cancun-rule fork figure for the fair-router cell on `FairShardHook`. It is not the gas of a public Sepolia receipt, and it is not a measurement of LIVE-02 Hook B (`ImpactShardHook`). [GAS-01 record](../gas01/GAS01_RULEX_GAS_REPORT.md)

The legacy share-vault swaps, also at block 64,201,758, use `HookA_DynamicFee` and `HookB_BoundedImpact`. Those are not `FairShardHook` or `ImpactShardHook`. Their logged `gasleft` figures:

| Swap | Shared transaction | `--isolate` |
| --- | ---: | ---: |
| `HookB_BoundedImpact` shared core, 1,000 USDC → WETH | 288,995 | 413,751 |
| `HookB_BoundedImpact` shared core, 0.5 WETH → USDC | 206,433 | 408,757 |
| `HookA_DynamicFee` shared core, 1,000 USDC → WETH | 248,644 | 440,712 |
| `HookA_DynamicFee` shared core, 0.5 WETH → USDC | 223,868 | 435,804 |
| `HookA_DynamicFee` static mode, 1,000 USDC → WETH | 254,044 | 302,312 |

Both legacy hooks quoted beyond the live band. For 1,000 USDC the mid was 555,418,832,905,239,903 raw WETH, `HookB_BoundedImpact` quoted 548,727,596,296,189,344 and `HookA_DynamicFee` quoted 548,878,632,590,998,020. Those quotes and gas numbers belong to `SharedCommitmentVault`. They are not LIVE-02 sale gas, and they are not coverage of `ImpactShardHook`.

## Commands

| Command | Result |
| --- | --- |
| `UNICHAIN_RPC_URL=https://mainnet.unichain.org forge test --match-contract 'Rc2UnichainForkTest\|RcUnichainForkTest\|RcUnichainVaultForkTest' --isolate -vv` | 9 passed, 0 failed, 5 skipped. [Log](../../data/mainnet01/fork-current-isolate.log) |
| same match, without `--isolate`, `-vvv` | 9 passed, 0 failed, 5 skipped. [Log](../../data/mainnet01/fork-current-shared.log) |
| `UNICHAIN_RPC_URL=https://mainnet.unichain.org UNICHAIN_FORK_BLOCK=64201758 forge test --match-contract 'UnichainIntegratedSwapForkTest\|UnichainOraclesForkTest' -vvv` | 8 passed, 0 failed, 0 skipped. [Log](../../data/mainnet01/fork-legacy-pinned.log) |
| `UnichainIntegratedSwapForkTest` only, same pin, `--isolate -vv` | 3 passed. [Log](../../data/mainnet01/fork-legacy-swap-isolate.log) |
| `RcUnichainVaultForkTest -vvvv` | 2 passed. Accounting trace. [Log](../../data/mainnet01/vault-trace.log) |
| `test_fork_fullLifecycle` and `test_fork_routedSellAndRecycle -vvvv` | 2 passed. [Log](../../data/mainnet01/lifecycle-trace.log) |

No Solidity, test or compiler setting was changed. The working tree's only untracked files outside this evidence are `AGENTS.md` and `frontend/rc1-dashboard/live/generate-abi.mjs`.

## Limits

- The public LIVE-02 deployment was not re-executed. Its network is Ethereum Sepolia. LIVE-02 Hook B (`ImpactShardHook`) and `ClaimGateway` have no Unichain mainnet fork test. The legacy `HookB_BoundedImpact` rows above do not supply that coverage.
- A01-H1 remains open. These suites never park nine below-minimum shards.
- The lending gain is a 30-day warp of Euler's interest model. The no-warp recall lost one raw unit. Neither figure is a Sepolia yield.
- The legacy swap gas is the pre-RC vault. W1 727,766 is the isolated fork cell, not a Sepolia receipt.
- Unichain Sepolia's five fork tests were left unrun. They are not mainnet.

STOPPED: no push, merge, PR, deployment, or publication performed.
