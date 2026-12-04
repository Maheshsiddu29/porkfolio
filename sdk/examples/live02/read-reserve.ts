// Reads the verified Ethereum Sepolia deployment. Read-only: no wallet, no transaction.
// Run: RPC_URL=<Sepolia RPC> node --experimental-strip-types examples/live02/read-reserve.ts
import { createPublicClient, formatUnits, http } from 'viem'
import { sepolia } from 'viem/chains'
import {
  connectRouter02, getLive02Capital, getLive02Lending, getLive02Oracle, getLive02Shard, releaseContext,
  valueLive02Reserve,
} from '@porkfolio/sdk'

const client = createPublicClient({ chain: sepolia, transport: http(process.env.RPC_URL) })

// Checks the runtime bytecode, build fingerprints, registry IDs and pool IDs of both releases at one block.
// Any mismatch throws before a single position is read.
const releases = await connectRouter02(client)
const pf = releaseContext(releases) // the replacement release: the default for new trades
const { funded: pUSD, counter: pETH } = pf.manifest.tokens

// Every read below uses the same block, so the figures reconcile with each other.
const reserve = await getLive02Shard(pf)
const [capital, oracle, lending] = await Promise.all([
  getLive02Capital(pf, reserve),
  getLive02Oracle(pf, reserve.blockNumber),
  getLive02Lending(pf, reserve.blockNumber),
])
const value = valueLive02Reserve(pf.manifest, reserve.physical, oracle) // null when the oracle is stale or too uncertain
const show = (raw: bigint, token: typeof pUSD) => `${formatUnits(raw, token.decimals)} ${token.symbol}`

console.log(`Deployment verified at block ${releases.verifiedAt.blockNumber}; snapshot block ${reserve.blockNumber}`)
console.log(`Physical backing: ${show(reserve.physical[0], pUSD)} + ${show(reserve.physical[1], pETH)}`)
console.log(`Reserve value: ${value === null ? 'unavailable (no fresh oracle reference)' : `${show(value, pUSD)} equivalent`}`)
console.log(`Available for new trades: ${show(reserve.active, pUSD)}`)
console.log(`Committed to open trades: ${show(capital.committedFunded, pUSD)} in ${reserve.openCommitments} commitments`)
console.log(`Liquidity providers: ${reserve.lpCount}`)
console.log(`Lending sleeve: ${lending.enabled ? 'enabled' : 'not enabled'}`)
