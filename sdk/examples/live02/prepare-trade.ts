// Quotes both hooks and builds unsigned UniversalRouter transactions. Nothing is signed or sent.
// Run: RPC_URL=<Sepolia RPC> node --experimental-strip-types examples/live02/prepare-trade.ts
import { createPublicClient, formatUnits, http, parseUnits } from 'viem'
import { sepolia } from 'viem/chains'
import { connectRouter02, encodeLive02Trade, live02MaximumPayment, quoteLive02Trade, releaseContext } from '@porkfolio/sdk'

const client = createPublicClient({ chain: sepolia, transport: http(process.env.RPC_URL) })
const pf = releaseContext(await connectRouter02(client))
const slippageBps = 50n // 0.5%; the SDK accepts 0 to 500

// Hook A: sell exactly 0.5 pETH. The order carries the minimum pUSD the trader accepts.
const sale = await quoteLive02Trade(pf, { kind: 'sellA', amount: parseUnits('0.5', 18) }, slippageBps)
// Hook B: receive exactly 2,000 pUSD. The order carries the maximum pETH the trader pays.
const buy = await quoteLive02Trade(pf, { kind: 'sellB', amount: parseUnits('2000', 6) }, slippageBps)

for (const quote of [sale, buy]) {
  const { order, quotedInput, quotedOutput } = quote.intent
  const tx = encodeLive02Trade(pf.manifest, order) // { chainId, to: UniversalRouter, value: 0n, data }
  console.log(`Hook ${quote.hook} · quote block ${quote.block.number} · edge ${quote.edge} pips`)
  console.log(`  pays ${formatUnits(quotedInput, 18)} pETH, at most ${formatUnits(live02MaximumPayment(order), 18)}`)
  console.log(`  receives ${formatUnits(quotedOutput, 6)} pUSD` +
    (order.kind === 'sellA' ? `, at least ${formatUnits(order.minFundedOut, 6)}` : ' exactly'))
  console.log(`  transaction to ${tx.to} · ${(tx.data.length - 2) / 2} bytes · deadline ${order.deadline}`)
}
// Before a wallet signs, call validateLive02Trade(pf, account, quote.intent, latestBlock). It requotes and checks the
// account's balance, both allowances and the runtime code (see execute-on-fork.ts).
