import { decodeEventLog, isAddressEqual, parseAbi, toFunctionSelector, type Abi, type Address, type Hex } from 'viem'
import { live02Abis as abi } from './generated/live02.ts'
import type { Live02Manifest } from './live02.ts'
import type { BlockHeader, IndexedLog, StreamCoverage, TxInfo } from './live02-index.ts'
import type { Release } from './router02.ts'

/*
 * Pure derivations from indexed logs: decoded events, one account's transaction feed, per-hook trading and funding
 * totals, and the shard's physical claim balances over time.
 *
 * What the logs can and cannot show:
 * - Sales (`Routed` on Hook A, `Sold` on Hook B) and recycles (`Recycled`) are hook events. The trader or recycler is the
 *   transaction sender; a sale sent through a relayer or smart account belongs to that sender, not to the person behind
 *   it, so "this wallet's trades" covers only trades the wallet sent directly.
 * - Recovery (`recover`) and lapse (`lapse`) of a commitment emit no event and move no claims. They cannot be found in
 *   logs; only a receipt the browser itself observed shows them.
 * - A settlement's per-LP result emits no event (see live02-lp-portfolio.ts).
 * - The shard holds its assets as ERC-6909 claims on the PoolManager. Every change of that balance is an ERC-6909
 *   `Transfer` from or to the shard (fills, recycles, deposits, payouts, mints, burns), so the balance at every block is
 *   the running sum of those transfers. That reconstruction is accepted only when both transfer streams are complete and
 *   the sum equals `balanceOf(shard, id)` read at the same block.
 */

export type Token = 'funded' | 'counter'
export type Strategy = 'A' | 'B'
export type HookLabel = Readonly<{ release: Release; strategy: Strategy; address: Address }>

type Base = Readonly<{ id: string; blockNumber: number; blockHash: Hex; transactionHash: Hex; logIndex: number; address: Address }>
export type Live02Event = Base & (
  | Readonly<{ kind: 'deposit'; lp: Address; funded: bigint; counter: bigint }>
  | Readonly<{ kind: 'exit'; lp: Address; funded: bigint; counter: bigint }>
  | Readonly<{ kind: 'displaced'; lp: Address; by: Address; funded: bigint; counter: bigint }>
  | Readonly<{ kind: 'reserved'; hook: Address; quoteId: bigint; funded: bigint }>
  | Readonly<{ kind: 'funded'; hook: Address; quoteId: bigint; funded: bigint; counter: bigint }>
  | Readonly<{ kind: 'lending'; name: string }>
  | Readonly<{ kind: 'sale'; hook: HookLabel; quoteId: bigint; fundedOut: bigint; counterIn: bigint; legs: bigint; visits: bigint }>
  | Readonly<{ kind: 'recycle'; hook: HookLabel; quoteId: bigint; counterOut: bigint; fundedIn: bigint }>
  | Readonly<{ kind: 'claims-minted' | 'claims-redeemed'; owner: Address; to: Address; token: Token | null; amount: bigint }>
  | Readonly<{ kind: 'claims-transfer'; caller: Address; from: Address; to: Address; token: Token | null; amount: bigint }>
  | Readonly<{ kind: 'erc20-approval'; owner: Address; spender: Address; token: Token; amount: bigint }>
  | Readonly<{ kind: 'claims-approval'; owner: Address; spender: Address; token: Token | null; amount: bigint }>
  | Readonly<{ kind: 'claims-operator'; owner: Address; operator: Address; approved: boolean }>
  | Readonly<{ kind: 'permit2-approval'; owner: Address; token: Address; spender: Address; amount: bigint; expiration: bigint }>
  | Readonly<{ kind: 'permit2-permit' | 'permit2-lockdown'; owner: Address; token: Address; spender: Address }>
  | Readonly<{ kind: 'unknown' }>
)

const permit2Events = parseAbi([
  'event Approval(address indexed owner, address indexed token, address indexed spender, uint160 amount, uint48 expiration)',
  'event Permit(address indexed owner, address indexed token, address indexed spender, uint160 amount, uint48 expiration, uint48 nonce)',
  'event Lockdown(address indexed owner, address token, address spender)',
])

function decodeWith(abiItems: Abi, log: IndexedLog) {
  try {
    return decodeEventLog({ abi: abiItems, data: log.data, topics: log.topics as [Hex, ...Hex[]], strict: true }) as unknown as
      { eventName: string; args: Record<string, unknown> }
  } catch {
    return null
  }
}

/** Addresses and labels the decoder needs, from the two release manifests. */
export function live02Labels(replacement: Live02Manifest, legacy: Live02Manifest) {
  const hooks: HookLabel[] = [
    { release: 'replacement', strategy: 'A', address: replacement.contracts.hookA.address },
    { release: 'replacement', strategy: 'B', address: replacement.contracts.hookB.address },
    { release: 'legacy', strategy: 'A', address: legacy.contracts.hookA.address },
    { release: 'legacy', strategy: 'B', address: legacy.contracts.hookB.address },
  ]
  const m = replacement
  return {
    hooks, shard: m.contracts.shard.address, gateway: m.contracts.gateway.address, poolManager: m.poolManager.address,
    permit2: m.permit2.address, universalRouter: m.universalRouter.address,
    tokens: { funded: m.tokens.funded.address, counter: m.tokens.counter.address },
    claimIds: { funded: BigInt(m.tokens.funded.claimId), counter: BigInt(m.tokens.counter.claimId) },
  }
}
export type Live02Labels = ReturnType<typeof live02Labels>

export const hookOf = (labels: Live02Labels, address: Address) => labels.hooks.find(h => isAddressEqual(h.address, address)) ?? null
const tokenOfClaim = (labels: Live02Labels, id: bigint): Token | null =>
  id === labels.claimIds.funded ? 'funded' : id === labels.claimIds.counter ? 'counter' : null

/** Decodes indexed logs by emitting contract. Logs from unexpected contracts or with unknown topics decode as `unknown`. */
export function decodeLive02Logs(labels: Live02Labels, logs: readonly IndexedLog[]): Live02Event[] {
  const seen = new Set<string>()
  const out: Live02Event[] = []
  for (const log of logs) {
    if (seen.has(log.id)) continue
    seen.add(log.id)
    const base: Base = { id: log.id, blockNumber: log.blockNumber, blockHash: log.blockHash, transactionHash: log.transactionHash,
      logIndex: log.logIndex, address: log.address }
    const at = (a: Address) => isAddressEqual(log.address, a)
    let event: Live02Event = { ...base, kind: 'unknown' }
    const hook = hookOf(labels, log.address)
    if (at(labels.shard)) {
      const d = decodeWith(abi.shard as Abi, log)
      const a = d?.args as Record<string, never>
      if (d?.eventName === 'Deposited') event = { ...base, kind: 'deposit', lp: a.lp, funded: a.a0, counter: a.a1 }
      else if (d?.eventName === 'Exited') event = { ...base, kind: 'exit', lp: a.lp, funded: a.p0, counter: a.p1 }
      else if (d?.eventName === 'Displaced') event = { ...base, kind: 'displaced', lp: a.lp, by: a.by, funded: a.p0, counter: a.p1 }
      else if (d?.eventName === 'Reserved') event = { ...base, kind: 'reserved', hook: a.hook, quoteId: a.k, funded: a.q }
      else if (d?.eventName === 'Funded') event = { ...base, kind: 'funded', hook: a.hook, quoteId: a.k, funded: a.q, counter: a.a }
      else if (d) event = { ...base, kind: 'lending', name: d.eventName }
    } else if (hook) {
      const d = decodeWith((hook.strategy === 'A' ? abi.hookA : abi.hookB) as Abi, log)
      const a = d?.args as Record<string, never>
      if (d?.eventName === 'Routed') {
        event = { ...base, kind: 'sale', hook, quoteId: a.k, fundedOut: a.q, counterIn: a.a, legs: a.legs, visits: a.visits }
      } else if (d?.eventName === 'Sold') {
        event = { ...base, kind: 'sale', hook, quoteId: a.k, fundedOut: a.q, counterIn: a.aIn, legs: a.legs, visits: a.visits }
      } else if (d?.eventName === 'Recycled') {
        event = { ...base, kind: 'recycle', hook, quoteId: a.k, counterOut: a.aOut, fundedIn: a.bIn }
      }
    } else if (at(labels.gateway)) {
      const d = decodeWith(abi.gateway as Abi, log)
      const a = d?.args as Record<string, never>
      if (d?.eventName === 'ClaimsMinted' || d?.eventName === 'ClaimsRedeemed') {
        event = { ...base, kind: d.eventName === 'ClaimsMinted' ? 'claims-minted' : 'claims-redeemed', owner: a.owner, to: a.to,
          token: tokenOfClaim(labels, a.id), amount: a.amount }
      }
    } else if (at(labels.poolManager)) {
      const d = decodeWith(abi.claims as Abi, log)
      const a = d?.args as Record<string, never>
      if (d?.eventName === 'Transfer') {
        event = { ...base, kind: 'claims-transfer', caller: a.caller, from: a.from, to: a.to, token: tokenOfClaim(labels, a.id), amount: a.amount }
      } else if (d?.eventName === 'Approval') {
        event = { ...base, kind: 'claims-approval', owner: a.owner, spender: a.spender, token: tokenOfClaim(labels, a.id), amount: a.amount }
      } else if (d?.eventName === 'OperatorSet') {
        event = { ...base, kind: 'claims-operator', owner: a.owner, operator: a.operator, approved: a.approved }
      }
    } else if (at(labels.tokens.funded) || at(labels.tokens.counter)) {
      const d = decodeWith(abi.token as Abi, log)
      const a = d?.args as Record<string, never>
      if (d?.eventName === 'Approval') {
        event = { ...base, kind: 'erc20-approval', owner: a.owner, spender: a.spender,
          token: at(labels.tokens.funded) ? 'funded' : 'counter', amount: a.amount }
      }
    } else if (at(labels.permit2)) {
      const d = decodeWith(permit2Events, log)
      const a = d?.args as Record<string, never>
      if (d?.eventName === 'Approval') {
        event = { ...base, kind: 'permit2-approval', owner: a.owner, token: a.token, spender: a.spender, amount: a.amount, expiration: a.expiration }
      } else if (d?.eventName === 'Permit' || d?.eventName === 'Lockdown') {
        event = { ...base, kind: d.eventName === 'Permit' ? 'permit2-permit' : 'permit2-lockdown', owner: a.owner, token: a.token, spender: a.spender }
      }
    }
    out.push(event)
  }
  return out.sort((x, y) => x.blockNumber - y.blockNumber || x.logIndex - y.logIndex)
}

// ------------------------------------------------------------------ activity feed

export type ActivityType = 'swap' | 'recycle' | 'deposit' | 'withdrawal' | 'payout' | 'approval' | 'conversion' | 'recovery' | 'other'
export type ActivityAmount = Readonly<{ token: Token; amount: bigint; direction: 'in' | 'out' | 'allowance' }>
export type ActivityRow = Readonly<{
  hash: Hex; blockNumber: number; timestamp: number | null; type: ActivityType; title: string
  hook: HookLabel | null; quoteId: bigint | null; amounts: readonly ActivityAmount[]; details: readonly string[]
  /** `chain`: found in indexed logs (the transaction succeeded). Logs exist only for successful transactions. */
  source: 'chain'
  /** Above the finalized block when indexed; it could still be reorganized away. */
  final: boolean
  /** How the account is involved: it sent the transaction, or an event names it (for example a payout someone else triggered). */
  role: 'sender' | 'subject'
}>

const SELECTORS = {
  complete: toFunctionSelector('complete(uint256)'),
  claimOwed: toFunctionSelector('claimOwed()'),
  release: toFunctionSelector('release(address,uint256,address)'),
}

/**
 * One row per transaction that involves `account`, newest first. A transaction involves the account when the account
 * sent it (sales and recycles need the sender, from `txs`) or when an event names it: its deposit, exit, displacement,
 * claim payout, claim conversion or approval. Transactions whose sender could not be read are counted in `unreadSenders`
 * and only appear if an event names the account.
 */
export function live02Activity(labels: Live02Labels, events: readonly Live02Event[], account: Address,
  { txs, headers, finalized }: { txs: ReadonlyMap<Hex, TxInfo>; headers: ReadonlyMap<number, BlockHeader>; finalized: number }) {
  const me = (a: Address | undefined) => !!a && isAddressEqual(a, account)
  const byTx = new Map<Hex, Live02Event[]>()
  for (const e of events) byTx.set(e.transactionHash, [...(byTx.get(e.transactionHash) ?? []), e])
  const rows: ActivityRow[] = []
  let unreadSenders = 0
  for (const [hash, list] of byTx) {
    const tx = txs.get(hash)
    const needsSender = list.some(e => e.kind === 'sale' || e.kind === 'recycle')
    if (needsSender && !tx) unreadSenders++
    const sender = !!tx && me(tx.from)
    const names = list.some(e => ('lp' in e && me(e.lp)) || ('by' in e && me(e.by)) || ('owner' in e && me(e.owner)) ||
      (e.kind === 'claims-transfer' && isAddressEqual(e.from, labels.shard) && me(e.to)))
    if (!sender && !names) continue
    const row = classify(labels, list, account, tx)
    if (!row) continue
    const block = list[0].blockNumber
    rows.push({ ...row, hash, blockNumber: block, timestamp: headers.get(block)?.timestamp ?? null, source: 'chain',
      final: block <= finalized, role: sender ? 'sender' : 'subject' })
  }
  rows.sort((a, b) => b.blockNumber - a.blockNumber || (a.hash < b.hash ? -1 : 1))
  return { rows, unreadSenders }
}

const strategyName = (h: HookLabel) => `Hook ${h.strategy}`

function classify(labels: Live02Labels, list: readonly Live02Event[], account: Address, tx: TxInfo | undefined):
  Omit<ActivityRow, 'hash' | 'blockNumber' | 'timestamp' | 'source' | 'final' | 'role'> | null {
  const me = (a: Address) => isAddressEqual(a, account)
  const find = <K extends Live02Event['kind']>(kind: K) => list.find(e => e.kind === kind) as Extract<Live02Event, { kind: K }> | undefined
  const payouts = list.filter((e): e is Extract<Live02Event, { kind: 'claims-transfer' }> => e.kind === 'claims-transfer' &&
    isAddressEqual(e.from, labels.shard) && me(e.to) && e.token !== null)
  const paid = payouts.map(p => ({ token: p.token!, amount: p.amount, direction: 'in' as const }))
  const sale = find('sale')
  if (sale && tx && me(tx.from)) {
    return { type: 'swap', title: `Sold pETH for pUSD`, hook: sale.hook, quoteId: sale.quoteId,
      amounts: [{ token: 'counter', amount: sale.counterIn, direction: 'out' }, { token: 'funded', amount: sale.fundedOut, direction: 'in' }],
      details: [`${strategyName(sale.hook)} · ${sale.hook.release} release · opened commitment #${sale.quoteId}`,
        `Routed over ${sale.legs} shard leg${sale.legs === 1n ? '' : 's'}`] }
  }
  const recycle = find('recycle')
  if (recycle && tx && me(tx.from)) {
    return { type: 'recycle', title: `Recycled commitment #${recycle.quoteId}`, hook: recycle.hook, quoteId: recycle.quoteId,
      amounts: [{ token: 'funded', amount: recycle.fundedIn, direction: 'out' }, { token: 'counter', amount: recycle.counterOut, direction: 'in' }],
      details: [`${strategyName(recycle.hook)} · ${recycle.hook.release} release · settled to its original funders`] }
  }
  const deposit = list.find(e => e.kind === 'deposit' && me(e.lp)) as Extract<Live02Event, { kind: 'deposit' }> | undefined
  if (deposit) {
    const displaced = list.find(e => e.kind === 'displaced' && me(e.by)) as Extract<Live02Event, { kind: 'displaced' }> | undefined
    return { type: 'deposit', title: 'Deposited to the shared reserve', hook: null, quoteId: null,
      amounts: [{ token: 'funded', amount: deposit.funded, direction: 'out' }, { token: 'counter', amount: deposit.counter, direction: 'out' }]
        .filter(a => a.amount > 0n) as ActivityAmount[],
      details: displaced ? [`Took the slot of ${displaced.lp} (the shard was full)`] : [] }
  }
  const exit = list.find(e => e.kind === 'exit' && me(e.lp)) as Extract<Live02Event, { kind: 'exit' }> | undefined
  if (exit) {
    return { type: 'withdrawal', title: 'Withdrew from the shared reserve', hook: null, quoteId: null,
      amounts: ([{ token: 'funded', amount: exit.funded, direction: 'in' }, { token: 'counter', amount: exit.counter, direction: 'in' }] as ActivityAmount[])
        .filter(a => a.amount > 0n), details: ['Paid as ERC-6909 claims'] }
  }
  const displaced = list.find(e => e.kind === 'displaced' && me(e.lp)) as Extract<Live02Event, { kind: 'displaced' }> | undefined
  if (displaced) {
    return { type: 'payout', title: 'Displaced from a full shard', hook: null, quoteId: null, amounts: paid.length ? paid :
      ([{ token: 'funded', amount: displaced.funded, direction: 'in' }, { token: 'counter', amount: displaced.counter, direction: 'in' }] as ActivityAmount[])
        .filter(a => a.amount > 0n), details: [`Another LP (${displaced.by}) took the slot; the free balance was paid out`] }
  }
  if (payouts.length) {
    const viaShard = !!tx?.to && isAddressEqual(tx.to, labels.shard)
    const title = viaShard && tx?.selector === SELECTORS.complete ? 'Queued exit paid'
      : viaShard && tx?.selector === SELECTORS.claimOwed ? 'Leaver payment claimed'
      : 'Payout from the shared reserve'
    return { type: 'payout', title, hook: null, quoteId: null, amounts: paid, details: tx ? [] : ['Transaction details could not be read'] }
  }
  type Conversion = Extract<Live02Event, { kind: 'claims-minted' | 'claims-redeemed' }>
  const minted = list.find(e => e.kind === 'claims-minted' && me(e.owner)) as Conversion | undefined
  const redeemed = list.find(e => e.kind === 'claims-redeemed' && me(e.owner)) as Conversion | undefined
  if (redeemed?.token) {
    return { type: 'conversion', title: `Converted claims to ${redeemed.token === 'funded' ? 'pUSD' : 'pETH'}`, hook: null, quoteId: null,
      amounts: [{ token: redeemed.token, amount: redeemed.amount, direction: 'in' }], details: [] }
  }
  if (minted?.token) {
    return { type: 'conversion', title: `Converted ${minted.token === 'funded' ? 'pUSD' : 'pETH'} to claims`, hook: null, quoteId: null,
      amounts: [{ token: minted.token, amount: minted.amount, direction: 'out' }], details: [] }
  }
  type Approval = Extract<Live02Event, { kind: 'erc20-approval' | 'claims-approval' | 'claims-operator' | 'permit2-approval'
    | 'permit2-permit' | 'permit2-lockdown' }>
  const approvals = list.filter((e): e is Approval => ['erc20-approval', 'claims-approval', 'claims-operator', 'permit2-approval',
    'permit2-permit', 'permit2-lockdown'].includes(e.kind) && me((e as Approval).owner))
  if (approvals.length) {
    const a = approvals[0]
    const spender = (x: Address) => isAddressEqual(x, labels.permit2) ? 'Permit2' : isAddressEqual(x, labels.gateway) ? 'the claim gateway'
      : isAddressEqual(x, labels.shard) ? 'the shard' : isAddressEqual(x, labels.universalRouter) ? 'the Universal Router' : x
    const symbol = (t: Token | null) => t === 'funded' ? 'pUSD' : t === 'counter' ? 'pETH' : 'another token'
    const tokenOfAddress = (t: Address): Token | null => isAddressEqual(t, labels.tokens.funded) ? 'funded'
      : isAddressEqual(t, labels.tokens.counter) ? 'counter' : null
    if (a.kind === 'erc20-approval') {
      return { type: 'approval', title: `Approve ${symbol(a.token)} for ${spender(a.spender)}`, hook: null, quoteId: null,
        amounts: [{ token: a.token, amount: a.amount, direction: 'allowance' }], details: [] }
    }
    if (a.kind === 'claims-approval') {
      return { type: 'approval', title: `Approve ${symbol(a.token)} claims for ${spender(a.spender)}`, hook: null, quoteId: null,
        amounts: a.token ? [{ token: a.token, amount: a.amount, direction: 'allowance' }] : [], details: [] }
    }
    if (a.kind === 'permit2-approval') {
      const token = tokenOfAddress(a.token)
      if (!token) return null
      return { type: 'approval', title: `Authorize ${symbol(token)} trading`, hook: null, quoteId: null,
        amounts: [{ token, amount: a.amount, direction: 'allowance' }],
        details: [`Permit2 allowance for ${spender(a.spender)}, expiring at Unix time ${a.expiration}`] }
    }
    if (a.kind === 'claims-operator') {
      return { type: 'approval', title: `${a.approved ? 'Grant' : 'Revoke'} claims operator ${spender(a.operator)}`, hook: null,
        quoteId: null, amounts: [], details: [] }
    }
    const token = tokenOfAddress(a.token)
    if (!token) return null
    return { type: 'approval', title: a.kind === 'permit2-permit' ? `Permit2 signature for ${symbol(token)}` : `Permit2 lockdown of ${symbol(token)}`,
      hook: null, quoteId: null, amounts: [], details: [] }
  }
  return null
}

// ------------------------------------------------------------------ per-hook analytics

export type HookTotals = {
  hook: HookLabel
  sales: { count: number; fundedOut: bigint; counterIn: bigint }
  reserved: { count: number; funded: bigint }
  filled: { count: number; funded: bigint; counter: bigint }
  recycles: { count: number; fundedIn: bigint; counterOut: bigint }
  quoteIds: Set<string>
}

/**
 * Trading, funding and recycle totals per hook from `since` (Unix seconds, inclusive; null = all indexed history).
 * Quote IDs are hook-local: #2 on Hook A and #2 on Hook B are different commitments, so every total is keyed by hook
 * address. Amounts are raw token units and are never added across tokens.
 */
export function live02HookTotals(labels: Live02Labels, events: readonly Live02Event[], headers: ReadonlyMap<number, BlockHeader>,
  since: number | null = null) {
  const totals = new Map<string, HookTotals>(labels.hooks.map(h => [h.address.toLowerCase(), {
    hook: h, sales: { count: 0, fundedOut: 0n, counterIn: 0n }, reserved: { count: 0, funded: 0n },
    filled: { count: 0, funded: 0n, counter: 0n }, recycles: { count: 0, fundedIn: 0n, counterOut: 0n }, quoteIds: new Set<string>() }]))
  let undated = 0
  for (const e of events) {
    if (since !== null) {
      const t = headers.get(e.blockNumber)?.timestamp
      if (t === undefined) { undated++; continue }
      if (t < since) continue
    }
    const key = (e.kind === 'sale' || e.kind === 'recycle') ? e.hook.address.toLowerCase()
      : (e.kind === 'reserved' || e.kind === 'funded') ? e.hook.toLowerCase() : null
    const t = key ? totals.get(key) : undefined
    if (!t) continue
    if (e.kind === 'sale') {
      t.sales.count++
      t.sales.fundedOut += e.fundedOut
      t.sales.counterIn += e.counterIn
      t.quoteIds.add(String(e.quoteId))
    } else if (e.kind === 'recycle') {
      t.recycles.count++
      t.recycles.fundedIn += e.fundedIn
      t.recycles.counterOut += e.counterOut
    } else if (e.kind === 'reserved') {
      t.reserved.count++
      t.reserved.funded += e.funded
    } else if (e.kind === 'funded') {
      t.filled.count++
      t.filled.funded += e.funded
      t.filled.counter += e.counter
    }
  }
  return { hooks: [...totals.values()], undated }
}

/** Sales per time bucket and hook strategy, for charts. Buckets are [start, start + size) in Unix seconds. */
export function live02SalesSeries(events: readonly Live02Event[], headers: ReadonlyMap<number, BlockHeader>,
  { from, to, bucket }: { from: number; to: number; bucket: number }) {
  if (bucket <= 0 || to < from) throw Error('Invalid series range')
  const n = Math.floor((to - from) / bucket) + 1
  const buckets = Array.from({ length: n }, (_, i) => ({ start: from + i * bucket,
    A: { count: 0, fundedOut: 0n }, B: { count: 0, fundedOut: 0n } }))
  for (const e of events) {
    if (e.kind !== 'sale') continue
    const t = headers.get(e.blockNumber)?.timestamp
    if (t === undefined || t < from || t > to) continue
    const b = buckets[Math.floor((t - from) / bucket)][e.hook.strategy]
    b.count++
    b.fundedOut += e.fundedOut
  }
  return buckets
}

// ------------------------------------------------------------------ reserve balances over time

export type ReservePoint = Readonly<{ blockNumber: number; timestamp: number | null; funded: bigint; counter: bigint }>

/**
 * The shard's physical claim balances after every block that changed them, from ERC-6909 transfers. `onchain` is
 * `balanceOf(shard, id)` per token at `atBlock`. Returns `verified: true` only when both streams are complete through
 * `atBlock` and the reconstructed balances equal `onchain` exactly; otherwise the series must not be shown as history.
 *
 * Why the endpoint check is enough: balances change only through these transfers, so the reconstruction equals the true
 * balance at every block exactly when no transfer is missing and the balance before the first scanned block was zero.
 * With complete coverage, a non-zero starting balance would make the endpoint differ by that amount.
 */
export function live02ReserveSeries(labels: Live02Labels, events: readonly Live02Event[], headers: ReadonlyMap<number, BlockHeader>,
  { atBlock, onchain, coverage }: { atBlock: number; onchain: Readonly<{ funded: bigint; counter: bigint }>
    coverage: readonly Pick<StreamCoverage, 'name' | 'missing' | 'startBlock'>[] }) {
  const streams = coverage.filter(c => c.name === 'claims-in' || c.name === 'claims-out')
  const covered = streams.length === 2 && streams.every(c => c.missing.every(([a]) => a > atBlock))
  const balance = { funded: 0n, counter: 0n }
  const points: ReservePoint[] = []
  let negative = false
  for (const e of events) {
    if (e.kind !== 'claims-transfer' || !e.token || e.blockNumber > atBlock) continue
    const out = isAddressEqual(e.from, labels.shard)
    const into = isAddressEqual(e.to, labels.shard)
    if (out === into) continue
    balance[e.token] += into ? e.amount : -e.amount
    if (balance[e.token] < 0n) negative = true
    const last = points[points.length - 1]
    const point = { blockNumber: e.blockNumber, timestamp: headers.get(e.blockNumber)?.timestamp ?? null, ...balance }
    if (last?.blockNumber === e.blockNumber) points[points.length - 1] = point
    else points.push(point)
  }
  const matches = balance.funded === onchain.funded && balance.counter === onchain.counter
  return { points, reconstructed: { ...balance }, onchain, atBlock, covered, matches,
    verified: covered && matches && !negative && points.every(p => p.timestamp !== null) }
}

/** Shard events in the shape `getLive02LpPortfolio` reads (viem-decoded logs), from indexed logs. */
export function live02PortfolioLogs(labels: Live02Labels, logs: readonly IndexedLog[]) {
  const shardLogs: unknown[] = []
  const payoutLogs: unknown[] = []
  for (const log of logs) {
    const fromShard = isAddressEqual(log.address, labels.shard)
    const fromManager = isAddressEqual(log.address, labels.poolManager)
    if (!fromShard && !fromManager) continue
    const d = decodeWith((fromShard ? abi.shard : abi.claims) as Abi, log)
    if (!d || (fromManager && (d.eventName !== 'Transfer' || !isAddressEqual(d.args.from as Address, labels.shard)))) continue
    const shaped = { address: log.address, blockNumber: BigInt(log.blockNumber), blockHash: log.blockHash,
      transactionHash: log.transactionHash, logIndex: log.logIndex, eventName: d.eventName, args: d.args }
    ;(fromShard ? shardLogs : payoutLogs).push(shaped)
  }
  return { shardLogs, payoutLogs }
}


