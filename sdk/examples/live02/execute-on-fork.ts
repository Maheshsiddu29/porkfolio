// Approves, preflights, sends and verifies a Hook A sale and its recycle on a LOCAL anvil fork of Sepolia.
// It refuses any RPC that is not a loopback anvil node, so it cannot send a public transaction.
// Run: anvil --fork-url <Sepolia RPC> --port 8545, then RPC_URL=http://127.0.0.1:8545 node --experimental-strip-types \
//      examples/live02/execute-on-fork.ts
import { createPublicClient, createTestClient, createWalletClient, formatUnits, getAddress, http, parseUnits,
  type Address, type Hex } from 'viem'
import { sepolia } from 'viem/chains'
import {
  connectRouter02, encodeLive02Approval, encodeLive02Trade, live02MaximumPayment, quoteLive02Trade, releaseContext,
  validateLive02Trade, verifyLive02Trade, type Live02, type TradeSelection,
} from '@porkfolio/sdk'

const url = process.env.RPC_URL ?? 'http://127.0.0.1:8545'
if (!/^http:\/\/(127\.0\.0\.1|localhost):\d+\/?$/.test(url)) throw Error('Run this example only against a local anvil fork')
const transport = http(url, { timeout: 120_000 })
const client = createPublicClient({ chain: sepolia, transport })
const wallet = createWalletClient({ chain: sepolia, transport })
const anvil = createTestClient({ chain: sepolia, mode: 'anvil', transport })
await client.request({ method: 'anvil_nodeInfo' } as never) // throws unless the node is anvil

// A public Sepolia account that holds pETH and pUSD. anvil signs for it; in an app, the user's wallet signs.
const trader = getAddress(process.env.TRADER ?? '0x3a0428c3eb806dbc2bb1816526c4374055013648')
await anvil.impersonateAccount({ address: trader })
await anvil.setBalance({ address: trader, value: parseUnits('1', 18) })

const pf: Live02 = releaseContext(await connectRouter02(client))

async function send(tx: { to: Address; data: Hex }) {
  const hash = await wallet.sendTransaction({ account: trader, to: tx.to, data: tx.data, chain: sepolia })
  const receipt = await client.waitForTransactionReceipt({ hash })
  if (receipt.status !== 'success') throw Error(`Transaction ${hash} reverted`)
  return receipt
}

async function trade(selection: TradeSelection) {
  const quote = await quoteLive02Trade(pf, selection, 50n)
  const { order } = quote.intent
  const token = order.kind === 'recycle' ? 'funded' : 'counter' // the asset the trader pays
  const max = live02MaximumPayment(order)
  // 1. Exact approvals: token to Permit2, then Permit2 to the UniversalRouter until after the deadline.
  await send(encodeLive02Approval(pf.manifest, { kind: 'erc20', token, amount: max }))
  await send(encodeLive02Approval(pf.manifest, { kind: 'permit2', token, amount: max, expiration: order.deadline + 60n }))
  // 2. Preflight: requote at the latest block and check bounds, balance, allowances and runtime code.
  await validateLive02Trade(pf, trader, quote.intent, await client.getBlock())
  // 3. Send exactly the reviewed calldata, then reconcile the receipt against chain state.
  const receipt = await send(encodeLive02Trade(pf.manifest, order))
  const verified = await verifyLive02Trade(pf, trader, quote.intent, receipt)
  if (!verified) throw Error('Receipt did not reconcile with the quoted trade')
  return verified
}

const sale = await trade({ kind: 'sellA', amount: parseUnits('0.2', 18) })
console.log(`Hook A sale: commitment #${sale.id} ${sale.status}, funded by ${sale.funders?.length} LPs`)

const recycle = await trade({ kind: 'recycle', hook: 'A', quoteId: sale.id })
console.log(`Recycle of #${sale.id}: ${recycle.status}`)
for (const lp of recycle.settled ?? []) {
  console.log(`  ${lp.lp} funded ${formatUnits(lp.funded, 6)} pUSD, credited ${formatUnits(lp.received, 6)} pUSD`)
}
