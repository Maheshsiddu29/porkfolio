# LIVE-01B — Network qualification for the demo-asset deployment

Reads made on 2026-12-02 with `cast` and public sources, read-only. Nothing was sent to any public network.
Builds on `docs/live01/NETWORK_ORACLE_VERIFICATION.md` (canonical v4 contracts, feeds, pins), which still holds.

## 1. What changes with demo assets

The assets are no longer the networks' USDC and WETH but two fixed-supply `PorkfolioDemoToken`s deployed with the
system: **pUSD** (6 decimals, 10,000,000) and **pETH** (18 decimals, 4,000). They are priced by the networks' live
**USDC/USD** and **ETH/USD** feeds through the unchanged `PriceRiskAdapter`: the adapter checks feed answers, ages,
deviation bands, source agreement and (if configured) the sequencer; it does not, and cannot, check what a token is.
Pricing pUSD as USDC and pETH as ETH is therefore a statement about the demonstration, not a peg: the tokens are not
redeemable for either (`DISCLAIMER` in the contract).

Consequences:
- Test assets are no longer a constraint: the deployer holds the whole supplies and funds wallets by `transfer`. The
  RC2 admission thresholds (minValue 1,000 USD, router minWeight 1,000 USDC) stay unchanged.
- The token addresses decide which asset is `currency0`. The deployment code now derives the pool keys, the adapter's
  leg order and decimals, and every swap direction from the actual order; the fork suites run both orders.

## 2. Unichain Sepolia (priority) — sequencer status

| Check | Result |
| --- | --- |
| Chainlink data feeds directory for Unichain Sepolia (`feeds-ethereum-testnet-sepolia-unichain-1.json`, re-read today) | 5 feeds: USDT, **USDC**, LINK, BTC, **ETH** / USD. **No** L2 Sequencer Uptime Status Feed |
| Chainlink L2 sequencer feed documentation (`smartcontractkit/documentation`, `l2-sequencer-feeds.mdx`) | 11 mainnets listed (Arbitrum, Base, Celo, Mantle, MegaETH, Metis, OP, Scroll, Soneium, X Layer, zkSync); **no Unichain (mainnet or Sepolia) and no testnet at all**. Verbatim: "Chainlink is no longer expanding L2 Sequencer Uptime Feeds to additional networks." |
| Unichain mainnet's hidden uptime address `0x4956…F813` on 1301 | no code |
| Ethereum Sepolia directory's hidden "L2 Sequencer Uptime Status Feed" `0x37Ae…2976` | an L1 contract (unusable from an L2); no code at the proxy address at present |
| RedStone (push feeds for 1301) | its 1301 relayer manifest lists price feeds only (no sequencer-status feed); other RedStone products were not surveyed |
| Chronicle (1301) | price oracles only, read-protected (ARC-05B survey; not re-surveyed) |
| OP-stack `L1Block` predeploy (`0x4200…0015`, version 1.9.0) | exposes the L1 origin's number and timestamp; observed L2 − L1-origin lag 73–78 s |

**Why `L1Block` (or any in-EVM signal) is not a substitute.** The uptime check guards against one specific situation:
while the sequencer is down, users can still force transactions in through L1 deposits; when blocks resume, those
transactions run against prices that went stale during the outage, and only users able to use L1 directly can act.
Chainlink's feed works because its L1 validator sends the status change through the same deposit queue, so it is
ordered before later deposits. Inside the EVM, an L2 block derived after an outage looks ordinary: `block.timestamp`,
the L1 origin and its lag carry no outage marker (the derivation pipeline fills the gap with blocks of normal
timestamps). A heuristic on these values would detect nothing in the case the check exists for. A legitimate
replacement would be a new L1-to-L2 status relayer, i.e. building and operating our own sequencer feed — exactly what
the brief forbids fabricating, and a new trust component outside this milestone.

**Precise blocker:** the RC2 oracle policy requires, on an L2, a provider-backed sequencer uptime feed with a grace
period; no provider offers one for Unichain Sepolia, and the only provider that did offer them for other L2s has
stopped adding networks. Unichain Sepolia therefore **does not qualify** under the unchanged policy. Everything else
qualifies (PoolManager, routers, two independent providers, freshness), and the fork suite
`Live01DemoUnichainSepoliaForkTest` shows the complete demonstration works there technically — with exactly the one
missing check the owner would have to waive (decision D-1).

## 3. Ethereum Sepolia — qualified under the unchanged policy

An L1 has no sequencer, so the sequencer rule does not apply; no check is removed.

### 3.1 Verified reference-feed configuration (deployed by `Live01System.ethereumSepolia()`)

| Adapter source | Leg | Feed | Provenance | Decimals | Published threshold / heartbeat | Adapter deviation (+1 bp) | Adapter max age (+30 min) |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 0 (Chainlink) | USDC/USD → pUSD | `0xA2F78ab2355fe2f984D808B5CeE7FD0A93D5270E` | Chainlink directory `feeds-ethereum-testnet-sepolia.json` | 8 | 1 % / 86,400 s | 10,100 pips | 88,200 s |
| 0 (Chainlink) | ETH/USD → pETH | `0x694AA1769357215DE4FAC081bf1f309aDC325306` | same | 8 | 1 % / 3,600 s | 10,100 pips | 5,400 s |
| 1 (RedStone) | USDC/USD → pUSD | `0xAd1A270a3F7FF685B90445d9da3EE7Eb22F8A1Ec` | RedStone `relayer-manifests-multi-feed/sepoliaMultiFeed.json` | 8 | 0.1 % / 21,600 s | 1,100 pips | 23,400 s |
| 1 (RedStone) | ETH/USD → pETH | `0xefe76D1C11F267d8735D240f53317F238D8C77c9` | same | 8 | 0.1 % / 21,600 s | 1,100 pips | 23,400 s |
| — | sequencer | none (L1) | — | — | — | — | — |
| — | `minSources` | 2 | — | — | — | — | — |

Leg order inside each source follows the token addresses (leg0 = currency0/USD); `Live01System._sorted` handles both
orders and `_verify` checks the adapter's pair and decimals against them.

Readings at the pin (block 12,255,388) through the deployed adapter: 2 live sources, uncertainty **2,205 pips**, mid
1,664.09 USD/pETH with pUSD as currency0 and 1,664.10 with pETH as currency0 (the bracket's centre is taken in
currency1-per-currency0 units, so the two orientations differ at second order; both readings cover the same range).
The read-only `preflight()` passes against the live chain today (hashes in `APPROVAL_PACKAGE.md`).

### 3.2 Protections preserved

| Protection | Where | Evidence |
| --- | --- | --- |
| Dual-source validation (`minSources = 2`), intersection, divergence refusal | `PriceRiskAdapter` (unchanged) | LIVE-01 oracle-refusal tests; fork readings with 2 live sources |
| Freshness and deviation per leg | adapter configuration above | `_preflight` checks every feed's age against its max age |
| Sequencer protection | not applicable on an L1 | — |
| Exact Rule X, GAS-01 storage | `src/rc` unchanged since `f7d391d` | GAS-01 tests and gates |
| Admission and exposure limits | unchanged parameters (minValue 1e27, minWeight 1,000e6, `E ≤ 0.9(un+E)`) | LIVE-01 tests; valuation tests |
| Deposit tenure, withdrawal protections | unchanged ledger | `test_withdrawAfterTenure_claimsToTokens`; valuation tests (see the valuation report for the fixed-reference effect) |
| Atomic settlement | unchanged hooks | LIVE-01 atomicity tests |
| Trader slippage and deadlines | UniversalRouter v2.1.2 + hook B's own limits | fork suites (both orders) |

## 4. Comparison

| Requirement | Unichain Sepolia | Ethereum Sepolia |
| --- | --- | --- |
| Canonical PoolManager (pinned runtime), UniversalRouter v2.1.2, Permit2, CREATE2 deployer | yes | yes |
| Two independent provider-listed sources for USDC/USD and ETH/USD | yes (Chainlink + RedStone) | yes (Chainlink + RedStone) |
| Provider-backed sequencer uptime feed (required on an L2) | **none exists** | not applicable |
| Demo assets: full two-hook lifecycle on a pinned fork | passed (pUSD = currency0) | passed (both orders) |
| Anvil rehearsal with ordinary transfers only | — | passed (`data/live01b/rehearsal-ethereum-sepolia-demo/`) |
| **Qualifies under the unchanged policy** | **no** | **yes** |
