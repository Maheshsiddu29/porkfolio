import assert from 'node:assert/strict'
import test from 'node:test'
import { encodeAbiParameters, encodeEventTopics, keccak256, toFunctionSelector, toHex, type Abi, type AbiEvent,
  type Address, type Hex } from 'viem'
import { live02Abis as abi } from '../src/generated/live02.ts'
import {
  decodeLive02Logs, live02Activity, live02HookTotals, live02Labels, live02PortfolioLogs, live02ReserveSeries, live02SalesSeries,
} from '../src/live02-history.ts'
import type { BlockHeader, IndexedLog, TxInfo } from '../src/live02-index.ts'
import { releaseManifest } from '../src/router02.ts'

const replacement = releaseManifest('replacement')
const legacy = releaseManifest('legacy')
const labels = live02Labels(replacement, legacy)
const alice = '0x00000000000000000000000000000000000a11ce' as Address
const bob = '0x0000000000000000000000000000000000000b0b' as Address
const ids = labels.claimIds

/** Encodes one event exactly as a node would return it (indexed args in topics, the rest ABI-encoded in data). */
function log(address: Address, source: Abi, eventName: string, args: Record<string, unknown>, blockNumber: number, tx: string,
  logIndex = 0): IndexedLog {
  const item = source.find(e => e.type === 'event' && e.name === eventName) as AbiEvent
  const topics = encodeEventTopics({ abi: [item], eventName, args } as never) as Hex[]
  const data = encodeAbiParameters(item.inputs.filter(i => !i.indexed), item.inputs.filter(i => !i.indexed).map(i => args[i.name!]))
  const transactionHash = keccak256(toHex(tx))
  return { id: `${transactionHash}:${logIndex}`, stream: 's', blockNumber, blockHash: keccak256(toHex(`b${blockNumber}`)),
    transactionHash, logIndex, address, topics, data }
}
const headersFor = (logs: IndexedLog[], start = 1_800_000_000) =>
  new Map<number, BlockHeader>(logs.map(l => [l.blockNumber, { number: l.blockNumber, hash: l.blockHash, timestamp: start + l.blockNumber * 12 }]))
const txFrom = (logs: IndexedLog[], from: Record<string, Address>, to: Address | null = null, selector: Hex | null = null) =>
  new Map<Hex, TxInfo>(logs.map(l => [l.transactionHash, { hash: l.transactionHash, from: from[l.transactionHash] ?? bob, to, selector,
    blockNumber: l.blockNumber, blockHash: l.blockHash }]))
const hookA = replacement.contracts.hookA.address
const hookB = replacement.contracts.hookB.address
const shard = labels.shard

test('identical quote IDs on different hooks stay separate, and per-hook volume adds only that hook\'s sales', () => {
  const logs = [
    log(hookA, abi.hookA as Abi, 'Routed', { k: 2n, q: 100_000_000n, a: 33n * 10n ** 15n, legs: 1n, visits: 1n }, 10, 'sA2'),
    log(hookB, abi.hookB as Abi, 'Sold', { k: 2n, q: 50_000_000n, aIn: 17n * 10n ** 15n, legs: 1n, visits: 2n, edgePips: 40n }, 11, 'sB2'),
    log(hookA, abi.hookA as Abi, 'Routed', { k: 3n, q: 25_000_000n, a: 8n * 10n ** 15n, legs: 2n, visits: 3n }, 12, 'sA3'),
    log(shard, abi.shard as Abi, 'Reserved', { hook: hookA, k: 2n, q: 100_000_000n }, 10, 'sA2', 1),
    log(shard, abi.shard as Abi, 'Funded', { hook: hookA, k: 2n, q: 100_000_000n, a: 33n * 10n ** 15n }, 10, 'sA2', 2),
    log(shard, abi.shard as Abi, 'Reserved', { hook: hookB, k: 2n, q: 50_000_000n }, 11, 'sB2', 1),
    log(hookB, abi.hookB as Abi, 'Recycled', { k: 2n, aOut: 17n * 10n ** 15n, bIn: 51_000_000n, edgePips: 40n }, 13, 'rB2'),
  ]
  const events = decodeLive02Logs(labels, logs)
  assert.ok(events.every(e => e.kind !== 'unknown'))
  const { hooks } = live02HookTotals(labels, events, headersFor(logs))
  const a = hooks.find(h => h.hook.address === hookA)!
  const b = hooks.find(h => h.hook.address === hookB)!
  assert.deepEqual([a.sales.count, a.sales.fundedOut, a.sales.counterIn], [2, 125_000_000n, 41n * 10n ** 15n])
  assert.deepEqual([b.sales.count, b.sales.fundedOut, b.sales.counterIn], [1, 50_000_000n, 17n * 10n ** 15n])
  assert.deepEqual([a.recycles.count, b.recycles.count, b.recycles.fundedIn], [0, 1, 51_000_000n], 'Hook B #2 recycle is not Hook A #2')
  assert.deepEqual([a.reserved.funded, a.filled.funded, b.reserved.funded, b.filled.count], [100_000_000n, 100_000_000n, 50_000_000n, 0])
  assert.ok(a.quoteIds.has('2') && b.quoteIds.has('2'))
  // A period filter counts only sales at or after its start time.
  const since = live02HookTotals(labels, events, headersFor(logs), 1_800_000_000 + 12 * 12)
  assert.equal(since.hooks.find(h => h.hook.address === hookA)!.sales.count, 1)
  const series = live02SalesSeries(events, headersFor(logs), { from: 1_800_000_000, to: 1_800_000_000 + 24 * 12, bucket: 60 })
  assert.equal(series.reduce((s, x) => s + x.A.count, 0), 2)
  assert.equal(series.reduce((s, x) => s + x.B.fundedOut, 0n), 50_000_000n)
})

test('activity contains sales and recycles this wallet sent, its LP events, payouts and approvals; not other traders\' sales', () => {
  const logs = [
    log(hookA, abi.hookA as Abi, 'Routed', { k: 5n, q: 10_000_000n, a: 3n * 10n ** 15n, legs: 1n, visits: 1n }, 20, 'mine'),
    log(hookB, abi.hookB as Abi, 'Sold', { k: 6n, q: 9_000_000n, aIn: 3n * 10n ** 15n, legs: 1n, visits: 1n, edgePips: 10n }, 21, 'theirs'),
    log(shard, abi.shard as Abi, 'Deposited', { lp: alice, a0: 2_000_000_000n, a1: 0n }, 22, 'dep'),
    log(replacement.poolManager.address, abi.claims as Abi, 'Transfer', { caller: bob, from: shard, to: alice, id: ids.funded, amount: 7_000_000n }, 23, 'complete'),
    log(replacement.tokens.funded.address, abi.token as Abi, 'Approval', { owner: alice, spender: labels.permit2, amount: 5_000_000n }, 24, 'appr'),
    log(labels.gateway, abi.gateway as Abi, 'ClaimsRedeemed', { owner: alice, to: alice, id: ids.funded, amount: 7_000_000n }, 25, 'conv'),
    log(shard, abi.shard as Abi, 'Exited', { lp: alice, p0: 1_000n, p1: 0n }, 26, 'exit'),
    log(replacement.poolManager.address, abi.claims as Abi, 'Transfer', { caller: alice, from: shard, to: alice, id: ids.funded, amount: 1_000n }, 26, 'exit', 1),
  ]
  const senders = { [keccak256(toHex('mine'))]: alice, [keccak256(toHex('dep'))]: alice, [keccak256(toHex('appr'))]: alice,
    [keccak256(toHex('conv'))]: alice, [keccak256(toHex('exit'))]: alice }
  const txs = txFrom(logs, senders, shard, toFunctionSelector('complete(uint256)'))
  const { rows, unreadSenders } = live02Activity(labels, decodeLive02Logs(labels, logs), alice, { txs, headers: headersFor(logs), finalized: 24 })
  assert.equal(unreadSenders, 0)
  assert.deepEqual(rows.map(r => [r.type, r.title]), [
    ['withdrawal', 'Withdrew from the shared reserve'],
    ['conversion', 'Converted claims to pUSD'],
    ['approval', 'Approve pUSD for Permit2'],
    ['payout', 'Queued exit paid'],
    ['deposit', 'Deposited to the shared reserve'],
    ['swap', 'Sold pETH for pUSD'],
  ])
  assert.equal(rows.find(r => r.type === 'withdrawal')!.amounts.length, 1, 'one row per transaction: the claim transfer is part of the exit')
  assert.equal(rows.find(r => r.type === 'payout')!.role, 'subject', 'someone else completed the queued exit')
  assert.deepEqual(rows.map(r => r.final), [false, false, true, true, true, true])
  assert.equal(rows.find(r => r.type === 'swap')!.hook!.strategy, 'A')
})

test('a sale whose sender could not be read is counted, not attributed', () => {
  const logs = [log(hookA, abi.hookA as Abi, 'Routed', { k: 1n, q: 1n, a: 1n, legs: 1n, visits: 1n }, 5, 'x')]
  const { rows, unreadSenders } = live02Activity(labels, decodeLive02Logs(labels, logs), alice,
    { txs: new Map(), headers: headersFor(logs), finalized: 5 })
  assert.equal(rows.length, 0)
  assert.equal(unreadSenders, 1)
})

test('reserve balances are reconstructed from claim transfers and accepted only when they match the chain', () => {
  const pm = replacement.poolManager.address
  const zero = '0x0000000000000000000000000000000000000000' as Address
  const logs = [
    log(pm, abi.claims as Abi, 'Transfer', { caller: alice, from: alice, to: shard, id: ids.funded, amount: 1_000n }, 10, 'd1'),
    log(pm, abi.claims as Abi, 'Transfer', { caller: hookA, from: zero, to: shard, id: ids.counter, amount: 5n }, 12, 'f1'),
    log(pm, abi.claims as Abi, 'Transfer', { caller: hookA, from: shard, to: hookA, id: ids.funded, amount: 400n }, 12, 'f1', 1),
    log(pm, abi.claims as Abi, 'Transfer', { caller: alice, from: shard, to: alice, id: ids.funded, amount: 100n }, 15, 'w1'),
  ]
  const events = decodeLive02Logs(labels, logs)
  const complete = [{ name: 'claims-in', missing: [], startBlock: 1 }, { name: 'claims-out', missing: [], startBlock: 1 }]
  const ok = live02ReserveSeries(labels, events, headersFor(logs), { atBlock: 20, onchain: { funded: 500n, counter: 5n }, coverage: complete })
  assert.equal(ok.verified, true)
  assert.deepEqual(ok.points.map(p => [p.blockNumber, p.funded, p.counter]), [[10, 1_000n, 0n], [12, 600n, 5n], [15, 500n, 5n]],
    'one point per block, after all of that block\'s transfers')
  const mismatch = live02ReserveSeries(labels, events, headersFor(logs), { atBlock: 20, onchain: { funded: 501n, counter: 5n }, coverage: complete })
  assert.equal(mismatch.verified, false)
  const gap = live02ReserveSeries(labels, events, headersFor(logs), { atBlock: 20, onchain: { funded: 500n, counter: 5n },
    coverage: [complete[0], { ...complete[1], missing: [[11, 13]] }] })
  assert.equal(gap.verified, false, 'an uncovered range is never filled in, even if the endpoint happens to match')
})

test('portfolio logs keep shard events and shard-to-anyone claim transfers in the shape the LP portfolio reads', () => {
  const pm = replacement.poolManager.address
  const logs = [
    log(shard, abi.shard as Abi, 'Deposited', { lp: alice, a0: 10n, a1: 0n }, 3, 'd'),
    log(pm, abi.claims as Abi, 'Transfer', { caller: alice, from: shard, to: alice, id: ids.funded, amount: 4n }, 4, 'p'),
    log(pm, abi.claims as Abi, 'Transfer', { caller: alice, from: alice, to: shard, id: ids.funded, amount: 10n }, 3, 'd', 1),
  ]
  const { shardLogs, payoutLogs } = live02PortfolioLogs(labels, logs)
  assert.equal(shardLogs.length, 1)
  assert.equal(payoutLogs.length, 1)
  assert.deepEqual((shardLogs[0] as { eventName: string; blockNumber: bigint }).eventName, 'Deposited')
  assert.equal((payoutLogs[0] as { blockNumber: bigint }).blockNumber, 4n)
})

