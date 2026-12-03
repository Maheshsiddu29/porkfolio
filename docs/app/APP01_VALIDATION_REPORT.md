# APP-01 Live On-Chain Dashboard

**Status: PASS for read-only APP-01.** The dashboard loaded the verified LIVE-02 deployment in Chrome on desktop and mobile. At the captured Sepolia block, all 11 numeric metrics matched a separate SDK session, direct contract reads, and the browser’s rendered values.

## Implementation

The existing dashboard now links to `/live/` through **Live Sepolia**. The live page uses the same Porkfolio header, palette, typography, and navigation styles. **RC1 Replay** returns to the original dashboard and its recorded data. The Vite build serves both pages and copies the existing replay data into the build output. [Local launch instructions](../../frontend/rc1-dashboard/README.md)

The live entry point uses the SDK-03 schema-v3 manifest and `connectLive02`. Verification covers the chain ID, receipt block anchor, runtime fingerprints and clone target, token identities and supplies, contract bindings, factory registrations, and both initialized v4 pools. Shard balances, routing state, LP accounting, oracle data, and lending state are requested at one block. The reader rechecks the block hash before showing the snapshot. [Manifest](../../sdk/src/deployments/live02-sepolia.json) · [Deployment verification](../../sdk/src/live02.ts) · [Snapshot reader](../../frontend/rc1-dashboard/live/read.js)

## Live metric sources

| Dashboard field | SDK and on-chain source |
| --- | --- |
| Physical pUSD and pETH backing | `getLive02Shard` reads PoolManager ERC-6909 `balanceOf(shard, claimId)` in semantic shard order, pUSD then pETH. Each claim ID is the corresponding token address as an integer. |
| Shared reserve value | `getLive02Oracle` reads `PriceRiskAdapter.currentReference()`. The SDK values the physical backing as `rawPUSD + floor(rawPETH × priceX96 / 2^96)` for LIVE-02, where pETH is sorted currency0 and pUSD is currency1. The result is in raw pUSD units. The page displays testnet-equivalent pUSD using six decimals. |
| Fundable now | `getLive02Shard.active` reads `RuleXShard.fundable()` directly. It reflects deposit activation, free inventory, and the exposure policy detailed in LIQ-01. |
| Committed pUSD | `getLive02Capital` enumerates occupied shard slots with `capacityOf()` and `lpOf()` at the same block. It sums original funded exposure from `lpState(lp).E`. |
| Queued exit locks | `getLive02Capital` separately sums `lpState(lp).lock0` and `lock1` in pUSD and pETH. |
| Active LP accounts and open commitments | `getLive02Shard` reads the current LP count and open commitment count from `RuleXShard.totals()`. |
| Hook addresses, pool IDs, and shared shard | The SDK checks the manifest against `ShardFactory.hookIdOf`, hook bindings, the canonical sorted v4 pool keys, and initialized PoolManager slots. Hook A is exact-input. Hook B is exact-output with a size-dependent edge. |
| Execution availability | The funding-path indicator checks the current snapshot, `RuleXShard.paused()`, `FairRouter.isActive(shard)`, shard `routerWeight()` against the configured minimum, positive fundable capacity, and oracle availability. A specific trade still depends on quote size, route limits, and trader approvals. |
| Lending sleeve, lent capital, and live lending income | `getLive02Lending` checks `RuleXShard.sleeve()`. The SDK verifies the zero address against `ShardFactory.sleeveOf(shard)` at deployment verification. A verified zero sleeve yields zero lent capital and zero realized lending income. A failed read yields an unavailable metric. |
| Network, snapshot block, last deployment verification, and refresh time | Chain ID comes from the verified manifest and `eth_chainId`. The snapshot and deployment verification blocks link to Sepolia Etherscan. The refresh timestamp is the browser’s UTC observation time after the reads complete. |

Token amounts remain bigint until presentation. The page renders one reserve for both hooks. It shows the counter inventory as physical backing and reports only the verified lending result under earnings. The tokens have no redemption value, and historical Euler results remain in the lending research report. [SDK reads](../../sdk/src/live02-reads.ts) · [LIQ-01](../liq01/LIQUIDITY_GUARANTEES.md) · [LEND-01](../lend01/VALIDATION_REPORT.md)

The public RPC batches up to eight requests with an eight-second timeout. The page polls every 60 seconds while visible, backs off to 120, 240, and then 300 seconds on failures or rate limits, and repeats full deployment verification every five minutes during successful polling. A snapshot is labelled stale after a failed refresh or when its block or observation is more than two minutes old. Failed deployment verification clears the metrics. A missing, expired, or over-limit oracle reference hides valuation and positive execution availability while preserving independent reads. The browser uses a credential-free public Sepolia RPC. [Refresh policy](../../frontend/rc1-dashboard/live/app.js) · [State rendering](../../frontend/rc1-dashboard/live/view.js)

## Same-block Sepolia reconciliation

| Item | Observed value |
| --- | --- |
| Chain | Ethereum Sepolia, `11155111` |
| Snapshot and deployment verification block | [12,264,404](https://sepolia.etherscan.io/block/12264404) |
| Block hash | `0x2caa51e26d68ead4b15125d8aab6d23c072779a05f92aeb46fad10946c4df842` |
| Block time | 2026-12-03 17:37:00 UTC |
| Dashboard refresh | 2026-12-03 17:37:07 UTC |

| Metric | Raw units or count | Browser display |
| --- | ---: | ---: |
| Physical pUSD backing | 126450089411 | 126,450.089411 pUSD |
| Physical pETH backing | 2272942921196593689 | 2.272942921196593689 pETH |
| Testnet-equivalent reserve value | 130095580506 | 130,095.580506 pUSD equiv. |
| Fundable pUSD | 113805080469 | 113,805.080469 pUSD |
| Committed pUSD | 0 | 0 pUSD |
| Queued pUSD locks | 0 | 0 pUSD |
| Queued pETH locks | 0 | 0 pETH |
| Active LP accounts | 3 | 3 |
| Open commitments | 0 | 0 |
| Lent capital | 0 | 0 pUSD |
| Live lending income | 0 | 0 pUSD |

At the measured block, PoolManager physical claims matched both backing fields from `totals()`. The fundable amount was 12,645.008942 pUSD below the physical pUSD backing. `routerWeight()` matched fundable capacity at 113,805.080469 pUSD, the shard was active at router position 1 and unpaused, and both funding-path indicators showed available. The oracle mid was `127071189640225282697` in Q64.96, with two live sources and 2,205 uncertainty pips against a 20,000-pip limit. Both sleeve lookups returned the zero address. [Raw comparisons](../../data/app01/reconciliation.json)

Shared shard `0xEfE420a72F39A365f1583Fff8539674F8f08be06` was displayed on both hook cards. The independent verifier confirmed factory IDs 1 and 2, re-derived both pool IDs from the sorted keys, and checked for a nonzero initialized price in each PoolManager Slot0. [Shared shard on Sepolia](https://sepolia.etherscan.io/address/0xEfE420a72F39A365f1583Fff8539674F8f08be06)

| Hook | Registered address | Initialized pool ID |
| --- | --- | --- |
| A | `0xcac2f07af4687660513483ef4dF6AD38611f4888` | `0x1fea89fdf4760263b409c6ca1b3eccda98b1c869b87b44bb93f10f0c4ae69afb` |
| B | `0x586768A703150915cf8065f0fCb21f9978750888` | `0x4af57c9346af0e04d205398c7beff424fcaf869d2a65f79cf7616a2d3d165356` |

## Browser verification and screenshots

The built dashboard was served locally on port 4731 and opened in headless Chrome. Both live captures used actual public RPC responses and the same block. Desktop was tested at a 1440 × 1000 viewport and mobile at 390 × 844, with no horizontal overflow. The test checked the mobile menu, the replay link, and browser runtime exceptions. Local fault injection verified initial loading, an oracle-only failure with balances and lending still visible, HTTP 429 with a stale snapshot, and cold-start RPC failure with an unavailable dashboard. [Browser observations](../../data/app01/browser-check.json) · [Reconciliation source](../../data/app01/reconcile.mjs)

[Desktop screenshot](../../data/app01/live-overview-desktop.png) · [Mobile screenshot](../../data/app01/live-overview-mobile.png)

To reproduce from the repository root, install the SDK and dashboard dependencies, build the app, and start the local preview.

```sh
npm --prefix sdk ci
npm --prefix frontend/rc1-dashboard/live ci
npm --prefix frontend/rc1-dashboard/live run build
npm --prefix frontend/rc1-dashboard/live exec -- vite preview --config "$(pwd)/frontend/rc1-dashboard/live/vite.config.js" --host 127.0.0.1 --port 4731 --strictPort
```

Run the following in a second terminal from the repository root. The reconciliation reads the block captured by Chrome. The browser script defaults to Chrome on macOS and accepts a local binary path via `CHROME_BIN`.

```sh
node data/app01/browser-check.mjs > data/app01/browser-check.json
node data/app01/reconcile.mjs > data/app01/reconciliation.json
```

## Build and test results

| Command | Result |
| --- | --- |
| `npm --prefix frontend/rc1-dashboard/live run build` | PASS. Both Vite entries built. [Log](../../data/app01/build.log) |
| `npm --prefix frontend/rc1-dashboard/live test` | PASS. Six tests for bigint display, valuation direction and rounding, LP slot accounting, missing or expired oracle, unavailable and stale states, and bounded backoff. [Log](../../data/app01/frontend-test.log) |
| `npm --prefix frontend/rc1-dashboard/live run abi:check` | PASS. Uses the SDK-03 ABI check. [Log](../../data/app01/abi-check.log) |
| `node frontend/rc1-dashboard/check.mjs` | PASS. 100/100 replay checks. The initial 99/100 came from a replay-only numeric scan of the pre-existing separate live ABI generator. The scan now covers the replay app and the live app has its own tests. [Log](../../data/app01/replay-test.log) |
| `npm --prefix sdk run typecheck`, `npm --prefix sdk run build`, `npm --prefix sdk test` | PASS. Twelve SDK tests. [Typecheck](../../data/app01/sdk-typecheck.log) · [Build](../../data/app01/sdk-build.log) · [Tests](../../data/app01/sdk-test.log) |
| `node --check` on new app and evidence scripts | PASS. The plain JavaScript frontend has no standalone lint or typecheck command. |
| `forge fmt --check`, `forge build` | PASS. Foundry reported lints in existing Solidity code. [Format](../../data/app01/forge-format.log) · [Build](../../data/app01/forge-build.log) |
| `forge test -vvv` | PASS. 1,121 passed, 0 failed, 131 skipped. This was the default local run, without optional fork RPC configuration. [Log](../../data/app01/forge-test.log) |
| `forge test -vvv --match-contract 'RcInvariantTest\|Rc2InvariantTest'` | PASS. Six tests passed. [Log](../../data/app01/forge-invariants.log) |

Foundry could not update its user-level signature cache under workspace permissions. Build and test commands returned zero. All 138 entries in the preserved LIVE-02 SHA-256 inventory verified again. [Preservation inventory](../../data/liq01/live02-preserved.sha256)

## Changed files and remaining limits

- `frontend/rc1-dashboard/` adds the live navigation entry, local launch instructions, and correctly scopes the replay checks. Its `live/` entry adds the page, styles, manifest wiring, SDK-backed refresh and rendering, tests, dependency lockfile, and build setup.
- `sdk/src/live02-reads.ts` adds the same-block capital summary and integer oracle valuation and exposes the verified zero lent capital.
- `docs/app/APP01_VALIDATION_REPORT.md` and `data/app01/` record the results, reproducible browser and reconciliation checks, build and test logs, and both screenshots.

Work remains in the existing canonical checkout on `feat/live02-deployment-readiness`, starting from `161f8b405c8dcca6371c63f9ba8c96af8db7b338`. No local commits. The public RPC and oracle can limit the freshness of new snapshots. The capture verifies one public block and the local tests cover the nonzero capital paths. APP-02 signing and transaction execution require separate owner authorization.

STOPPED: no push, merge, PR, deployment, or publication performed.
