// Reads one LP's balances, deposit lots and withdrawal eligibility at a single block. Read-only.
// Run: RPC_URL=<Sepolia RPC> node --experimental-strip-types examples/live02/lp-position.ts [lp address]
import { createPublicClient, formatUnits, getAddress, http } from 'viem'
import { sepolia } from 'viem/chains'
import { connectRouter02, getLive02LpEligibility, releaseContext } from '@porkfolio/sdk'

const client = createPublicClient({ chain: sepolia, transport: http(process.env.RPC_URL) })
const pf = releaseContext(await connectRouter02(client))
// Defaults to LP1 of the public acceptance round. Pass any address to read another position.
const lp = getAddress(process.argv[2] ?? '0xac0a549a286bb3b1037e66a026847c35fc1d6e36')

const { position, maturity, withdrawal, blockNumber, timestamp } = await getLive02LpEligibility(pf, lp)
const pUSD = (raw: bigint) => `${formatUnits(raw, 6)} pUSD`
const pETH = (raw: bigint) => `${formatUnits(raw, 18)} pETH`

console.log(`LP ${lp} at block ${blockNumber} (block time ${timestamp})`)
console.log(`Free: ${pUSD(position.freeFunded)} + ${pETH(position.freeCounter)}; committed: ${pUSD(position.exposedFunded)}`)
for (const lot of maturity.lots) {
  // A lot matures 86,400 s after its deposit block. Countdowns use block time, never the local clock.
  console.log(`  lot from block ${lot.blockNumber}: ${lot.mature ? 'mature' : `matures in ${lot.remaining} s`}`)
}
console.log(`Withdrawal now: ${withdrawal.status}` + (withdrawal.reasons.length ? ` (${withdrawal.reasons.join(', ')})` : ''))
if (withdrawal.status !== 'no-position') {
  // The exact simulated result of redeem(100%) from this LP at the same block.
  console.log(`  redeem(100%) would pay ${pUSD(withdrawal.instant.funded)} + ${pETH(withdrawal.instant.counter)}`)
}
