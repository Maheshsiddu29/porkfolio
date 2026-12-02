# LIVE-02 — Pre-deployment recheck (Ethereum Sepolia, read-only)

All reads were made on 2026-12-02 against public Ethereum Sepolia RPCs, read-only (`eth_call`, `eth_getCode`,
`eth_feeHistory`; forge scripts without `--broadcast`). Nothing was sent. Raw outputs: `data/live02/recheck/`.

## 1. Configuration hash

`preflight()` on the live network (block ≈ 12,257,900) printed
**`0x8f9d548f5daffbbb3c97ac61dca778226016d756a7528a77fad27375c9a5bd61`** for `ethereum-sepolia-demo`, identical to the
hash in the LIVE-01B approval package. `liveReading()` and every rehearsal run printed the same hash. The hash covers the
network record (PoolManager, routers, feeds and their bounds, no sequencer feed on L1), the RC2 parameters and the demo
token specification; the demo token addresses are excluded because they do not exist before deployment.
`preflight()` passing also means: chain id 11155111, PoolManager runtime equal to the pinned v4-core build (immutable
masked), Permit2 and the CREATE2 deployer present, `UniversalRouter.poolManager()` equal to the PoolManager, and all
four feeds positive, not in the future and within their max ages (`preflight_live.log`).

## 2. Canonical contracts

Uniswap's canonical list (`developers.uniswap.org/deployments.json`, version 1.0.0, generated 2026-11-09, source
`Uniswap/contracts@3b87296`) lists for Sepolia, all `labs-launched`, `active` (`canonical_contracts.md`):

| Contract | Address | Listed as | On-chain (block 12,257,964) |
| --- | --- | --- | --- |
| PoolManager | `0xE03A1074c86CFeDd5C142C4F04F1a1536e203543` | `v4-poolmanager-sepolia`, v4-core@1.0.0 | 24,009 B, codehash `0x0993…bce1`; masked runtime = pinned build |
| UniversalRouter v2.1.2 | `0x7E4f6c5e954Da5c61B3423D81E2277431Ac043f3` | `universal-router-universalrouter-sepolia` (the unversioned default) and `…-v2-1-2-sepolia` | 24,380 B, codehash `0x6959…8c7c`; `poolManager()` = the PoolManager |
| Permit2 | `0x000000000022D473030F116dDEE9F6B43aC78BA3` | `permit2-permit2-sepolia` | 9,152 B, codehash `0x96d9…3751` |
| CREATE2 deployer | `0x4e59b44847b379578588920cA78FbF26c0B4956C` | (not a Uniswap contract) | 69 B, codehash `0x2fa8…4989` |

Observation, no change made: the list also contains a **UniversalRouter v2.2** on Sepolia
(`0x5093f1CDED83d99FfEd6602dA6260672ae16787c`, also listed as `permissioned-pools-universalrouter-sepolia`) and v2.1.1.
The unversioned default record still names v2.1.2, which the scripts, fork tests and rehearsals use. Switching to v2.2
would change the configuration hash and needs its own fork tests; it is not proposed.

## 3. Live oracle: freshness and source agreement

`Live02Deploy.liveReading()` runs `preflight`, then — inside the simulation only — creates the demo tokens and the
production `PriceRiskAdapter` from the same artifact and arguments as the deployment, and reads it on the live feeds
(`live_reading_1.log`, block 12,257,920):

| Feed | Answer | Age | Max age (config) | Deviation bound (config) |
| --- | ---: | ---: | ---: | ---: |
| Chainlink USDC/USD `0xA2F7…270E` | 0.99979856 | 27,552 s | 88,200 s | 1.01% |
| Chainlink ETH/USD `0x694A…5306` | 1,663.6916 | 1,236 s | 5,400 s | 1.01% |
| RedStone USDC/USD `0xAd1A…A1Ec` | 0.99980942 | 204 s | 23,400 s | 0.11% |
| RedStone ETH/USD `0xefe7…77c9` | 1,671.2428 | 204 s | 23,400 s | 0.11% |

| Adapter result | Value |
| --- | --- |
| Live sources | **2 of 2** (`minSources` 2) |
| Disagreement between providers | USDC/USD 10 pips (0.001%); ETH/USD **4,538 pips (0.45%)**. Each provider's pair bracket combines both legs' bounds (Chainlink ≈ ±2.0%, RedStone ≈ ±0.22% on pUSD/pETH), so they intersect |
| Uncertainty | **2,205 pips** (0.22%); hooks refuse above 20,000 |
| Reading valid for | 4,164 s (Chainlink ETH/USD reaches its 5,400 s max age first) |

Operational consequences: trades and recycles need both sources live. Chainlink ETH/USD on Sepolia has a 3,600 s
heartbeat and the configuration allows 5,400 s; RedStone pushes about every 6 h and is allowed 23,400 s. If a provider
stops updating Sepolia, both hooks refuse to trade (fail closed) until it resumes; deposits, exits and recoveries do not
read the oracle. The brackets stop intersecting (`ReferenceDivergence`, trading halts until the feeds converge) once
the providers' pair prices differ by about 2.2%; the observed 0.45% uses about a fifth of that room. The reading's
uncertainty (0.22%) is RedStone's bracket, which lies inside Chainlink's.

## 4. Deployment bytecode

`src/`, `lib/`, `foundry.toml` and `remappings.txt` are unchanged since `497a76d` (the commit the LIVE-01B approval
named). The deployment reads production artifacts from `out/`; each artifact's metadata source hashes equal keccak256 of
the committed files (0 stale), compiled with solc 0.8.26+commit.8a97fa7a, cancun, via-IR, `bytecode_hash = none`
(`bytecode.md`):

| Artifact | Runtime bytes | keccak(runtime, immutables zero) | Optimizer runs |
| --- | ---: | --- | ---: |
| PorkfolioDemoToken | 3,673 | `0x4f50…6513` | 44,444,444 |
| RuleXShard | 21,366 | `0x43c6…b5be` | 200 |
| LendingSleeve | 15,553 | `0x2b58…9e37` | 44,444,444 |
| ShardFactory | 5,470 | `0x77a6…849f` | 44,444,444 |
| FairRouter | 8,192 | `0xf040…6511` | 44,444,444 |
| PriceRiskAdapter | 5,581 | `0xe7ec…9b48` | 44,444,444 |
| ClaimGateway | 2,942 | `0x5f04…097d` | 44,444,444 |
| FairShardHook (A) | 10,165 | `0x7f18…9052` | 44,444,444 |
| ImpactShardHook (B) | 10,820 | `0x615f…b7dd` | 44,444,444 |

Runtime sizes equal the LIVE-01 deployment plan's. After deployment, `finalize` compares every deployed runtime with a
twin created from the same artifact and arguments (the factory and tokens with immutables masked) and refuses on any
difference; the manifest records the deployed code hashes and `ledger.py manifest` re-reads them from the chain.

## 5. Gas prices

Latest reads: base fee 8 wei, `eth_gasPrice` 10 wei, `eth_maxPriorityFeePerGas` 2 wei. Sampled history
(`fee_history_30d.txt`: 30 windows of 1,024 blocks, one per day for 30 days, about 14% of blocks): base fee never above
0.039 gwei; median priority fee about 1 gwei; the 90th-percentile priority fee peaked at 15 gwei in one window and was
1.5–6 gwei in the others. Unsampled blocks may hold larger spikes. The funding plan (`FUNDING_PLAN.md`) is sized at
10 gwei, with 30 gwei as the stress case.
