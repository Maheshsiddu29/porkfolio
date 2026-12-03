import { BaseError, ContractFunctionRevertedError, decodeErrorResult, decodeEventLog, type Abi, type Hex } from 'viem'
import {
  capitalRouterAbi, customRevertAbi, fixedPriceRc1HookAbi, hooksAbi, lendingSleeveAbi,
  poolManagerAbi, poolSwapTestAbi, routedShardHookAbi, ruleXShardAbi, shardFactoryAbi,
} from './generated/abis.ts'

import { live02Abis } from './generated/live02.ts'

const abis = {
  capitalRouter: capitalRouterAbi, fixedPriceHook: fixedPriceRc1HookAbi, lendingSleeve: lendingSleeveAbi,
  fairRouter: live02Abis.router, fairShardHook: live02Abis.hookA, impactShardHook: live02Abis.hookB,
  priceRiskAdapter: live02Abis.adapter, claimGateway: live02Abis.gateway, live02Shard: live02Abis.shard,
  poolManager: poolManagerAbi, routedShardHook: routedShardHookAbi, ruleXShard: ruleXShardAbi, shardFactory: shardFactoryAbi,
} as const
const errorAbi: Abi = [...Object.values(abis).flat(), ...poolSwapTestAbi, ...hooksAbi, ...customRevertAbi]

export type DecodedError = {
  name: string
  args: readonly unknown[] | undefined
  cause?: DecodedError
}

/** Decodes revert data, including the inner error of a pinned v4 ERC-7751 hook failure. */
export function decodeRevert(input: Hex | BaseError): DecodedError | undefined {
  const raw = typeof input === 'string' ? input : input.walk(e => e instanceof ContractFunctionRevertedError)
  return decode(typeof raw === 'string' ? raw : raw instanceof ContractFunctionRevertedError ? raw.raw : undefined, 0)
}

function decode(raw: Hex | undefined, depth: number): DecodedError | undefined {
  if (!raw || raw === '0x' || depth >= 8) return undefined
  let result: { errorName: string; args: readonly unknown[] | undefined }
  try {
    result = decodeErrorResult({ abi: errorAbi, data: raw })
  } catch {
    return undefined
  }
  const { errorName: name, args } = result
  const cause = name === 'WrappedError' ? decode(args?.[2] as Hex, depth + 1) : undefined
  return cause ? { name, args, cause } : { name, args }
}

/** Decodes one log for the selected contract ABI. The caller selects and verifies the emitting address. */
export function decodeEvent<Kind extends keyof typeof abis>(
  kind: Kind,
  log: { data: Hex; topics: [] | [Hex, ...Hex[]] },
) {
  return decodeEventLog({ abi: abis[kind], data: log.data, topics: log.topics, strict: true })
}
