# Porkfolio TypeScript SDK

The LIVE-02 entry points use Viem to verify the receipt-backed Ethereum Sepolia deployment before reading positions or preparing unsigned UniversalRouter requests. The reviewed [public manifest](src/deployments/live02-sepolia.json) contains deployment identifiers and code fingerprints.

```ts
import { createPublicClient, http, parseUnits } from 'viem'
import { sepolia } from 'viem/chains'
import { connectLive02, getLive02Shard, getLive02SellQuote } from '@porkfolio/sdk'

const client = createPublicClient({ chain: sepolia, transport: http() })
const porkfolio = await connectLive02(client)
const snapshot = await getLive02Shard(porkfolio, porkfolio.verifiedAt.blockNumber)
const quote = await getLive02SellQuote(porkfolio, 'A', parseUnits('0.5', 18), snapshot.blockNumber)
```

## Replacement release (ROUTER-02)

The shared shard now has two router/hook generations. The [ROUTER-02 projection](src/deployments/router02-sepolia.json) pins both, derived by `scripts/gen-router02.mjs` from the receipt-backed [manifest v2](../data/router01/release/router02-sepolia.manifest.v2.json) after finalized public acceptance. New trades default to the `replacement` release (router `0x2E6B…91Ab`, hooks registry IDs 3 and 4). The `legacy` release (registry IDs 1 and 2) stays available to recycle or recover its own commitments.

```ts
import { connectRouter02, releaseContext, quoteLive02Trade, encodeLive02Trade, getLive02LpEligibility } from '@porkfolio/sdk'

const releases = await connectRouter02(client)          // verifies both releases at one block
const pf = releaseContext(releases)                     // replacement, the default for new trades
const quote = await quoteLive02Trade(pf, { kind: 'sellA', amount: parseUnits('0.5', 18) })
const tx = encodeLive02Trade(pf.manifest, quote.intent.order)
const legacy = releaseContext(releases, 'legacy')       // settle a legacy commitment by its own hook
const lp = await getLive02LpEligibility(pf, lpAddress)  // lots, countdowns and simulated redeem at one block
```

`releaseManifest(release)` returns a LIVE-02 manifest view in which only the router, hooks and pool IDs differ, so every LIVE-02 builder, read and verifier accepts either release. Commitments stay identified by (chain, hook address, quote ID, shard); `releaseOfHook` maps a hook address to its release. LP lot maturity is each deposit's block timestamp plus 86,400 s, and countdowns are measured from a block timestamp, never the device clock. Queued exits (`request`) emit no event, so their request IDs cannot be listed from logs.

LP lifecycle transactions use `encodeLive02LpAction`, `validateLive02LpAction` and `verifyLive02LpAction`. Each action is exactly one transaction. The deposit steps are: exact token approval to the claim gateway, claim minting, exact claim approval to the shard, then `deposit`. Withdrawal is `redeem`, which pays ERC-6909 claims; the preflight returns the exact simulated payout. Converting claims to tokens is an exact claim approval to the gateway, which burns the claims for the LP, then `redeemClaims`. `recover` and `lapse` settle an expired commitment in kind for its own release's hook. `nextDepositStep` and `nextClaimsStep` choose the next transaction from a `getLive02LpWallet` snapshot, and deposits below 1,000 pUSD at the reference price are refused.

`npm --prefix sdk run test:fork` runs deposit, swap, recycle, withdrawal and legacy recycle/recovery against the deployed bytecode on a loopback anvil fork of Sepolia with impersonated accounts. It sends nothing to a public network.

## Executable examples

`examples/live02/` holds four programs that import `@porkfolio/sdk` exactly as an application would. The package
resolves to `dist/` through its own `exports`, so build first.

| Example | What it does | Network effect |
| --- | --- | --- |
| `read-reserve.ts` | Verifies both releases and reads reserve, capital, oracle and lending at one block | Read-only |
| `prepare-trade.ts` | Quotes Hook A (exact input) and Hook B (exact output) and encodes unsigned UniversalRouter calldata | Read-only |
| `lp-position.ts` | Reads one LP's balances, lots and withdrawal eligibility | Read-only |
| `execute-on-fork.ts` | Approves, preflights, sends and verifies a Hook A sale and its recycle | Local anvil fork only; refuses any other RPC |

```sh
npm --prefix sdk run examples:check   # build, then typecheck the examples against dist/
npm --prefix sdk run examples:fork    # build, start a loopback Sepolia fork, run all four
RPC_URL=<Sepolia RPC> node --experimental-strip-types sdk/examples/live02/read-reserve.ts   # read-only, public RPC
```

The older `examples/read-local.ts`, `examples/swap.ts` and `examples/FixedPriceRc1Hook.sol` belong to the RC1 API.
They need the SDK-02 fixture on commit `7974c2a`.

## Units and checks

Amounts are raw `bigint` values. Hook A quotes exact pETH input and Hook B quotes exact pUSD output. A commitment needs both the hook and its quote ID. Reads accept an optional block number for reconciliation. A stale oracle or unavailable historical state rejects the affected read. See the [validation report](../docs/sdk/SDK03_VALIDATION_REPORT.md).

```sh
npm --prefix sdk ci
npm --prefix sdk run abi:check
npm --prefix sdk run typecheck
npm --prefix sdk run build
npm --prefix sdk test
```

Run `forge build` from the checkout root before checking artifact generation. The legacy RC1 API and [SDK-02 documentation](docs/API.md) remain in this package for existing callers. The SDK-02 Anvil fixture and Foundry profile are on commit `7974c2a`. LIVE-02 uses the existing [Sepolia fork suites](../test/live01/fork/Live01DemoFork.t.sol).
