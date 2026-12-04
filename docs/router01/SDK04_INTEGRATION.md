# SDK-04 / APP-04 replacement deployment integration

The SDK and the live dashboard now use the ROUTER-02 replacement router and hooks for new trades on Ethereum Sepolia. The legacy LIVE-02 router and hooks remain available for settling and recovering their own commitments. Both generations share the same shard, tokens, adapter, PoolManager, Universal Router and Permit2. No Solidity changed and no public transaction was sent. [Manifest v2](../../data/router01/release/router02-sepolia.manifest.v2.json) · [Acceptance evidence](../../data/router01/acceptance/) · [Validation log](../../data/router01/sdk04/validation.log)

## Deployment record

Manifest v1 recorded the finalized public acceptance at block 12,266,792 with `clientDefault: "legacy"`. After acceptance passed, the owner approved the replacement as the default for new trades. Manifest v2 records that decision, binds v1 by SHA-256 and leaves every contract entry unchanged. `sdk/scripts/gen-router02.mjs` derives the SDK projection from v2. The script checks v1, the acceptance report, the LIVE-02 parent manifest and the release fingerprints. It requires the fingerprinted replacement router artifact and source, then emits the router ABI and immutable-masked build. `abi:check` reruns it in check mode. Since RELEASE-02 the artifact comparison uses the fingerprinted ABI, creation and runtime templates, immutable ranges and source hashes, not the whole artifact file, whose debug data changes when unrelated sources join the build. [RELEASE-02](../release/RELEASE02_REPORT.md)

| | Replacement (new trades) | Legacy (settlement, recovery) |
| --- | --- | --- |
| Router | `0x2E6B4F69Ee5b02d0E49F0b6baC9d8f4f7d7891Ab` | `0x27E50cFb75CF66eA57623814efeA0a824123fD1c` |
| Hook A, registry ID | `0x2bA6917A877C01081023003f1fFB64443D364888`, 3 | `0xcac2f07af4687660513483ef4dF6AD38611f4888`, 1 |
| Hook B, registry ID | `0x1a898E6626E6123BA48d97c0567a1984A773C888`, 4 | `0x586768A703150915cf8065f0fCb21f9978750888`, 2 |
| Pool A | `0x52b063f0…472186` | `0x1fea89fd…ae69afb` |
| Pool B | `0x86817bbf…3921cf7` | `0x4af57c93…d165356` |

## SDK

- `connectRouter02` calls `connectLive02` for the shared and legacy deployment. At the same block it then checks the replacement router: exact runtime and build, factory, depth 7, size 128, minimum weight, and shard membership in both routers. It checks both replacement hooks: exact runtime, the LIVE-02 hook build, registry IDs 3 and 4, and the manager, registry, router, adapter and currency bindings. It also checks permission bits and initialized pools. It fails closed if the ROUTER-02 anchor block hash differs.
- `releaseManifest(release)` returns a LIVE-02 manifest view that swaps only the router, hooks and pool IDs. The quote, trade, recycle, verification and settlement-proof functions are unchanged and serve either release. The legacy view must equal the pinned LIVE-02 manifest exactly.
- `releaseOfHook` and `releaseHookId` map hooks to releases and registry IDs. A commitment stays identified by its chain, hook address, quote ID and shard.
- `lpMaturity`, `withdrawalEligibility` and `getLive02LpEligibility`: each deposit's lot matures 86,400 s after its block timestamp. Countdowns are measured from a block timestamp. Instant withdrawal is the exact simulated `redeem(1,000,000 ppm)` at the same block, with reasons for any shortfall: unexpired lots, open commitments or queued-exit locks.

## Dashboard

- `deployments.js` exports both release views, and `deployment` is the default (replacement). The public RPC constant and its comment are unchanged.
- `read.js` verifies both releases with `connectRouter02` and reads the reserve through the replacement router. The WEB-01 public-RPC chain definition and transport are unchanged.
- Trade: new sales use the replacement hooks. Recycling offers replacement commitments and, separately, legacy commitments. Quotes, reviews and results show the release, registry ID and router. Recovery eligibility uses the checked block's timestamp.
- Wallet: trade intents carry their release. A journal saved before this change has no release, so it is treated as legacy and re-encodes to the legacy pool. Validation and receipt checks use the matching verified context. A new LP panel shows each lot's maturity, a countdown from the latest wallet block timestamp, the withdrawal status and its reasons, and the simulated instant redeem. The eligibility read replays deposit logs, so it refreshes at most every five minutes. The countdown re-anchors on each wallet snapshot block.
- Overview: hook cards show the replacement hooks, registry IDs and router. A Legacy settlement panel lists the legacy router, hooks and pools. The network panel names the router for new trades and the manifest version.
- Vercel files (`vercel.json`, `.node-version`, `.env.example`) and the website are unchanged. The WEB-01 test that pinned the legacy client now asserts the replacement default and the legacy pin. Every public-RPC assertion is kept. Lines in `docs/web01/VERCEL.md` and the READMEs that described the earlier legacy default are updated. The recorded WEB-01 check results are left as observed.

## Isolated fork verification

`npm --prefix sdk run test:fork` starts a loopback anvil 1.7.1 fork of Sepolia at the current finalized block. It uses the credential-free Tenderly gateway as the read source and impersonates accounts, so no key is involved. Nothing is sent to a public network. The final run forked block 12,266,849 (`0xfed2252e…`) and passed 5 of 5 tests:

1. `connectRouter02` verifies both releases and defaults to the replacement. Fresh exact Permit2 allowances are set on the fork only.
2. A replacement Hook A sale passes SDK verification and opens a commitment, with exactly one replacement-router log and no legacy-router log. Its recycle verifies the original-funder settlement. pETH backing returns to its start and no commitment stays open.
3. A replacement Hook B exact-output sale and its recycle both verify.
4. Legacy Hook A: a sale and recycle verify. A second sale left past its 600 s deadline is recovered with `recover` through `simulateShardAction`, and `proveLive02Settlement` returns "Recovered in kind".
5. Deposit: ERC-20 approval to the gateway, `mintClaims`, a claim approval, then `deposit`. The new lot's deposit time equals its block timestamp and it matures 86,400 s later, and the status is not fully withdrawable while the lot is open. The instant `redeem` pays exactly the simulated amounts. After fork time passes the last maturity, the lot floor is zero, the status is `withdrawable`, and a full `redeem` pays exactly the simulated amounts. Claims cover backing.

Anvil 1.7.1 does not apply Sepolia's Glamsterdam gas schedule, so the fork run provides no gas evidence.

## Validation

All runs used Node 22.21.0 at HEAD `89a0ec0`, with the changes uncommitted. [Log](../../data/router01/sdk04/validation.log)

| Command | Result |
| --- | --- |
| `npm --prefix sdk test` | 19 pass (12 existing, 7 new) |
| `npm --prefix sdk run typecheck` | pass |
| `npm --prefix sdk run abi:check` (LIVE-02 and ROUTER-02) | pass |
| `npm --prefix sdk run build` | pass |
| `npm --prefix sdk run test:fork` | 5 pass |
| `npm --prefix frontend/rc1-dashboard/live test` | 25 pass (20 existing, one rewritten, 5 new) |
| `npm --prefix frontend/rc1-dashboard/live run abi:check` | pass |
| `npm --prefix frontend/rc1-dashboard/live run build` | pass; the bundle's only RPC is the public PublicNode URL |
| `npm --prefix frontend/website test` | 5 pass |
| `npm --prefix frontend/website run build` | pass |

The baseline before these changes was SDK 12/12, dashboard 20/20 and website 5/5.

## Limitations

- `request` emits no event, so the SDK cannot list an LP's queued-exit request IDs from logs. The panel reports the completion time of a request started now and the current queue locks.
- Lot maturity comes from `Deposited` logs and their block headers, starting at the deployment's event start block. It matches the lot storage of the three LIVE-02 LPs: lp1's lot matures at 1796361120 both ways.
- The dashboard does not prepare deposit, redeem, request or recovery transactions. Those flows are proven at SDK level on the fork. New trades through the legacy hooks are not offered, although the hooks stay routable on chain.
- The dashboard was checked through unit tests and production builds, not a browser session or a hosted Vercel preview.
