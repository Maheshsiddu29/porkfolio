import { decodeEventLog, encodeFunctionData, isAddressEqual, type Address, type Block, type Hex,
  type TransactionReceipt } from 'viem'
import { live02Abis as abi } from './generated/live02.ts'
import { checkLive02Runtime, live02PoolKey, poolId, type Hook, type Live02 } from './live02.ts'
import { getLive02Commitment, getLive02Occupants, getLive02Oracle, getLive02RecycleQuote, getLive02RouterAllowances,
  getLive02SellQuote, getLive02Shard } from './live02-reads.ts'
import { encodeLive02Trade, type Live02Trade } from './live02-transactions.ts'
import { getLpPosition } from './queries.ts'

export type TradeSelection = { kind: 'sellA' | 'sellB'; amount: bigint } |
  { kind: 'recycle'; hook: Hook; quoteId: bigint }
export type TradeIntent = {
  kind: 'trade'; order: Live02Trade; bps: bigint; quotedInput: bigint; quotedOutput: bigint
}

const scale = 10_000n
export const DEFAULT_TRADE_BPS = 50n
export const MAX_TRADE_BPS = 500n

function checkBps(bps: bigint) {
  if (bps < 0n || bps > MAX_TRADE_BPS) throw Error('Enter slippage from 0 to 500 basis points.')
}

/** Rounds the minimum up and the maximum down so integer rounding cannot widen the entered tolerance. */
export function live02TradeBounds(amount: bigint, bps: bigint) {
  checkBps(bps)
  if (amount <= 0n) throw Error('Quote rounds to zero.')
  return { min: (amount * (scale - bps) + scale - 1n) / scale, max: amount * (scale + bps) / scale }
}

export function live02TradeHook(order: Live02Trade | TradeSelection): Hook {
  return order.kind === 'recycle' ? order.hook : order.kind === 'sellA' ? 'A' : 'B'
}

export function commitmentStatus(state: number, deadline: bigint, timestamp: bigint) {
  if (state === 2) return timestamp > deadline ? 'Expired · still unsettled' : 'Open · filled'
  if (state === 1) return timestamp > deadline ? 'Expired · still reserved' : 'Open · reserved'
  return 'No open commitment · settlement unverified'
}

export async function quoteLive02Trade(pf: Live02, selection: TradeSelection, bps = DEFAULT_TRADE_BPS,
  at?: Block, deadline?: bigint) {
  checkBps(bps)
  const block = at ?? await pf.client.getBlock({ blockTag: 'latest' })
  if (block.number === null || !block.hash) throw Error('Quote block is unavailable.')
  const blockNumber = block.number
  const hook = live02TradeHook(selection)
  const address = live02PoolKey(pf.manifest, hook).hooks
  const [reserve, oracle, leg] = await Promise.all([
    getLive02Shard(pf, blockNumber),
    getLive02Oracle(pf, blockNumber).catch(() => { throw Error('Oracle reference is unavailable.') }),
    selection.kind === 'recycle' ? getLive02Commitment(pf, hook, selection.quoteId, undefined, blockNumber) : null,
  ])
  if (!oracle.validAtBlock || !oracle.withinHookLimit || !oracle.priceX96) throw Error('Oracle reference is stale or uncertain.')
  const expires = deadline ?? block.timestamp + 120n
  if (expires <= block.timestamp) throw Error('The transaction deadline has expired. Get a new quote.')
  if (expires > block.timestamp + 120n) throw Error('Trade deadline exceeds the supported preview window.')
  if (!leg && (reserve.paused || !reserve.router.active ||
      reserve.router.weight < BigInt(pf.manifest.params.minWeight))) throw Error('Shared shard is unavailable for new funding.')
  if (selection.kind === 'sellB' && (selection.amount > reserve.active || selection.amount >= 1n << 96n)) {
    throw Error('Requested pUSD exceeds fundable liquidity or the hook amount limit.')
  }
  if (selection.kind === 'recycle' && leg?.state !== 2) {
    throw Error('Only a filled, unsettled commitment can be recycled.')
  }
  let edge = BigInt(pf.manifest.params.edgeA)
  if (hook === 'B') {
    const q = selection.kind === 'recycle' ? leg!.funded : selection.amount
    const [impactEdge, accepted] = await pf.client.readContract({
      address, abi: abi.hookB, functionName: 'edgeOf', args: [q], blockNumber,
    })
    if (!accepted) throw Error('Trade exceeds Hook B’s size-dependent edge limit.')
    edge = impactEdge
  }
  let input: bigint
  let output: bigint
  let order: Live02Trade
  if (selection.kind === 'recycle') {
    const quote = await getLive02RecycleQuote(pf, hook, selection.quoteId, blockNumber)
    input = quote.fundedIn
    output = quote.counterOut
    order = { kind: 'recycle', hook, quoteId: selection.quoteId, counterOut: output,
      maxFundedIn: live02TradeBounds(input, bps).max, deadline: expires }
  } else {
    const quote = await getLive02SellQuote(pf, hook, selection.amount, blockNumber)
    input = quote.counterIn
    output = quote.fundedOut
    if (output > reserve.active) throw Error('Quoted pUSD exceeds currently fundable liquidity.')
    order = selection.kind === 'sellA'
      ? { kind: 'sellA', counterIn: input, minFundedOut: live02TradeBounds(output, bps).min, deadline: expires }
      : { kind: 'sellB', fundedOut: output, maxCounterIn: live02TradeBounds(input, bps).max, deadline: expires }
  }
  encodeLive02Trade(pf.manifest, order)
  if ((await pf.client.getBlock({ blockNumber })).hash !== block.hash) throw Error('Quote block changed. Try again.')
  const intent: TradeIntent = { kind: 'trade', order, bps, quotedInput: input, quotedOutput: output }
  return { intent, hook, address, pool: poolId(live02PoolKey(pf.manifest, hook)), edge, reserve, oracle, leg, block }
}

export function live02MaximumPayment(order: Live02Trade) {
  if (order.kind === 'sellA') return order.counterIn
  return order.kind === 'sellB' ? order.maxCounterIn : order.maxFundedIn
}

/** Requotes the exact request. Keeps the user's reviewed calldata only while the original bounds remain acceptable. */
export async function validateLive02Trade(pf: Live02, account: Address, intent: TradeIntent, block: Block) {
  const { order, quotedInput, quotedOutput, bps } = intent
  const selection = order.kind === 'recycle' ? order : { kind: order.kind,
    amount: order.kind === 'sellA' ? order.counterIn : order.fundedOut }
  const fresh = await quoteLive02Trade(pf, selection, bps, block, order.deadline)
  const actual = fresh.intent
  const original = order.kind === 'sellA' ? quotedOutput : quotedInput
  const current = order.kind === 'sellA' ? actual.quotedOutput : actual.quotedInput
  const movement = current > original ? current - original : original - current
  const max = live02MaximumPayment(order)
  if (movement * scale > original * bps || actual.quotedInput > max ||
      (order.kind === 'sellA' && actual.quotedOutput < order.minFundedOut) ||
      (order.kind === 'recycle' && actual.quotedOutput !== order.counterOut)) {
    throw Error('Quote changed outside the reviewed bounds. Get a new quote and review it again.')
  }
  const m = pf.manifest
  const token = m.tokens[order.kind === 'recycle' ? 'funded' : 'counter']
  const blockNumber = fresh.reserve.blockNumber
  const contracts = [m.universalRouter, m.permit2, m.poolManager, token,
    m.contracts[fresh.hook === 'A' ? 'hookA' : 'hookB']]
  const [balance, allowances, ...code] = await Promise.all([
    pf.client.readContract({ address: token.address, abi: abi.token, functionName: 'balanceOf', args: [account], blockNumber }),
    getLive02RouterAllowances(pf.client, m, account, token.address, blockNumber, block.timestamp),
    ...contracts.map(({ address }) => pf.client.getCode({ address, blockNumber })),
  ])
  if (contracts.some((entry, index) => !checkLive02Runtime(code[index], entry))) throw Error('Trade runtime fingerprint differs from LIVE-02.')
  if (balance < max) throw Error(`Insufficient ${token.symbol} balance for the reviewed maximum payment.`)
  if (allowances.erc20ToPermit2 < max) throw Error(`Approve ${token.symbol} for Permit2 in Wallet first.`)
  if (allowances.permit2ToRouter.expiration < order.deadline || allowances.permit2ToRouter.effectiveAmount < max) {
    throw Error(`Set the ${token.symbol} Permit2 allowance through the trade deadline in Wallet first.`)
  }
  return fresh
}

type Leg = Awaited<ReturnType<typeof getLive02Commitment>>
type Reserve = Awaited<ReturnType<typeof getLive02Shard>>

async function fundingParts(pf: Live02, hook: Hook, leg: Leg, reserve: Reserve) {
  const holders = await getLive02Occupants(pf, reserve)
  const states = await Promise.all(holders.map(async lp => ({ lp, funded: (await getLive02Commitment(
    pf, hook, leg.quoteId, lp, reserve.blockNumber)).lpPart ?? 0n })))
  const parts = states.filter(x => x.funded > 0n)
  if (BigInt(parts.length) !== leg.funders || parts.reduce((sum, x) => sum + x.funded, 0n) !== leg.funded) return null
  return parts
}

async function settlementParts(pf: Live02, hook: Hook, leg: Leg, before: Reserve, after: Reserve, paid: bigint, asset: 0 | 1) {
  const parts = await fundingParts(pf, hook, leg, before)
  if (!parts || !leg.funded) return null
  const settled = await Promise.all(parts.map(async ({ lp, funded }) => {
    const shard = pf.manifest.contracts.shard.address
    const [start, end] = await Promise.all([
      getLpPosition(pf, shard, lp, before.blockNumber), getLpPosition(pf, shard, lp, after.blockNumber),
    ])
    const delta = (asset === 0 ? end.freeFunded - start.freeFunded : end.freeCounter - start.freeCounter) +
      end.owed[asset] - start.owed[asset]
    const floor = paid * funded / leg.funded
    const remainder = paid * funded % leg.funded
    const extra = delta - floor
    const verified = start.exposedFunded - end.exposedFunded === funded &&
      (extra === 0n || (extra === 1n && remainder > 0n))
    return { lp, funded, received: delta, verified, remainder, extra }
  }))
  if (settled.some(x => !x.verified) || settled.reduce((sum, x) => sum + x.received, 0n) !== paid) return null
  if (settled.some(x => x.extra && settled.some(y => !y.extra && y.remainder > x.remainder))) return null
  // The ABI doesn't expose admission sequence. A tied boundary needs isolated receipt-block deltas.
  const tied = settled.some(x => x.extra && settled.some(y => !y.extra && y.remainder === x.remainder))
  if (tied && (await pf.client.getBlock({ blockNumber: after.blockNumber })).transactions.length !== 1) return null
  return settled.map(({ lp, funded, received }) => ({ lp, funded, received }))
}

function atAddress(receipt: TransactionReceipt, address: Address) {
  return receipt.logs.filter(log => isAddressEqual(log.address, address))
}

function paidThroughManager(pf: Live02, receipt: TransactionReceipt, token: Address, from: Address, to: Address) {
  return atAddress(receipt, token).reduce((sum, log) => {
    try {
      const { args } = decodeEventLog({ ...log, abi: abi.token, eventName: 'Transfer' })
      return isAddressEqual(args.from, from) && isAddressEqual(args.to, to) ? sum + args.amount : sum
    } catch { return sum }
  }, 0n)
}

function hookAmounts(pf: Live02, receipt: TransactionReceipt, hook: Hook, recycle: boolean) {
  const address = live02PoolKey(pf.manifest, hook).hooks
  const events = atAddress(receipt, address).flatMap(log => {
    try {
      if (recycle) {
        const { args } = decodeEventLog({ ...log, abi: hook === 'A' ? abi.hookA : abi.hookB, eventName: 'Recycled' })
        return [{ id: args.k, input: args.bIn, output: args.aOut, legs: 1n }]
      }
      if (hook === 'A') {
        const { args } = decodeEventLog({ ...log, abi: abi.hookA, eventName: 'Routed' })
        return [{ id: args.k, input: args.a, output: args.q, legs: args.legs }]
      }
      const { args } = decodeEventLog({ ...log, abi: abi.hookB, eventName: 'Sold' })
      return [{ id: args.k, input: args.aIn, output: args.q, legs: args.legs }]
    } catch { return [] }
  })
  return events.length === 1 ? events[0] : null
}

/** Reconciles canonical trade effects. The transaction manager separately checks the signed calldata and envelope. */
export async function verifyLive02Trade(pf: Live02, account: Address, intent: TradeIntent, receipt: TransactionReceipt) {
  if (receipt.status !== 'success') return false
  const { order } = intent
  const m = pf.manifest
  const hook = live02TradeHook(order)
  const key = live02PoolKey(m, hook)
  const pool = poolId(key)
  const recycle = order.kind === 'recycle'
  const event = hookAmounts(pf, receipt, hook, recycle)
  if (!event || event.legs !== 1n || event.input <= 0n || event.output <= 0n) return false
  const manager = m.poolManager.address
  const correctPool = atAddress(receipt, manager).some(log => {
    try {
      const { args } = decodeEventLog({ ...log, abi: abi.manager, eventName: 'Swap' })
      return args.id === pool && isAddressEqual(args.sender, m.universalRouter.address)
    } catch { return false }
  })
  const [inToken, outToken] = recycle ? [m.tokens.funded, m.tokens.counter] : [m.tokens.counter, m.tokens.funded]
  if (!correctPool || paidThroughManager(pf, receipt, inToken.address, account, manager) !== event.input ||
      paidThroughManager(pf, receipt, outToken.address, manager, account) !== event.output) return false
  if (order.kind === 'sellA' ? event.input !== order.counterIn || event.output < order.minFundedOut :
    order.kind === 'sellB' ? event.output !== order.fundedOut || event.input > order.maxCounterIn :
      event.id !== order.quoteId || event.output !== order.counterOut || event.input > order.maxFundedIn) return false

  const block = receipt.blockNumber
  const [leg, reserve] = await Promise.all([getLive02Commitment(pf, hook, event.id, undefined, block), getLive02Shard(pf, block)])
  if (reserve.hash !== receipt.blockHash || reserve.physical.some((amount, i) => amount < reserve.backing[i] + reserve.owed[i])) return false
  if (!recycle) {
    const shardFunded = atAddress(receipt, m.contracts.shard.address).some(log => {
      try {
        const { args } = decodeEventLog({ ...log, abi: abi.shard, eventName: 'Funded' })
        return isAddressEqual(args.hook, key.hooks) && args.k === event.id && args.q === event.output && args.a === event.input
      } catch { return false }
    })
    if (!shardFunded || leg.state !== 2 || leg.funded !== event.output || leg.counterInventory !== event.input) return false
    const funders = await fundingParts(pf, hook, leg, reserve).catch(() => null)
    return { ...event, hook, address: key.hooks, pool, status: 'open' as const, reserve, funders, settled: null }
  }
  if (leg.state !== 0 || atAddress(receipt, m.contracts.shard.address).some(log => {
    try { decodeEventLog({ ...log, abi: abi.shard, eventName: 'Funded' }); return true } catch { return false }
  })) return false
  const settled = await (async () => {
    const [previous, oldReserve] = await Promise.all([getLive02Commitment(pf, hook, event.id, undefined, block - 1n),
      getLive02Shard(pf, block - 1n)])
    if (previous.state !== 2 || previous.counterInventory !== event.output) return null
    return settlementParts(pf, hook, previous, oldReserve, reserve, event.input, 0)
  })().catch(() => null)
  return { ...event, hook, address: key.hooks, pool, status: 'recycled' as const, reserve, funders: null, settled }
}

/** Classifies a cleared commitment from a user-supplied canonical settlement receipt. */
export async function proveLive02Settlement(pf: Live02, hook: Hook, quoteId: bigint, hash: Hex) {
  const [receipt, tip] = await Promise.all([pf.client.getTransactionReceipt({ hash }),
    pf.client.getBlockNumber({ cacheTime: 0 })])
  if (receipt.status !== 'success' || tip <= receipt.blockNumber) throw Error('A successful receipt with two confirmations is required.')
  const block = await pf.client.getBlock({ blockNumber: receipt.blockNumber })
  if (block.hash !== receipt.blockHash) throw Error('Settlement receipt is outside the canonical chain.')
  const [before, after] = await Promise.all([
    getLive02Commitment(pf, hook, quoteId, undefined, receipt.blockNumber - 1n),
    getLive02Commitment(pf, hook, quoteId, undefined, receipt.blockNumber),
  ])
  if (before.state !== 2 || after.state !== 0) throw Error('The receipt block does not prove this commitment was settled.')
  const traded = hookAmounts(pf, receipt, hook, true)
  if (traded?.id === quoteId && traded.output === before.counterInventory) return 'Recycled'
  const tx = await pf.client.getTransaction({ hash })
  const target = pf.manifest.contracts.shard.address
  const recover = encodeFunctionData({ abi: abi.shard, functionName: 'recover', args: [before.hook, quoteId] })
  if (tx.to && isAddressEqual(tx.to, target) && tx.input === recover && tx.blockHash === block.hash &&
      block.timestamp > before.deadline) return 'Recovered in kind'
  throw Error('The receipt does not identify a recycle or recovery of this commitment.')
}
