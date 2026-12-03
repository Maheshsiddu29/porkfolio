import { encodeAbiParameters, encodeFunctionData, isAddressEqual, type Address } from 'viem'
import { live02PoolKey, poolKeyParameter, type Hook, type Live02Manifest } from './live02.ts'
import { live02Abis as abi } from './generated/live02.ts'

export type Live02Trade =
  | { kind: 'sellA'; counterIn: bigint; minFundedOut: bigint; deadline: bigint }
  | { kind: 'sellB'; fundedOut: bigint; maxCounterIn: bigint; deadline: bigint }
  | { kind: 'recycle'; hook: Hook; quoteId: bigint; counterOut: bigint; maxFundedIn: bigint; deadline: bigint }

const u256 = { type: 'uint256' } as const
const amounts = [{ type: 'address' }, u256] as const
const arg = { type: 'tuple', components: [
  { ...poolKeyParameter, name: 'poolKey' },
  { type: 'bool', name: 'zeroForOne' },
  { type: 'uint128', name: 'amount' },
  { type: 'uint128', name: 'limit' },
  { type: 'uint256', name: 'minHopPriceX36' },
  { type: 'bytes', name: 'hookData' },
] } as const

/** Encodes LIVE-02's v2.1.2 execute(bytes,bytes[],uint256) transaction. */
export function encodeLive02Trade(m: Live02Manifest, order: Live02Trade) {
  const hook = order.kind === 'recycle' ? order.hook : order.kind === 'sellA' ? 'A' : 'B'
  const key = live02PoolKey(m, hook)
  const recycle = order.kind === 'recycle'
  const exactIn = order.kind === 'sellA'
  const input: Address = recycle ? m.tokens.funded.address : m.tokens.counter.address
  const output: Address = recycle ? m.tokens.counter.address : m.tokens.funded.address
  const [amount, limit] = exactIn ? [order.counterIn, order.minFundedOut]
    : order.kind === 'sellB' ? [order.fundedOut, order.maxCounterIn] : [order.counterOut, order.maxFundedIn]
  if ([amount, limit].some(n => n <= 0n || n >= (1n << 127n))) throw Error('Trade amount outside the v4 signed delta range')
  if (order.deadline <= 0n || order.deadline >= (1n << 256n)) throw Error('Invalid deadline')
  if (order.kind === 'sellB' && amount >= (1n << 96n)) throw Error('Hook B sell amount exceeds uint96')
  if (recycle && (order.quoteId <= 0n || order.quoteId >= (1n << 256n))) throw Error('Invalid quote ID')
  const shards = [m.contracts.shard.address]
  const hookData = exactIn ? encodeAbiParameters([u256], [3n])
    : order.kind === 'sellB' ? encodeAbiParameters([u256, u256, u256], [10n, limit, order.deadline])
    : hook === 'A' ? encodeAbiParameters([u256, u256, { type: 'address[]' }], [1n, order.quoteId, shards])
    : encodeAbiParameters([u256, u256, { type: 'address[]' }, u256, u256], [11n, order.quoteId, shards, limit, order.deadline])
  const params = [
    encodeAbiParameters([arg], [{ poolKey: key, zeroForOne: isAddressEqual(input, key.currency0),
      amount, limit, minHopPriceX36: 0n, hookData }]),
    encodeAbiParameters(amounts, [input, exactIn ? amount : limit]),
    encodeAbiParameters(amounts, [output, exactIn ? limit : amount]),
  ]
  const inputData = encodeAbiParameters([{ type: 'bytes' }, { type: 'bytes[]' }], [exactIn ? '0x060c0f' : '0x080c0f', params])
  return { chainId: m.chainId, to: m.universalRouter.address, value: 0n,
    data: encodeFunctionData({ abi: abi.universalRouter, functionName: 'execute', args: ['0x10', [inputData], order.deadline] }) }
}
