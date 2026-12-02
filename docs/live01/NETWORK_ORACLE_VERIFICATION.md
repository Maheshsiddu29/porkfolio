# LIVE-01 — Network and oracle verification

All reads were made on 2026-12-01/02 (PST) with `cast` against public RPCs, read-only. Nothing was sent to any network.
Labels: **[chain]** read from the chain; **[provider]** from the provider's own published list; **[fork]** observed on a
pinned local fork; **[unverified]** not checked.

## 1. Policy being qualified

The oracle policy is the one the RC2/GAS-01 W1 evidence used (`test/fork/UnichainOracles.t.sol`,
`test/rc2/fork/Rc2UnichainFork.t.sol`), implemented by the unmodified `PriceRiskAdapter`:

| Rule | Value |
| --- | --- |
| Sources | two independent providers, each pricing the pair from its own USDC/USD and ETH/USD legs |
| Live sources required | `minSources = 2` |
| Deviation per leg | the provider's published threshold + 1 bp latency margin |
| Staleness per leg | the provider's published heartbeat + 30 minutes |
| Reference | centre of the intersection of the live brackets; refuse on empty intersection |
| Sequencer | on an L2, an uptime feed with 1 h grace (RC2 used Unichain mainnet's `0x4956…F813`) |
| Hook cap | refuse readings with uncertainty above 20,000 pips |
| Invalid answers | zero, negative, ≥ 2^128, future or zero timestamps → revert (`FeedUnusable`) |

## 2. Uniswap v4 deployment (canonical manifest)

Source: `https://developers.uniswap.org/deployments.json` (the page `docs.uniswap.org/contracts/v4/deployments` redirects
there), version 1.0.0, generated 2026-11-09, from `github.com/Uniswap/contracts@3b872969` [provider].

| Network | Contract | Address | Status in manifest | On chain |
| --- | --- | --- | --- | --- |
| Unichain Sepolia 1301 | PoolManager | `0x00B036B58a818B1BC34d502D3fE730Db729e62AC` | active, labs-launched | 24,009 B; runtime equal to the pinned v4-core build (`out/PoolManager.sol/PoolManager.default.json`) with its one immutable (`NoDelegateCall.original` = its own address) masked; codehash `0x7c5e10e0…6dc0` [chain] |
| | UniversalRouter v2.1.2 | `0xDf38F24fE153761634Be942F9d859f3DBA857E95` | active | 24,380 B; `poolManager()` = the PoolManager [chain] |
| | UniversalRouter (older) | `0xf70536b3bcc1bd1a972dc186a2cf84cc6da6be5d` | **not listed** | 19,540 B, same PoolManager [chain] |
| | Permit2 | `0x000000000022D473030F116dDEE9F6B43aC78BA3` | active | 9,152 B [chain] |
| | PoolSwapTest | `0x9140a78c1A137c7fF1c151EC8231272aF78a99A4` | active | 6,950 B; test router, **no trader limits** — not used for the demonstration [chain] |
| | CREATE2 deployer | `0x4e59b44847b379578588920cA78FbF26c0B4956C` | (not a Uniswap contract) | 69 B [chain] |
| Ethereum Sepolia 11155111 | PoolManager | `0xE03A1074c86CFeDd5C142C4F04F1a1536e203543` | active | 24,009 B; masked runtime equal to the pinned build (checked by `_preflight` on the fork) [fork] |
| | UniversalRouter v2.1.2 | `0x7E4f6c5e954Da5c61B3423D81E2277431Ac043f3` | active | 24,380 B; `poolManager()` matches [chain] |
| | UniversalRouter (older) | `0x3A9D48AB9751398BbFa63ad67599Bb04e4BdF98b` | **not listed** | 19,540 B [chain] |
| | Permit2 | same address | active | [chain] |

Pool initialization: custom-curve pools need only `initialize(key, sqrtPriceX96)`; the hook refuses liquidity
(`beforeAddLiquidity` reverts) and absorbs every swap in `beforeSwap`, so the initial price is irrelevant to execution.
Fee 0, tick spacing 60, permission bits `0x888` (beforeSwap, beforeSwapReturnDelta, beforeAddLiquidity). No pool with
these keys exists before deployment (keys include the hook addresses, which are new).

**Router version.** The first fork runs and the first rehearsal used the older routers above (swap structs without
`minHopPriceX36`); they still work but are not in the manifest. The scripts and fork tests now use the canonical v2.1.2
routers, whose single-pool structs include `minHopPriceX36` (set to 0 = off). With the old encoding v2.1.2 reverts; with
the new one the full lifecycle passed on both networks [fork].

## 3. Assets

| Network | Token | Address | Symbol / decimals [chain] | Notes |
| --- | --- | --- | --- | --- |
| 1301 | USDC | `0x31d0220469e10c4E71834a79b1f276d740d3768F` | USDC / 6 | Circle FiatToken proxy (implementation `0x67ce6da63b1181557493a4a3d17b2cfbfa7d54a1`, `version()` "2"): pausable and blacklistable by Circle. Balances in mapping slot 9 [chain]. Circle-issued per ARC-05A's reading of Circle's page; not re-fetched [unverified] |
| 1301 | WETH | `0x4200000000000000000000000000000000000006` | WETH / 18 | OP-stack predeploy; obtained by wrapping native ETH |
| 11155111 | USDC | `0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238` | USDC / 6 | Circle test USDC [unverified provenance] |
| 11155111 | WETH | `0xfFf9976782d46CC05630D1f6eBAb18b2324d6B14` | WETH / 18 | canonical Sepolia WETH9 |

Compatibility: on both networks USDC < WETH by address, so USDC is `currency0` and the shard's asset 0, matching the
ledger's compile-time valuation (`PX0` for a 6-decimal USD asset, `PX1` for an 18-decimal ETH-like asset at $3,000; used
only for the minimum deposit and lot floors). Test-token sources: Circle's faucet for USDC and the network faucets or the
Sepolia bridge for ETH; faucet limits were **not verified** — see the runbook for the amounts needed.

## 4. Oracle feeds

### 4.1 Unichain Sepolia (pin 69,343,252, timestamp 1,796,195,680)

| Leg | Address | Provenance | Type / decimals | Published threshold, heartbeat | Policy deviation, max age | Age at pin |
| --- | --- | --- | --- | --- | --- | --- |
| S0 Chainlink USDC/USD | `0x25DdD2fEd0d51fe79d292Da47dd9f10AbdB4b3EC` | Chainlink directory `feeds-ethereum-testnet-sepolia-unichain-1.json` [provider]; `description()` "USDC / USD" [chain] | Chainlink proxy (phase-encoded round ids), 8 | 0.3 %, 86,400 s | 3,100 pips, 88,200 s | 62,168 s |
| S0 Chainlink ETH/USD | `0xd9c93081210dFc33326B2af4C2c11848095E6a9a` | same directory [provider]; aggregator `0xe980F53c4dfcE2Be6047b98Fdc0778D1193aeECE` [chain] | Chainlink proxy, 8 | 0.5 %, 86,400 s | 5,100 pips, 88,200 s | 277 s |
| S1 RedStone USDC | `0xAB7f623fb2F6fea6601D4350FA0E2290663C28Fc` | RedStone `relayer-manifests-multi-feed/unichainTestnetMultiFeed.json` (chain 1301, adapter `0x56b13Aa2…1d71`) [provider] | RedStone push feed, 8, round id 1 | 0.5 %, 21,600 s | 5,100 pips, 23,400 s | 9,454 s |
| S1 RedStone ETH | `0x67F6838e58859d612E4ddF04dA396d6DABB66Dc4` | same manifest [provider] | RedStone push feed, 8 | 0.5 %, 21,600 s | 5,100 pips, 23,400 s | 284 s |
| (not used) Chronicle USDC, ETH | `0xDf4c…Db4E`, `0x1a16…BD89` | Chronicle testnet list (ARC-05B) | read-protected: any non-whitelisted contract caller reverts `NotTolled` (`0xd957b595`) [chain] | — | — | — |

Reading on the fork (`test_fork_deployVerifyAndLiveReference`): **2 live sources, uncertainty 8,268 pips, mid 1,661.72
USD/WETH, valid for 13,946 s** [fork]. Chainlink was not on this chain's provider list at ARC-05A (2026-11-20); it is
now.

### 4.2 Ethereum Sepolia (pin 12,255,388, timestamp 1,796,196,564)

| Leg | Address | Provenance | Threshold, heartbeat | Policy deviation, max age | Age at pin |
| --- | --- | --- | --- | --- | --- |
| S0 Chainlink USDC/USD | `0xA2F78ab2355fe2f984D808B5CeE7FD0A93D5270E` | Chainlink directory `feeds-ethereum-testnet-sepolia.json` | 1 %, 86,400 s | 10,100, 88,200 s | 79,680 s |
| S0 Chainlink ETH/USD | `0x694AA1769357215DE4FAC081bf1f309aDC325306` | same | 1 %, 3,600 s | 10,100, 5,400 s | 240 s |
| S1 RedStone USDC | `0xAd1A270a3F7FF685B90445d9da3EE7Eb22F8A1Ec` | RedStone `sepoliaMultiFeed.json` | 0.1 %, 21,600 s | 1,100, 23,400 s | 300 s |
| S1 RedStone ETH | `0xefe76D1C11F267d8735D240f53317F238D8C77c9` | same | 0.1 %, 21,600 s | 1,100, 23,400 s | 300 s |

Reading on the fork: **2 live sources, uncertainty 2,205 pips, mid 1,664.09 USD/WETH** [fork].

### 4.3 Independence

Within a source both legs come from one provider by design. Across sources, Chainlink (DON-signed aggregator behind a
proxy) and RedStone (its own signer set, relayed by its own push adapter) are different publishers with different
contracts and operators; neither feed proxies the other [provider, chain]. Both ultimately observe the same off-chain
markets, so a market-wide dislocation moves both: that is common-mode market risk, which the bracket intersection does
not and cannot remove (as recorded in RC2). On Unichain Sepolia at the pin the two providers' answers differed by
0.0037 % (USDC/USD: 0.99976239 vs 0.99979940) and 0.0047 % (ETH/USD: 1,661.40 vs 1,661.32) [chain].

### 4.4 Sequencer uptime

| Check | Result |
| --- | --- |
| Chainlink directory for Unichain Sepolia (5 feeds) | **no** L2 Sequencer Uptime Status Feed [provider] |
| Unichain mainnet's uptime address `0x495639D9914e7D270c5dCC641BfB1d807423F813` on 1301 | no code [chain] |
| Base Sepolia, Arbitrum Sepolia, OP Sepolia directories | **no** uptime feed listed for any of them [provider] |
| Ethereum Sepolia | L1: no sequencer; the check does not apply |

So **no public L2 testnet offers a provider-listed sequencer uptime feed**; this is not specific to Unichain Sepolia.

## 5. Network comparison and qualification

| Requirement | Unichain Sepolia | Ethereum Sepolia |
| --- | --- | --- |
| Canonical v4 PoolManager, pinned runtime | yes | yes |
| Canonical UniversalRouter, Permit2, CREATE2 deployer | yes | yes |
| USDC 6 / WETH 18, USDC = currency0 | yes | yes |
| Two independent provider-listed sources, both legs, `minSources = 2` | yes (Chainlink + RedStone) | yes (Chainlink + RedStone) |
| Fresh at pin, reading within the 20,000-pip cap | yes (8,268) | yes (2,205) |
| Sequencer uptime feed (RC2 policy on an L2) | **no feed exists** | not applicable (L1) |
| Full lifecycle on a pinned fork through the network's own contracts | passed (canonical UR v2.1.2) | passed (canonical UR v2.1.2) |
| **Qualifies under the unchanged policy** | **no — blocker: missing sequencer uptime feed** | **yes** |

Unichain Sepolia can be used only if the owner approves deploying the adapter **without** a sequencer feed on an L2
(decision D-1 in the deployment plan). That is a weakening of the RC2 policy and is not made here. Ethereum Sepolia meets
the policy as written.

Other risks that do not block qualification:
- RedStone's Unichain Sepolia USDC leg pushes only on its 6 h heartbeat; one missed push makes source 1 stale and both
  hooks refuse (fail closed) until the next push (ARC-05B measured exactly 21,600 s gaps).
- Chainlink's testnet thresholds (1 % on Ethereum Sepolia) are wider than mainnet's; the intersection is then set by
  RedStone's narrower bracket.
- USDC can be paused or blacklisted by Circle; a blacklisted shard or gateway address would freeze that token's moves.

## 6. RPC notes

- `https://sepolia.unichain.org` served the pinned state throughout.
- `https://ethereum-sepolia-rpc.publicnode.com` is not an archive node: historical state at the pin was refused a few
  hours later (`historical state … is not available`). The Ethereum Sepolia fork suite uses
  `https://sepolia.gateway.tenderly.co`, which serves it. Forge's RPC cache can make a later run succeed against a
  non-archive RPC; do not rely on that.
