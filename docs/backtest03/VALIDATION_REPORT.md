# BACKTEST-03 historical mainnet pricing replay

**Status — PARTIAL.** The offline replay processed 199,178 pinned Unichain swap records through all four reserve strategies and reconciled 36 strategy and scenario combinations. Historical adapter readings, route-level demand and vault redemption limits are missing. Historical Porkfolio fill rates and realized lending returns remain unidentifiable.

At a hypothetical 8,082-pip band, only eight prints had a competitive, fundable quote at the sampled median L2 gas price. The deterministic 10% routing sample included none of those eight. At zero uncertainty with every competitive, fundable print routed, sharing increased modeled fill by notional from **6.58% to 19.62%**, and reduced capacity refusals from **55,674 to 33,302**. This result depends on the zero-band and routing assumptions. In the 8,082-pip scenario the reserve structures filled the same volume.

## Observed inputs

- The existing archive covers Unichain blocks 64,158,812–65,368,411 and the UTC interval 2026-11-17 09:19:31 through 2026-12-01 09:19:30. It contains 35 USDC/native ETH or USDC/WETH pools, 165,216 prints in the dominant pool, and 25,455,818.428395 USDC in aggregate absolute event notional. The gzip matches the recorded SHA-256. The replay verified strict block/transaction/log ordering, unique transaction/log identities, and agreement with the archive's one-second-per-block timestamp reconstruction. [Input hashes and counts](../../data/backtest03/validation.json)
- Twenty prints have a zero leg. Of the 199,158 two-leg prints, 11,623 are from pools with hooks. All contribute to the observation counts and valid-notional denominators as applicable. The 187,535 valid hookless prints can enter the quote comparison. Pinned v4 emits the core `Swap` event before applying hook balance deltas. The archive lacks the final trader deltas for those hooked pools. Even the hookless prints only identify local legs within executed transactions. The archive lacks route alternatives, exact-input or exact-output intent, deadlines, aggregator decisions and failed or unsent orders. [Pinned PoolManager](../../lib/v4-periphery/lib/v4-core/src/PoolManager.sol)
- The 337 eUSDC-1 samples include conversion rates, total assets and total shares. They lack hourly cash, sleeve-specific `maxDeposit` and `maxRedeem`, realized deposit/redemption slippage, liquidity from repayments, and the effects of Porkfolio itself on the rate and cash. The historical end pin records **26,876.40 USDC** in cash and a coarse third-party probe for `maxDeposit`. The opening sample had **44,057.85 USDC** of total vault assets. One separate MAINNET-01 recording establishes a working adapter reading with an 8,082-pip band at block 64,201,758. Feed rounds and timestamps, adapter mid/band history, sequencer grace state and per-event disagreement checks were unavailable over the replay window. [MAINNET-01 evidence](../mainnet01/VALIDATION_REPORT.md)
- The 200 sampled receipts provide median execution gas **151,162**, median effective L2 price **0.002749548 gwei**, and median L1 fee **2,991,956,234 wei**. These are transaction-level observations. The replay applies the sample medians uniformly because the counterfactual calldata and routing overhead are unknown. [Receipt provenance](../../data/backtest03/validation.json)

## Replay mechanics

**Common inventory and routing.** Every path starts with the BACKTEST-02 inventory of 5,000,000 USDC and 1,666.666666666666666666 WETH. Isolated reserves divide both currencies in thirds, with any division residue in the 500-pip book. The other two books cover fees 100/3,000/10,000 and all other keys, respectively. The shared paths use a single book. Each book represents one already active, unlocked LP in an accepted and unpaused shard with access to both hooks. Native ETH is mapped to WETH one-for-one. Gas for wrapping, initial deployment, approvals and LP entry and exit is outside the replay. [BACKTEST-02 inventory and assignment](../backtest02/VALIDATION_REPORT.md)

**Pricing.** The reference is the dominant pool's latest post-swap sqrt price from a strictly earlier block, up to 300 seconds old. The code converts it into raw WETH per raw USDC, Q64.96, in the configured adapter order. This is a lagged venue price proxy. The 8,082-pip run applies the one recorded uncertainty throughout, and the zero-band run removes uncertainty as a sensitivity. The missing-reference run leaves all comparable prints unpriced and gates off lending. It measures data coverage. Every pricing scenario retains the same demand order. [LIVE-02 parameter construction](../../script/live01/Live01System.sol)

**Quote and fill.** Hook A uses the print's WETH input to calculate USDC out with its two floors and zero fixed edge. Hook B uses the print's USDC output and applies the two ceilings, including its edge of 10 pips plus 40 pips per 10,000 USDC rounded up, with a maximum of 200 pips. It checks raw amount bounds. A quote first has to match or improve the printed terms in its own exact side. The modeled incremental trader gas then has to fit within the quote's USDC-equivalent price improvement. The replay ranks the surviving quotes by that improvement after incremental gas and takes the best fundable quote, with A winning ties. The transaction hash selects a deterministic roughly 10% sample among the qualified opportunities. The all-eligible sensitivity fills every remaining eligible print. These assumptions model opportunity capture in place of missing trader routing data. [Hook A](../../src/rc2/FairShardHook.sol), [Hook B](../../src/rc2/ImpactShardHook.sol)

**Capacity and settlement.** One mature LP with free USDC `U` and committed USDC `E` can fund at most `max(0, floor((9U − E) / 10))` raw USDC. Funding also requires the 1,000-USDC router weight floor. A funded sell immediately debits free USDC and locks the WETH received in that hook's commitment. A reverse print can only buy the full WETH from one open, exactly sized commitment in the eligible book. Hook B prices that recycle using its original funded USDC. Any remaining commitment is scheduled for permissionless in-kind recovery in the first second after the 600-second deadline, with recovery gas. Initial or already recovered WETH cannot be sold through a recycle. No exact reverse match occurred in the 36 replay paths. There is no LP exit stream, multi-leg routing, replenishment, or arbitrary reverse trade. [Rule-X capacity and settlement](../../src/rc/RuleXLedger.sol), [Shard recovery](../../src/rc/RuleXShard.sol)

**Lending.** Fixed lending targets 20% of starting USDC. Conditional lending takes 1.25 times the highest committed-plus-requested USDC total over the last 24 completed hourly buckets, then converts that buffer into required free USDC using the 90% exposure formula. The requests are the comparable USDC-out prints, including refused requests. It requires a positive 24-hour conversion-rate change and a 72-hour simple return estimate at least twice lend-plus-recall gas. A 24-hour decline triggers full recall and a 72-hour pause. Both controllers use a 50,000-USDC rebalance band, a simulated factory cap of 2.5 million USDC and the sleeve's 50% cap against unlocked USDC plus principal. They reuse the end-pin `maxDeposit` probe as a static ceiling. The withdrawal reserve is zero in this replay because the archive lacks an LP exit stream. Each path attempts to wind down after seven days, retries hourly if it cannot return all shares, and attempts a final recall at the window boundary. Unrecalled shares remain outside the trading reserve. [RC2 policy](../release/RC2_PREREGISTRATION.md#8-economic-comparison-priorities-3-and-5), [Sleeve source](../../src/rc/LendingSleeve.sol)

**Vault and transaction costs.** The cash cases allow full redemption, redemption up to a modeled hourly budget of 25% of the latest vault asset sample, or no redemption. These are assumptions about cash available to the sleeve, including the possibility that borrowers have used the new deposits. The controller debits exact assets, floors share minting at the sampled rate, caps burned shares, allocates proportional principal, and credits only redeemed assets. It pays modeled gas for zero and partial recalls. The valuation carries unredeemed shares at the sampled rate. This applies a fixed historical rate series even when deposits dwarf the vault. The resulting earnings, especially marked yield on illiquid shares, have no historical income interpretation. Gas units for single-leg A/B sells, recycles and recovery come from the archived LIVE-02 receipt ledger. Lend and recall use the BACKTEST-02 operation budgets of 3,934,015 and 2,066,479 gas, including the latter as a proxy cost for an unsuccessful recall. Every modeled transaction also pays the median L1 fee. The 2 gwei run changes the competitiveness gate, policy cost gate and net costs together. [LIVE-02 receipt ledger](../../data/live02/public/execution/ledger.json), [BACKTEST-02 gas inputs](../../data/backtest02/replay.py)

## Counterfactual results

The fill share uses filled print USDC notional divided by all valid historical USDC notional. Competitive availability counts prints clearing price, incremental gas and current funding gates, before applying the routing sample. Utilization is the time-weighted percentage of starting USDC in outstanding commitments or lent principal. The CSV also reports mean fundable USDC, refusal sizes and an instantaneous restored-capacity diagnostic. This diagnostic counts capacity failures that would clear if the current sleeve mark were immediately returned, using the same evolving reserve state. It differs from the comparison to a separate no-lending path because fill history changes along with reserve capacity.

| Scenario | Price competitive | Competitive and fundable | Potential fills | Fill notional |
| --- | ---: | ---: | ---: | ---: |
| 8,082 pips, median gas, 10% routing | 11 | 8 | 0 | 0.00% |
| 8,082 pips, median gas, all eligible | 11 | 8 | 8 | 0.11% |
| 8,082 pips, 2 gwei, 10% routing | 11 | 3 | 0 | 0.00% |
| Zero band, median gas, 10% routing | 86,699 | 69,127 | 6,959 | 4.73% |
| Zero band, 2 gwei, 10% routing | 86,699 | 265 | 17 | 0.14% |

These rows match across all four reserve strategies. Each has zero capacity refusals. The eight eligible 8,082-pip prints include one B fill and seven A fills in the all-eligible scenario. The zero-band result is highly sensitive to incremental gas and the available price improvement on small prints. [Full comparison CSV](../../data/backtest03/strategy_summary.csv), [Quote and fill graph](../../data/backtest03/charts/quote_availability_and_fill.png)

The next table uses **zero band, median gas and all eligible prints**. Trading contribution is the terminal mark of the net inventory change caused by trading. Gas-adjusted net is relative to holding the exact opening inventory and deducts trader, recovery, lend and recall gas. The CSV also gives LP-only net after LP-paid recovery and lending gas, realized and unrealized yield separately, and basis points of the $10 million sizing reference.

| Reserve | Fills | Fill notional | Capacity refusals | Mean committed / lent | Trading contribution | Lending increment before gas | Gas-adjusted net |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Isolated | 13,453 | 6.58% | 55,674 | 0.017% / 0.00% | −$69,395 | $0 | −$69,457 |
| Shared | 35,825 | 19.62% | 33,302 | 0.050% / 0.00% | −$23,206 | $0 | −$23,366 |
| Shared + fixed | 35,260 | 19.62% | 33,867 | 0.050% / 11.12% | −$24,699 | $324 | −$24,534 |
| Shared + conditional | 35,040 | 19.62% | 34,087 | 0.050% / 16.31% | −$22,646 | $460 | −$22,345 |

Lending changed which prints filled. Fixed and conditional lending missed 565 and 785 additional orders respectively compared with the no-lending book while filling roughly the same USDC notional. On each sleeve's own path, immediate full redemption at the share mark would have cleared 15,506 and 20,478 of the capacity refusals. Fixed lending fell **$1,168** behind the no-lending reserve. Conditional lending finished **$1,021** ahead, while still losing **$22,345** against holding. The higher terminal trading contribution includes the effect of different fills. [Capital and returns graph](../../data/backtest03/charts/capital_and_returns.png)

For the shared book in the **zero-band, median-gas, 10%-routing** case, positively marked trades added **$23,753** and negatively marked trades lost **$10,215** at the final dominant-pool mark of **$1,702.94 per ETH**. The trading contribution was **+$13,538** and the approximately five-minute markout was **−$1,062**. Buy-and-hold equity was **$7,838,232** at that mark. Shared gross equity was **$7,851,771**, down about **$2.15 million** from the $10 million sizing reference, which values the opening WETH at $3,000. Gas-adjusted shared net against holding was **+$13,508** at median gas and **+$665** at 2 gwei, where there were only 17 potential fills. The valuation effect of holding WETH and the counterfactual trading contribution are both visible in the CSV.

### Recall outcomes

| 8,082-pip band, median gas, 10% routing | Strategy | Zero / partial recalls | Principal still lent | Yield realized / marked | Net with realized yield only |
| --- | --- | ---: | ---: | ---: | ---: |
| Full cash | Fixed | 0 / 0 | $0 | $476 / $0 | $476 |
| Full cash | Conditional | 0 / 0 | $0 | $1,020 / $0 | $1,020 |
| 25% of sampled vault assets | Fixed | 0 / 105 | $990,030 | $364 / $55 | $363 |
| 25% of sampled vault assets | Conditional | 0 / 146 | $1,079,683 | $485 / $442 | $484 |
| Zero cash | Fixed | 169 / 0 | $1,000,000 | $0 / $478 | −$1.64 |
| Zero cash | Conditional | 146 / 0 | $2,500,000 | $0 / $1,022 | −$1.41 |

Marked yield in the table is unrealized. Even the realized-only net continues to carry unrecalled principal as an asset and reports the locked amount separately. A loss of principal would reduce returns independently of gas. At 2 gwei in the 25%-cash, 8,082-pip case, fixed and conditional lending lost **$353** and **$95** versus holding, inclusive of marked yield. [Recall and realized-return graph](../../data/backtest03/charts/recall_and_realized_return.png)

## Reproduction and verification

From the repository root, with the archived commit already in the object store, run Python 3.11 and Matplotlib 3.8.0 for the figures. The replay uses the Python standard library. None of these commands fetch or modify historical inputs.

```sh
python3 -B -m unittest discover -s test/backtest03 -v
python3 -B script/backtest03/replay.py
MPLCONFIGDIR=/private/tmp/mpl-porkfolio-backtest03 python3 -B script/backtest03/charts.py
shasum -a 256 -c data/backtest03/replay-output.sha256
```

- **Python and replay** — Five tests passed covering integer quote rounding and edge limits, capacity and expiry, exact reverse matching, routing, incremental gas and sleeve principal during partial and failed recalls. The full replay checks row classification, conservation of raw USDC and WETH, basis, open commitments and terminal trading P&L. [Commands and results](../../data/backtest03/validation_commands.log)
- **Foundry** — `forge fmt --check` passed. `forge build --offline` passed against the existing cache with lint output. `forge test -vvv --offline` reported **1,134 passed, 0 failed, 177 skipped**. The two-hook tests used the pinned local v4 PoolManager and passed eight cases, including simultaneous funding, recycle and in-kind recovery. The 28 lending tests passed. The targeted RC and RC2 invariant run passed **six invariants**, 64 runs and 4,096 calls per invariant with zero handler reverts. The command transcript includes the RPC environment exclusions and tool version. [Commands and results](../../data/backtest03/validation_commands.log)
- **Residual gaps** — No new mainnet fork, transaction-level route reconstruction, historical oracle reconstruction or historical vault cash replay was run. The earlier pinned fork checked the real vault and Hook A on Unichain and records the absence of mainnet fork coverage for the LIVE-02 Hook B. Local Solidity tests validate the underlying mechanisms. The Python replay itself models one LP per book and does not execute every historical row against PoolManager. [Prior fork scope](../mainnet01/VALIDATION_REPORT.md)
- **Files and commits** — New replay and plotting scripts in `script/backtest03/`, Python tests in `test/backtest03/`, outputs in `data/backtest03/`, and this report. No local commits. The existing dirty branch was preserved. The sealed holdout was left untouched.
- **Next action requiring human approval** — Review the assumptions before any further data acquisition. A historical execution claim would need adapter feed intervals, transaction-level trader deltas and routes, and block-specific vault liquidity and sleeve limits.

STOPPED: no push, merge, PR, deployment, or publication performed.
