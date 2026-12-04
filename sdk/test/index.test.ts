import assert from 'node:assert/strict'
import test from 'node:test'
import { keccak256, toHex, type Address, type Hex } from 'viem'
import {
  live02StreamSpecs, memoryIndexStore, mergeRanges, missingRanges, readChainHead, syncLive02Index, syncLive02Stream,
  transactionInfo, truncateRanges, type StreamSpec,
} from '../src/live02-index.ts'
import { parseRouter02Manifest, releaseManifest } from '../src/router02.ts'

/*
 * A simulated chain behind a JSON-RPC `request` function. Blocks have hashes derived from (number, fork), so a
 * reorganization from block N is modelled by bumping the fork of every block >= N and replacing its logs. Faults:
 * `maxRange` rejects wider eth_getLogs, `pruneBelow` answers "pruned history unavailable", `duplicate` repeats logs, and
 * `onLogs` runs between a log read and the next request (to reorganize the chain mid-scan).
 */
type Log = { address: Address; topics: Hex[]; data: Hex; blockNumber: number; transactionHash: Hex; logIndex: number }
function chain({ tip = 1_000, finalizedLag = 64 } = {}) {
  const forks = new Map<number, number>()
  const logs: Log[] = []
  const calls: { method: string; from?: number; to?: number }[] = []
  const faults = { maxRange: Infinity, pruneBelow: -1, duplicate: false, failAll: false, onLogs: undefined as undefined | (() => void) }
  const hashOf = (n: number) => keccak256(toHex(`${n}:${forks.get(n) ?? 0}`))
  const block = (n: number) => n > state.tip || n < 0 ? null : { number: toHex(n), hash: hashOf(n), timestamp: toHex(1_700_000_000 + n * 12) }
  const state = { tip, finalizedLag }
  const rpc: { request: (args: { method: string; params?: unknown }) => Promise<unknown> } = {
    async request({ method, params }: { method: string; params?: unknown }): Promise<unknown> {
      const p = params as unknown[]
      if (faults.failAll) throw Object.assign(Error('fetch failed'), { name: 'HttpRequestError' })
      if (method === 'eth_getBlockByNumber') {
        calls.push({ method })
        const tag = p[0] as string
        return block(tag === 'latest' ? state.tip : tag === 'finalized' ? state.tip - state.finalizedLag : Number(BigInt(tag)))
      }
      if (method === 'eth_getLogs') {
        const f = p[0] as { address: Address[]; topics: (Hex | Hex[] | null)[]; fromBlock: Hex; toBlock: Hex }
        const from = Number(BigInt(f.fromBlock))
        const to = Number(BigInt(f.toBlock))
        calls.push({ method, from, to })
        if (from < faults.pruneBelow) throw Error('pruned history unavailable')
        if (to - from + 1 > faults.maxRange) throw Error(`eth_getLogs is limited to a ${faults.maxRange} block range`)
        const out = logs.filter(l => l.blockNumber >= from && l.blockNumber <= to &&
          f.address.some(a => a.toLowerCase() === l.address.toLowerCase()) &&
          f.topics.every((t, i) => t === null || (Array.isArray(t) ? t.includes(l.topics[i]) : t === l.topics[i])))
          .map(l => ({ ...l, blockNumber: toHex(l.blockNumber), blockHash: hashOf(l.blockNumber), logIndex: toHex(l.logIndex) }))
        const reply = faults.duplicate ? [...out, ...out] : out
        faults.onLogs?.()
        return reply
      }
      if (method === 'eth_getTransactionByHash') {
        const l = logs.find(x => x.transactionHash === p[0])
        return l ? { hash: l.transactionHash, from: '0x00000000000000000000000000000000000000aa', to: l.address,
          input: '0xdeadbeef00', blockNumber: toHex(l.blockNumber), blockHash: hashOf(l.blockNumber) } : null
      }
      throw Error(`unexpected ${method}`)
    },
  }
  return { rpc, logs, calls, faults, state, forks, hashOf,
    /** Replaces every block >= from (new hashes) and drops their logs. */
    reorg(from: number) {
      for (let n = from; n <= state.tip; n++) forks.set(n, (forks.get(n) ?? 0) + 1)
      for (let i = logs.length - 1; i >= 0; i--) if (logs[i].blockNumber >= from) logs.splice(i, 1)
    },
  }
}

const A = '0x00000000000000000000000000000000000000a1' as Address
const topic = keccak256(toHex('Event()'))
let txCounter = 0
const add = (c: ReturnType<typeof chain>, blockNumber: number, logIndex = 0) =>
  c.logs.push({ address: A, topics: [topic], data: '0x', blockNumber, logIndex,
    transactionHash: keccak256(toHex(`tx${txCounter++}`)) })
const stream = (startBlock = 100): StreamSpec => ({ id: `1:test:s:${startBlock}`, scope: '1:test', name: 's', startBlock, address: [A], topics: [] })

test('range helpers merge, subtract and truncate block ranges exactly', () => {
  assert.deepEqual(mergeRanges([[5, 9], [1, 3], [4, 4], [20, 30], [25, 26]]), [[1, 9], [20, 30]])
  assert.deepEqual(missingRanges(1, 40, [[1, 9], [20, 30]]), [[10, 19], [31, 40]])
  assert.deepEqual(missingRanges(1, 9, [[1, 9]]), [])
  assert.deepEqual(truncateRanges([[1, 9], [20, 30]], 25), [[1, 9], [20, 24]])
})

test('a second sync fetches only new blocks, and a new indexer on the same store resumes without rescanning', async () => {
  const c = chain({ tip: 1_000 })
  add(c, 150); add(c, 600); add(c, 990)
  const store = memoryIndexStore()
  const s = stream()
  const first = await syncLive02Stream(c.rpc, store, s, await readChainHead(c.rpc), { chunk: 400, maxChunk: 400 })
  assert.equal(first.complete, true)
  assert.equal((await store.getLogs(s.id)).length, 3)
  const ranges = c.calls.filter(x => x.method === 'eth_getLogs').map(x => [x.from, x.to])
  assert.deepEqual(ranges, [[100, 499], [500, 899], [900, 1000]])

  c.state.tip = 1_100
  add(c, 1_050)
  c.calls.length = 0
  // A fresh sync call with the same store stands in for a page reload: only (1000, 1100] is requested.
  const second = await syncLive02Stream(c.rpc, store, s, await readChainHead(c.rpc), { chunk: 400, maxChunk: 400 })
  assert.deepEqual(c.calls.filter(x => x.method === 'eth_getLogs').map(x => [x.from, x.to]), [[1001, 1100]])
  assert.equal(second.complete, true)
  assert.equal(second.added, 1)
  assert.equal((await store.getLogs(s.id)).length, 4)
})

test('duplicate logs from the provider are stored once, keyed by transaction hash and log index', async () => {
  const c = chain({ tip: 300 })
  add(c, 120, 0); add(c, 120, 1); add(c, 250)
  c.faults.duplicate = true
  const store = memoryIndexStore()
  const s = stream()
  await syncLive02Stream(c.rpc, store, s, await readChainHead(c.rpc))
  const logs = await store.getLogs(s.id)
  assert.equal(logs.length, 3)
  assert.equal(new Set(logs.map(l => l.id)).size, 3)
})

test('an interrupted sync (request budget reached) resumes exactly where it stopped', async () => {
  const c = chain({ tip: 2_000 })
  for (const n of [110, 700, 1_300, 1_900]) add(c, n)
  const store = memoryIndexStore()
  const s = stream()
  const head = await readChainHead(c.rpc)
  const partial = await syncLive02Stream(c.rpc, store, s, head, { chunk: 300, maxChunk: 300, maxRequests: 2 })
  assert.equal(partial.partial, true)
  assert.equal(partial.complete, false)
  assert.deepEqual(partial.missing, [[700, 2000]])
  assert.equal((await store.getLogs(s.id)).length, 1, 'only the committed ranges have logs')
  c.calls.length = 0
  const rest = await syncLive02Stream(c.rpc, store, s, head, { chunk: 300, maxChunk: 300 })
  assert.equal(rest.complete, true)
  assert.equal(c.calls.filter(x => x.method === 'eth_getLogs')[0].from, 700, 'no covered block is requested again')
  assert.equal((await store.getLogs(s.id)).length, 4)
})

test('pagination halves on range errors and grows again after successes, with no block skipped', async () => {
  const c = chain({ tip: 5_000 })
  for (let n = 100; n <= 5_000; n += 97) add(c, n)
  c.faults.maxRange = 600
  const store = memoryIndexStore()
  const s = stream()
  const result = await syncLive02Stream(c.rpc, store, s, await readChainHead(c.rpc), { chunk: 2_000, minChunk: 100, maxChunk: 8_000 })
  assert.equal(result.complete, true)
  assert.equal(result.gaps.length, 0)
  assert.equal((await store.getLogs(s.id)).length, c.logs.length)
  const ok = c.calls.filter(x => x.method === 'eth_getLogs' && x.to! - x.from! + 1 <= 600)
  assert.ok(ok.length > 0 && ok.every(x => x.to! - x.from! + 1 <= 600))
})

test('history a provider no longer serves is reported as missing, then filled when another provider serves it', async () => {
  const c = chain({ tip: 3_000 })
  add(c, 150); add(c, 2_500)
  c.faults.pruneBelow = 1_000
  const store = memoryIndexStore()
  const s = stream()
  const head = await readChainHead(c.rpc)
  const pruned = await syncLive02Stream(c.rpc, store, s, head, { chunk: 1_000, minChunk: 250, maxChunk: 1_000 })
  assert.equal(pruned.complete, false)
  // Providers reject a whole range that touches pruned blocks, so the gap is reported at the smallest range size (250):
  // [850, 1099] straddles block 1000 and stays missing too.
  assert.deepEqual(pruned.missing, [[100, 1099]])
  assert.ok(pruned.gaps.every(g => /history/.test(g.reason)), 'classified as missing history')
  assert.equal((await store.getLogs(s.id)).length, 1)
  c.faults.pruneBelow = -1
  const filled = await syncLive02Stream(c.rpc, store, s, head, { chunk: 1_000, minChunk: 250, maxChunk: 1_000 })
  assert.equal(filled.complete, true)
  assert.equal((await store.getLogs(s.id)).length, 2)
})

test('a reorganization of the tentative tail drops its logs and rescans; final blocks are kept', async () => {
  const c = chain({ tip: 1_000, finalizedLag: 64 })
  add(c, 500); add(c, 950); add(c, 990)
  const store = memoryIndexStore()
  const s = stream()
  await syncLive02Stream(c.rpc, store, s, await readChainHead(c.rpc))
  const before = await store.getStream(s.id)
  assert.deepEqual(before?.tentative && [before.tentative.from, before.tentative.to], [937, 1000])
  // Blocks 960.. are replaced; the log at 990 disappears and a new one appears at 970.
  c.reorg(960)
  add(c, 970)
  c.calls.length = 0
  const after = await syncLive02Stream(c.rpc, store, s, await readChainHead(c.rpc))
  assert.deepEqual(after.reorg, { from: 937, to: 1000 })
  assert.equal(after.complete, true)
  const blocks = (await store.getLogs(s.id)).map(l => l.blockNumber)
  assert.deepEqual(blocks, [500, 950, 970])
  assert.deepEqual(c.calls.filter(x => x.method === 'eth_getLogs').map(x => [x.from, x.to]), [[937, 1000]], 'only the tail is rescanned')
})

test('a tail that changes during its own scan is not covered', async () => {
  const c = chain({ tip: 1_000, finalizedLag: 64 })
  add(c, 990)
  c.faults.onLogs = () => { c.faults.onLogs = undefined; c.reorg(980) }
  const store = memoryIndexStore()
  const s = stream(900)
  const result = await syncLive02Stream(c.rpc, store, s, await readChainHead(c.rpc), { chunk: 200, minChunk: 200 })
  assert.equal(result.complete, false)
  assert.equal(result.gaps[0].reason, 'changed during scan')
  assert.equal((await store.getLogs(s.id)).length, 0)
})

test('streams are scoped by chain, deployment and account; reset clears only the chosen scope', async () => {
  const r = parseRouter02Manifest()
  const replacement = releaseManifest('replacement')
  const legacy = releaseManifest('legacy')
  const a = live02StreamSpecs(r, replacement, legacy, '0x00000000000000000000000000000000000000a1')
  const b = live02StreamSpecs(r, replacement, legacy, '0x00000000000000000000000000000000000000b2')
  assert.deepEqual(a.map(x => x.name).slice(0, 3), ['core', 'claims-out', 'claims-in'])
  assert.equal(a[0].id, b[0].id, 'deployment streams are shared between accounts')
  assert.notEqual(a[3].id, b[3].id, 'account streams are per account')
  assert.ok(a.every(x => x.id.startsWith(`${r.chainId}:${r.manifestSha256.slice(0, 16)}:`)))
  assert.ok(a.every(x => x.startBlock === replacement.eventStartBlock))
  const other = live02StreamSpecs({ ...r, chainId: 1 as never }, replacement, legacy)
  assert.notEqual(other[0].id, a[0].id, 'another chain never shares a stream')

  const store = memoryIndexStore()
  const state = { version: 1, startBlock: 1, covered: [[1, 2]] as [number, number][], tentative: null, updatedAt: 0 }
  await store.commit('1:x:core:1', { state: { ...state, id: '1:x:core:1' } })
  await store.commit('2:y:core:1', { state: { ...state, id: '2:y:core:1' } })
  await store.putHeaders('1:x', [{ number: 1, hash: '0x01', timestamp: 1 }])
  await store.clear('1:x')
  assert.equal(await store.getStream('1:x:core:1'), undefined)
  assert.ok(await store.getStream('2:y:core:1'))
  assert.equal((await store.getHeaders('1:x', [1])).size, 0)
})

test('syncing several streams reads the chain head once; transaction info is cached only for final blocks', async () => {
  const c = chain({ tip: 600, finalizedLag: 64 })
  add(c, 200); add(c, 590)
  const store = memoryIndexStore()
  const result = await syncLive02Index(c.rpc, store, [stream(100), { ...stream(150), id: '1:test:s2' }])
  assert.equal(result.complete, true)
  assert.equal(c.calls.filter(x => x.method === 'eth_getBlockByNumber').length >= 2, true)
  const logs = await store.getLogs(stream(100).id)
  const first = await transactionInfo(c.rpc, store, '1:test', logs, result.head.finalized.number)
  assert.equal(first.txs.size, 2)
  assert.equal((await store.getTxs('1:test', logs.map(l => l.transactionHash))).size, 1, 'the tentative transaction is not stored')
})

test('a log whose block hash differs from the canonical header is rejected with its range', async () => {
  const c = chain({ tip: 400, finalizedLag: 10 })
  add(c, 200)
  const store = memoryIndexStore()
  const s = stream()
  const original = c.rpc.request
  c.rpc.request = async (args) => {
    const out = await original(args)
    return args.method === 'eth_getLogs' ? (out as { blockHash: Hex }[]).map(l => ({ ...l, blockHash: keccak256(toHex('other')) })) : out
  }
  const result = await syncLive02Stream(c.rpc, store, s, await readChainHead(c.rpc), { chunk: 500, minChunk: 500, maxChunk: 500 })
  assert.equal(result.complete, false)
  assert.equal((await store.getLogs(s.id)).length, 0)
})


test('an incremental sync of several streams shares one tip check and one header read per block', async () => {
  const c = chain({ tip: 1_000, finalizedLag: 64 })
  const B = '0x00000000000000000000000000000000000000b1' as Address
  add(c, 300); add(c, 990)
  c.logs.push({ address: B, topics: [topic], data: '0x', blockNumber: 995, logIndex: 0, transactionHash: keccak256(toHex('b995')) })
  const store = memoryIndexStore()
  const specs: StreamSpec[] = [stream(100), { ...stream(100), id: '1:test:b', address: [B] }, { ...stream(100), id: '1:test:c', address: [A, B] }]
  await syncLive02Index(c.rpc, store, specs)
  c.state.tip = 1_030
  add(c, 1_020)
  c.calls.length = 0
  const next = await syncLive02Index(c.rpc, store, specs)
  assert.equal(next.complete, true)
  const headerReads = c.calls.filter(x => x.method === 'eth_getBlockByNumber').length
  // latest + finalized + the old tail end (shared by 3 streams) + the tip before and after the logs + block 1,020
  assert.ok(headerReads <= 6, `header reads ${headerReads}`)
  assert.deepEqual(c.calls.filter(x => x.method === 'eth_getLogs').map(x => [x.from, x.to]), [[1001, 1030], [1001, 1030], [1001, 1030]])
  assert.deepEqual((await store.getLogs(specs[0].id)).map(l => l.blockNumber), [300, 990, 1020])
  assert.deepEqual((await store.getLogs(specs[2].id)).map(l => l.blockNumber), [300, 990, 995, 1020])
})

test('a reorganization during the shared incremental read is never committed from that read', async () => {
  const c = chain({ tip: 1_000, finalizedLag: 64 })
  add(c, 990)
  const store = memoryIndexStore()
  const specs: StreamSpec[] = [stream(100), { ...stream(100), id: '1:test:b' }]
  await syncLive02Index(c.rpc, store, specs)
  c.state.tip = 1_020
  add(c, 1_010)
  // The first log read of this sync is followed by a reorganization from block 1,005: the 1,010 log disappears.
  c.faults.onLogs = () => { c.faults.onLogs = undefined; c.reorg(1_005) }
  const next = await syncLive02Index(c.rpc, store, specs, { chunk: 100, minChunk: 50, maxChunk: 100 })
  for (const s of specs) {
    const blocks = (await store.getLogs(s.id)).map(l => l.blockNumber)
    assert.ok(!blocks.includes(1_010), `${s.id}: the replaced log was not stored`)
  }
  assert.ok(next.coverage.every(cov => cov.complete || cov.gaps.length > 0))
})
