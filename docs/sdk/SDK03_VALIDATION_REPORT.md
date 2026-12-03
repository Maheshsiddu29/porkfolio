# SDK-03 validation report

**PASS for LIVE-02 integration.** The TypeScript SDK verified the actual Ethereum Sepolia deployment, reconciled preserved and current chain state, and reproduced four successful UniversalRouter transaction inputs byte for byte. The archived SDK-02 Anvil suite is blocked by its missing legacy fixture and Foundry profile. The existing LIVE-02 fork suites passed in both currency orders.

Work stayed on `feat/live02-deployment-readiness` at `161f8b405c8dcca6371c63f9ba8c96af8db7b338`. SDK-03's existing manifest and periphery work was present at `62c9690`. The TypeScript package was absent from this branch, so its files were restored from SDK-02 commit `7974c2a` into the unused `sdk/` path. This avoided a checkout handoff on a dirty worktree. The prior schema edit, untracked evidence and dashboard files were preserved. All 138 LIVE-02 preservation checks matched. Production Solidity and the existing Foundry tests were untouched. No local commits were made. [Preservation inventory](../../data/liq01/live02-preserved.sha256)

## Manifest and runtime verification

The original receipt-backed manifest at `cache/live01/live02-public/manifest.json` passed schema v3 using the preserved working-tree schema. The SDK's [sanitized public manifest](../../sdk/src/deployments/live02-sepolia.json) is an allowlisted projection of that file with a receipt-block anchor and decimal-string token quantities. It contains public deployment data and omits the operator ledger, wallet configuration and RPC details. The SDK rejects substituted projections, RPC chain IDs other than **11155111**, and a mismatched public block anchor.

| Check | Result |
| --- | --- |
| Core addresses and exact runtime | All 14 addresses matched the manifest's full runtime keccak fingerprints. This includes both hook implementations, factory, router, adapter, gateway, both tokens, shard and sleeve implementations, shard clone, PoolManager, UniversalRouter and Permit2. |
| Local artifact provenance | Production artifacts use solc 0.8.26, Cancun, via IR, metadata hash none. The shard uses optimizer runs 200 and the other runtime artifacts use 44,444,444. The generator verifies compiler settings and all artifact source hashes. Masked runtime templates matched at the exact immutable offsets. Full public fingerprints also cover the immutable bytes. |
| Bindings | The clone points to the verified shard implementation. Read checks matched the manager, factory, gateway, router, adapter, funded and counter bindings, and adapter config version. Both factory and shard reported the zero sleeve. |
| Periphery | UniversalRouter **v2.1.2** matched its LIVE-02 runtime pin and its `poolManager()` binding. Permit2 matched the canonical runtime pin. |
| Hooks and pools | Factory IDs A=1 and B=2. Both hooks had permission bits 2184 and distinct pool IDs. The SDK recomputed both IDs from the sorted v4 keys and read nonzero Slot0 price through PoolManager `extsload`. |
| Active membership | The shared shard was registered with `acceptAll = true`. FairRouter position was 1 and active at the receipt block and current snapshot. |
| Token identity and order | Fixed supplies of **10,000,000 pUSD** at six decimals and **4,000 pETH** at 18 decimals. Rule X packs and returns assets as `[pUSD, pETH]`. The public v4 keys sort them as `[pETH, pUSD]`. Both claim IDs equal the corresponding address as a uint160. |
| Receipt replay | Verified all **57** preserved main receipts, **54 successful and 3 reverted**, against public receipt hash, sender, destination, block, status, creation address and gas fields. |

The public anchor is Ethereum Sepolia block **12,262,569**, hash `0x94ddfcb22cb60f3306f1eb7d94e52d661ea801d52cecdc291b33e00fee7717e8`. The latest snapshot taken for this report was block **12,264,287**, hash `0xf839ecb344abf8e401bab3a47183da259b53f426f90b16ed91848be5cffe184a`, UTC **2026-12-03 17:10:00**. [Public verification and receipt replay](../../data/sdk03/public-verification.json) · [Deployment artifact validation](../../script/live01/Live01System.sol#L462-L517)

## ABI compatibility matrix

| Interface | Source and compatibility |
| --- | --- |
| RuleXShard and ShardFactory | Generated from the exact LIVE-02 artifacts. Existing SDK-02 registry, balance, capacity, LP, commitment and LP/settlement simulation selectors and result types match. The live connection independently proves the shard clone target. |
| FairRouter | Generated from `FairRouter.sol/FairRouter.json`. `posOf`, `isActive` and shard `routerWeight` were verified. Existing RC1 `CapitalRouter` methods remain on the legacy ABI. |
| FairShardHook | Exact-input sell mode 3. `sellQuote(uint256 counterIn)` returns pUSD out. Recycle mode 1 takes one counter-asset amount for its quote read. |
| ImpactShardHook | Exact-output sell mode 10. `sellQuote(uint256 fundedOut)` returns pETH in. Recycle mode 11 calls `recycleQuote(counterOut, fundedPart)`. Both sell and recycle encode `maxIn` and the hook deadline. |
| PriceRiskAdapter | Uses the artifact's reading tuple and documented sorted currency pair. Checks the version binding, timestamp validity and uncertainty versus the hooks' limit. Adapter errors remain errors. |
| ClaimGateway | Generated exact artifact. `mintClaims` and `redeemClaims` take currency, raw amount and recipient. The manager binding is verified. The existing fork harness executes the token/claim round trip. |
| LendingSleeve | Generated exact artifact including `positionOf` and `totals`. The implementation exists but the public shard has no instance. The SDK reports zero realized lending income only after confirming that configuration. See [LEND-01](../lend01/VALIDATION_REPORT.md). |
| PoolManager ERC-6909 | Uses pinned v4-core claim interface for `balanceOf`, `allowance` and `approve`. The exact PoolManager artifact provides `extsload`. The existing SDK-02 approval and balance ABI matched. |
| UniversalRouter and Permit2 | Scoped v2.1.2 `execute(bytes,bytes[],uint256)` and read-verified `poolManager()`. Permit2 uses the pinned `IAllowanceTransfer` tuple and approval widths. Hook A uses v4 exact-input action 0x06, Hook B and recycles use exact-output action 0x08, with `SETTLE_ALL` and `TAKE_ALL` under command 0x10. |

ABI inputs are the LIVE-02 build outputs and the pinned v4 dependencies at v4-core `59d3ecf53afa9264a16bba0e38f4c5d2231f80bc`, v4-periphery `c6e4754dab11bd38c6f08ac51c3c868569e93d64` and Permit2 `cc56ad0f3439c502c246fc5cfcc3db92bb8b7219`. UniversalRouter's execute ABI comes from the existing Sepolia harness. The outer command and inner tuple layouts match all four successful LIVE-02 swap and recycle inputs. [Generated ABIs](../../sdk/src/generated/live02.ts) · [Confirmed transaction fixtures](../../sdk/test/fixtures/live02-calldata.json)

## Historical and current SDK reads

All amounts are raw on the SDK surface and are serialized as decimal strings in the evidence. Units here are pUSD at six decimals and pETH at 18.

| Sepolia block | Shard pUSD claims | Shard pETH claims | Fundable pUSD | Open commitments |
| --- | ---: | ---: | ---: | ---: |
| 12,261,820, simultaneous sales | 127,212,855,951 | 1,772,942,921,196,593,689 | 114,212,855,951 | 2 |
| 12,262,569, acceptance | 126,450,089,411 | 2,272,942,921,196,593,689 | 113,805,080,469 | 0 |
| 12,264,287, read for SDK-03 | 126,450,089,411 | 2,272,942,921,196,593,689 | 113,805,080,469 | 0 |

At block 12,261,820, both quotes had ID 1. Hook A's reserved part was **787,144,049** raw pUSD and Hook B's was **2,000,000,000**. The SDK reproduced all six LP funding parts and three exposure balances from the preserved snapshot. Historical and current reads used their own block numbers and separately checked block hashes. PublicNode served current and receipt reads. It rejected an older state read, so the historical assertions used paced calls to the public Tenderly archive endpoint. [Read-only client and assertions](../../sdk/scripts/verify-live02.mjs) · [Snapshots](../../data/sdk03/public-verification.json)

| LP at current snapshot | Free pUSD | Free pETH | Confirmed lot maturity, UTC | Simulated eligible pUSD / pETH |
| --- | ---: | ---: | --- | ---: |
| LP1, 100% | 9,726,929,955 | 174,841,763,220,136,926 | Dec 4 05:12:00 | 238,589,302 / 4,288,647,543,018,515 |
| LP2, 50% | 19,453,859,908 | 349,683,527,075,481,602 | Dec 4 06:38:12 | 477,178,603 / 8,577,295,100,047,730 |
| LP3, illustrative 100% | 97,269,299,548 | 1,748,417,630,900,975,161 | Dec 4 06:41:24 | 2,385,893,014 / 42,886,475,300,110,355 |

The SDK derived deposit timestamps from public events and matched their confirmed block hashes and timestamps to LIQ-01. All three LP positions had zero pending tranches, queued locks and exposure at this snapshot. Each wallet held zero demo ERC-20 tokens and zero ERC-6909 claims in both assets. The shard's post-activation capacity hint equaled active fundable capacity. If an LP has outstanding pending tranches, the API reports their count and returns `null` for the raw pending amount, which the ABI does not expose. The early payout simulations report exactly what `redeem` returned under the reference-value floor. The lots were still unmatured and the existing plan retains LP3. [LIQ-01 maturity semantics](../liq01/LIQUIDITY_GUARANTEES.md#withdrawals-and-original-funder-claims) · [Public LP reads](../../data/sdk03/public-verification.json)

The current adapter quoted uncertainty **2,205 pips**, two live sources and `validUntil = 1796322588`. Hook A quoted **803,256,243 raw pUSD** for 0.5 pETH. Hook B quoted **1,244,955,152,180,421,650 raw pETH** for 2,000 pUSD. These were spot reads at the recorded block. The trader's ERC-20 allowances to Permit2 were nonzero, but both Permit2 allowances to the router had expired. Effective allowance was zero for both. The SDK also read claim allowances and the zero lending configuration at that block. [Public quotes, oracle and allowances](../../data/sdk03/public-verification.json)

## Commands and results

| Command | Observed result |
| --- | --- |
| `npm --prefix sdk ci --no-audit --ignore-scripts` | Installed the existing lockfile dependencies. |
| `npm --prefix sdk run abi:check -- --manifest` | Passed. Generated ABIs, masked fingerprints and sanitized projection match. The source manifest passed schema v3. [Log](../../data/sdk03/abi-check.log) |
| `npm --prefix sdk run typecheck` and `npm --prefix sdk run build` | Both passed. Built package imports the public manifest successfully. [Typecheck](../../data/sdk03/typecheck.log) · [Build](../../data/sdk03/build.log) |
| `npm --prefix sdk test` | 12 passed, 0 failed. Four SDK-02 unit regressions and eight LIVE-02 regressions. [Log](../../data/sdk03/sdk-test.log) |
| `npm --prefix sdk run test:anvil` | Blocked. SDK-02's `test/sdk/Sdk02.t.sol` and profile `sdk02` are absent from the canonical branch. The command stopped before starting Anvil. [Log](../../data/sdk03/legacy-anvil.log) |
| `node --disable-warning=ExperimentalWarning --experimental-strip-types sdk/scripts/verify-live02.mjs` | Passed. Current runtime, historical state and actual transaction inputs verified with public read-only calls. [Evidence](../../data/sdk03/public-verification.json) |
| `ETHEREUM_SEPOLIA_RPC_URL=https://sepolia.gateway.tenderly.co forge test -vvv --match-contract 'Live01DemoEthereumSepolia(ForkTest\|ReversedForkTest)'` | 6 passed, 0 failed or skipped. Uses actual PoolManager, UniversalRouter and feeds at the existing fork pin. Time controls stay inside the test EVM. [Log](../../data/sdk03/sepolia-fork.log) |
| `forge fmt --check` and `forge build` | Both passed. Foundry used its existing build cache. [Formatter](../../data/sdk03/formatter.log) · [Build](../../data/sdk03/forge-build.log) |
| `forge test -vvv` | 1,121 passed, 0 failed, 131 skipped. [Log](../../data/sdk03/forge-test.log) |
| `forge test -vvv --match-contract 'RcInvariantTest\|Rc2InvariantTest'` | Six passed, each with 4,096 calls and zero handler reverts. [Log](../../data/sdk03/invariants.log) |

The SDK package has no lint script. The earlier RPC attempts encountered PublicNode's archive restriction and Tenderly's batch rate limit. Both were addressed in the final verifier by using separate transports and pacing historical calls. Foundry emitted its existing sandbox signature-cache warning during some commands.

## Changed files and APP-01 handoff

- Restored the SDK-02 package and retained its RC1 exports. Updated shared queries and simulations to accept the verified LIVE-02 context. New entry points cover the pinned deployment, block-consistent reads and unsigned trade calldata. [Connection](../../sdk/src/live02.ts) · [Reads](../../sdk/src/live02-reads.ts) · [Calldata](../../sdk/src/live02-transactions.ts)
- Added the artifact generator, generated ABI bindings, sanitized manifest, offline regression suite, and read-only evidence runner. Recorded logs and public snapshots under `data/sdk03/`. [Generator](../../sdk/scripts/gen-live02.mjs) · [Tests](../../sdk/test/live02.test.ts)

APP-01 can use the SDK for the validated demo shard. It must surface unavailable quotes and RPC errors, enforce the operator's post-maturity withdrawal plan independently of the contract's early headroom, and obtain fresh Permit2 approvals before a new demo trade. The recycle builder covers the validated demo shard's leg, while multi-shard discovery is outside this SDK surface. The current deployment has zero realized lending income and uses test tokens. Public signing, execution, and withdrawal after maturity require separate owner authorization. SDK-03 ends with the integration layer.

STOPPED: no push, merge, PR, deployment, or publication performed.
