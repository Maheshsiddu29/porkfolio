import {
  concatHex, getAddress, isAddress, isAddressEqual, isHex, keccak256, zeroAddress,
  type Address, type Hex, type PublicClient,
} from 'viem'
import { RC1_SOURCE_REVISION, ruleXShardAbi, runtimeBuilds, shardFactoryAbi } from './generated/abis.ts'

/** Addresses and code hash from the operator's own local fixture or pinned fork. */
export type DeploymentManifest = Readonly<{
  schema: 'porkfolio-deployment/1'
  protocol: 'rc1'
  sourceRevision: typeof RC1_SOURCE_REVISION
  chainId: number
  factory: Address
  implementation: Address
  poolManager: Address
  poolManagerCodeHash: Hex
  funded: Address
  counter: Address
} & ({
  environment: 'anvil'
  fork?: never
} | {
  environment: 'anvil-fork'
  fork: { readonly blockNumber: string; readonly blockHash: Hex }
})>

export type Porkfolio = Readonly<{ client: PublicClient; deployment: DeploymentManifest }>
export type ShardContext = Readonly<{ client: PublicClient; deployment: Pick<DeploymentManifest,
  'chainId' | 'factory' | 'implementation' | 'poolManager' | 'funded' | 'counter'> }>
type Fingerprint = { readonly length: number; readonly hash: Hex; readonly immutables: readonly (readonly number[])[] }

function object(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw Error('Expected manifest object')
  return value as Record<string, unknown>
}

function address(value: unknown, label: string, allowZero = false): Address {
  if (typeof value !== 'string' || !isAddress(value) || (!allowZero && isAddressEqual(value, zeroAddress))) {
    throw Error(`Invalid ${label} address`)
  }
  return getAddress(value)
}

function hash(value: unknown, label: string): Hex {
  if (typeof value !== 'string' || !isHex(value) || value.length !== 66) throw Error(`Invalid ${label} hash`)
  return value.toLowerCase() as Hex
}

/** Validates a JSON manifest before looking up any deployment. */
export function parseManifest(value: unknown): DeploymentManifest {
  const m = object(value)
  if (m.schema !== 'porkfolio-deployment/1' || m.protocol !== 'rc1' || m.sourceRevision !== RC1_SOURCE_REVISION) {
    throw Error('Unsupported deployment schema or RC1 revision')
  }
  if (typeof m.chainId !== 'number' || !Number.isSafeInteger(m.chainId) || m.chainId < 1) {
    throw Error('Invalid chain id')
  }
  const common = {
    schema: 'porkfolio-deployment/1',
    protocol: 'rc1',
    sourceRevision: RC1_SOURCE_REVISION,
    chainId: m.chainId,
    factory: address(m.factory, 'factory'),
    implementation: address(m.implementation, 'implementation'),
    poolManager: address(m.poolManager, 'PoolManager'),
    poolManagerCodeHash: hash(m.poolManagerCodeHash, 'PoolManager'),
    funded: address(m.funded, 'funded'),
    counter: address(m.counter, 'counter', true),
  } as const
  if (isAddressEqual(common.funded, common.counter)) throw Error('Reserve currencies must differ')
  if (m.environment === 'anvil' && m.fork === undefined) return { ...common, environment: m.environment }
  if (m.environment !== 'anvil-fork') throw Error('Invalid deployment environment')
  const fork = object(m.fork)
  if (typeof fork.blockNumber !== 'string' || !/^[1-9]\d{0,19}$/.test(fork.blockNumber)) {
    throw Error('Invalid fork block number')
  }
  if (BigInt(fork.blockNumber) > (1n << 64n) - 1n) throw Error('Fork block number exceeds uint64')
  return { ...common, environment: m.environment, fork: {
    blockNumber: fork.blockNumber, blockHash: hash(fork.blockHash, 'fork block'),
  } }
}

/** Compares runtime code to a generated build, masking only pinned immutable offsets. */
export function matchesBuild(code: Hex | undefined, fingerprints: readonly Fingerprint[]): boolean {
  if (!code) return false
  return fingerprints.some(({ length, hash, immutables }) => {
    if (code.length !== 2 + length * 2) return false
    // Byte offsets in the artifact become pairs of hex digits. ABI offsets are generated from pinned builds.
    let masked: Hex = code
    for (const [start, size] of immutables) {
      const offset = 2 + start * 2
      masked = `${masked.slice(0, offset)}${'0'.repeat(size * 2)}${masked.slice(offset + size * 2)}` as Hex
    }
    return keccak256(masked) === hash
  })
}

/** Verifies chain, optional fork anchor, both RC1 builds and deployment bindings at one block. */
export async function connect(client: PublicClient, value: unknown): Promise<Porkfolio> {
  const deployment = parseManifest(value)
  const m = deployment
  if (await client.getChainId() !== m.chainId) throw Error('RPC chain id differs from the deployment manifest')
  if (m.fork) {
    const anchor = await client.getBlock({ blockNumber: BigInt(m.fork.blockNumber) })
    if (anchor.hash !== m.fork.blockHash) throw Error('RPC fork anchor differs from the deployment manifest')
  }

  const blockNumber = await client.getBlockNumber({ cacheTime: 0 })
  const code = (target: Address) => client.getCode({ address: target, blockNumber })
  const [fc, sc, pm, u, w] = await Promise.all([
    code(m.factory), code(m.implementation), code(m.poolManager), code(m.funded),
    isAddressEqual(m.counter, zeroAddress) ? undefined : code(m.counter),
  ])
  if (!matchesBuild(fc, runtimeBuilds.shardFactory) || !matchesBuild(sc, runtimeBuilds.ruleXShard)) {
    throw Error('Factory or shard implementation differs from the supported RC1 builds')
  }
  if (!pm || pm === '0x' || keccak256(pm) !== m.poolManagerCodeHash) throw Error('PoolManager code hash differs')
  if (!u || u === '0x' || (!isAddressEqual(m.counter, zeroAddress) && (!w || w === '0x'))) {
    throw Error('Reserve ERC-20 code is missing')
  }

  const f = { address: m.factory, abi: shardFactoryAbi, blockNumber } as const
  const s = { address: m.implementation, abi: ruleXShardAbi, blockNumber } as const
  const [manager, implementation, asset, parent, shardManager, id0, id1] = await Promise.all([
    client.readContract({ ...f, functionName: 'manager' }),
    client.readContract({ ...f, functionName: 'implementation' }),
    client.readContract({ ...f, functionName: 'asset' }),
    client.readContract({ ...s, functionName: 'factory' }),
    client.readContract({ ...s, functionName: 'manager' }),
    client.readContract({ ...s, functionName: 'id0' }),
    client.readContract({ ...s, functionName: 'id1' }),
  ])
  if (!isAddressEqual(manager, m.poolManager) || !isAddressEqual(shardManager, manager) ||
      !isAddressEqual(implementation, m.implementation) || !isAddressEqual(parent, m.factory) ||
      !isAddressEqual(asset, m.funded) || id0 !== BigInt(m.funded) || id1 !== BigInt(m.counter)) {
    throw Error('RC1 deployment bindings differ from the manifest')
  }
  return { client, deployment }
}

/** Checks membership and the exact EIP-1167 runtime, including the target implementation. */
export async function requireShard(pf: ShardContext, shard: Address, blockNumber: bigint): Promise<void> {
  const { client, deployment } = pf
  const target = address(shard, 'shard')
  const [member, code] = await Promise.all([
    client.readContract({ address: deployment.factory, abi: shardFactoryAbi, functionName: 'isShard', args: [target], blockNumber }),
    client.getCode({ address: target, blockNumber }),
  ])
  const expected = concatHex(['0x363d3d373d3d3d363d73', deployment.implementation, '0x5af43d82803e903d91602b57fd5bf3'])
  if (!member || code?.toLowerCase() !== expected.toLowerCase()) throw Error('Shard is not a clone of this deployment')
}
