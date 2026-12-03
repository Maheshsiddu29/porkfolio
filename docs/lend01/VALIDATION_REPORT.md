# LEND-01 validation report

**PASS for the existing sleeve integration, vault provenance, historical price samples and archived economic comparison.** Both pinned lending tests passed with Euler's actual Unichain vault code. The conditional model still provided no evidence of a positive incremental lending result, and the Sepolia demo shard has zero lending earnings.

The LIQ-01 public balance and inventory delta now both use **2,272,942,921,196,593,689 raw pETH**. The authoritative acceptance and final recycle records agree with the exact PoolManager balance read at Sepolia block 12,262,569. The previous report rounded the integer by 11 raw units. All 138 LIVE-02 preservation hashes passed. [Corrected LIQ-01 report](../liq01/VALIDATION_REPORT.md#measured-balances) · [Read-only chain evidence](../../data/lend01/chain-evidence.json)

## Euler deployment and historical observations

- Unichain chain ID 130, fork block **65,368,411**, hash `0x139d033637895cc8ea35084c8213d406e66cb9e65142b3d42a7cc2e1b8e7cfd4`. The fork checks its pinned parent hash. Vault **eUSDC-1** is `0x6eAe95ee783e4D862867C4e0E4c3f4B95AA682Ba`. The underlying is Circle's native USDC at `0x078D782b760474a361dDA0AF3839290b0EF57AD6`. Asset and shares each have six decimals. [Fork fixture](../../test/rc/fork/RcUnichainVaultFork.t.sol#L17-L49) · [Circle Unichain USDC address](https://developers.circle.com/stablecoins/usdc-contract-addresses)
- The successful creation receipt at block **15,408,102** on 2025-05-02 at 03:27:41 UTC contains the factory's indexed `ProxyCreated` event for this address. The factory is `0xbAd8b5BDFB2bcbcd78Cc9f1573D3Aad6E865e752`. The event and the pinned factory's `getProxyConfig` both identify an upgradeable proxy with implementation `0x71d7250732591C41D1BdeB1EA0Ee730E138E0c8b`. A direct `isProxy` call returned true. Euler's Unichain verification record associates the implementation with its `422bf244` source revision. This run matched the proxy and implementation runtime hashes to the historical repository observations. It relied on Euler's own source provenance report for the build mapping. [Creation receipt and code hashes](../../data/lend01/chain-evidence.json) · [Euler Unichain addresses](https://raw.githubusercontent.com/euler-xyz/euler-interfaces/master/addresses/130/CoreAddresses.json) · [Euler verification report](https://github.com/euler-xyz/euler-interfaces/blob/master/verify/130.md)
- At the pin, Euler reported cash of **26,876,398,726** raw USDC and borrows of **13,004,385,779**. `previewRedeem(1_000_000)` and `convertToAssets(1_000_000)` both returned **1,108,125** raw USDC. These are time-specific vault views. Vault code, borrower solvency, governance and cash available at a future redemption remain external dependencies. [Pinned reads](../../data/lend01/chain-evidence.json) · [Euler Vault Kit mechanics](https://github.com/euler-xyz/euler-vault-kit/blob/master/docs/whitepaper.md)

The historical CSV at commit `10c32de03bb169f734dfcffea1aa9bc38b108761`, path `data/rc1/historical/vault_share_price.csv`, contains 337 hourly samples. Read-only RPC independently matched the block hash, timestamp, exchange rate, total assets and total supply at the first, midpoint and last blocks. One whole share is 1,000,000 raw shares. [Verified samples](../../data/lend01/chain-evidence.json)

| Unichain block | Timestamp UTC | Raw USDC per whole share | Total raw USDC | Total raw shares |
| --- | --- | ---: | ---: | ---: |
| 64,158,811 | 2026-11-17 09:19:30 | 1,107,596 | 44,057,845,399 | 39,777,799,632 |
| 64,763,611 | 2026-11-24 09:19:30 | 1,107,930 | 37,508,126,677 | 33,854,127,399 |
| 65,368,411 | 2026-12-01 09:19:30 | 1,108,125 | 39,880,784,505 | 35,989,304,390 |

Over those 14 days, the sampled conversion increased by **529 raw USDC per whole share**. Relative to the first sample, that is `529 / 1,107,596`, or **+0.0477611%** for the interval. The last seven days increased by 195 raw USDC per whole share, **+0.0176004%**. These changes describe the vault's historical conversion rate at the sampled blocks. They carry conversion rounding and say nothing about the amount a given sleeve could redeem in a future block.

## Pinned fork accounting

`RcUnichainVaultForkTest` exercised the deployed PoolManager and Euler vault in a Foundry fork. The test harness supplied local token balances, created its own Porkfolio shard and sleeve and granted the fixture a 1,000,000-USDC aggregate vault cap and 50% sleeve cap. Amounts below are raw units. USDC and vault shares use six decimals. WETH uses 18. [Fork source](../../test/rc/fork/RcUnichainVaultFork.t.sol) · [Passing trace](../../data/lend01/unichain-vault-fork.log)

| Step | Shard USDC backing | Shard WETH backing | Sleeve shares | Outstanding USDC basis |
| --- | ---: | ---: | ---: | ---: |
| LP deposits | 100,000,000,000 | 0 | 0 | 0 |
| Lend 39,500,000,000 to Euler | 60,500,000,000 | 0 | 35,645,772,567 | 39,500,000,000 |
| After 30-day test warp and funded sell | 51,500,000,000 | 3,000,000,000,000,000,000 | 35,645,772,567 | 39,500,000,000 |
| LP B redeems its shares | 63,351,399,136 | 3,000,000,000,000,000,000 | 24,952,040,797 | 27,650,000,000 |
| Controller recalls A and C | 91,004,663,789 | 3,000,000,000,000,000,000 | 0 | 0 |

The vault's cash rose from **26,876,398,726** to **66,376,398,726** raw USDC when the sleeve deposited. The shares' conservative value was **39,499,999,999** at entry and **39,504,663,789** after the test's 30-day warp. The funded sale paid 9,000 USDC from the shard against 3 WETH and left one commitment open. Neither lending redemption changed that commitment. Shard physical claims matched its two backing balances at the reconciliation points. Sleeve physical shares matched the LP share sum and factory exposure matched outstanding basis. The sleeve held zero ERC-20 USDC at rest.

| LP | Initial shard USDC deposit | Lent USDC basis | Vault shares minted | USDC returned to shard | Result on sleeve ledger |
| --- | ---: | ---: | ---: | ---: | ---: |
| A | 50,000,000,000 | 19,750,000,000 | 17,822,886,284 | 19,752,331,895 | +2,331,895 |
| B | 30,000,000,000 | 11,850,000,000 | 10,693,731,770 | 11,851,399,136 | +1,399,136 |
| C | 20,000,000,000 | 7,900,000,000 | 7,129,154,513 | 7,900,932,758 | +932,758 |
| Total | 100,000,000,000 | 39,500,000,000 | 35,645,772,567 | 39,504,663,789 | +4,663,789 |

LP B's proceeds were credited pending and A and C's recall proceeds were active. The total fork realization was **4.663789 test USDC** from Euler's actual interest model applied to time-warped fork state. It does not measure public Porkfolio income or a historical 30-day return. The other test checked the `maxRedeem` minimum against the pinned vault. It returned all **35,645,772,567** shares without a warp, redeemed **39,499,999,999** raw USDC and left a one-unit rounding loss. That fork had enough cash for full recall. The existing local tests provide partial and zero `maxRedeem` coverage with a fixture vault. They also cover slippage, accounting on loss, pending-tranche limits, balance-delta checks, freeze and disable, and conservation. [Fork trace](../../data/lend01/unichain-vault-fork.log) · [Local lending tests](../../test/rc/RcLending.t.sol)

## RC1 and RC2 economic comparison

The studies both use the same **192 in-sample val3 worlds** with constructed demand. The observed-price mode supplies seven days of Euler conversion-rate changes to those worlds. The re-aggregation reproduced all 18 RC1 lending headline means at 2 gwei and 23 RC2 shared-reserve means across their tested gas assumptions. The six RC2 fixed-lending scenarios, including the observed-price mode, matched the corresponding RC1 decision and outcome digests in **1,152 of 1,152** paired worlds. Confidence intervals below come from the archived bootstrap summaries. [Reproduced statistics and source hashes](../../data/lend01/economics-replay.json) · [RC2 release report](../release/RC2_RELEASE_REPORT.md#5-priority-3-lending)

| Paired comparison | Simulated mean lending result per world-week | Mean net change versus no lending | Archived 95% CI on net change |
| --- | ---: | ---: | ---: |
| RC1 shared, fixed 20%, r4, 2 gwei | +$458.31 | −$48,779.94 | [−$53,857.67, −$43,912.21] |
| RC1 shared, fixed 40%, r4, 2 gwei | +$947.88 | −$115,981.41 | [−$127,656.99, −$105,048.19] |
| RC1 16 shards, fixed 20%, r4, 2 gwei | +$464.56 | −$72,615.58 | [−$77,962.74, −$67,544.08] |
| RC1 shared, fixed 20%, observed prices, 2 gwei | +$106.77 | −$48,681.83 | [−$53,736.02, −$43,891.79] |
| RC2 shared, fixed 20%, r4, 2 gwei | +$458.31 | −$48,779.94 | [−$53,680.25, −$43,958.02] |
| RC2 shared, conditional, r4, 2 gwei | $0 | $0 | [$0, $0] |
| RC2 shared, conditional, r4, 0.01 gwei | +$0.002245 | −$0.238323 | [−$0.714969, $0] |
| RC2 shared, conditional, observed prices, 0.01 gwei | +$0.000585 | −$0.239983 | [−$0.719950, $0] |

Fixed lending lost net value across all reproduced comparisons. At 20% in RC2's r4 scenario it blocked about **14.3% of requested USDC** under the study's instantaneous restored-capital diagnostic. The main loss was the trading contribution forgone when capital left the execution reserve. The conditional policy saw a positive target in 193 of 32,256 vault-hours per shared-reserve scenario. In r4 at 2 gwei, 192 candidates failed the rate gate and the remaining one failed the cost gate. At 0.01 gwei, the sole r4 lend earned **$0.431006** of modeled vault proceeds above cost basis, blocked two quotes and reduced net by **$45.76** in that world. The observed-price mode also lent in one world at low gas, with **$0.112228** lending result and **−$46.08** net in that world. The archived 16-shard conditional case yielded zero incremental net at 2 gwei. [Replay data](../../data/lend01/economics-replay.json) · [Existing model results](../release/RC2_RELEASE_REPORT.md#5-priority-3-lending)

Automatic lending remains disabled because the tested policy had no statistically supported net gain and the demand scenarios rarely left capital idle after reserves. The simulations use assumed gas prices and simplified liquidity windows. They neither estimate production returns nor settle the economics for genuinely idle capital under independently observed order flow. The current public Sepolia shard has no sleeve, so its recorded recycle and recovery amounts contain **zero lending income**. [No-sleeve state and corrected balance](../../data/lend01/chain-evidence.json) · [Architecture and conditions](LENDING_ARCHITECTURE.md#when-lending-adds-value)

## Reproduction and remaining limits

| Command | Observed result |
| --- | --- |
| `forge fmt --check` | Exit 0. [Formatter log](../../data/lend01/formatter.log) |
| `forge build` | Exit 0 using cached artifacts, with existing lint warnings. [Build log](../../data/lend01/build.log) |
| `forge test -vvv` | 1,121 passed, 0 failed, 131 skipped across 145 suites. [Default test log](../../data/lend01/forge-test.log) |
| `forge test -vvv --match-contract '^RcLendingTest$'` | 28 passed, 0 failed, 0 skipped. [Lending regression log](../../data/lend01/rc-lending.log) |
| `forge test -vvv --match-contract '^RcInvariantTest$'` | 3 passed, 4,096 handler calls and zero handler reverts each. [Invariant log](../../data/lend01/rc-invariants.log) |
| `UNICHAIN_RPC_URL=https://mainnet.unichain.org forge test -vvvv --match-contract '^RcUnichainVaultForkTest$'` | 2 passed, 0 failed, 0 skipped. [Fork trace](../../data/lend01/unichain-vault-fork.log) |
| `python3 -I data/lend01/read-chain.py` | Exit 0. Verified the pinned views, creation receipt, historical samples and Sepolia balances through public read-only RPC. [Chain evidence](../../data/lend01/chain-evidence.json) |
| `python3 -I data/lend01/replay-economics.py` | Exit 0. Recomputed paired means from frozen world outputs and compared them with the committed summaries. [Economic evidence](../../data/lend01/economics-replay.json) |
| `shasum -a 256 -c data/liq01/live02-preserved.sha256` | All 138 checks passed. |

The original simulations were re-aggregated from existing world outputs. Full event simulation, every hourly historical RPC sample, deep invariants and opt-in suites outside this lending task were outside the rerun. Real-vault illiquidity and governance changes were outside both fork cases. The first Sepolia request through Python returned HTTP 403, and the same pinned reads succeeded with Cast's RPC client. Foundry emitted a local signature-cache write warning on some sandboxed commands. The test assertions completed.

The only workspace changes were this report, [Lending architecture](LENDING_ARCHITECTURE.md), the [LIQ-01 precision correction](../liq01/VALIDATION_REPORT.md#measured-balances), and evidence under `data/lend01/`. No architecture or contracts changed. No local commits were made. A real-funds deployment or a decision to enable automated lending would require separate owner authorization. This validation is complete without either action.

STOPPED: no push, merge, PR, deployment, or publication performed.
