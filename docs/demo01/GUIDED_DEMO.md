# DEMO-01: Guided LP and trader demonstration, differentiators and fallback

For the presenter. Every behaviour here was exercised in the isolated-fork browser run (`data/demo01/e2e/`). Screenshot
names are given in brackets. New trades use the ROUTER-02 **replacement** release: registry IDs 3 (Hook A) and 4
(Hook B). The legacy hooks (IDs 1 and 2) share the same shard and remain available to recycle or recover their own
commitments.

## 1. Liquidity provider

| Step | What to show | What it proves |
| --- | --- | --- |
| Deposit 500 pUSD | "Deposits must be worth at least 1,000 pUSD…" before any transaction [`desktop-deposit-below-minimum`] | minimum enforced client-side, matching the shard's `BelowMinimum` |
| Deposit 1,000 pUSD | four-step plan; each step reviewed, simulated, confirmed and receipt-verified [`desktop-deposit-success`] | exact approvals, no unlimited allowance |
| Position | lot table, countdown in block time, "Not withdrawable now" with its reason; open "Why does a new deposit mature over 24 hours?" [`desktop-lp-countdown`] | maturity and its rationale |
| Withdraw early | "Nothing is withdrawable until the unexpired lots mature" [`desktop-withdraw-refused`] | refusal with a reason, before the wallet |
| Overview | Fundable now, Committed pUSD, Active LP accounts, physical pUSD/pETH backing | share of the reserve, free vs committed |
| After 24 h | "Fully withdrawable now", preview with the exact simulated payout, execute; claims → pUSD [`desktop-lp-mature`, `desktop-withdraw-success`, `desktop-claims-converted`] | eligible withdrawal and claim redemption |

The 86,400 s maturity is a shard constant (`RuleXLedger.TENURE`) and is not shortened for the demo. In a live
presentation, show a judge's countdown and a position of an operator LP that has already matured. The fork run moved
fork time forward to show maturity; it says nothing about wall-clock timing.

## 2. Trader

| Step | What to show | What it proves |
| --- | --- | --- |
| Hook A quote, 0.5 pETH | Exact pETH input, Quoted output, **Minimum pUSD output**, Fixed edge 0 pips, oracle uncertainty, fundable liquidity, quote block, deadline [`desktop-hook-a-quote`] | oracle-based fixed-margin pricing, slippage bound |
| Hook A sale | result: commitment `Hook A · #k · Open`; **Original-funder allocation**; Committed pUSD rises and Fundable falls by exactly the funded pUSD [`desktop-hook-a-sale`, `desktop-committed-capital`] | commitment creation; capital cannot be committed twice |
| Hook A recycle | **Maximum payment**; result `Recycled`, **Original-funder settlement** with each LP's credit; Committed pUSD returns to its prior value [`desktop-hook-a-recycle`] | recycling and Rule-X proportional settlement |
| Hook B quote, 500 pUSD | Exact output, **Size-dependent edge**, **Maximum payment** in pETH [`desktop-hook-b-quote`] | size-dependent pricing |
| Hook B buy and recycle | same reserve, same funders [`desktop-hook-b-buy`, `desktop-hook-b-recycle`] | two hooks, one reserve |

Measured in the fork run (block 12,267,256 and later): the 0.5 pETH Hook A sale paid 793.570604 pUSD. Committed pUSD
rose, and Fundable fell, by exactly 793.570604 pUSD. The judge's own 1,000 pUSD deposit funded part of the sale; its
recycle credited the judge 6.240675 pUSD and the three operator LPs in proportion to their free pUSD.

## 3. Differentiators and where they are visible

| Differentiator | Live evidence | Recorded evidence |
| --- | --- | --- |
| Multiple hooks share one reserve | Hooks & Curators: both hook cards name the same shared shard | Receipts: Hook A and Hook B funded by the same three LPs |
| No double commitment | Committed vs Fundable on the overview; a quote above Fundable is refused ("exceeds fundable liquidity", fork run: 113,815 pUSD requested) | `committedDelta = fundableDelta = funded` in `data/demo01/e2e/results.json` |
| Original-funder settlement (Rule X) | trade and recycle results list each funder | Receipts: Hook A funding 61.346556 : 122.693111 : 613.465558 pUSD (1 : 2 : 10); recycle credits 61.444594 : 122.889186 : 614.445933 |
| Liquidity and withdrawal eligibility | Liquidity provider panel | |
| Optional idle-capital lending | Lending & Earnings: "Not enabled", live lending income 0 | RC1 Replay → Lending (recorded fork research, simulated income), kept separate from live activity |

Lending stays disabled on public Sepolia. Do not present replay figures as live yield.

## 4. Read-only visitors

Open `/live/` without a wallet [`desktop-readonly-start`]. The checklist explains each step. The overview, both hooks'
quotes [`desktop-readonly-quote-hook-a`, `desktop-readonly-quote-hook-b`; Review stays disabled with "Connect a Sepolia
wallet"], **What this demo shows** [`desktop-why`] and **Confirmed receipts** [`desktop-receipts`] all work. The RC1
Replay link opens the recorded research dashboard.

## 5. Fallback walkthrough (stale oracle or RPC outage)

Use this when the overview shows "Pricing unavailable" [`desktop-stale-oracle`] or "Unavailable" [`desktop-rpc-failure`].
Trades pause; nothing is faked. Walk through **Confirmed receipts**, each of which links to Sepolia Etherscan:

1. LP deposit of 100,000 pUSD into the shared shard: `0xee6b40b4…a5fea4`, block 12,261,540.
2. Replacement Hook A sale, 0.5 pETH → 797.505225 pUSD, funded 1 : 2 : 10 by three LPs: `0xd5a7ac12…c01c07`,
   block 12,266,732.
3. Its recycle, crediting each original funder: `0x07822a70…e3bd07`, block 12,266,756.
4. Replacement Hook B buy, 2,000 pUSD for 1.252757552158713585 pETH, funded by the same LPs: `0xe9755ba4…c0a355`,
   block 12,266,778.
5. Its recycle: `0xce5f4289…96fa3d`, block 12,266,786.
6. Legacy Hook A commitment recovered in kind after its 600 s deadline: `0x591e3612…f438cc`, block 12,261,857.

`frontend/rc1-dashboard/live/test/guide.test.js` checks these values against `data/router01/acceptance/` and
`data/live02/public/execution/manifest.json`. Deposits, withdrawals and in-kind recovery do not need the oracle, so the
LP part of the demo can continue while pricing is stale. The oracle gate is not relaxed for the demo.
