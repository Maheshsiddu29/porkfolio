# DEMO-01: Five-minute recording checklist

## Before recording (not on camera)

- [ ] Recording wallet: a direct account on Ethereum Sepolia with ≥ 0.05 Sepolia ETH, 3,000 pUSD and 1 pETH (funded
      through `fund_judge.py`, receipts verified).
- [ ] The four trading approvals are already set (pETH and pUSD to Permit2; Permit2 to the Universal Router, expiry
      after the recording). Doing them on camera costs about 40 s.
- [ ] A deposit made at least 24 h earlier from the same wallet, so a mature lot can be withdrawn on camera. Its
      countdown cannot be shortened.
- [ ] Oracle fresh: the overview shows "Funding path available" on both hooks and "Oracle: Available" in Trade. The
      Chainlink ETH/USD feed updates about hourly (`maxAge` 5,400 s). Record soon after an update. If it is stale, use
      the fallback script (section 3).
- [ ] Browser zoom 100 %, 1280 px or wider, other wallets disabled, notifications off. No private data on screen.

## Script (5:00)

| Time | Screen | Say |
| --- | --- | --- |
| 0:00–0:30 | Website hero → **Try it on Sepolia** | One reserve, many pools: independent v4 hooks draw from shared capital. pUSD and pETH are valueless test tokens. |
| 0:30–1:00 | Dashboard overview: Live, shared reserve, Fundable / Committed, both hook cards naming the same shard | Two hooks, two pricing strategies, one shard. |
| 1:00–1:20 | **Start here** with all six steps green | What a judge needs: wallet, Sepolia, gas, test tokens. |
| 1:20–2:00 | LP: enter 1,000 pUSD and show the four-step plan (confirm only the final deposit step if time is short); show the countdown and the "Why 24 hours?" panel | Maturity stops capital from timing trades; it is not a withdrawal guarantee. |
| 2:00–2:50 | Hook A: quote 0.5 pETH, point at the minimum output, confirm; result shows the commitment and the funders; overview Committed rises | Fixed-margin oracle pricing; capital is committed, not double-counted. |
| 2:50–3:20 | Recycle Hook A: maximum payment, confirm; settlement lists each original funder's credit | Rule X: funders are paid in proportion to what they funded. |
| 3:20–4:10 | Hook B: 500 pUSD exact output, size-dependent edge, maximum payment; confirm; recycle | Same reserve, different pricing. |
| 4:10–4:40 | LP panel: the earlier, mature lot → preview withdrawal → confirm → convert claims | Eligible withdrawal and redemption back to ERC-20. |
| 4:40–5:00 | Lending panel "Not enabled"; RC1 Replay lending (recorded research); Confirmed receipts | Lending is research only; everything shown live has a receipt. |

## Fallback (oracle stale or RPC unavailable)

Replace 2:00–3:50 with **Confirmed receipts**: Hook A sale, then its recycle with per-LP credits, then Hook B buy and
recycle. Open one on Etherscan. Say plainly that trading pauses while the price reference is stale, and that this is a
safeguard, not an outage. Keep the LP section: deposits and withdrawals do not use the oracle.

## Do not

- Do not imply the tokens have value, that maturity guarantees a full pUSD withdrawal, that lending is live, or that the
  contracts are audited.
- Do not show the deployer keystore, funding ledger, RPC configuration or any judge's address.
