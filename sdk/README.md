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

Amounts are raw `bigint` values. Hook A quotes exact pETH input and Hook B quotes exact pUSD output. A commitment needs both the hook and its quote ID. Reads accept an optional block number for reconciliation. A stale oracle or unavailable historical state rejects the affected read. See the [validation report](../docs/sdk/SDK03_VALIDATION_REPORT.md).

```sh
npm --prefix sdk ci
npm --prefix sdk run abi:check
npm --prefix sdk run typecheck
npm --prefix sdk run build
npm --prefix sdk test
```

Run `forge build` from the checkout root before checking artifact generation. The legacy RC1 API and [SDK-02 documentation](docs/API.md) remain in this package for existing callers. The SDK-02 Anvil fixture and Foundry profile are on commit `7974c2a`. LIVE-02 uses the existing [Sepolia fork suites](../test/live01/fork/Live01DemoFork.t.sol).
