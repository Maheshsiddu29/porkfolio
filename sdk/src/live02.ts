import {
  concatHex, encodeAbiParameters, isAddressEqual, keccak256, parseAbi, zeroAddress,
  type Address, type Hex, type PublicClient,
} from 'viem'
import { matchesBuild, type ShardContext } from './connect.ts'
import builtIn from './deployments/live02-sepolia.json' with { type: 'json' }
import { LIVE02_SOURCE_COMMIT, live02Abis as abi, live02Builds } from './generated/live02.ts'

export type Hook = 'A' | 'B'
type Fingerprint = Readonly<{ address: Address; codeHash: Hex; codeSize: number }>
type DemoToken = Readonly<{ address: Address; codeHash: Hex; claimId: string; symbol: string; decimals: number; totalSupply: string }>
type Contracts = Readonly<Record<'shard' | 'shardImplementation' | 'sleeveImplementation' | 'factory' |
  'router' | 'adapter' | 'gateway' | 'hookA' | 'hookB', Fingerprint> & { adapterConfigVersion: Hex }>
export type Live02Manifest = Readonly<{
  schemaVersion: 3; chainId: 11155111; projection: 'porkfolio-live02-public/1'; environment: 'public-testnet'; sourceCommit: typeof LIVE02_SOURCE_COMMIT
  network: 'ethereum-sepolia-demo'; demoAssets: true; eventStartBlock: number
  receiptAnchor: Readonly<{ blockNumber: number; blockHash: Hex }>
  poolManager: Fingerprint; universalRouter: Fingerprint & Readonly<{ version: '2.1.2'; poolManager: Address }>
  permit2: Fingerprint; contracts: Contracts
  tokens: Readonly<{ funded: DemoToken; counter: DemoToken }>
  pools: Readonly<{ fee: number; tickSpacing: number; hookPermissionBits: number; poolIdA: Hex; poolIdB: Hex }>
  params: Readonly<{
    edgeA: number; edgeB: readonly string[]; maxLegs: number; maxVisits: number; maxUncertaintyPips: number
    minValue: string; minWeight: string; lpCap: number; pendCap: number; routerDepth: number
  }>
}>
export type Live02 = ShardContext & Readonly<{
  manifest: Live02Manifest
  verifiedAt: { blockNumber: bigint; blockHash: Hex; routerPosition: bigint; routerActive: boolean }
}>

export const routerBindingAbi = parseAbi(['function poolManager() view returns (address)'])
// AllowanceTransfer signatures from the pinned Permit2 submodule, used by UniversalRouter v2.1.2.
export const permit2Abi = parseAbi([
  'function allowance(address user, address token, address spender) view returns (uint160 amount, uint48 expiration, uint48 nonce)',
  'function approve(address token, address spender, uint160 amount, uint48 expiration)',
])

function canonical(value: unknown) {
  return JSON.stringify(value, (_, v: unknown) => {
    if (typeof v !== 'object' || v === null || Array.isArray(v)) return v
    return Object.fromEntries(Object.entries(v).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0))
  })
}
const manifestPin = canonical(builtIn)

/** Accepts the reviewed public projection with any JSON key ordering. */
export function parseLive02Manifest(value: unknown = builtIn): Live02Manifest {
  if (canonical(value) !== manifestPin) throw Error('Manifest differs from the pinned LIVE-02 schema-v3 projection')
  return structuredClone(builtIn) as Live02Manifest
}

export const poolKeyParameter = {
  type: 'tuple',
  components: [
    { name: 'currency0', type: 'address' }, { name: 'currency1', type: 'address' },
    { name: 'fee', type: 'uint24' }, { name: 'tickSpacing', type: 'int24' }, { name: 'hooks', type: 'address' },
  ],
} as const

/** v4 sorts currencies numerically, while Rule X always uses funded/counter order. */
export function sortedPoolKey(funded: Address, counter: Address, hooks: Address, fee: number, tickSpacing: number) {
  if (isAddressEqual(funded, counter)) throw Error('Pool currencies must differ')
  const [currency0, currency1] = BigInt(funded) < BigInt(counter) ? [funded, counter] : [counter, funded]
  return { currency0, currency1, hooks, fee, tickSpacing }
}

export function live02PoolKey(m: Live02Manifest, hook: Hook) {
  if (hook !== 'A' && hook !== 'B') throw Error('Unknown LIVE-02 hook')
  return sortedPoolKey(m.tokens.funded.address, m.tokens.counter.address,
    hook === 'A' ? m.contracts.hookA.address : m.contracts.hookB.address, m.pools.fee, m.pools.tickSpacing)
}

export function poolId(key: ReturnType<typeof sortedPoolKey>): Hex {
  return keccak256(encodeAbiParameters([poolKeyParameter], [key]))
}

export function checkLive02Runtime(code: Hex | undefined, entry: Pick<Fingerprint, 'codeHash'> & Partial<Pick<Fingerprint, 'codeSize'>>,
  build?: keyof typeof live02Builds) {
  return !!code && code !== '0x' && (entry.codeSize === undefined || code.length === 2 + 2 * entry.codeSize) &&
    keccak256(code) === entry.codeHash && (build === undefined || matchesBuild(code, [live02Builds[build]]))
}

/** Verifies the receipt anchor, exact runtime hashes and deployed bindings at a single RPC block. */
export async function connectLive02(client: PublicClient, value?: unknown, at?: bigint): Promise<Live02> {
  const m = parseLive02Manifest(value)
  if (await client.getChainId() !== m.chainId) throw Error('RPC chain id differs from LIVE-02')
  const anchor = await client.getBlock({ blockNumber: BigInt(m.receiptAnchor.blockNumber) })
  if (anchor.hash !== m.receiptAnchor.blockHash) throw Error('LIVE-02 receipt anchor differs')
  const blockNumber = at ?? await client.getBlockNumber({ cacheTime: 0 })
  const block = await client.getBlock({ blockNumber })
  if (!block.hash) throw Error('Missing verification block hash')
  const c = m.contracts
  const u = m.tokens.funded
  const w = m.tokens.counter
  const contracts = [
    ['shard implementation', c.shardImplementation, 'shard'], ['sleeve implementation', c.sleeveImplementation, 'sleeve'],
    ['factory', c.factory, 'factory'], ['router', c.router, 'router'], ['adapter', c.adapter, 'adapter'],
    ['gateway', c.gateway, 'gateway'], ['hook A', c.hookA, 'hookA'], ['hook B', c.hookB, 'hookB'],
    ['shard clone', c.shard, undefined], ['PoolManager', m.poolManager, 'manager'],
    ['UniversalRouter', m.universalRouter, undefined], ['Permit2', m.permit2, undefined],
    ['funded token', u, 'token'], ['counter token', w, 'token'],
  ] as const
  await Promise.all(contracts.map(async ([name, entry, build]) => {
    const code = await client.getCode({ address: entry.address, blockNumber })
    if (!checkLive02Runtime(code, entry, build)) throw Error(`Incompatible LIVE-02 runtime: ${name}`)
    if (entry === c.shard && code?.toLowerCase() !== concatHex([
      '0x363d3d373d3d3d363d73', c.shardImplementation.address, '0x5af43d82803e903d91602b57fd5bf3',
    ]).toLowerCase()) throw Error('Wrong shard clone target')
  }))

  const factory = { address: c.factory.address, abi: abi.factory, blockNumber } as const
  const shard = { address: c.shard.address, abi: abi.shard, blockNumber } as const
  const router = { address: c.router.address, abi: abi.router, blockNumber } as const
  const adapter = { address: c.adapter.address, abi: abi.adapter, blockNumber } as const
  const [factoryManager, impl, sleeveImpl, funding, isShard, registeredSleeve, shardFactory, shardManager, id0, id1,
    sleeve, acceptAll, routerFactory, routerPosition, routerActive, adapterPair, config, urManager, gatewayManager] =
    await Promise.all([
      client.readContract({ ...factory, functionName: 'manager' }),
      client.readContract({ ...factory, functionName: 'implementation' }),
      client.readContract({ ...factory, functionName: 'sleeveImplementation' }),
      client.readContract({ ...factory, functionName: 'asset' }),
      client.readContract({ ...factory, functionName: 'isShard', args: [c.shard.address] }),
      client.readContract({ ...factory, functionName: 'sleeveOf', args: [c.shard.address] }),
      client.readContract({ ...shard, functionName: 'factory' }),
      client.readContract({ ...shard, functionName: 'manager' }),
      client.readContract({ ...shard, functionName: 'id0' }),
      client.readContract({ ...shard, functionName: 'id1' }),
      client.readContract({ ...shard, functionName: 'sleeve' }),
      client.readContract({ ...shard, functionName: 'acceptAll' }),
      client.readContract({ ...router, functionName: 'factory' }),
      client.readContract({ ...router, functionName: 'posOf', args: [c.shard.address] }),
      client.readContract({ ...router, functionName: 'isActive', args: [c.shard.address] }),
      client.readContract({ ...adapter, functionName: 'pair' }),
      client.readContract({ ...adapter, functionName: 'configVersion' }),
      client.readContract({ address: m.universalRouter.address, abi: routerBindingAbi, functionName: 'poolManager', blockNumber }),
      client.readContract({ address: c.gateway.address, abi: abi.gateway, functionName: 'manager', blockNumber }),
    ])
  if (![factoryManager, shardManager, urManager, gatewayManager].every(a => isAddressEqual(a, m.poolManager.address)) ||
      ![shardFactory, routerFactory].every(a => isAddressEqual(a, c.factory.address)) ||
      !isAddressEqual(impl, c.shardImplementation.address) || !isAddressEqual(sleeveImpl, c.sleeveImplementation.address) ||
      !isAddressEqual(funding, u.address) || id0 !== BigInt(u.address) || id1 !== BigInt(w.address) ||
      id0 !== BigInt(u.claimId) || id1 !== BigInt(w.claimId) || !isShard || !acceptAll ||
      sleeve !== zeroAddress || registeredSleeve !== zeroAddress || config !== c.adapterConfigVersion ||
      m.universalRouter.version !== '2.1.2' || !isAddressEqual(urManager, m.universalRouter.poolManager)) {
    throw Error('LIVE-02 deployment bindings differ')
  }
  await Promise.all([u, w].map(async token => {
    const t = { address: token.address, abi: abi.token, blockNumber } as const
    const [decimals, symbol, supply] = await Promise.all([
      client.readContract({ ...t, functionName: 'decimals' }),
      client.readContract({ ...t, functionName: 'symbol' }),
      client.readContract({ ...t, functionName: 'totalSupply' }),
    ])
    if (decimals !== token.decimals || symbol !== token.symbol || supply !== BigInt(token.totalSupply)) {
      throw Error(`LIVE-02 token identity differs: ${token.symbol}`)
    }
  }))
  await Promise.all((['A', 'B'] as const).map(async hook => {
    const key = live02PoolKey(m, hook)
    const expectedId = hook === 'A' ? m.pools.poolIdA : m.pools.poolIdB
    // The PoolManager's pinned StateLibrary maps pool ID to Slot0 at mapping slot 6.
    const slot = keccak256(encodeAbiParameters([{ type: 'bytes32' }, { type: 'uint256' }], [expectedId, 6n]))
    const h = { address: key.hooks, abi: abi.hookA, blockNumber } as const
    const [id, slot0, manager, registry, fairRouter, priceAdapter, funded, counter] = await Promise.all([
      client.readContract({ ...factory, functionName: 'hookIdOf', args: [key.hooks] }),
      client.readContract({ address: m.poolManager.address, abi: abi.manager, functionName: 'extsload', args: [slot], blockNumber }),
      client.readContract({ ...h, functionName: 'manager' }),
      client.readContract({ ...h, functionName: 'registry' }),
      client.readContract({ ...h, functionName: 'router' }),
      client.readContract({ ...h, functionName: 'adapter' }),
      client.readContract({ ...h, functionName: 'U' }),
      client.readContract({ ...h, functionName: 'W' }),
    ])
    if (poolId(key) !== expectedId || id !== (hook === 'A' ? 1 : 2) ||
        (BigInt(key.hooks) & 0x3fffn) !== BigInt(m.pools.hookPermissionBits) ||
        (BigInt(slot0) & ((1n << 160n) - 1n)) === 0n ||
        !isAddressEqual(manager, m.poolManager.address) || !isAddressEqual(registry, c.factory.address) ||
        !isAddressEqual(fairRouter, c.router.address) || !isAddressEqual(priceAdapter, c.adapter.address) ||
        !isAddressEqual(funded, u.address) || !isAddressEqual(counter, w.address) ||
        !isAddressEqual(adapterPair[0], key.currency0) || !isAddressEqual(adapterPair[1], key.currency1) ||
        adapterPair[2] !== (isAddressEqual(key.currency0, u.address) ? u.decimals : w.decimals) ||
        adapterPair[3] !== (isAddressEqual(key.currency1, u.address) ? u.decimals : w.decimals)) {
      throw Error(`LIVE-02 pool, hook or oracle bindings differ: ${hook}`)
    }
  }))
  return {
    client, manifest: m, verifiedAt: { blockNumber, blockHash: block.hash, routerPosition, routerActive },
    deployment: {
      chainId: m.chainId, factory: c.factory.address, implementation: c.shardImplementation.address,
      poolManager: m.poolManager.address, funded: u.address, counter: w.address,
    },
  }
}
