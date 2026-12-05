import assert from 'node:assert/strict'
import test from 'node:test'
import { encodeAbiParameters, encodeEventTopics, type Abi, type AbiEvent, type Address, type Hex } from 'viem'
import {
  GUIDED_PERMIT2_WINDOW, classifyLive02Commitment, commitmentKey, dedupeLive02Logs, discoverLive02Commitments,
  live02Abis, parseRouter02Manifest, planLive02Approvals, releaseManifest, type Router02,
} from '../src/index.ts'

// ------------------------------------------------------------------ guided approvals
const need = 1_000n
const at = 1_000_000n
const deadline = at + 120n
const allowance = (balance: bigint, erc20: bigint, amount: bigint, expiration: bigint) =>
  ({ balance, erc20ToPermit2: erc20, permit2ToRouter: { amount, expiration } })

test('a fresh wallet needs both approvals, in Permit2 order, for exactly the maximum payment', () => {
  const plan = planLive02Approvals('counter', allowance(5_000n, 0n, 0n, 0n), need, at, deadline)
  assert.equal(plan.status, 'approvals-needed')
  assert.deepEqual(plan.reasons, ['token-allowance-low', 'router-allowance-unset'])
  assert.deepEqual(plan.steps, [
    { kind: 'erc20', token: 'counter', amount: need },
    { kind: 'permit2', token: 'counter', amount: need, expiration: at + GUIDED_PERMIT2_WINDOW },
  ])
})

test('partial allowances ask only for what is missing', () => {
  const tokenOnly = planLive02Approvals('funded', allowance(5_000n, 999n, 10_000n, deadline + 60n), need, at, deadline)
  assert.deepEqual(tokenOnly.steps.map(s => s.kind), ['erc20'])
  const routerLow = planLive02Approvals('funded', allowance(5_000n, 10_000n, 999n, deadline + 60n), need, at, deadline)
  assert.deepEqual(routerLow.reasons, ['router-allowance-low'])
  assert.deepEqual(routerLow.steps.map(s => s.kind), ['permit2'])
})

// Permit2 allowances expire. One that ends before the order deadline cannot pay, however large it is.
test('an expired router authorization is renewed even when its amount is large', () => {
  const plan = planLive02Approvals('counter', allowance(5_000n, 10_000n, 10n ** 30n, deadline - 1n), need, at, deadline)
  assert.deepEqual(plan.reasons, ['router-allowance-expired'])
  assert.equal(plan.steps.length, 1)
  assert.equal(plan.steps[0].amount, need, 'renewal is bounded to the trade, not to the old amount')
})

test('sufficient allowances need no wallet confirmation; an insufficient balance offers no approvals', () => {
  assert.deepEqual(planLive02Approvals('counter', allowance(5_000n, need, need, deadline), need, at, deadline),
    { status: 'ready', need, reasons: [], steps: [] })
  const poor = planLive02Approvals('counter', allowance(need - 1n, 0n, 0n, 0n), need, at, deadline)
  assert.equal(poor.status, 'insufficient-balance')
  assert.deepEqual(poor.steps, [])
})

test('the planner rejects empty payments and windows that end before the deadline', () => {
  assert.throws(() => planLive02Approvals('counter', allowance(1n, 0n, 0n, 0n), 0n, at, deadline), /Nothing to approve/)
  assert.throws(() => planLive02Approvals('counter', allowance(1n, 0n, 0n, 0n), 1n, at, deadline, 60n), /outlast/)
  assert.throws(() => planLive02Approvals('weth' as 'counter', allowance(1n, 0n, 0n, 0n), 1n, at, deadline), /token/)
})

// ------------------------------------------------------------------ commitment discovery
const r02 = parseRouter02Manifest()
const replacement = releaseManifest('replacement')
const legacy = releaseManifest('legacy')
const trader = '0x00000000000000000000000000000000000000aa' as Address
const other = '0x00000000000000000000000000000000000000bb' as Address
const START = BigInt(replacement.eventStartBlock)
const hex = (n: bigint | number, salt = 'b') => `0x${salt.repeat(2)}${BigInt(n).toString(16).padStart(62, '0')}` as Hex

type FakeLog = { address: Address; blockNumber: bigint; blockHash: Hex; transactionHash: Hex; logIndex: number;
  eventName: string; args: Record<string, bigint> }
type Commit = [number, bigint, bigint, bigint, bigint, bigint]

function fakeChain({ tip, logs, senders, commitments, getLogs, headerHash, failTx = new Set<Hex>(), failRead = new Set<string>() }: {
  tip: bigint; logs: FakeLog[]; senders: Record<Hex, Address>; commitments: Record<string, Commit>
  getLogs?: (from: bigint, to: bigint) => FakeLog[]; headerHash?: (n: bigint) => Hex; failTx?: Set<Hex>; failRead?: Set<string>
}) {
  const calls: [bigint, bigint][] = []
  const client = {
    getBlockNumber: async () => tip,
    getBlock: async ({ blockNumber }: { blockNumber: bigint }) => ({ hash: headerHash?.(blockNumber) ?? hex(blockNumber),
      timestamp: 1_800_000_000n + blockNumber, number: blockNumber }),
    getLogs: async ({ fromBlock, toBlock }: { fromBlock: bigint; toBlock: bigint }) => {
      calls.push([fromBlock, toBlock])
      return getLogs ? getLogs(fromBlock, toBlock) : logs.filter(l => l.blockNumber >= fromBlock && l.blockNumber <= toBlock)
    },
    getTransaction: async ({ hash }: { hash: Hex }) => {
      if (failTx.has(hash)) throw Error('transaction unavailable')
      return { hash, from: senders[hash] }
    },
    readContract: async ({ args }: { args: [Address, bigint] }) => {
      const key = `${args[0].toLowerCase()}:${args[1]}`
      if (failRead.has(key)) throw Error('execution reverted')
      return commitments[key] ?? [0, 0n, 0n, 0n, 0n, 0n]
    },
  }
  const r = { manifest: r02, default: 'replacement', replacement: { client, manifest: replacement },
    legacy: { client, manifest: legacy } } as unknown as Router02
  return { r, calls }
}

let logIndex = 0
function open(address: Address, k: bigint, block: bigint, tx: Hex, q = 1_000_000n, a = 10n ** 15n): FakeLog {
  const sold = [replacement.contracts.hookB.address, legacy.contracts.hookB.address].some(h => h.toLowerCase() === address.toLowerCase())
  return { address, blockNumber: block, blockHash: hex(block), transactionHash: tx, logIndex: logIndex++,
    eventName: sold ? 'Sold' : 'Routed', args: sold ? { k, q, aIn: a } : { k, q, a } }
}
const recycled = (address: Address, k: bigint, block: bigint, tx: Hex): FakeLog =>
  ({ address, blockNumber: block, blockHash: hex(block), transactionHash: tx, logIndex: logIndex++, eventName: 'Recycled', args: { k, aOut: 1n, bIn: 1n } })
const at2 = (address: Address, k: bigint) => `${address.toLowerCase()}:${k}`

// Quote IDs are per hook: quote 1 exists on every hook. Each must stay a separate commitment with its own release.
test('identical quote IDs on different hooks and releases are separate commitments', async () => {
  const hooks = [replacement.contracts.hookA.address, replacement.contracts.hookB.address, legacy.contracts.hookA.address]
  const logs = hooks.map((h, i) => open(h, 1n, START + 10n + BigInt(i), hex(i, 'c')))
  const tip = START + 100n
  const deadline = 1_800_000_000n + tip + 500n
  const commitments = Object.fromEntries(hooks.map(h => [at2(h, 1n), [2, 5n, 0n, 7n, 3n, deadline] as Commit]))
  const { r } = fakeChain({ tip, logs, senders: Object.fromEntries(logs.map(l => [l.transactionHash, trader])), commitments })
  const found = await discoverLive02Commitments(r, trader)
  assert.equal(found.complete, true)
  assert.equal(new Set(found.items.map(i => i.key)).size, 3)
  assert.deepEqual(found.items.map(i => [i.release, i.hook, i.quoteId]).sort(),
    [['legacy', 'A', 1n], ['replacement', 'A', 1n], ['replacement', 'B', 1n]].sort())
  assert.ok(found.items.every(i => i.status === 'open'))
  assert.equal(found.items.find(i => i.hook === 'B')!.opened.counterIn, 10n ** 15n, 'Hook B Sold carries aIn')
  assert.equal(commitmentKey(11155111, replacement.contracts.hookA.address, 1n),
    `11155111:${replacement.contracts.hookA.address.toLowerCase()}:1`)
})

test('open, expired, recycled, cleared and unreadable commitments are classified from the snapshot state', async () => {
  const A = replacement.contracts.hookA.address
  const tip = START + 50n
  const now = 1_800_000_000n + tip
  const logs = [1n, 2n, 3n, 4n, 5n].map(k => open(A, k, START + k, hex(k, 'd')))
  logs.push(recycled(A, 3n, START + 20n, hex(99, 'e')))
  const commitments: Record<string, Commit> = {
    [at2(A, 1n)]: [2, 5n, 0n, 7n, 3n, now + 10n],
    [at2(A, 2n)]: [2, 5n, 0n, 7n, 3n, now - 1n],
  }
  const { r } = fakeChain({ tip, logs, senders: Object.fromEntries(logs.map(l => [l.transactionHash, trader])), commitments,
    failRead: new Set([at2(A, 5n)]) })
  const found = await discoverLive02Commitments(r, trader)
  const by = Object.fromEntries(found.items.map(i => [String(i.quoteId), i]))
  assert.equal(by['1'].status, 'open')
  assert.equal(by['2'].status, 'expired')
  assert.deepEqual(by['3'].settlement, { kind: 'recycled', transactionHash: hex(99, 'e'), blockNumber: START + 20n })
  assert.deepEqual(by['4'].settlement, { kind: 'cleared' }, 'recovery and lapse emit no event')
  assert.equal(by['5'].status, 'unverified')
  assert.match(by['5'].error!, /reverted/)
  assert.equal(classifyLive02Commitment(1, 10n, 11n), 'reservation-expired')
  assert.equal(classifyLive02Commitment(1, 10n, 10n), 'reserved')
})

test('only transactions sent by the account count; an unreadable sender makes the result incomplete', async () => {
  const A = replacement.contracts.hookA.address
  const logs = [open(A, 1n, START + 1n, hex(1, 'f')), open(A, 2n, START + 2n, hex(2, 'f')), open(A, 3n, START + 3n, hex(3, 'f'))]
  const { r } = fakeChain({ tip: START + 10n, logs, commitments: {},
    senders: { [hex(1, 'f')]: trader, [hex(2, 'f')]: other, [hex(3, 'f')]: trader }, failTx: new Set([hex(3, 'f')]) })
  const found = await discoverLive02Commitments(r, trader)
  assert.deepEqual(found.items.map(i => i.quoteId), [1n])
  assert.equal(found.unreadSenders, 1)
  assert.equal(found.complete, false)
})

// Public RPCs cap the block range of eth_getLogs. The scan must split failing ranges and say so when it cannot read one.
test('pagination splits rejected ranges, deduplicates overlapping logs and reports unreadable ranges as gaps', async () => {
  const A = replacement.contracts.hookA.address
  const tip = START + 4_999n
  const logs = [open(A, 1n, START + 1_999n, hex(1, 'a')), open(A, 2n, START + 2_000n, hex(2, 'a'))]
  const senders = Object.fromEntries(logs.map(l => [l.transactionHash, trader]))
  const bad = START + 3_100n
  const { r, calls } = fakeChain({ tip, logs, senders, commitments: {}, getLogs: (from, to) => {
    if (to - from + 1n > 500n) throw Error('query exceeds max block range 500')
    if (from <= bad && bad <= to) throw Error('upstream timeout')
    const hit = logs.filter(l => l.blockNumber >= from && l.blockNumber <= to)
    return [...hit, ...hit] // the provider returns every log twice
  } })
  const found = await discoverLive02Commitments(r, trader, { chunk: 2_000n, minChunk: 250n })
  assert.deepEqual(found.items.map(i => i.quoteId).sort(), [1n, 2n])
  assert.equal(found.complete, false)
  assert.equal(found.gaps.length, 1)
  assert.ok(found.gaps[0].fromBlock <= bad && bad <= found.gaps[0].toBlock)
  assert.ok(found.gaps[0].toBlock - found.gaps[0].fromBlock < 250n)
  const covered = calls.filter(([f, t]) => t - f + 1n <= 500n)
  assert.equal(covered[0][0], START)
  assert.equal(dedupeLive02Logs([...logs, ...logs]).length, 2)
})

test('logs from a replaced block are dropped and the scan is marked incomplete', async () => {
  const A = replacement.contracts.hookA.address
  const logs = [open(A, 1n, START + 5n, hex(1, '1')), open(A, 2n, START + 6n, hex(2, '1'))]
  const { r } = fakeChain({ tip: START + 9n, logs, commitments: {}, senders: Object.fromEntries(logs.map(l => [l.transactionHash, trader])),
    headerHash: n => n === START + 6n ? hex(n, 'f') : hex(n) })
  const found = await discoverLive02Commitments(r, trader)
  assert.deepEqual(found.items.map(i => i.quoteId), [1n])
  assert.equal(found.reorged, 1)
  assert.equal(found.complete, false)
})

test('recent commitments report their confirmation depth', async () => {
  const B = legacy.contracts.hookB.address
  const tip = START + 40n
  const logs = [open(B, 7n, tip, hex(7, '2')), open(B, 8n, tip - 5n, hex(8, '2'))]
  const { r } = fakeChain({ tip, logs, commitments: {}, senders: Object.fromEntries(logs.map(l => [l.transactionHash, trader])) })
  const found = await discoverLive02Commitments(r, trader, { confirmations: 2n })
  assert.equal(found.unconfirmed, 1)
  assert.equal(found.items[0].opened.confirmations, 1n)
  assert.equal(found.items[0].release, 'legacy')
  assert.equal(found.items[0].hook, 'B')
})

// ------------------------------------------------------------------ optional bounded spending cap
test('a custom spending cap is explicit, bounded by the balance, and expires only the Permit2 authorization', () => {
  const state = allowance(5_000n, 0n, 0n, 0n)
  const capped = planLive02Approvals('counter', state, need, at, deadline, GUIDED_PERMIT2_WINDOW, 3_000n)
  assert.deepEqual(capped.steps, [
    { kind: 'erc20', token: 'counter', amount: 3_000n },
    { kind: 'permit2', token: 'counter', amount: 3_000n, expiration: at + GUIDED_PERMIT2_WINDOW },
  ])
  // Within the window, a later trade under the remaining cap needs no confirmation at all.
  const later = planLive02Approvals('counter', allowance(5_000n, 2_000n, 2_000n, at + GUIDED_PERMIT2_WINDOW), need, at + 60n,
    deadline + 60n, GUIDED_PERMIT2_WINDOW, 3_000n)
  assert.equal(later.status, 'ready')
  // After the authorization expires, only the Permit2 step returns; the ERC-20 allowance did not expire.
  const expired = planLive02Approvals('counter', allowance(5_000n, 2_000n, 2_000n, at + GUIDED_PERMIT2_WINDOW),
    need, at + 3_600n, at + 3_720n, GUIDED_PERMIT2_WINDOW, 3_000n)
  assert.deepEqual(expired.steps.map(s => s.kind), ['permit2'])
  assert.deepEqual(expired.reasons, ['router-allowance-expired'])
  assert.throws(() => planLive02Approvals('counter', state, need, at, deadline, GUIDED_PERMIT2_WINDOW, need - 1n), /cover/)
  assert.throws(() => planLive02Approvals('counter', state, need, at, deadline, GUIDED_PERMIT2_WINDOW, 5_001n), /balance/)
  assert.equal(planLive02Approvals('counter', allowance(need - 1n, 0n, 0n, 0n), need, at, deadline, GUIDED_PERMIT2_WINDOW, 10n ** 30n).status,
    'insufficient-balance', 'a balance shortfall is reported before the cap is judged')
  // The default stays exact.
  assert.deepEqual(planLive02Approvals('counter', state, need, at, deadline).steps.map(s => s.amount), [need, need])
})

// ------------------------------------------------------------------ discovery from the log index

/** The FakeLog encoded the way the log index stores it: raw topics and ABI data. */
function indexed(l: FakeLog) {
  const isB = [replacement.contracts.hookB.address, legacy.contracts.hookB.address].some(h => h.toLowerCase() === l.address.toLowerCase())
  const source = (isB ? live02Abis.hookB : live02Abis.hookA) as Abi
  const item = source.find(e => e.type === 'event' && e.name === l.eventName) as AbiEvent
  const args: Record<string, bigint> = { legs: 1n, visits: 1n, edgePips: 0n, ...l.args }
  const plain = item.inputs.filter(i => !i.indexed)
  return { address: l.address, blockNumber: Number(l.blockNumber), blockHash: l.blockHash, transactionHash: l.transactionHash,
    logIndex: l.logIndex, topics: encodeEventTopics({ abi: [item], eventName: l.eventName, args } as never) as Hex[],
    data: encodeAbiParameters(plain, plain.map(i => args[i.name!])) }
}

test('discovery from indexed logs equals the scanned result without a log scan, and reuses known senders', async () => {
  const A = replacement.contracts.hookA.address
  const B = legacy.contracts.hookB.address
  const tip = START + 60n
  const now = 1_800_000_000n + tip
  const logs = [open(A, 2n, START + 3n, hex(1, 'a')), open(B, 2n, START + 4n, hex(2, 'a')), open(A, 3n, START + 5n, hex(3, 'a')),
    recycled(A, 3n, START + 9n, hex(4, 'a')), open(A, 4n, START + 6n, hex(5, 'a'))]
  const senders: Record<Hex, Address> = { [hex(1, 'a')]: trader, [hex(2, 'a')]: trader, [hex(3, 'a')]: trader, [hex(5, 'a')]: other }
  const commitments: Record<string, Commit> = { [at2(A, 2n)]: [2, 5n, 0n, 7n, 3n, now + 10n], [at2(B, 2n)]: [2, 6n, 0n, 8n, 1n, now - 5n] }
  const scanned = await discoverLive02Commitments(fakeChain({ tip, logs, senders, commitments }).r, trader)
  const { r } = fakeChain({ tip, logs, senders, commitments, getLogs: () => assert.fail('no log scan when history is supplied'),
    failTx: new Set([hex(1, 'a')]) })
  const history = { toBlock: tip, gaps: [], logs: logs.map(indexed), senders: new Map<Hex, Address>([[hex(1, 'a'), trader]]) }
  const fromIndex = await discoverLive02Commitments(r, trader, { history })
  assert.deepEqual(fromIndex.items, scanned.items)
  assert.equal(fromIndex.complete, true, 'the sender of tx 1 came from the index; its unreadable RPC copy was never needed')
  assert.deepEqual(fromIndex.items.map(i => [i.hook, i.quoteId, i.status]),
    [['A', 3n, 'settled'], ['B', 2n, 'expired'], ['A', 2n, 'open']])
  const gappy = await discoverLive02Commitments(r, trader, { history: { ...history, gaps: [{ fromBlock: START, toBlock: START + 1n, reason: 'not indexed' }] } })
  assert.equal(gappy.complete, false)
})

// The log index keeps canonical headers of finalized blocks. Discovery takes them instead of reading those blocks again,
// and still reads every block it was not given. A supplied header is authoritative: a log whose hash differs is dropped.
test('discovery reuses supplied finalized headers and reads only the other blocks', async () => {
  const A = replacement.contracts.hookA.address
  const tip = START + 60n
  const now = 1_800_000_000n + tip
  const logs = [open(A, 2n, START + 3n, hex(1, 'd')), open(A, 3n, START + 5n, hex(2, 'd')), open(A, 4n, START + 50n, hex(3, 'd'))]
  const senders: Record<Hex, Address> = { [hex(1, 'd')]: trader, [hex(2, 'd')]: trader, [hex(3, 'd')]: trader }
  const commitments: Record<string, Commit> = { [at2(A, 2n)]: [2, 5n, 0n, 7n, 3n, now + 10n], [at2(A, 4n)]: [2, 5n, 0n, 7n, 3n, now + 10n] }
  const read: bigint[] = []
  const { r } = fakeChain({ tip, logs, senders, commitments, getLogs: () => assert.fail('no log scan when history is supplied'),
    headerHash: n => { read.push(n); return hex(n) } })
  const final = (n: bigint, hash = hex(n)) => [n, { hash, timestamp: 1_800_000_000n + n }] as const
  const base = { toBlock: tip, gaps: [], logs: logs.map(indexed) }
  const without = await discoverLive02Commitments(r, trader, { history: base })
  const readWithout = read.splice(0).filter(n => n !== tip)
  assert.deepEqual(readWithout.sort(), [START + 3n, START + 5n, START + 50n].sort())
  const withHeaders = await discoverLive02Commitments(r, trader, { history: { ...base, headers: new Map([final(START + 3n), final(START + 5n)]) } })
  assert.deepEqual(read.splice(0).filter(n => n !== tip), [START + 50n], 'only the block without a supplied header is read')
  assert.deepEqual(withHeaders.items, without.items)
  const replaced = await discoverLive02Commitments(r, trader, { history: { ...base, headers: new Map([final(START + 3n, hex(3n, 'e'))]) } })
  assert.equal(replaced.complete, false, 'a log that disagrees with a supplied header is dropped as reorganized')
  assert.ok(!replaced.items.some(i => i.quoteId === 2n))
})
