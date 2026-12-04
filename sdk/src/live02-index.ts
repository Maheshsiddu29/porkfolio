import { keccak256, toEventSelector, type Address, type Hex } from 'viem'
import type { Live02Manifest } from './live02.ts'
import { classifyRpcError, type RpcEndpoint } from './live02-transport.ts'
import type { Router02Manifest } from './router02.ts'

/*
 * Incremental, persistent index of the deployment's event logs.
 *
 * Cached logs are historical observations. They never replace a fresh read of current contract state, and nothing
 * built from them may authorize a transaction.
 *
 * Model
 * - A stream is one `eth_getLogs` filter, scoped by chain, deployment (the pinned manifest hash) and filter contents.
 *   Changing any of them gives a new stream ID, so stale data from another chain, deployment or filter is never mixed in.
 * - Each stream records the block ranges it has scanned completely (`covered`). A sync fetches only
 *   [startBlock, tip] minus `covered`, in ascending ranges, and commits each range together with its logs in one store
 *   transaction. An interrupted sync therefore resumes where it stopped, and coverage never claims a range whose logs
 *   were not stored.
 * - Logs are keyed by transaction hash and log index, so a range that is read twice (retries, overlapping requests,
 *   providers that repeat logs) stores each log once.
 * - Reorganizations. Blocks at or below the `finalized` tag do not change. The part of `covered` above the finalized
 *   block at scan time is the tentative tail; the stream records the hash of the tail's last block. Because each block
 *   hash commits to its parent, an unchanged hash at that height proves the whole tail is unchanged. If the hash differs,
 *   the tail's logs and coverage are dropped and the range is scanned again. Every stored log's block hash was also
 *   checked against the canonical header when it was fetched.
 * - Requests are bounded: ranges start at `chunk` blocks, double after a success up to `maxChunk`, halve after a failure
 *   down to `minChunk`. A range that still fails at `minChunk` is reported as a gap and stays uncovered, to be retried on
 *   the next sync. A sync makes at most `maxRequests` log requests; the rest resumes later.
 */

export const INDEX_VERSION = 1
type Range = readonly [number, number]

export type IndexedLog = Readonly<{
  /** `${transactionHash}:${logIndex}`, the deduplication key. */
  id: string
  stream: string
  blockNumber: number
  blockHash: Hex
  transactionHash: Hex
  logIndex: number
  address: Address
  topics: readonly Hex[]
  data: Hex
}>

export type StreamState = Readonly<{
  id: string
  version: number
  startBlock: number
  covered: readonly Range[]
  /** Covered blocks above the finalized block at scan time, and the hash of the last of them. */
  tentative: Readonly<{ from: number; to: number; hash: Hex }> | null
  updatedAt: number
}>

export type BlockHeader = Readonly<{ number: number; hash: Hex; timestamp: number }>
export type TxInfo = Readonly<{ hash: Hex; from: Address; to: Address | null; selector: Hex | null; blockNumber: number; blockHash: Hex }>

/** Persistence used by the index. `commit` must be atomic: a stream's state and its log changes land together or not at all. */
export interface Live02IndexStore {
  getStream(id: string): Promise<StreamState | undefined>
  getLogs(id: string): Promise<IndexedLog[]>
  commit(id: string, change: { state: StreamState; put?: readonly IndexedLog[]; dropFrom?: number }): Promise<void>
  getHeaders(scope: string, numbers: readonly number[]): Promise<Map<number, BlockHeader>>
  putHeaders(scope: string, headers: readonly BlockHeader[]): Promise<void>
  getTxs(scope: string, hashes: readonly Hex[]): Promise<Map<Hex, TxInfo>>
  putTxs(scope: string, txs: readonly TxInfo[]): Promise<void>
  /** Removes everything under `scope` (every stream ID starts with its scope), or everything when omitted. */
  clear(scope?: string): Promise<void>
}

/** In-memory store with the same semantics as the browser's IndexedDB store; used by tests and Node scripts. */
export function memoryIndexStore(): Live02IndexStore & { dump(): { streams: number; logs: number } } {
  const streams = new Map<string, StreamState>()
  const logs = new Map<string, Map<string, IndexedLog>>()
  const headers = new Map<string, BlockHeader>()
  const txs = new Map<string, TxInfo>()
  const clone = <T>(v: T): T => structuredClone(v)
  return {
    async getStream(id) { return streams.has(id) ? clone(streams.get(id)!) : undefined },
    async getLogs(id) { return [...(logs.get(id)?.values() ?? [])].map(clone).sort(byPosition) },
    async commit(id, { state, put = [], dropFrom }) {
      const bucket = logs.get(id) ?? new Map<string, IndexedLog>()
      if (dropFrom !== undefined) for (const [k, log] of bucket) if (log.blockNumber >= dropFrom) bucket.delete(k)
      for (const log of put) bucket.set(log.id, clone(log))
      logs.set(id, bucket)
      streams.set(id, clone(state))
    },
    async getHeaders(scope, numbers) {
      return new Map(numbers.flatMap(n => headers.has(`${scope}:${n}`) ? [[n, clone(headers.get(`${scope}:${n}`)!)] as const] : []))
    },
    async putHeaders(scope, list) { for (const h of list) headers.set(`${scope}:${h.number}`, clone(h)) },
    async getTxs(scope, hashes) {
      return new Map(hashes.flatMap(h => txs.has(`${scope}:${h}`) ? [[h, clone(txs.get(`${scope}:${h}`)!)] as const] : []))
    },
    async putTxs(scope, list) { for (const t of list) txs.set(`${scope}:${t.hash}`, clone(t)) },
    async clear(scope) {
      for (const map of [streams, logs, headers, txs] as Map<string, unknown>[]) {
        for (const key of [...map.keys()]) if (!scope || key.startsWith(`${scope}:`)) map.delete(key)
      }
    },
    dump() { return { streams: streams.size, logs: [...logs.values()].reduce((s, m) => s + m.size, 0) } },
  }
}

const byPosition = (a: IndexedLog, b: IndexedLog) => a.blockNumber - b.blockNumber || a.logIndex - b.logIndex

// ------------------------------------------------------------------ ranges

/** Sorted, merged union of ranges (adjacent ranges merge). */
export function mergeRanges(ranges: readonly Range[]): Range[] {
  const sorted = [...ranges].filter(([a, b]) => a <= b).sort((x, y) => x[0] - y[0])
  const out: [number, number][] = []
  for (const [a, b] of sorted) {
    const last = out[out.length - 1]
    if (last && a <= last[1] + 1) last[1] = Math.max(last[1], b)
    else out.push([a, b])
  }
  return out
}

/** Parts of [from, to] not covered by `covered`. */
export function missingRanges(from: number, to: number, covered: readonly Range[]): Range[] {
  const out: Range[] = []
  let cursor = from
  for (const [a, b] of mergeRanges(covered)) {
    if (b < cursor) continue
    if (a > to) break
    if (a > cursor) out.push([cursor, Math.min(a - 1, to)])
    cursor = Math.max(cursor, b + 1)
    if (cursor > to) break
  }
  if (cursor <= to) out.push([cursor, to])
  return out
}

/** Coverage with every block at or above `from` removed. */
export function truncateRanges(covered: readonly Range[], from: number): Range[] {
  return mergeRanges(covered.flatMap(([a, b]) => a >= from ? [] : [[a, Math.min(b, from - 1)] as const]))
}

// ------------------------------------------------------------------ streams

export type StreamSpec = Readonly<{
  id: string
  scope: string
  name: string
  startBlock: number
  address: readonly Address[]
  topics: readonly (Hex | readonly Hex[] | null)[]
}>

const sig = (signature: string) => toEventSelector(signature)
export const EVENT_TOPICS = {
  erc20Approval: sig('Approval(address,address,uint256)'),
  erc6909Approval: sig('Approval(address,address,uint256,uint256)'),
  erc6909Operator: sig('OperatorSet(address,address,bool)'),
  erc6909Transfer: sig('Transfer(address,address,address,uint256,uint256)'),
  permit2Approval: sig('Approval(address,address,address,uint160,uint48)'),
  permit2Permit: sig('Permit(address,address,address,uint160,uint48,uint48)'),
  permit2Lockdown: sig('Lockdown(address,address,address)'),
} as const
const topicAddress = (a: Address) => `0x${a.slice(2).toLowerCase().padStart(64, '0')}` as Hex

/**
 * The scope of every stream for this deployment: chain ID plus the pinned ROUTER-02 manifest hash (which itself pins the
 * parent LIVE-02 manifest).
 */
export const live02IndexScope = (r: Router02Manifest) => `${r.chainId}:${r.manifestSha256.slice(0, 16)}`

function streamId(scope: string, name: string, address: readonly Address[], topics: StreamSpec['topics'], startBlock: number) {
  const filter = JSON.stringify({ address: address.map(a => a.toLowerCase()).sort(), topics, startBlock, v: INDEX_VERSION })
  return `${scope}:${name}:${keccak256(new TextEncoder().encode(filter)).slice(2, 14)}`
}

function spec(scope: string, name: string, startBlock: number, address: readonly Address[], topics: StreamSpec['topics']): StreamSpec {
  return { id: streamId(scope, name, address, topics, startBlock), scope, name, startBlock, address, topics }
}

/**
 * Streams for the shared deployment (both releases):
 * - `core`: every event of the shard, the four hooks and the claim gateway (deposits, exits, reservations, funding,
 *   sales, recycles, claim conversions). Low volume: one project's contracts.
 * - `claims-out` / `claims-in`: ERC-6909 transfers from and to the shard on the PoolManager. Together they are every
 *   change of the shard's physical claim balances (fills, recycles, deposits, payouts, mints and burns).
 * With `account`, also `account`: approvals by that owner of pUSD and pETH (ERC-20), of claims (ERC-6909 approvals and
 * operators on the PoolManager) and Permit2 allowances.
 */
export function live02StreamSpecs(r: Router02Manifest, replacement: Live02Manifest, legacy: Live02Manifest, account?: Address) {
  const scope = live02IndexScope(r)
  const start = replacement.eventStartBlock
  const c = replacement.contracts
  const shard = c.shard.address
  const hooks = [replacement.contracts.hookA.address, replacement.contracts.hookB.address,
    legacy.contracts.hookA.address, legacy.contracts.hookB.address]
  const pm = replacement.poolManager.address
  const specs = [
    spec(scope, 'core', start, [shard, ...hooks, c.gateway.address], []),
    spec(scope, 'claims-out', start, [pm], [EVENT_TOPICS.erc6909Transfer, topicAddress(shard)]),
    spec(scope, 'claims-in', start, [pm], [EVENT_TOPICS.erc6909Transfer, null, topicAddress(shard)]),
  ]
  if (account) {
    specs.push(spec(scope, `account-${account.toLowerCase()}`, start,
      [replacement.tokens.funded.address, replacement.tokens.counter.address, pm, replacement.permit2.address],
      [[EVENT_TOPICS.erc20Approval, EVENT_TOPICS.erc6909Approval, EVENT_TOPICS.erc6909Operator, EVENT_TOPICS.permit2Approval,
        EVENT_TOPICS.permit2Permit, EVENT_TOPICS.permit2Lockdown], topicAddress(account)]))
  }
  return specs
}

// ------------------------------------------------------------------ sync

type RawRpcLog = { address: Address; blockNumber: Hex | null; blockHash: Hex | null; transactionHash: Hex | null
  logIndex: Hex | null; topics: Hex[]; data: Hex; removed?: boolean }
type RawBlock = { number: Hex; hash: Hex | null; timestamp: Hex } | null
export type Live02IndexRpc = Pick<RpcEndpoint, 'request'>

export type StreamCoverage = Readonly<{
  stream: string; name: string; startBlock: number; toBlock: number; finalized: number
  missing: readonly Range[]; complete: boolean
  gaps: readonly Readonly<{ from: number; to: number; reason: string }>[]
  /** A reorganization was detected and the tentative tail was dropped this sync. */
  reorg: Readonly<{ from: number; to: number }> | null
  requests: number; added: number; partial: boolean
}>

export type SyncOptions = Readonly<{
  chunk?: number; minChunk?: number; maxChunk?: number; maxRequests?: number; now?: () => number
  /** Called after each committed range, for progress display. */
  onProgress?: (coverage: Readonly<{ stream: string; covered: readonly Range[]; toBlock: number }>) => void
  signal?: AbortSignal
}>

export type ChainHead = Readonly<{ tip: BlockHeader; finalized: BlockHeader }>

const hex = (n: number) => `0x${n.toString(16)}` as Hex
const toHeader = (b: RawBlock): BlockHeader | null => b && b.hash ? { number: Number(BigInt(b.number)), hash: b.hash,
  timestamp: Number(BigInt(b.timestamp)) } : null

/** Reads the tip and the finalized block once per sync. If the provider has no `finalized` tag, tip - 64 is used. */
export async function readChainHead(rpc: Live02IndexRpc): Promise<ChainHead> {
  const tip = toHeader(await rpc.request({ method: 'eth_getBlockByNumber', params: ['latest', false] }) as RawBlock)
  if (!tip) throw Error('Latest block is unavailable')
  let finalized = toHeader(await rpc.request({ method: 'eth_getBlockByNumber', params: ['finalized', false] })
    .catch(() => null) as RawBlock)
  if (!finalized || finalized.number > tip.number) {
    finalized = toHeader(await rpc.request({ method: 'eth_getBlockByNumber', params: [hex(Math.max(0, tip.number - 64)), false] }) as RawBlock)
  }
  if (!finalized) throw Error('Finalized block is unavailable')
  return { tip, finalized }
}

/**
 * Canonical headers for `numbers`, from the store when known and final, else from the RPC. Headers at or below
 * `finalized` are stored; newer ones are not, since they may still change.
 */
export async function canonicalHeaders(rpc: Live02IndexRpc, store: Live02IndexStore, scope: string,
  numbers: readonly number[], finalized: number) {
  const wanted = [...new Set(numbers)]
  const known = await store.getHeaders(scope, wanted.filter(n => n <= finalized))
  const missing = wanted.filter(n => !known.has(n))
  const fetched = await Promise.all(missing.map(async n =>
    toHeader(await rpc.request({ method: 'eth_getBlockByNumber', params: [hex(n), false] }) as RawBlock)))
  const final: BlockHeader[] = []
  missing.forEach((n, i) => {
    const h = fetched[i]
    if (!h || h.number !== n) return
    known.set(n, h)
    if (n <= finalized) final.push(h)
  })
  if (final.length) await store.putHeaders(scope, final)
  return known
}

/**
 * Brings one stream up to `head.tip`. Returns its coverage report; `complete` is true only when every block from the
 * stream's start to the tip is covered.
 */
type Prepared = { state: StreamState; reorg: StreamCoverage['reorg'] }
type HeaderOf = (n: number) => Promise<BlockHeader | undefined>

/**
 * Loads (or resets) a stream's state and checks its tentative tail against the canonical header at the tail's end. A
 * changed hash drops the tail's coverage and logs; a tail that is now final is promoted.
 */
async function prepareStream(store: Live02IndexStore, s: StreamSpec, head: ChainHead, now: () => number, headerOf: HeaderOf): Promise<Prepared> {
  const tip = head.tip.number
  const finalized = Math.min(head.finalized.number, tip)
  let state = await store.getStream(s.id)
  if (!state || state.version !== INDEX_VERSION || state.startBlock !== s.startBlock) {
    state = { id: s.id, version: INDEX_VERSION, startBlock: s.startBlock, covered: [], tentative: null, updatedAt: now() }
    await store.commit(s.id, { state, dropFrom: 0 })
  }
  let reorg: StreamCoverage['reorg'] = null
  if (state.tentative) {
    const t = state.tentative
    const header = t.to <= tip ? await headerOf(t.to) : undefined
    if (!header || header.hash !== t.hash) {
      reorg = { from: t.from, to: t.to }
      state = { ...state, covered: truncateRanges(state.covered, t.from), tentative: null, updatedAt: now() }
      await store.commit(s.id, { state, dropFrom: t.from })
    } else if (t.to <= finalized) {
      state = { ...state, tentative: null, updatedAt: now() }
      await store.commit(s.id, { state })
    }
  }
  return { state, reorg }
}

export async function syncLive02Stream(rpc: Live02IndexRpc, store: Live02IndexStore, s: StreamSpec, head: ChainHead,
  { chunk = 2_000, minChunk = 50, maxChunk = 50_000, maxRequests = 60, now = Date.now, onProgress, signal }: SyncOptions = {},
  prepared?: Prepared,
): Promise<StreamCoverage> {
  if (chunk < minChunk || minChunk < 1 || maxChunk < chunk) throw Error('Invalid index range sizes')
  const tip = head.tip.number
  const finalized = Math.min(head.finalized.number, tip)
  // ---- load the stream and check its tentative tail for a reorganization
  let { state, reorg } = prepared ?? await prepareStream(store, s, head, now,
    async n => (await canonicalHeaders(rpc, store, s.scope, [n], finalized)).get(n))

  // ---- fetch what is missing
  const gaps: { from: number; to: number; reason: string }[] = []
  let requests = 0
  let added = 0
  let size = chunk
  const queue: [number, number][] = missingRanges(s.startBlock, tip, state.covered).map(([a, b]) => [a, b])
  let partial = false
  while (queue.length) {
    if (signal?.aborted || requests >= maxRequests) { partial = true; break }
    const [from, rangeEnd] = queue[0]
    const to = Math.min(rangeEnd, from + size - 1)
    requests++
    let raw: RawRpcLog[]
    let anchor: BlockHeader | undefined
    try {
      // Above the finalized block, read the range end's hash before the logs and require it unchanged after them, so a
      // reorganization during the read cannot leave a tail that looks verified but was read from a replaced chain.
      if (to > finalized) anchor = (await canonicalHeaders(rpc, store, s.scope, [to], finalized)).get(to)
      raw = await rpc.request({ method: 'eth_getLogs', params: [{ address: s.address, topics: s.topics, fromBlock: hex(from), toBlock: hex(to) }] }) as RawRpcLog[]
    } catch (error) {
      if (to - from + 1 > minChunk) {
        size = Math.max(minChunk, Math.floor((to - from + 1) / 2))
        continue
      }
      gaps.push({ from, to, reason: `${classifyRpcError(error)}: ${((error as Error).message ?? 'RPC error').split('\n')[0].slice(0, 120)}` })
      queue[0] = [to + 1, rangeEnd]
      if (to + 1 > rangeEnd) queue.shift()
      continue
    }
    // Every log must be mined, inside the range, and in a canonical block. Anything else invalidates the whole range.
    const blocks = raw.map(l => l.blockNumber === null ? NaN : Number(BigInt(l.blockNumber)))
    const sane = raw.every((l, i) => !l.removed && l.blockHash && l.transactionHash && l.logIndex !== null &&
      blocks[i] >= from && blocks[i] <= to)
    const ends = [...new Set([...blocks.filter(Number.isFinite), ...(to > finalized ? [to] : [])])]
    const headers = sane ? await canonicalHeaders(rpc, store, s.scope, ends, finalized).catch(() => null) : null
    const canonical = !!headers && raw.every((l, i) => headers.get(blocks[i])?.hash === l.blockHash) &&
      (to <= finalized || (!!anchor && headers.get(to)?.hash === anchor.hash))
    if (!canonical) {
      // A block changed between the reads (or the provider returned an inconsistent range). Do not cover it; the next
      // sync reads it again.
      gaps.push({ from, to, reason: sane ? 'changed during scan' : 'malformed logs' })
      queue[0] = [to + 1, rangeEnd]
      if (to + 1 > rangeEnd) queue.shift()
      continue
    }
    const put: IndexedLog[] = raw.map((l, i) => ({ id: `${l.transactionHash}:${Number(BigInt(l.logIndex!))}`, stream: s.id,
      blockNumber: blocks[i], blockHash: l.blockHash!, transactionHash: l.transactionHash!, logIndex: Number(BigInt(l.logIndex!)),
      address: l.address, topics: l.topics, data: l.data }))
    const covered = mergeRanges([...state.covered, [from, to]])
    const tentative: StreamState["tentative"] = to > finalized
      ? { from: Math.min(state.tentative?.from ?? to, Math.max(from, finalized + 1)), to, hash: anchor!.hash }
      : state.tentative
    state = { ...state, covered, tentative, updatedAt: now() }
    await store.commit(s.id, { state, put })
    added += put.length
    onProgress?.({ stream: s.id, covered, toBlock: tip })
    queue[0] = [to + 1, rangeEnd]
    if (to + 1 > rangeEnd) queue.shift()
    size = Math.min(maxChunk, size * 2)
  }
  const missing = missingRanges(s.startBlock, tip, state.covered)
  return { stream: s.id, name: s.name, startBlock: s.startBlock, toBlock: tip, finalized, missing, complete: missing.length === 0,
    gaps, reorg, requests, added, partial }
}

/**
 * Syncs several streams against one chain head (read once).
 *
 * The common case after the first sync is a short new tail on every stream. Then all streams share one check: the tip's
 * hash is read before and after the streams' log reads (which run concurrently), each block's header is read once for
 * all streams, and every stream's tail is committed only if the tip's hash did not change. Any other case (a first
 * build, a long gap, a failed read) goes through `syncLive02Stream` per stream, one after another to bound concurrent
 * requests.
 */
export async function syncLive02Index(rpc: Live02IndexRpc, store: Live02IndexStore, specs: readonly StreamSpec[],
  options: SyncOptions & { head?: ChainHead } = {}) {
  const head = options.head ?? await readChainHead(rpc)
  const { chunk = 2_000, now = Date.now } = options
  const tip = head.tip.number
  const finalized = Math.min(head.finalized.number, tip)
  const scope = specs[0]?.scope
  // Tail checks at the start of the sync may share a header read: they all describe the chain as it is now.
  const memo = new Map<number, Promise<BlockHeader | undefined>>()
  const headerOf: HeaderOf = n => {
    if (!memo.has(n)) memo.set(n, canonicalHeaders(rpc, store, scope, [n], finalized).then(m => m.get(n)))
    return memo.get(n)!
  }
  const prepared: Prepared[] = []
  for (const s of specs) prepared.push(await prepareStream(store, s, head, now, headerOf))
  const missing = specs.map((s, i) => missingRanges(s.startBlock, tip, prepared[i].state.covered))
  const incremental = specs.length > 0 && missing.every(m => m.length === 0 ||
    (m.length === 1 && m[0][1] === tip && tip - m[0][0] + 1 <= chunk))
  const coverage: StreamCoverage[] = new Array(specs.length)
  if (incremental && tip > finalized) {
    const work = specs.map((s, i) => ({ s, i, from: missing[i][0]?.[0] })).filter(w => w.from !== undefined)
    const anchor = (await canonicalHeaders(rpc, store, scope, [tip], finalized)).get(tip)
    const results = await Promise.all(work.map(w => rpc.request({ method: 'eth_getLogs', params: [{ address: w.s.address,
      topics: w.s.topics, fromBlock: hex(w.from!), toBlock: hex(tip) }] }).then(raw => raw as RawRpcLog[], () => null)))
    const blocks = results.map(raw => raw?.map(l => l.blockNumber === null ? NaN : Number(BigInt(l.blockNumber))) ?? [])
    const after = anchor ? await canonicalHeaders(rpc, store, scope, [...new Set([tip, ...blocks.flat().filter(Number.isFinite)])], finalized)
      .catch(() => null) : null
    const stable = !!anchor && after?.get(tip)?.hash === anchor.hash
    for (const [j, w] of work.entries()) {
      const raw = results[j]
      const sane = !!raw && raw.every((l, k) => !l.removed && l.blockHash && l.transactionHash && l.logIndex !== null &&
        blocks[j][k] >= w.from! && blocks[j][k] <= tip)
      if (!raw || !sane || !stable || !raw.every((l, k) => after!.get(blocks[j][k])?.hash === l.blockHash)) {
        // Fall back to the careful per-stream path for this stream (it splits, retries and reports gaps).
        coverage[w.i] = await syncLive02Stream(rpc, store, w.s, head, options, prepared[w.i])
        continue
      }
      const st = prepared[w.i].state
      const put: IndexedLog[] = raw.map((l, k) => ({ id: `${l.transactionHash}:${Number(BigInt(l.logIndex!))}`, stream: w.s.id,
        blockNumber: blocks[j][k], blockHash: l.blockHash!, transactionHash: l.transactionHash!, logIndex: Number(BigInt(l.logIndex!)),
        address: l.address, topics: l.topics, data: l.data }))
      const covered = mergeRanges([...st.covered, [w.from!, tip]])
      const state: StreamState = { ...st, covered, updatedAt: now(),
        tentative: { from: Math.min(st.tentative?.from ?? tip, Math.max(w.from!, finalized + 1)), to: tip, hash: anchor!.hash } }
      await store.commit(w.s.id, { state, put })
      options.onProgress?.({ stream: w.s.id, covered, toBlock: tip })
      coverage[w.i] = { stream: w.s.id, name: w.s.name, startBlock: w.s.startBlock, toBlock: tip, finalized, missing: [],
        complete: true, gaps: [], reorg: prepared[w.i].reorg, requests: 1, added: put.length, partial: false }
    }
    specs.forEach((s, i) => {
      coverage[i] ??= { stream: s.id, name: s.name, startBlock: s.startBlock, toBlock: tip, finalized, missing: [], complete: true,
        gaps: [], reorg: prepared[i].reorg, requests: 0, added: 0, partial: false }
    })
  } else {
    for (const [i, s] of specs.entries()) coverage[i] = await syncLive02Stream(rpc, store, s, head, options, prepared[i])
  }
  return { head, coverage, complete: coverage.every(c => c.complete) }
}

/**
 * Sender, recipient and selector of each transaction, from the store when known, else from the RPC. A transaction is
 * stored only if its block is final and its block hash matches the log that referenced it.
 */
export async function transactionInfo(rpc: Live02IndexRpc, store: Live02IndexStore, scope: string,
  logs: readonly Pick<IndexedLog, 'transactionHash' | 'blockHash' | 'blockNumber'>[], finalized: number) {
  const byHash = new Map(logs.map(l => [l.transactionHash, l]))
  const known = await store.getTxs(scope, [...byHash.keys()])
  const missing = [...byHash.keys()].filter(h => !known.has(h))
  const unread: Hex[] = []
  const final: TxInfo[] = []
  await Promise.all(missing.map(async hash => {
    try {
      const tx = await rpc.request({ method: 'eth_getTransactionByHash', params: [hash] }) as
        { hash: Hex; from: Address; to: Address | null; input: Hex; blockNumber: Hex | null; blockHash: Hex | null } | null
      const log = byHash.get(hash)!
      if (!tx || tx.hash !== hash || tx.blockHash !== log.blockHash) { unread.push(hash); return }
      const info: TxInfo = { hash, from: tx.from, to: tx.to, selector: tx.input.length >= 10 ? tx.input.slice(0, 10) as Hex : null,
        blockNumber: log.blockNumber, blockHash: log.blockHash }
      known.set(hash, info)
      if (log.blockNumber <= finalized) final.push(info)
    } catch {
      unread.push(hash)
    }
  }))
  if (final.length) await store.putTxs(scope, final)
  return { txs: known, unread }
}
