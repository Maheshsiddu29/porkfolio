// Runs only under scripts/test-router02-fork.sh: a loopback anvil fork of Sepolia with impersonated accounts.
// Proves the SDK flows against the deployed bytecode: replacement deposit, swap, recycle and withdrawal; legacy
// recycle and in-kind recovery on the same shard; LP maturity measured from fork block timestamps.
import assert from 'node:assert/strict'
import test from 'node:test'
import {
  createPublicClient, createTestClient, createWalletClient, decodeEventLog, encodeFunctionData, http, parseAbi,
  type Address, type Hex, type PublicClient, type TransactionReceipt,
} from 'viem'
import {
  LOT_TENURE, connectRouter02, encodeLive02Approval, encodeLive02Trade, getLive02Commitment, getLive02LpEligibility,
  getLive02Shard, live02Abis as abi, proveLive02Settlement, quoteLive02Trade, releaseContext, simulateClaimApproval,
  simulateShardAction, verifyLive02Trade, type Live02, type Router02, type TradeIntent,
} from '../src/index.ts'

const port = process.env.ROUTER02_FORK_PORT
if (!port) throw Error('Run npm run test:fork to start the isolated Sepolia fork')
const url = `http://127.0.0.1:${port}`
const chain = { id: 11155111, name: 'Sepolia fork', nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
  rpcUrls: { default: { http: [url] } } } as const
const client = createPublicClient({ chain, transport: http(url, { timeout: 120_000 }) }) as unknown as PublicClient
const wallet = createWalletClient({ chain, transport: http(url, { timeout: 120_000 }) })
const testClient = createTestClient({ chain, mode: 'anvil', transport: http(url, { timeout: 120_000 }) })
const trader: Address = '0x3a0428c3eb806dbc2bb1816526c4374055013648'
const lp1: Address = '0xac0a549a286bb3b1037e66a026847c35fc1d6e36'
const erc20 = parseAbi(['function transfer(address,uint256) returns (bool)', 'function approve(address,uint256) returns (bool)'])
let r: Router02

async function send(from: Address, to: Address, data: Hex): Promise<TransactionReceipt> {
  const hash = await wallet.sendTransaction({ account: from, to, data, chain, gas: 3_000_000n })
  const receipt = await client.waitForTransactionReceipt({ hash })
  assert.equal(receipt.status, 'success', `transaction to ${to} reverted`)
  return receipt
}

async function latest() {
  return client.getBlock({ blockTag: 'latest' })
}

async function trade(pf: Live02, selection: Parameters<typeof quoteLive02Trade>[1]) {
  const quote = await quoteLive02Trade(pf, selection, 50n, await latest())
  const tx = encodeLive02Trade(pf.manifest, quote.intent.order)
  const receipt = await send(trader, tx.to, tx.data)
  const verified = await verifyLive02Trade(pf, trader, quote.intent as TradeIntent, receipt)
  assert.ok(verified, 'SDK trade verification failed')
  return { quote, receipt, verified }
}

test('the connector verifies both releases on the fork and defaults new trades to the replacement', async () => {
  await testClient.setBalance({ address: trader, value: 10n ** 19n })
  await testClient.setBalance({ address: lp1, value: 10n ** 19n })
  r = await connectRouter02(client)
  assert.equal(r.default, 'replacement')
  assert.equal(r.replacement.verifiedAt.routerActive, true)
  // Fresh Permit2 allowances for the Universal Router (the public ones expire after an hour).
  const block = await latest()
  for (const token of ['funded', 'counter'] as const) {
    const amount = token === 'funded' ? 3_000_000_000n : 2n * 10n ** 18n
    const ercApproval = encodeLive02Approval(r.replacement.manifest, { kind: 'erc20', token, amount: amount * 10n })
    await send(trader, ercApproval.to, ercApproval.data)
    const permit = encodeLive02Approval(r.replacement.manifest, { kind: 'permit2', token, amount, expiration: block.timestamp + 3_600n })
    await send(trader, permit.to, permit.data)
  }
})

test('replacement Hook A sale funds a commitment through the replacement router and recycling credits original funders', async () => {
  const pf = releaseContext(r)
  const before = await getLive02Shard(pf)
  const sale = await trade(pf, { kind: 'sellA', amount: 2n * 10n ** 17n })
  assert.equal(sale.verified && sale.verified.status, 'open')
  assert.ok(sale.verified && sale.verified.funders && sale.verified.funders.length > 0)
  const legs = sale.receipt.logs.filter(log => log.address.toLowerCase() === r.manifest.replacement.router.address.toLowerCase())
  assert.equal(legs.length, 1, 'exactly one replacement-router Leg')
  assert.ok(!sale.receipt.logs.some(log => log.address.toLowerCase() === r.manifest.legacy.router.address.toLowerCase()))
  const id = sale.verified && sale.verified.id
  const recycle = await trade(pf, { kind: 'recycle', hook: 'A', quoteId: id as bigint })
  assert.equal(recycle.verified && recycle.verified.status, 'recycled')
  assert.ok(recycle.verified && recycle.verified.settled, 'original-funder settlement verified')
  const after = await getLive02Shard(pf)
  assert.ok(after.physical[0] >= before.physical[0], 'pUSD backing did not fall over a round trip')
  assert.equal(after.physical[1], before.physical[1], 'pETH backing returned to its start')
  // The public shard can hold other traders' open commitments at the fork block, so the count is compared with its
  // own starting value, and this quote's own commitment must be settled (state 0).
  assert.equal(after.openCommitments, before.openCommitments, 'the round trip leaves no commitment of its own open')
  assert.equal((await getLive02Commitment(pf, 'A', id as bigint)).state, 0, 'the recycled commitment is settled')
})

test('replacement Hook B exact-output sale and recycle reconcile on the shared shard', async () => {
  const pf = releaseContext(r)
  const sale = await trade(pf, { kind: 'sellB', amount: 500_000_000n })
  const id = sale.verified && sale.verified.id
  const recycle = await trade(pf, { kind: 'recycle', hook: 'B', quoteId: id as bigint })
  assert.equal(recycle.verified && recycle.verified.status, 'recycled')
})

test('legacy hooks still settle their own commitments: recycle and in-kind recovery', async () => {
  const legacy = releaseContext(r, 'legacy')
  const sale = await trade(legacy, { kind: 'sellA', amount: 10n ** 17n })
  const id = sale.verified && sale.verified.id as bigint
  const recycle = await trade(legacy, { kind: 'recycle', hook: 'A', quoteId: id as bigint })
  assert.equal(recycle.verified && recycle.verified.status, 'recycled')
  const open = await trade(legacy, { kind: 'sellA', amount: 10n ** 17n })
  const k = open.verified && open.verified.id as bigint
  const leg = await getLive02Commitment(legacy, 'A', k as bigint)
  await testClient.increaseTime({ seconds: 601 })
  await testClient.mine({ blocks: 1 })
  const shard = legacy.manifest.contracts.shard.address
  const { request } = await simulateShardAction(legacy, shard, trader, 'recover', [leg.hook, k as bigint])
  const receipt = await send(trader, shard, encodeFunctionData({ abi: abi.shard, functionName: 'recover', args: request.args }))
  await testClient.mine({ blocks: 2 })
  assert.equal(await proveLive02Settlement(legacy, 'A', k as bigint, receipt.transactionHash), 'Recovered in kind')
})

test('deposit creates a lot maturing 86,400 s after its block; withdrawal follows the simulated redeem', async () => {
  const pf = releaseContext(r)
  const m = pf.manifest
  const shard = m.contracts.shard.address
  const amount = 1_500_000_000n
  await send(trader, m.tokens.funded.address, encodeFunctionData({ abi: erc20, functionName: 'transfer', args: [lp1, amount] }))
  await send(lp1, m.tokens.funded.address, encodeFunctionData({ abi: erc20, functionName: 'approve', args: [m.contracts.gateway.address, amount] }))
  await send(lp1, m.contracts.gateway.address, encodeFunctionData({ abi: abi.gateway, functionName: 'mintClaims',
    args: [m.tokens.funded.address, amount, lp1] }))
  const approval = await simulateClaimApproval(pf, shard, lp1, 'funded', amount)
  await send(lp1, approval.request.address, encodeFunctionData({ abi: approval.request.abi, functionName: 'approve',
    args: approval.request.args }))
  const deposit = await simulateShardAction(pf, shard, lp1, 'deposit', [amount, 0n])
  const receipt = await send(lp1, shard, encodeFunctionData({ abi: abi.shard, functionName: 'deposit', args: deposit.request.args }))
  const depositBlock = await client.getBlock({ blockNumber: receipt.blockNumber })

  const now = await getLive02LpEligibility(pf, lp1)
  const lot = now.maturity.lots.find(l => l.transactionHash === receipt.transactionHash)
  assert.ok(lot, 'the new deposit appears as a lot')
  assert.equal(lot!.depositedAt, depositBlock.timestamp)
  assert.equal(lot!.maturesAt, depositBlock.timestamp + LOT_TENURE)
  assert.equal(now.maturity.fullyMatureAt, depositBlock.timestamp + LOT_TENURE)
  assert.notEqual(now.withdrawal.status, 'withdrawable', 'a fresh lot holds a floor')

  // Instant partial withdrawal pays exactly the simulated redeem.
  const simulated = await simulateShardAction(pf, shard, lp1, 'redeem', [1_000_000n])
  const paid = await send(lp1, shard, encodeFunctionData({ abi: abi.shard, functionName: 'redeem', args: [1_000_000n] }))
  const exited = paid.logs.map(log => { try { return decodeEventLog({ ...log, abi: abi.shard }) } catch { return null } })
    .find(e => e?.eventName === 'Exited')
  assert.ok(exited)
  assert.deepEqual([exited!.args.p0, exited!.args.p1], [...simulated.result])

  // After the last lot matures (fork block time), the floor is gone and the remaining unlocked balance is withdrawable.
  await testClient.increaseTime({ seconds: Number(LOT_TENURE) + 1 })
  await testClient.mine({ blocks: 1 })
  const later = await getLive02LpEligibility(pf, lp1)
  assert.equal(later.maturity.unexpiredLots, 0)
  assert.equal(later.position.lotFloor, 0n)
  // `redeem` is limited only by the unexpired-lot floor (RuleXLedger._limit/_headroom); committed pUSD is not part of
  // the unlocked balance and raises headroom. With every lot mature the whole unlocked balance is withdrawable whether
  // or not the LP also funds open commitments; those are reported as a reason, not as a shortfall.
  assert.equal(later.withdrawal.status, 'withdrawable')
  assert.equal(later.withdrawal.reasons.includes('open-commitments'), later.position.exposedFunded > 0n)
  const full = await simulateShardAction(pf, shard, lp1, 'redeem', [1_000_000n])
  const final = await send(lp1, shard, encodeFunctionData({ abi: abi.shard, functionName: 'redeem', args: [1_000_000n] }))
  const exitedFull = final.logs.map(log => { try { return decodeEventLog({ ...log, abi: abi.shard }) } catch { return null } })
    .find(e => e?.eventName === 'Exited')
  assert.deepEqual([exitedFull!.args.p0, exitedFull!.args.p1], [...full.result])
  const reserve = await getLive02Shard(pf)
  assert.ok(reserve.physical.every((amount, i) => amount >= reserve.backing[i] + reserve.owed[i]), 'claims cover backing')
})
