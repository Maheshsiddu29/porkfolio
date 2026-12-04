# BACKTEST-02 validation report

**Status: PARTIAL.** The 199,178 pinned Unichain swaps and the 337 Euler share-price samples were replayed in timestamp order through isolated reserves, one shared reserve, fixed lending and conditional lending. The sealed holdout was not opened. Executed swap prints are the observations. They are not a complete demand record: quotes that never reached a pool, failed transactions and flow that would not have been routed to a reserve are absent.

## Provenance checks

| Check | Result |
| --- | --- |
| Gzip SHA-256 | `a7d66220547cc6000ce6f0dc0f2dca9cc525aa0caf71ce7723576805ffe8fd52` |
| Matches the historical report | True |
| Rows | 199,178 |
| Pools, each with USDC against native ETH or WETH | 35 |
| Duplicate (block, tx, log) | 0 |
| Duplicate (tx, log) | 0 |
| Timestamp equals 1,794,907,171 + block − 64,158,812 | 0 mismatches |
| File order already chronological | True |
| Zero legs / same-sign legs | 20 / 0 |
| USDC notional, abs(USDC raw) / 1e6 | 25,455,818.43 |
| Dominant pool, swapper paid / received USDC | 82,652 / 82,564 |
| Median leg-price / post-swap sqrt price | 1.0000 |
| Swaps whose leg price differs from the sqrt price by more than 50% | 1 |
| Vault samples, rates 1,107,596 to 1,108,125, time monotonic | 337, True |
| Receipt-sample median fee at the event price | 0.000991 USDC |

USDC amounts are the 6-decimal leg. ETH and WETH amounts are the 18-decimal leg. The script treats native ETH and WETH as one inventory at one to one. That is an assumption. The post-swap sqrt price is not the execution price, so the leg-price ratio is a consistency check, not an identity.

Swapper-paid USDC is a negative USDC delta. Swapper-received USDC is a positive delta. A reserve fill takes the opposite deltas and must hold the asset the swapper receives. A shortfall rejects the whole swap.

## Rules, fixed before the results

Every strategy starts from the reference inventory: 5,000,000 USDC and 1,666.666666666666666666 WETH. The swap list, order and starting inventory are the same. Isolated reserves split that inventory into three equal books. The remainder of the division stays on book A, so the three books sum to the shared inventory.

Book assignment uses the pool key fee, not the outcome: 500 pips to A, 100, 3,000 and 10,000 pips to B, and every dynamic or other fee to C. Observed notional by book:

| Book | Pools | Swaps | USDC notional |
| --- | ---: | ---: | ---: |
| A | 7 | 168,253 | 25,387,581 |
| B | 17 | 22,416 | 52,577 |
| C | 11 | 8,509 | 15,661 |

Lending, when it runs, moves free USDC into the Euler share-price series at the latest sample and cannot fill a swap until a later sample recalls it. Income is the integer share-price change on the shares held. Fixed caps are 20% and 40% of that book's starting USDC. Conditional lending uses the recorded RC2 gates without a search: a 1.25 times trailing-24-hour peak buffer, a 50% cap, a positive trailing-24-hour share-price change, a 72-hour pause after any downtick, and a cost gate at the gas price named on the row. The first day has no 24-hour rate history, so the rate gate stays shut. No horizon, cap or gas price was dropped after the run.

The pool fee is not credited to the reserve. Modeled trading P&L is the inventory's price change to the next same-pool print at least 60 seconds later and at least 300 seconds later. Missing future prints stay out of the sum. Gas is charged on every fill and on every lend or recall. The observed column uses the receipt-sample median fee plus measured lend gas at 0.00275 gwei. The 2 gwei column uses 296,061 gas per fill and the measured lend and recall gas.

## Results

Fill share is filled USDC notional over requested USDC notional. Utilisation is the time-weighted average, from the window anchor to the window end, of the largest of the USDC drawdown, the ETH drawdown and the lent fraction. The busiest-book column is that quantity for the book with the highest average. Net figures are markout plus lending income minus gas.

| Strategy | Fill share | Rejected USDC | Utilisation | Busiest book | Mean USDC lent | Lending income | 5-minute markout | Net, observed fee | Net, 2 gwei |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Isolated | 100.00% | 0 | 0.021 | 0.063 | 0 | $0.0000 | -$5,423 | -$5,620 | -$359,200 |
| Shared | 100.00% | 0 | 0.021 | 0.021 | 0 | $0.0000 | -$5,423 | -$5,620 | -$359,200 |
| Fixed 20% | 100.00% | 0 | 0.200 | 0.200 | 1,000,000 | $477 | -$5,423 | -$5,148 | -$362,813 |
| Fixed 40% | 100.00% | 0 | 0.400 | 0.400 | 2,000,000 | $955 | -$5,423 | -$4,671 | -$362,336 |
| Conditional, observed gas | 100.00% | 0 | 0.464 | 0.464 | 2,321,430 | $1,022 | -$5,423 | -$4,603 | -$361,971 |
| Conditional, 2 gwei | 100.00% | 0 | 0.464 | 0.464 | 2,321,430 | $1,022 | -$5,423 | -$4,603 | -$361,971 |

Unfavorable results, as computed:

- Every swap with two nonzero, opposite-sign legs filled in every strategy. The 20 rejected rows are the zero-leg prints, and their USDC notional is zero. Isolated and shared markouts match because the fills match. Book A is the 500-pip fee tier: 99.7% of notional and one third of the inventory. Its tightest free USDC balance was 1,416,197. The shared book's tightest free USDC balance was 4,747,097.
- Five-minute markout on the shared reserve's fills is -$5,423. One-minute markout is -$5,187. 94 shared fills have no later same-pool print inside the file. The reserve is not credited with the pool fee.
- At 2 gwei, shared-reserve net is -$359,200. At the observed median transaction fee it is -$5,620.
- Fixed 20% keeps 1,000,000 USDC lent, earns $477, and rejects 0 USDC for lack of free USDC. Against the shared reserve, its net is $472 at the observed fee and -$3,613 at 2 gwei. The 2 gwei gap is 328 recall transactions and 1 lend. Fixed 40% earns $955 and is -$3,135 at 2 gwei against the shared reserve. The larger cap earns more yield and pays the same transaction count, and it is still behind at 2 gwei.
- Conditional lending sends 1 lend and 304 recalls at both gas prices. The 72-hour interest estimate cleared the cost gate at 2 gwei as well as at the observed price, so the two rows are the same path. It earns $1,022 and rejects 0 USDC while lent. Against the shared reserve it is $1,017 at the observed fee and -$2,771 at 2 gwei.
- The pin's observed vault cash is about 26,876 USDC. The lends above are 37 to 86 times that cash. The income assumes every recall succeeded. The file has no hourly cash series, so that assumption is not an observation.

No valid swap was rejected because capital was lent. The lending opportunity cost on this file is the gas of the hourly recall against the share-price yield, not a lost fill. At 2 gwei the gas is larger than the yield for every lend row. At the observed fee the yield is larger than the gas, by about the lending income itself.

## What this is not

The replay does not apply the synthetic V4SIM hurdle, shadow price or acceptance model. It does not say these swaps would have been offered to a Porkfolio hook. It does not open the sealed Ethereum holdout, and it does not buy or refetch logs. One cash figure for eUSDC-1 exists at the pin, about 26,876 USDC, and there is no hourly cash series, so recall is assumed to succeed at the share price. A lend larger than that cash could not have been recalled from the vault as it stood at the pin.

## Files

- `data/backtest02/replay.py`
- `data/backtest02/validation.json`
- `data/backtest02/strategy_summary.csv`
- `data/backtest02/strategy_summary.json`
- `data/backtest02/charts/`

No Solidity, router change, deployment or broadcast.

STOPPED: no push, merge, PR, deployment, or publication performed.
