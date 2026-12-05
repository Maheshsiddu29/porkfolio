import { decodeEventLog, isAddressEqual, type Abi, type AbiEvent, type Address, type Hex } from 'viem'
import { live02Abis as abi } from './generated/live02.ts'
import type { Hook } from './live02.ts'
import { RELEASES, type Release, type Router02 } from './router02.ts'

/*
 * Commitment discovery.
 *
 * Commitments are not owned by traders on-chain. The shard keys them by (hook, quote ID). No event or storage slot
 * records the trader, and anyone can recycle or, after the deadline, recover any commitment. Hook A emits
 * `Routed(k, …)` and Hook B emits `Sold(k, …)` when a sale opens quote k. The sender of that transaction is the trader
 * who opened it.
 *
 * So "the trader's commitments" here means: commitments opened by transactions whose sender is `account`. That is
 * verifiable, but it does not cover trades sent through a relayer or a smart account (whose transaction sender is
 * another address). Current state comes from `commitmentOf` at one snapshot block, never from the logs.
 */

const event = (source: readonly unknown[], name: string) =>
  source.find((e): e is AbiEvent => (e as AbiEvent).type === 'event' && (e as AbiEvent).name === name)!
const OPEN_A = event(abi.hookA, 'Routed')
const OPEN_B = event(abi.hookB, 'Sold')
const RECYCLED_A = event(abi.hookA, 'Recycled')
const RECYCLED_B = event(abi.hookB, 'Recycled')
const EVENTS = [OPEN_A, OPEN_B, RECYCLED_A, RECYCLED_B]

export type DiscoveryGap = Readonly<{ fromBlock: bigint; toBlock: bigint; reason: string }>
type RawLog = Readonly<{ address: Address; blockNumber: bigint | null; blockHash: Hex | null; transactionHash: Hex | null;
  logIndex: number | null; eventName?: string; args?: Record<string, unknown> }>
type Client = Router02['replacement']['client']

/**
 * Reads hook logs over [fromBlock, toBlock] in ranges of at most `chunk` blocks. A failed range is retried once and
 * then split in half, down to `minChunk` blocks. A range that still fails becomes a gap, so the caller knows the scan
 * is incomplete instead of seeing a silently shorter history.
 */
export async function scanLive02HookLogs(client: Client, addresses: readonly Address[], fromBlock: bigint, toBlock: bigint,
  options: { chunk?: bigint; minChunk?: bigint } = {}) {
  return scanLive02Logs(client, { address: [...addresses], events: EVENTS }, fromBlock, toBlock, options)
}

/**
 * The same paginated, gap-reporting scan for any `eth_getLogs` filter (`address` with `event` and optional indexed
 * `args`, or `events`). Logs are returned as the provider sent them; deduplicate with `dedupeLive02Logs`.
 */
export async function scanLive02Logs(client: Client, filter: Readonly<Record<string, unknown>>, fromBlock: bigint,
  toBlock: bigint, { chunk = 2_000n, minChunk = 125n }: { chunk?: bigint; minChunk?: bigint } = {}) {
  if (chunk < 1n || minChunk < 1n || minChunk > chunk) throw Error('Invalid scan range sizes')
  const logs: RawLog[] = []
  const gaps: DiscoveryGap[] = []
  const queue: [bigint, bigint][] = []
  for (let from = fromBlock; from <= toBlock; from += chunk) queue.push([from, from + chunk - 1n < toBlock ? from + chunk - 1n : toBlock])
  let requests = 0
  while (queue.length) {
    const [from, to] = queue.shift()!
    let lastError: unknown
    let done = false
    for (let attempt = 0; attempt < 2 && !done; attempt++) {
      try {
        requests++
        logs.push(...await client.getLogs({ ...filter, fromBlock: from, toBlock: to, strict: true } as never) as RawLog[])
        done = true
      } catch (error) {
        lastError = error
      }
    }
    if (done) continue
    if (to - from + 1n > minChunk) {
      const mid = from + (to - from) / 2n
      queue.unshift([from, mid], [mid + 1n, to])
    } else {
      gaps.push({ fromBlock: from, toBlock: to, reason: (lastError as Error)?.message?.split('\n')[0] ?? 'RPC error' })
    }
  }
  return { logs, gaps, requests }
}

/** Removes duplicate logs (same block hash and log index), which providers return across overlapping or retried ranges. */
export function dedupeLive02Logs<L extends RawLog>(logs: readonly L[]) {
  const seen = new Set<string>()
  return logs.filter(log => {
    const id = `${log.blockHash}:${log.logIndex}`
    if (log.blockHash === null || log.logIndex === null || seen.has(id)) return false
    seen.add(id)
    return true
  })
}

/** A log as the index stores it: raw topics and data. */
export type IndexedHookLog = Readonly<{ address: Address; blockNumber: number; blockHash: Hex; transactionHash: Hex; logIndex: number
  topics: readonly Hex[]; data: Hex }>

function decodeHookLogs(logs: readonly IndexedHookLog[], hooks: readonly { hook: Hook; address: Address }[]): RawLog[] {
  return logs.flatMap(log => {
    const hook = hooks.find(h => isAddressEqual(h.address, log.address))
    if (!hook) return []
    try {
      const d = decodeEventLog({ abi: (hook.hook === 'A' ? abi.hookA : abi.hookB) as Abi, data: log.data,
        topics: log.topics as [Hex, ...Hex[]], strict: true }) as unknown as { eventName: string; args: Record<string, unknown> }
      return [{ address: log.address, blockNumber: BigInt(log.blockNumber), blockHash: log.blockHash, transactionHash: log.transactionHash,
        logIndex: log.logIndex, eventName: d.eventName, args: d.args }]
    } catch {
      return []
    }
  })
}

/** Unique commitment identity: chain, hook address and quote ID. A quote ID alone repeats across hooks. */
export const commitmentKey = (chainId: number, hookAddress: Address, quoteId: bigint) =>
  `${chainId}:${hookAddress.toLowerCase()}:${quoteId}`

export type CommitmentStatus = 'open' | 'expired' | 'reserved' | 'reservation-expired' | 'settled' | 'unverified'

/** Classifies the snapshot state of a commitment (shard states: 0 none, 1 reserved, 2 filled). */
export function classifyLive02Commitment(state: number, deadline: bigint, timestamp: bigint): CommitmentStatus {
  if (state === 2) return timestamp > deadline ? 'expired' : 'open'
  if (state === 1) return timestamp > deadline ? 'reservation-expired' : 'reserved'
  return 'settled'
}

export type DiscoveredCommitment = Readonly<{
  key: string; chainId: number; release: Release; hook: Hook; hookAddress: Address; quoteId: bigint
  opened: Readonly<{ transactionHash: Hex; blockNumber: bigint; blockHash: Hex; timestamp: bigint; confirmations: bigint
    fundedOut: bigint; counterIn: bigint }>
  status: CommitmentStatus
  commitment: Readonly<{ state: number; funded: bigint; counterInventory: bigint; funders: bigint; deadline: bigint }> | null
  settlement: Readonly<{ kind: 'recycled'; transactionHash: Hex; blockNumber: bigint }> | Readonly<{ kind: 'cleared' }> | null
  error: string | null
}>

/**
 * Discovers the commitments `account` opened, in both releases, from the deployment's first event block to `toBlock`
 * (default: latest), and checks each against `commitmentOf` at that block.
 *
 * - Logs are deduplicated. Every log's block hash is checked against the canonical block; logs from a replaced block are
 *   dropped and the result is marked incomplete. Logs newer than `confirmations` blocks are kept and counted.
 * - The sender of each opening transaction is read with `getTransaction`. A failed read marks the result incomplete.
 * - A settled commitment is labelled `recycled` when a hook `Recycled` log for it exists. Otherwise it is `cleared`:
 *   recovery and lapse emit no event, so they cannot be told apart from logs.
 * - `complete` is true only when every range was read, no log was replaced and every sender was read. Even then the
 *   result covers only transactions sent directly from `account`.
 * - `history` supplies hook logs already collected (raw `topics`/`data`, for example from the log index), the ranges
 *   they do not cover (`gaps`) and senders already read. No log scan is made; the snapshot is read at `history.toBlock`.
 *   `history.headers` may supply canonical headers of finalized blocks (the log index keeps those after checking them);
 *   a log's block found there is not read again. Every other block, including any newer than finality, is read from the
 *   chain as above. Only pass headers whose block is final: they replace the reorganization check for that block.
 */
export async function discoverLive02Commitments(r: Router02, account: Address,
  { fromBlock, toBlock, confirmations = 2n, chunk, minChunk, history }: {
    fromBlock?: bigint; toBlock?: bigint; confirmations?: bigint; chunk?: bigint; minChunk?: bigint
    history?: Readonly<{ toBlock: bigint; gaps: readonly DiscoveryGap[]; logs: readonly IndexedHookLog[]
      senders?: ReadonlyMap<Hex, Address>; headers?: ReadonlyMap<bigint, Readonly<{ hash: Hex; timestamp: bigint }>> }> } = {}) {
  const client = r.replacement.client
  const chainId = r.manifest.chainId
  if (history && toBlock !== undefined && toBlock !== history.toBlock) throw Error('History and snapshot blocks differ')
  const tip = history?.toBlock ?? toBlock ?? await client.getBlockNumber({ cacheTime: 0 })
  const snapshot = await client.getBlock({ blockNumber: tip })
  if (snapshot.hash === null) throw Error('Snapshot block is unavailable')
  const start = fromBlock ?? BigInt(r.replacement.manifest.eventStartBlock)
  const hooks = RELEASES.flatMap(release => (['A', 'B'] as const).map(hook => ({ release, hook,
    address: r[release].manifest.contracts[hook === 'A' ? 'hookA' : 'hookB'].address })))
  const hookOf = (address: Address) => hooks.find(h => isAddressEqual(h.address, address))
  const scan = history
    ? { logs: decodeHookLogs(history.logs, hooks).filter(log => log.blockNumber !== null && log.blockNumber <= tip),
      gaps: history.gaps, requests: 0 }
    : await scanLive02HookLogs(client, hooks.map(h => h.address), start, tip, { chunk, minChunk })
  const unique = dedupeLive02Logs(scan.logs).filter(log => hookOf(log.address) && log.blockNumber !== null)

  // Canonical-chain check: one header per distinct block that produced a log.
  const numbers = [...new Set(unique.map(log => log.blockNumber!))]
  const headers = new Map<bigint, { hash: Hex | null; timestamp: bigint } | null>()
  await Promise.all(numbers.map(async n => {
    const final = history?.headers?.get(n)
    if (final) return void headers.set(n, final)
    try { headers.set(n, await client.getBlock({ blockNumber: n })) } catch { headers.set(n, null) }
  }))
  let reorged = 0
  let unreadBlocks = 0
  const canonical = unique.filter(log => {
    const header = headers.get(log.blockNumber!)
    if (!header) { unreadBlocks++; return false }
    if (header.hash !== log.blockHash) { reorged++; return false }
    return true
  })

  const opens = canonical.filter(log => log.eventName === 'Routed' || log.eventName === 'Sold')
  const recycles = canonical.filter(log => log.eventName === 'Recycled')
  const senders = new Map<Hex, Address | null>()
  await Promise.all([...new Set(opens.map(log => log.transactionHash!))].map(async hash => {
    const known = history?.senders?.get(hash)
    if (known) { senders.set(hash, known); return }
    try {
      const tx = await client.getTransaction({ hash })
      senders.set(hash, tx.hash === hash ? tx.from : null)
    } catch { senders.set(hash, null) }
  }))
  const unreadSenders = [...senders.values()].filter(sender => sender === null).length
  const mine = opens.filter(log => { const from = senders.get(log.transactionHash!); return from && isAddressEqual(from, account) })

  const items: DiscoveredCommitment[] = await Promise.all(mine.map(async log => {
    const { release, hook, address } = hookOf(log.address)!
    const args = log.args as { k: bigint; q: bigint; a?: bigint; aIn?: bigint }
    const quoteId = args.k
    const header = headers.get(log.blockNumber!)!
    const recycled = recycles.find(r2 => isAddressEqual(r2.address, address) && (r2.args as { k: bigint }).k === quoteId)
    const base = { key: commitmentKey(chainId, address, quoteId), chainId, release, hook, hookAddress: address, quoteId,
      opened: { transactionHash: log.transactionHash!, blockNumber: log.blockNumber!, blockHash: log.blockHash!,
        timestamp: header.timestamp, confirmations: tip - log.blockNumber! + 1n, fundedOut: args.q, counterIn: (args.a ?? args.aIn)! } }
    try {
      const [state, funded, , counterInventory, funders, deadline] = await client.readContract({
        address: r[release].manifest.contracts.shard.address, abi: abi.shard, functionName: 'commitmentOf',
        args: [address, quoteId], blockNumber: tip,
      }) as readonly [number, bigint, bigint, bigint, bigint, bigint]
      const status = classifyLive02Commitment(state, deadline, snapshot.timestamp)
      return { ...base, status, commitment: { state, funded, counterInventory, funders, deadline },
        settlement: status !== 'settled' ? null : recycled
          ? { kind: 'recycled' as const, transactionHash: recycled.transactionHash!, blockNumber: recycled.blockNumber! }
          : { kind: 'cleared' as const }, error: null }
    } catch (error) {
      return { ...base, status: 'unverified' as const, commitment: null, settlement: null,
        error: (error as Error).message?.split('\n')[0] ?? 'Read failed' }
    }
  }))
  items.sort((x, y) => Number(y.opened.blockNumber - x.opened.blockNumber) || x.key.localeCompare(y.key))
  return {
    account, chainId, fromBlock: start, toBlock: tip, snapshotBlock: { number: tip, hash: snapshot.hash, timestamp: snapshot.timestamp },
    complete: scan.gaps.length === 0 && reorged === 0 && unreadBlocks === 0 && unreadSenders === 0,
    gaps: scan.gaps, reorged, unreadBlocks, unreadSenders, requests: scan.requests,
    unconfirmed: items.filter(item => item.opened.confirmations < confirmations).length,
    items,
  }
}
