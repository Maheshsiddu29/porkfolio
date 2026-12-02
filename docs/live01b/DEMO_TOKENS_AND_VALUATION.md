# LIVE-01B — Demo assets and the ledger's fixed valuation

## 1. Demo token contract

`src/demo/PorkfolioDemoToken.sol` (3,673 B runtime, default profile) follows BondMeBro's `script/DemoToken.sol`
(commit `619908d`, inspected before use): solmate ERC-20, the whole supply minted once to one recipient inside the
constructor, no owner, no minter, no mint or burn after construction, `decimals` as a constructor argument. Additions:
`DISCLAIMER` (constant), `initialSupply` (immutable, equal to `totalSupply` forever), and refusals of a zero recipient
or zero supply.

| Token | Name | Symbol | Decimals | Supply (raw) | Recipient |
| --- | --- | --- | --- | --- | --- |
| pUSD | Porkfolio Demo USD (test, non-redeemable) | pUSD | 6 | 10,000,000 × 10^6 | the deployer (treasury) |
| pETH | Porkfolio Demo ETH (test, non-redeemable) | pETH | 18 | 4,000 × 10^18 | the deployer (treasury) |

`DISCLAIMER`: "Porkfolio test token: no value, not redeemable for USDC, ETH or any other asset. Test networks only."

Evidence (`test/live01/demo/DemoToken.t.sol`, 6 tests): supply and metadata; no `mint`/`burn`/`owner`/`pause`/
`transferOwnership` entry point; zero recipient/supply refused; fuzzed transfers and `transferFrom` conserve the supply
(1,000 runs); `permit` sets an allowance and mints nothing. On the forks and in the rehearsal the supply is checked
after the full lifecycle: every unit is with the treasury, a wallet or the PoolManager, and the totals are unchanged.
Deployment verification (`_verifyDemoTokens`): runtime equal to the artifact with immutables masked (solmate keeps
`decimals`, the chain id and the domain separator as immutables), decimals, symbol, `totalSupply == initialSupply ==`
the approved spec.

## 2. Two prices in the system

| | Execution pricing | Ledger valuation |
| --- | --- | --- |
| Where | hooks A and B (`sellQuote`, `recycleQuote`) | `RuleXLedger._V(a0, a1) = a0 · 1e18 + a1 · 3e9` (value units of 1e-24 USD) |
| Source | the adapter's live reading (two providers) | compile-time constants: asset 0 at 1 USD per 10^6 raw units, asset 1 at **3,000 USD** per 10^18 raw units |
| Moves with the market | yes | **no** |
| Used for | every trade's price: what the trader pays and what funders receive | (a) minimum deposit `minValue` (1e27 = 1,000 USD); (b) the displacement threshold; (c) the unexpired-lot floor limiting exits during the 86,400 s tenure |
| Not used for | — | capacity, funding parts, settlement, payouts (all in raw units of each asset) |

So a market far from 3,000 USD/ETH (the pins read ≈ 1,664) cannot change who funds what, what anyone is paid, or
whether accounting balances. It changes (a)–(c).

## 3. Measured behaviour (`test/live01/demo/Live01Valuation.t.sol`, real PoolManager, demo tokens, mock feeds)

| Test | Market | Result |
| --- | --- | --- |
| Admission | 1,662 | smallest admitted pETH deposit = ceil(1e27 / 3e9) = 333,333,333,333,333,334 raw = 0.3333 pETH, market value ≈ **554 USD**, not 1,000; one raw unit less is refused. pUSD: exactly 1,000.000000 admitted, 999.999999 refused, at any market |
| Capacity | 1,662 | a pETH-only LP has capacity 0 and router weight 0 at any price; hook B's charge for 1,000 pUSD scales as 1/price (1,662 vs 4,500) |
| Tenure floor (10,000 pUSD deposited; 6,000 sold by hook B; quote recovered in kind, the LP then holds 4,000 pUSD + the pETH paid) — market value an immediate full exit pays before the lot expires | 3,000 (= reference) | **50.07 USD**: exactly the spread the LP earned |
| | 1,662 | **3,314.41 USD**, a third of the 10,000 USD principal: pETH counted at 3,000 makes the account look richer than the floor |
| | 4,500 | **0**: pETH counted at 3,000 makes the account look poorer than the floor although it is in profit |
| Tenure for a pUSD-only LP whose quotes are recycled | 1,662 and 4,500 | exact: the account holds only pUSD (valued at 1 USD); before the lot expires only the earned spread can leave |

In every case the payout is exactly the ledger's pro-rata limit `(w0 · h / need, w1 · h / need)`, asserted to the raw
unit. Nothing is mis-accounted; the tenure rule measures value with a fixed price.

## 4. Meaning for the demonstration

At today's prices (≈ 1,664 USD/ETH, well below the 3,000 reference):
- A pETH deposit passes the 1,000 USD minimum with ≈ 554 USD of market value.
- An LP whose quote is **recovered in kind** (it then holds pETH) can withdraw part of its principal before its 24 h
  lot expires: up to about a third in the scenario above. An LP whose quotes are **recycled** keeps exact protection.
- The displacement threshold (accounts below `minValue` with no commitments) values pETH at 3,000 too.

## 5. Options (owner decision V-1; nothing implemented)

| Option | Effect | Cost |
| --- | --- | --- |
| **V-a** Accept and disclose for the testnet demonstration. In the runbook LPs deposit pUSD only and exit only after their lots expire, so the weakening is never exercised; the in-kind recovery path is still demonstrated (two quotes) | tenure exact for every exit the runbook performs; the weakening stays documented and tested | none |
| V-b Make the asset-1 reference an immutable of the shard implementation, set at deployment from a reading | the reference is right on day one, still fixed afterwards | shard bytecode changes: GAS-01 gates, mutation and differential runs must be repeated |
| V-c Measure the lot floor per asset in raw units instead of value | removes the price dependence | a ledger redesign; outside this milestone |
