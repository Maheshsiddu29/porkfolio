import { encodeAbiParameters, isAddressEqual, type Address, type Hex } from 'viem'
import {
  type Porkfolio, matchesBuild, requireShard, fixedPriceRc1HookAbi, poolSwapTestAbi, routedShardHookAbi, runtimeBuilds,
} from '../src/index.ts'

type PoolKey = { currency0: Address; currency1: Address; fee: number; tickSpacing: number; hooks: Address }

const limits = [4295128740n, 1461446703485210103287273052203988822378723970341n] as const

/** Prepares a local example swap against the pinned v4 test router. */
async function simulate(
  pf: Porkfolio, router: Address, account: Address, key: PoolKey,
  input: Address, amountSpecified: bigint, hookData: Hex, blockNumber: bigint,
) {
  const zeroForOne = isAddressEqual(input, key.currency0)
  return pf.client.simulateContract({
    address: router, abi: poolSwapTestAbi, functionName: 'swap', account, blockNumber,
    args: [
      key, { zeroForOne, amountSpecified, sqrtPriceLimitX96: zeroForOne ? limits[0] : limits[1] },
      { takeClaims: false, settleUsingBurn: false }, hookData,
    ],
  })
}

async function checkRouterAndHook(
  pf: Porkfolio, router: Address, hook: Address, kind: 'routedShardHook' | 'fixedPriceRc1Hook',
) {
  const { client, deployment } = pf
  if (await client.getChainId() !== deployment.chainId) throw Error('RPC chain changed')
  const blockNumber = await client.getBlockNumber({ cacheTime: 0 })
  const [routerCode, hookCode] = await Promise.all([
    client.getCode({ address: router, blockNumber }), client.getCode({ address: hook, blockNumber }),
  ])
  if (!matchesBuild(routerCode, runtimeBuilds.poolSwapTest) || !matchesBuild(hookCode, runtimeBuilds[kind])) {
    throw Error('Unrecognized example router or hook build')
  }
  const routerManager = await client.readContract({
    address: router, abi: poolSwapTestAbi, functionName: 'manager', blockNumber,
  })
  if (!isAddressEqual(routerManager, deployment.poolManager)) throw Error('Example router uses another PoolManager')
  return blockNumber
}

/** Existing RC1 hook mode 0, one caller-named leg. Fixture pool fee is zero and spacing is 60. */
export async function simulateExistingSell(
  pf: Porkfolio, router: Address, account: Address, hook: Address, shard: Address, counterIn: bigint, fundedOut: bigint,
) {
  const blockNumber = await checkRouterAndHook(pf, router, hook, 'routedShardHook')
  await requireShard(pf, shard, blockNumber)
  const r = { address: hook, abi: routedShardHookAbi, blockNumber } as const
  const [manager, factory, u, w] = await Promise.all([
    pf.client.readContract({ ...r, functionName: 'manager' }), pf.client.readContract({ ...r, functionName: 'registry' }),
    pf.client.readContract({ ...r, functionName: 'U' }), pf.client.readContract({ ...r, functionName: 'W' }),
  ])
  if (!isAddressEqual(manager, pf.deployment.poolManager) || !isAddressEqual(factory, pf.deployment.factory) ||
      !isAddressEqual(u, pf.deployment.funded) || !isAddressEqual(w, pf.deployment.counter)) throw Error('Wrong RC1 hook')
  const [currency0, currency1] = BigInt(u) < BigInt(w) ? [u, w] : [w, u]
  const data = encodeAbiParameters([
    { type: 'uint256' }, { type: 'tuple[]', components: [{ name: 'shard', type: 'address' }, { name: 'q', type: 'uint256' }] },
  ], [0n, [{ shard, q: fundedOut }]])
  return simulate(pf, router, account, { currency0, currency1, fee: 0, tickSpacing: 60, hooks: hook },
    w, -counterIn, data, blockNumber)
}

/** Fresh hook order. A zero quote id sells, a nonzero id recycles the specified counter inventory. */
export async function simulateIndependentOrder(
  pf: Porkfolio, router: Address, account: Address, hook: Address,
  order: { quoteId: bigint; counterAmount: bigint; fundedLimit: bigint; deadline: bigint },
) {
  const blockNumber = await checkRouterAndHook(pf, router, hook, 'fixedPriceRc1Hook')
  const h = { address: hook, abi: fixedPriceRc1HookAbi, blockNumber } as const
  const [manager, factory, shard, key] = await Promise.all([
    pf.client.readContract({ ...h, functionName: 'manager' }), pf.client.readContract({ ...h, functionName: 'factory' }),
    pf.client.readContract({ ...h, functionName: 'shard' }), pf.client.readContract({ ...h, functionName: 'poolKey' }),
  ])
  if (!isAddressEqual(manager, pf.deployment.poolManager) || !isAddressEqual(factory, pf.deployment.factory)) {
    throw Error('Wrong RC1 hook')
  }
  await requireShard(pf, shard, blockNumber)
  const data = encodeAbiParameters([{ type: 'uint256' }, { type: 'uint256' }, { type: 'uint256' }],
    [order.quoteId, order.fundedLimit, order.deadline])
  const selling = order.quoteId === 0n
  return simulate(pf, router, account, key, selling ? pf.deployment.counter : pf.deployment.funded,
    selling ? -order.counterAmount : order.counterAmount, data, blockNumber)
}
