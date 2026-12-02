# LIVE-02 — Unresolved production-readiness requirements

The owner approved the testnet demonstration with the ledger's fixed-reference valuation (decision V-a, 2026-12-02)
on condition that its limits are disclosed and that it is recorded as a requirement still open for any production use.
This file is that record. Nothing in it is implemented.

## PR-1 — Ledger valuation must not depend on a compile-time ETH price

**Status: OPEN. Blocks any deployment that holds value (mainnet, or any network where pETH/WETH has a market price
that participants rely on).** Accepted for the Ethereum Sepolia testnet demonstration only, with the disclosure
below.

### What the code does

`RuleXLedger._V(a0, a1) = a0 · 1e18 + a1 · 3e9` (value units of 1e-24 USD): asset 0 (pUSD/USDC, 6 decimals) at
1 USD, asset 1 (pETH/WETH, 18 decimals) at a fixed **3,000 USD**. `_V` is used for three things:

| Use | Effect of a market price below 3,000 USD/ETH | Above 3,000 USD/ETH |
| --- | --- | --- |
| (a) Minimum deposit (`minValue` = 1e27 = 1,000 USD) | a pETH deposit is admitted with less than 1,000 USD of market value (0.3333 pETH ≈ 554 USD at 1,662) | more pETH than 1,000 USD of market value is required |
| (b) Displacement threshold (accounts below `minValue` with no commitments) | pETH-holding accounts look larger than they are and resist displacement | they look smaller and can be displaced earlier |
| (c) Unexpired-lot floor (what can leave before the 86,400 s tenure ends) | the floor is met with less market value: in the measured case a third of a 10,000 USD principal could leave early | the floor over-locks: nothing could leave although the account was in profit |

Not affected: execution prices (hooks read the two-provider adapter), capacity, funding parts, settlement and payouts
(all in raw units of each asset). Accounting stays exact; the payout is always the ledger's pro-rata limit.

Evidence: `test/live01/demo/Live01Valuation.t.sol` (real PoolManager, demo tokens, markets 1,662 / 3,000 / 4,500) and
`docs/live01b/DEMO_TOKENS_AND_VALUATION.md` §3. Market at the LIVE-02 recheck (Ethereum Sepolia block 12,257,920):
Chainlink ETH/USD 1,663.69, RedStone 1,671.24 — the reference is about 80% above the market.

### Demonstration-specific mitigations (in force for LIVE-02; they do not close PR-1)

1. LPs in the runbook deposit pUSD only. pUSD is valued at 1 USD by `_V`, which is exact for pUSD.
2. Exits in the runbook happen only after each LP's lot has matured (≥ 86,400 s), when (c) no longer applies.
3. LPs acquire pETH only through in-kind recovery of a quote. Before maturity, such an LP could exit part of its
   principal early (the measured weakening); the runbook does not exercise this.
4. The judge guide (`TRANSACTION_PLAN.md` §6) tells judges that a pETH deposit is admitted at the fixed reference.

### Disclosure text (for the demo page, README or judge notes)

> Testnet demonstration. pUSD and pETH are fixed-supply test tokens with no value. Trades are priced from live
> Chainlink and RedStone USD feeds, but the shard's minimum-deposit, displacement and lock-up checks value pETH at a
> fixed 3,000 USD, not at the market price. At today's prices this admits smaller pETH deposits and lets a pETH-holding
> LP withdraw part of its principal before its 24-hour lock ends. Payouts and accounting are unaffected. This must be
> resolved before any deployment that holds value.

### Options to close it (owner decision; from `docs/live01b/DEMO_TOKENS_AND_VALUATION.md` §5)

| Option | Change | Cost |
| --- | --- | --- |
| V-b | Asset-1 reference as a shard-implementation immutable, set at deployment from a reading | correct on day one, still fixed afterwards; shard bytecode changes, so the GAS-01 gates, mutation and differential runs must be repeated |
| V-c | Measure the lot floor per asset in raw units instead of value | removes the price dependence of (c); a ledger redesign |
| V-d (not yet analysed) | Value through the adapter's live reading at the moment of the check, bounded by its uncertainty | adds an oracle read to deposit and exit paths; oracle failure would then block exits, which needs its own policy |

### Acceptance criteria for closing PR-1

- (a), (b) and (c) give the intended result at markets far below and far above any reference (the 1,662 / 3,000 /
  4,500 cases of `Live01Valuation.t.sol`, inverted to assert exact protection), with demo tokens and with USDC/WETH.
- If a price source is introduced: behaviour under a stale, divergent or missing reading is specified and tested,
  and exits cannot be frozen by oracle failure without an owner-approved policy.
- GAS-01 release gates, the mutation campaign and the model differential are re-run on the changed shard and pass.
- `docs/KNOWN_LIMITATIONS.md` and this file are updated with the evidence.
