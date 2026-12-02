# LIVE-01B — Public deployment approval package

**Status: prepared, not executed. No public deployment, broadcast or publication has taken place.**

## 1. What is proposed

Deploy the demo-asset configuration to **Ethereum Sepolia** (chain 11155111): two fixed-supply test tokens (pUSD, pETH),
the unchanged Rule-X system (factory, shard implementation, router, adapter, gateway), two independent hooks on two v4
pools, one shared shard; then run the two-session demonstration in `METAMASK_RUNBOOK.md`.

Unichain Sepolia is **not** proposed: it lacks a provider-backed sequencer uptime feed, which the unchanged policy
requires on an L2 (`NETWORK_QUALIFICATION.md` §2). It is available only if the owner explicitly waives that check.

## 2. Exact configuration to approve

| Item | Value |
| --- | --- |
| Code | branch `feat/live01b-demo-tokens`; `src/` and `script/` as at `497a76d` (later commits change docs and data only) |
| Network selector | `LIVE01_NETWORK=ethereum-sepolia-demo` |
| **Configuration hash** (network, feeds, parameters, token spec) | **`0x8f9d548f5daffbbb3c97ac61dca778226016d756a7528a77fad27375c9a5bd61`** |
| PoolManager | `0xE03A1074c86CFeDd5C142C4F04F1a1536e203543` (runtime = pinned v4-core build, immutable masked; checked by `preflight`) |
| UniversalRouter | v2.1.2 `0x7E4f6c5e954Da5c61B3423D81E2277431Ac043f3` (Uniswap `deployments.json`) |
| Permit2 / CREATE2 deployer | `0x000000000022D473030F116dDEE9F6B43aC78BA3` / `0x4e59b44847b379578588920cA78FbF26c0B4956C` |
| pUSD | "Porkfolio Demo USD (test, non-redeemable)", 6 decimals, 10,000,000, all to the deployer |
| pETH | "Porkfolio Demo ETH (test, non-redeemable)", 18 decimals, 4,000, all to the deployer |
| Reference feeds | Chainlink USDC/USD `0xA2F7…270E`, ETH/USD `0x694A…5306`; RedStone USDC/USD `0xAd1A…A1Ec`, ETH/USD `0xefe7…77c9`; deviations and ages in `NETWORK_QUALIFICATION.md` §3.1; `minSources = 2`; no sequencer feed (L1) |
| Parameters | RC2: pendCap 2, minValue 1e27 (1,000 USD), router depth 12, minWeight 1,000 pUSD, 32 LP slots, maxLegs 8, maxVisits 12, uncertainty cap 20,000 pips; hook A edge 0; hook B edge 10 + 40 per 10,000 pUSD, cap 200 pips |

Any change to any of these changes the hash, and every state-changing stage then refuses. The hashes of the other
configurations at `497a76d` (for reference; the LIVE-01 hashes `0x08f2…`/`0xe27c…` are superseded because the
configuration structure gained the demo flag):

| Configuration | Hash |
| --- | --- |
| `ethereum-sepolia-demo` (proposed) | `0x8f9d548f5daffbbb3c97ac61dca778226016d756a7528a77fad27375c9a5bd61` |
| `unichain-sepolia-demo` (needs the sequencer waiver) | `0x5c93dc9ce79dd28e1ef1a1247c37cb786630048d46ecacc706b93baed43e1861` |
| `ethereum-sepolia` (real USDC/WETH) | `0x812e315f254f900686eac69226f1836b1a6d1582653d160743a20576d04a78d9` |
| `unichain-sepolia` (real USDC/WETH; needs the waiver) | `0x2f73c875d0793e5a77d54fa5a3adcbbc1e88753f572013b54a325bf1614aabd8` |

## 3. Transactions requiring approval

As rehearsed (`METAMASK_RUNBOOK.md` §2): **60 transactions**, 59 signed by forge and 1 sent as raw hex data. The
hex-data sale (hook B quote 3) and its later `recover(1, 3)` are a dependent pair: without the optional hex-data
demonstration the plan is **58 transactions**, not 59. (Erratum: an earlier version said "59 transactions (60 with the
optional raw hex-data demonstration)", which counted the recovery of quote 3 but not the sale that creates it.)

| Session | Account | Transactions |
| --- | --- | --- |
| 1 | D | `deploy()`: 15 (2 tokens, shard and sleeve implementations, factory, router, adapter, gateway, 2 hooks via CREATE2, 2 registrations, 2 pool initializations, 1 shard) |
| 1 | D | `distribute`: 5 transfers (pUSD to L1–L3; pUSD and pETH to T) |
| 1 | L1–L3 | `lpDeposit`: 4 each (approve, mintClaims, claim approval, deposit) |
| 1 | D | `joinRouter`: 1 |
| 1 | T | `traderApprove`: 4; `swapA`, `swapB`, `recycle` ×2, `swapB`: 5; `recover(1, 2)` (after 600 s): 1. Optional pair: hex-data `swapB` (quote 3) and `recover(1, 3)`: 2 |
| 2 (≥ 24 h later) | L1–L3 | `lpRedeem`: 5 each (redeem, 2 × claim approval + redeemClaims) |

Funding: **≈ 1.05 Sepolia ETH** in total (D 0.75, each LP 0.05, T 0.15), covering 30 gwei with margin; at the observed
base fee the real cost is far lower. No test USDC or WETH is needed.

## 4. Decisions for the owner

| Id | Decision | Recommendation |
| --- | --- | --- |
| D-1 | Network | Ethereum Sepolia (qualified). Unichain Sepolia only with an explicit sequencer-check waiver |
| D-2 | Approve the configuration hash above | — |
| D-4 | Five testnet-only accounts (D, L1, L2, L3, T); signing by MetaMask (`--browser` or hex data) or forge keystore | — |
| V-1 | Fixed-reference valuation (pETH counted at 3,000 USD in admission, displacement and tenure floors; market ≈ 1,664) | V-a: accept and disclose for the demo (LPs deposit pUSD; exits after maturity) |
| D-8 | Publication of the manifest, addresses and explorer links after deployment; explorer source verification (uploads source) | separate approval |

## 5. Validation summary

| Check | Result | Evidence |
| --- | --- | --- |
| Release gates (`script/rc2/release_gates.sh`) at `497a76d` | **14/14 PASS**; whole project **1,142 passed, 0 failed, 101 skipped** (the 101 are the repository's environment-gated tests, unchanged since GAS-01) | `data/live01b/gates/` |
| GAS-01 W1 | 727,766 (unchanged; `fork_rc` gate) | `data/live01b/gates/gates/fork_rc.log` |
| LIVE-01 + LIVE-01B local tests | 46 passed (token 6, valuation 4, two-hook 8, adversarial 20, gaps 8) | `data/live01b/final/live01_local.log` |
| Fork suites (real PoolManager, feeds, UniversalRouter v2.1.2) | 13 passed: USDC/WETH on both networks; demo assets on Ethereum Sepolia in both address orders and on Unichain Sepolia | `data/live01b/final/live01_fork.log` |
| Mutation of the new code (hook B, gateway, demo token) | **30/31 killed**; B14 equivalent on reachable states | `data/live01b/mutants_live01b.json` |
| Demo rehearsal, Ethereum Sepolia anvil fork | 60 transactions (59 forge + 1 hex data; 58 without the optional pair), all succeeded; ordinary transfers only (no balance writes); supplies conserved exactly; shard empty at the end; `verify()` passed | `data/live01b/rehearsal-ethereum-sepolia-demo/` |
| USDC/WETH rehearsal (refactor regression) | 51/51 succeeded | `data/live01b/final/rehearsal_usdc.log` |
| Authorization gates | wrong hash, public-on-anvil, unknown environment, wrong network refused before any transaction | `data/live01b/final/auth_gates.log` |
| Live preflights (read-only) | pass for all four configurations | `data/live01b/final/preflight_hashes.txt` |
| Manifest | v2 schema; the rehearsal manifest validates | `docs/live01/manifest.schema.v2.json` |

## 6. Findings and residual risks

| Id | Finding |
| --- | --- |
| B-1 (blocker for Unichain Sepolia) | No provider-backed sequencer uptime feed for Unichain (mainnet or Sepolia); Chainlink has stopped adding networks; in-EVM signals (`L1Block`) cannot detect the outage the check exists for |
| B-2 | Fixed-reference valuation: at markets below 3,000 USD/ETH, pETH holdings loosen the tenure floor (a third of principal exitable early in the measured scenario); above it they tighten it. Payouts stay exact |
| B-3 | Demo tokens are priced by USDC/USD and ETH/USD feeds; they are not pegged to or backed by those assets (stated on-chain in `DISCLAIMER`) |
| B-4 | Route A (`forge --browser` with MetaMask) was not exercised in this environment; route B (hex data) was |
| B-5 | The deployer is factory admin, shard curator and token treasury in one testnet EOA |
| LIVE-01 L-4…L-11 | still apply (see `docs/live01/SECURITY_HANDOFF.md`) |

Not done: an audit, a formal proof, any public transaction.

STOPPED: no push, merge, PR, deployment, or publication performed.
