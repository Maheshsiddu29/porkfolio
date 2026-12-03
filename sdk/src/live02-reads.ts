import { type Address, isAddressEqual, zeroAddress } from 'viem'
import { getCommitment, getLpPosition, getShard } from './queries.ts'
import { live02Abis as abi } from './generated/live02.ts'
import { live02PoolKey, permit2Abi, type Hook, type Live02 } from './live02.ts'

export async function getLive02Shard(pf: Live02, blockNumber?: bigint) {
  blockNumber ??= await pf.client.getBlockNumber({ cacheTime: 0 })
  const m = pf.manifest
  const shard = m.contracts.shard.address
  const router = { address: m.contracts.router.address, abi: abi.router, blockNumber } as const
  const [state, active, position, weight, block] = await Promise.all([
    getShard(pf, shard, blockNumber),
    pf.client.readContract({ ...router, functionName: 'isActive', args: [shard] }),
    pf.client.readContract({ ...router, functionName: 'posOf', args: [shard] }),
    pf.client.readContract({ address: shard, abi: abi.shard, functionName: 'routerWeight', blockNumber }),
    pf.client.getBlock({ blockNumber }),
  ])
  return { ...state, hash: block.hash, timestamp: block.timestamp, pendingCapacity: state.capacityHint - state.active,
    router: { active, position, weight } }
}

/** Enumerates the verified shard's occupied LP slots at the snapshot block. */
export async function getLive02Occupants(pf: Live02, snapshot: Pick<Awaited<ReturnType<typeof getLive02Shard>>,
  'blockNumber' | 'slots'>) {
  const { blockNumber, slots } = snapshot
  if (slots.limit < 1n || slots.limit > BigInt(pf.manifest.params.lpCap) || slots.used > slots.limit) {
    throw Error('Invalid LIVE-02 LP slot bounds')
  }
  const shard = { address: pf.manifest.contracts.shard.address, abi: abi.shard, blockNumber } as const
  const occupants: Address[] = []
  const batch = 8n
  for (let start = 1n; start <= slots.limit && BigInt(occupants.length) < slots.used; start += batch) {
    const length = Number(start + batch - 1n <= slots.limit ? batch : slots.limit - start + 1n)
    const accounts = await Promise.all(Array.from({ length }, (_, i) =>
      pf.client.readContract({ ...shard, functionName: 'lpOf', args: [start + BigInt(i)] })))
    occupants.push(...accounts.filter(lp => !isAddressEqual(lp, zeroAddress)))
  }
  if (BigInt(occupants.length) !== slots.used ||
      new Set(occupants.map(lp => lp.toLowerCase())).size !== occupants.length) {
    throw Error('LIVE-02 LP slots do not reconcile')
  }
  return occupants
}

/** Aggregates original funded exposure and queued claims from the verified shard's occupied LP slots. */
export async function getLive02Capital(pf: Live02, snapshot: Pick<Awaited<ReturnType<typeof getLive02Shard>>,
  'blockNumber' | 'slots'>) {
  const occupants = await getLive02Occupants(pf, snapshot)
  const { blockNumber } = snapshot
  const shard = { address: pf.manifest.contracts.shard.address, abi: abi.shard, blockNumber } as const
  const states = await Promise.all(occupants.map(lp => pf.client.readContract({ ...shard, functionName: 'lpState', args: [lp] })))
  let committedFunded = 0n
  let lockedFunded = 0n
  let lockedCounter = 0n
  for (const [, , lock0, lock1, exposure] of states) {
    committedFunded += exposure
    lockedFunded += lock0
    lockedCounter += lock1
  }
  return { committedFunded, lockedFunded, lockedCounter, blockNumber }
}

export async function getLive02Commitment(pf: Live02, hook: Hook, quoteId: bigint, lp?: Address, blockNumber?: bigint) {
  return getCommitment(pf, pf.manifest.contracts.shard.address, live02PoolKey(pf.manifest, hook).hooks, quoteId, lp, blockNumber)
}

const deposited = abi.shard.find(entry => entry.type === 'event' && entry.name === 'Deposited')!

/** Replays public deposit logs for maturity and simulates the exact redeem from the LP at the same block. */
export async function getLive02Lp(pf: Live02, lp: Address, fraction = 1_000_000n, blockNumber?: bigint) {
  if (fraction < 0n || fraction > 1_000_000n) throw Error('Expected withdrawal fraction in ppm (0 to 1,000,000)')
  blockNumber ??= await pf.client.getBlockNumber({ cacheTime: 0 })
  const shard = pf.manifest.contracts.shard.address
  const readWallet = async (token: typeof pf.manifest.tokens.funded) => {
    const [tokens, claims] = await Promise.all([
      pf.client.readContract({ address: token.address, abi: abi.token, functionName: 'balanceOf', args: [lp], blockNumber }),
      pf.client.readContract({ address: pf.manifest.poolManager.address, abi: abi.claims, functionName: 'balanceOf',
        args: [lp, BigInt(token.claimId)], blockNumber }),
    ])
    return { tokens, claims }
  }
  const [position, block, funded, counter] = await Promise.all([
    getLpPosition(pf, shard, lp, blockNumber),
    pf.client.getBlock({ blockNumber }),
    readWallet(pf.manifest.tokens.funded), readWallet(pf.manifest.tokens.counter),
  ])
  const logs = []
  for (let from = BigInt(pf.manifest.eventStartBlock); from <= blockNumber; from += 2_000n) {
    const end = from + 1_999n
    logs.push(...await pf.client.getLogs({ address: shard, event: deposited, args: { lp }, fromBlock: from,
      toBlock: end < blockNumber ? end : blockNumber, strict: true }))
  }
  const timestamps = new Map([...new Set(logs.map(log => log.blockNumber))].map(number =>
    [number, pf.client.getBlock({ blockNumber: number })]))
  const deposits = await Promise.all(logs.map(async log => {
    const header = await timestamps.get(log.blockNumber)
    if (!header || header.hash !== log.blockHash) throw Error('Deposit block changed or is unavailable')
    const depositedAt = header.timestamp
    return {
      blockNumber: log.blockNumber, transactionHash: log.transactionHash, depositedAt,
      activatesAt: depositedAt + 12n, maturesAt: depositedAt + 86_400n,
      funded: log.args.a0, counter: log.args.a1, mature: block.timestamp >= depositedAt + 86_400n,
    }
  }))
  const eligible = position.index === 0n ? null : (await pf.client.simulateContract({
    address: shard, abi: abi.shard, functionName: 'redeem', account: lp, args: [fraction], blockNumber,
  })).result
  return { ...position, timestamp: block.timestamp, deposits, wallet: { funded, counter },
    pendingFunded: position.pendingTranches === 0n ? 0n : null, withdrawal: eligible === null
    ? { status: 'no-position' as const }
    : { status: 'quoted' as const, fraction, funded: eligible[0], counter: eligible[1] } }
}

export async function getLive02Oracle(pf: Live02, blockNumber?: bigint) {
  blockNumber ??= await pf.client.getBlockNumber({ cacheTime: 0 })
  const [reference, block] = await Promise.all([
    pf.client.readContract({ address: pf.manifest.contracts.adapter.address, abi: abi.adapter,
      functionName: 'currentReference', blockNumber }),
    pf.client.getBlock({ blockNumber }),
  ])
  return { ...reference, blockNumber, timestamp: block.timestamp, validAtBlock: block.timestamp <= reference.validUntil,
    withinHookLimit: reference.uncertaintyPips <= BigInt(pf.manifest.params.maxUncertaintyPips) }
}

/** Converts both assets' physical claims into raw pUSD-equivalent at the verified reference mid. */
export function valueLive02Reserve(manifest: Live02['manifest'], physical: readonly [bigint, bigint],
  oracle: Pick<Awaited<ReturnType<typeof getLive02Oracle>>, 'priceX96' | 'validAtBlock' | 'withinHookLimit'>) {
  if (!oracle.validAtBlock || !oracle.withinHookLimit || oracle.priceX96 <= 0n) return null
  const { currency0 } = live02PoolKey(manifest, 'A')
  const q96 = 1n << 96n
  const counterValue = isAddressEqual(currency0, manifest.tokens.counter.address)
    ? physical[1] * oracle.priceX96 / q96
    : physical[1] * q96 / oracle.priceX96
  return physical[0] + counterValue
}

export async function getLive02SellQuote(pf: Live02, hook: Hook, amount: bigint, blockNumber?: bigint) {
  if (amount <= 0n) throw Error('Quote amount must be positive')
  blockNumber ??= await pf.client.getBlockNumber({ cacheTime: 0 })
  const address = live02PoolKey(pf.manifest, hook).hooks
  const quote = await pf.client.readContract({ address, abi: hook === 'A' ? abi.hookA : abi.hookB,
    functionName: 'sellQuote', args: [amount], blockNumber })
  return hook === 'A'
    ? { hook, kind: 'exact-input' as const, counterIn: amount, fundedOut: quote, blockNumber }
    : { hook, kind: 'exact-output' as const, counterIn: quote, fundedOut: amount, blockNumber }
}

export async function getLive02RecycleQuote(pf: Live02, hook: Hook, quoteId: bigint, blockNumber?: bigint) {
  blockNumber ??= await pf.client.getBlockNumber({ cacheTime: 0 })
  const leg = await getLive02Commitment(pf, hook, quoteId, undefined, blockNumber)
  if (leg.state !== 2) throw Error('Quote has no filled leg on the LIVE-02 shard')
  const fundedIn = hook === 'A'
    ? await pf.client.readContract({ address: leg.hook, abi: abi.hookA, functionName: 'recycleQuote',
      args: [leg.counterInventory], blockNumber })
    : await pf.client.readContract({ address: leg.hook, abi: abi.hookB, functionName: 'recycleQuote',
      args: [leg.counterInventory, leg.funded], blockNumber })
  return { hook, hookAddress: leg.hook, quoteId, fundedIn, counterOut: leg.counterInventory, blockNumber }
}

export async function getLive02Lending(pf: Live02, blockNumber?: bigint) {
  blockNumber ??= await pf.client.getBlockNumber({ cacheTime: 0 })
  const sleeve = await pf.client.readContract({ address: pf.manifest.contracts.shard.address, abi: abi.shard,
    functionName: 'sleeve', blockNumber })
  if (!isAddressEqual(sleeve, zeroAddress)) throw Error('Unexpected lending sleeve on the LIVE-02 shard')
  return { enabled: false as const, sleeve: null, lentCapital: 0n, realizedLendingIncome: 0n, blockNumber }
}

export async function getLive02Allowances(pf: Live02, owner: Address, at?: bigint) {
  const blockNumber = at ?? await pf.client.getBlockNumber({ cacheTime: 0 })
  const m = pf.manifest
  const block = await pf.client.getBlock({ blockNumber })
  const read = async (token: typeof m.tokens.funded) => {
    const [routerAllowances, erc20ToGateway, claimToShard, claimToGateway] = await Promise.all([
      getLive02RouterAllowances(pf.client, m, owner, token.address, blockNumber, block.timestamp),
      pf.client.readContract({ address: token.address, abi: abi.token, functionName: 'allowance',
        args: [owner, m.contracts.gateway.address], blockNumber }),
      pf.client.readContract({ address: m.poolManager.address, abi: abi.claims, functionName: 'allowance',
        args: [owner, m.contracts.shard.address, BigInt(token.claimId)], blockNumber }),
      pf.client.readContract({ address: m.poolManager.address, abi: abi.claims, functionName: 'allowance',
        args: [owner, m.contracts.gateway.address, BigInt(token.claimId)], blockNumber }),
    ])
    return { ...routerAllowances, erc20ToGateway, claimToShard, claimToGateway }
  }
  const [funded, counter] = await Promise.all([read(m.tokens.funded), read(m.tokens.counter)])
  return { funded, counter, blockNumber, timestamp: block.timestamp }
}

/** Reads the two approval layers used by the pinned Universal Router. */
export async function getLive02RouterAllowances(
  client: Live02['client'], m: Live02['manifest'], owner: Address, token: Address, blockNumber: bigint, timestamp: bigint,
) {
  const [erc20ToPermit2, [amount, expiry, nonce]] = await Promise.all([
    client.readContract({ address: token, abi: abi.token, functionName: 'allowance',
      args: [owner, m.permit2.address], blockNumber }),
    client.readContract({ address: m.permit2.address, abi: permit2Abi, functionName: 'allowance',
      args: [owner, token, m.universalRouter.address], blockNumber }),
  ])
  const expiration = BigInt(expiry)
  const cap = erc20ToPermit2 < amount ? erc20ToPermit2 : amount
  return { erc20ToPermit2, permit2ToRouter: { amount, expiration,
    nonce: BigInt(nonce), effectiveAmount: timestamp > expiration ? 0n : cap } }
}
