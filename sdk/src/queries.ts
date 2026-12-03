import { type Address } from 'viem'
import { type ShardContext, requireShard } from './connect.ts'
import { poolManagerAbi, ruleXShardAbi, shardFactoryAbi } from './generated/abis.ts'

/** Reserve registry sizes and currencies. RC1 exposes no reserve-wide executable capacity scalar. */
export async function getReserve(pf: ShardContext) {
  const blockNumber = await pf.client.getBlockNumber({ cacheTime: 0 })
  const p = { address: pf.deployment.factory, abi: shardFactoryAbi, blockNumber } as const
  const [shards, hooks] = await Promise.all([
    pf.client.readContract({ ...p, functionName: 'shardCount' }),
    pf.client.readContract({ ...p, functionName: 'hookCount' }),
  ])
  return { funded: pf.deployment.funded, counter: pf.deployment.counter, shards, hooks, blockNumber }
}

/** Reads up to 32 addresses in registry order. A cursor at the end yields an empty page. */
export async function listRegistry(pf: ShardContext, kind: 'shards' | 'hooks', cursor = 0n, limit = 32) {
  if (cursor < 0n || !Number.isInteger(limit) || limit < 1 || limit > 32) throw Error('Invalid registry page')
  const blockNumber = await pf.client.getBlockNumber({ cacheTime: 0 })
  const p = { address: pf.deployment.factory, abi: shardFactoryAbi, blockNumber } as const
  const count = await pf.client.readContract({ ...p, functionName: kind === 'shards' ? 'shardCount' : 'hookCount' })
  const size = cursor >= count ? 0 : Number(count - cursor > BigInt(limit) ? BigInt(limit) : count - cursor)
  const addresses = await Promise.all(Array.from({ length: size }, (_, i) =>
    pf.client.readContract({ ...p, functionName: kind, args: [cursor + BigInt(i)] })))
  return { addresses, next: cursor + BigInt(size) < count ? cursor + BigInt(size) : null, blockNumber }
}

async function atShard(pf: ShardContext, address: Address, blockNumber?: bigint) {
  blockNumber ??= await pf.client.getBlockNumber({ cacheTime: 0 })
  await requireShard(pf, address, blockNumber)
  return { address, abi: ruleXShardAbi, blockNumber } as const
}

/** Active capacity, post-activation hint, LP slots, and physical/accounted balances in [funded, counter] order. */
export async function getShard(pf: ShardContext, shard: Address, blockNumber?: bigint) {
  const p = await atShard(pf, shard, blockNumber)
  const { client, deployment } = pf
  const m = { address: deployment.poolManager, abi: poolManagerAbi, blockNumber: p.blockNumber } as const
  const [active, capacityHint, slots, totals, paused, physical0, physical1] = await Promise.all([
    client.readContract({ ...p, functionName: 'fundable' }),
    client.readContract({ ...p, functionName: 'capacityHint' }),
    client.readContract({ ...p, functionName: 'capacityOf' }),
    client.readContract({ ...p, functionName: 'totals' }),
    client.readContract({ ...p, functionName: 'paused' }),
    client.readContract({ ...m, functionName: 'balanceOf', args: [shard, BigInt(deployment.funded)] }),
    client.readContract({ ...m, functionName: 'balanceOf', args: [shard, BigInt(deployment.counter)] }),
  ])
  const [backing, pools, owed, openCommitments, lpCount] = totals
  return { active, capacityHint, slots: { limit: slots[0], used: slots[1] }, backing, pools, owed, openCommitments,
    lpCount, paused, physical: [physical0, physical1] as const, blockNumber: p.blockNumber }
}

/** Shard-local LP position. All token amounts are raw bigint units. */
export async function getLpPosition(pf: ShardContext, shard: Address, lp: Address, blockNumber?: bigint) {
  const p = await atShard(pf, shard, blockNumber)
  const args = [lp] as const
  const [index, state, lotFloor, pendingTranches, owed] = await Promise.all([
    pf.client.readContract({ ...p, functionName: 'idxOfLp', args }),
    pf.client.readContract({ ...p, functionName: 'lpState', args }),
    pf.client.readContract({ ...p, functionName: 'lotFloor', args }),
    pf.client.readContract({ ...p, functionName: 'pendingTranches', args }),
    pf.client.readContract({ ...p, functionName: 'owedTo', args }),
  ])
  const [freeFunded, freeCounter, lockedFunded, lockedCounter, exposedFunded, leaving] = state
  return { index, freeFunded, freeCounter, lockedFunded, lockedCounter, exposedFunded, leaving, lotFloor,
    pendingTranches, owed, blockNumber: p.blockNumber }
}

/** Looks up the hook-scoped quote and optionally one LP's remaining original-funder part. */
export async function getCommitment(pf: ShardContext, shard: Address, hook: Address, quoteId: bigint, lp?: Address, blockNumber?: bigint) {
  const p = await atShard(pf, shard, blockNumber)
  const args = [hook, quoteId] as const
  const [commitment, lpPart] = await Promise.all([
    pf.client.readContract({ ...p, functionName: 'commitmentOf', args }),
    lp && pf.client.readContract({ ...p, functionName: 'partOf', args: [...args, lp] }),
  ])
  const [state, funded, fundedInventory, counterInventory, funders, deadline] = commitment
  return { hook, quoteId, state, funded, fundedInventory, counterInventory, funders, deadline, lpPart, blockNumber: p.blockNumber }
}

/** Checks hook registration, curator mask, new-reservation pause and advisory active capacity at one block. */
export async function getHookAdmission(pf: ShardContext, shard: Address, hook: Address) {
  const p = await atShard(pf, shard)
  const [id, paused, all, mask] = await Promise.all([
    pf.client.readContract({ address: pf.deployment.factory, abi: shardFactoryAbi, blockNumber: p.blockNumber,
      functionName: 'hookIdOf', args: [hook] }),
    pf.client.readContract({ ...p, functionName: 'paused' }),
    pf.client.readContract({ ...p, functionName: 'acceptAll' }),
    pf.client.readContract({ ...p, functionName: 'acceptMask' }),
  ])
  const accepted = id !== 0 && (all || ((mask >> BigInt(id)) & 1n) === 1n)
  const admitsNew = accepted && !paused
  const active = admitsNew ? await pf.client.readContract({ ...p, functionName: 'fundable' }) : 0n
  return { id, accepted, paused, admitsNew, active, blockNumber: p.blockNumber }
}
