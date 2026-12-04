import { encodeAbiParameters, isAddressEqual, keccak256, type Address, type Hex, type PublicClient } from 'viem'
import builtIn from './deployments/router02-sepolia.json' with { type: 'json' }
import { live02Abis as abi, live02Builds } from './generated/live02.ts'
import { router02Abis, router02Builds } from './generated/router02.ts'
import { matchesBuild } from './connect.ts'
import {
  checkLive02Runtime, connectLive02, live02PoolKey, parseLive02Manifest, poolId,
  type Hook, type Live02, type Live02Manifest,
} from './live02.ts'

/** A deployment generation of the shared LIVE-02 reserve. Both route through the same shard. */
export type Release = 'replacement' | 'legacy'
type Fingerprint = Readonly<{ address: Address; codeHash: Hex; codeSize: number }>
type ReleaseEntry = Readonly<{
  router: Fingerprint; hookA: Fingerprint; hookB: Fingerprint
  hookIds: Readonly<{ A: number; B: number }>; pools: Readonly<{ poolIdA: Hex; poolIdB: Hex }>; routerPosition: number
}>
export type Router02Manifest = Readonly<{
  projection: 'porkfolio-router02-public/1'; manifestVersion: 2; chainId: 11155111; network: 'ethereum-sepolia-demo'
  manifestSha256: string; parentLive02ManifestSha256: string; clientDefault: 'replacement'
  verifiedAt: Readonly<{ blockNumber: number; blockHash: Hex }>
  replacement: ReleaseEntry & Readonly<{ router: Fingerprint & Readonly<{ depth: number; size: number; minWeight: string }> }>
  legacy: ReleaseEntry
  acceptance: Readonly<{ status: 'passed'; reportSha256: string; transactions: readonly Hex[] }>
}>
/** Verified contexts for both releases at one block. `default` is the release for new trades. */
export type Router02 = Readonly<{
  manifest: Router02Manifest; default: Release; replacement: Live02; legacy: Live02
  verifiedAt: Readonly<{ blockNumber: bigint; blockHash: Hex }>
}>

export const RELEASES = ['replacement', 'legacy'] as const

function canonical(value: unknown) {
  return JSON.stringify(value, (_, v: unknown) => {
    if (typeof v !== 'object' || v === null || Array.isArray(v)) return v
    return Object.fromEntries(Object.entries(v).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0))
  })
}
const pin = canonical(builtIn)

/** Accepts only the reviewed ROUTER-02 projection (any key order). */
export function parseRouter02Manifest(value: unknown = builtIn): Router02Manifest {
  if (canonical(value) !== pin) throw Error('Manifest differs from the pinned ROUTER-02 projection')
  return structuredClone(builtIn) as Router02Manifest
}

const sameRef = (a: Fingerprint, b: Fingerprint) =>
  isAddressEqual(a.address, b.address) && a.codeHash.toLowerCase() === b.codeHash.toLowerCase() && a.codeSize === b.codeSize

/**
 * Returns the LIVE-02 manifest view for one release: the shared shard, tokens, adapter, PoolManager, UniversalRouter
 * and Permit2 are unchanged; router, hooks and pool IDs are the release's. Every LIVE-02 builder, read and verifier
 * accepts the result. The legacy view must equal the pinned LIVE-02 manifest exactly.
 */
export function releaseManifest(release: Release, base: Live02Manifest = parseLive02Manifest(),
  r: Router02Manifest = parseRouter02Manifest()): Live02Manifest {
  if (release !== 'replacement' && release !== 'legacy') throw Error('Unknown release')
  const c = base.contracts
  const legacy = r.legacy
  if (!sameRef(legacy.router, c.router) || !sameRef(legacy.hookA, c.hookA) || !sameRef(legacy.hookB, c.hookB) ||
      legacy.pools.poolIdA !== base.pools.poolIdA || legacy.pools.poolIdB !== base.pools.poolIdB) {
    throw Error('ROUTER-02 legacy entries differ from the pinned LIVE-02 manifest')
  }
  if (release === 'legacy') return structuredClone(base)
  const e = r.replacement
  const view = structuredClone(base) as { -readonly [K in keyof Live02Manifest]: Live02Manifest[K] }
  view.contracts = { ...base.contracts, router: { ...ref(e.router) }, hookA: ref(e.hookA), hookB: ref(e.hookB) }
  view.pools = { ...base.pools, poolIdA: e.pools.poolIdA, poolIdB: e.pools.poolIdB }
  view.params = { ...base.params, routerDepth: e.router.depth, minWeight: e.router.minWeight }
  for (const hook of ['A', 'B'] as const) {
    if (poolId(live02PoolKey(view, hook)) !== view.pools[hook === 'A' ? 'poolIdA' : 'poolIdB']) {
      throw Error(`Replacement pool ID does not match its key: ${hook}`)
    }
  }
  return view
}

function ref({ address, codeHash, codeSize }: Fingerprint): Fingerprint {
  return { address, codeHash, codeSize }
}

/** Registry ID the shared factory assigns to a release's hook. */
export function releaseHookId(release: Release, hook: Hook, r: Router02Manifest = parseRouter02Manifest()) {
  return r[release].hookIds[hook]
}

/** Commitments are identified by (chainId, hook address, quote ID, shard). Returns the release owning a hook. */
export function releaseOfHook(hook: Address, r: Router02Manifest = parseRouter02Manifest()):
  { release: Release; hook: Hook } | null {
  for (const release of RELEASES) {
    for (const name of ['A', 'B'] as const) {
      if (isAddressEqual(r[release][name === 'A' ? 'hookA' : 'hookB'].address, hook)) return { release, hook: name }
    }
  }
  return null
}

/**
 * Verifies the shared and legacy deployment with `connectLive02`, then, at the same block, the replacement router
 * (exact runtime, build, factory, depth, size, minimum weight, shard membership) and both replacement hooks (exact
 * runtime, LIVE-02 hook build, registry IDs, manager/registry/router/adapter/currency bindings, permission bits,
 * initialized pools). New trades should use `default`; legacy stays available for settlement and recovery.
 */
export async function connectRouter02(client: PublicClient, at?: bigint): Promise<Router02> {
  const r = parseRouter02Manifest()
  const anchor = await client.getBlock({ blockNumber: BigInt(r.verifiedAt.blockNumber) })
  if (anchor.hash !== r.verifiedAt.blockHash) throw Error('ROUTER-02 verification anchor differs')
  const legacyContext = await connectLive02(client, undefined, at)
  const { blockNumber, blockHash } = legacyContext.verifiedAt
  const m = releaseManifest('replacement', legacyContext.manifest, r)
  const e = r.replacement
  const c = m.contracts
  const builds = [[e.router, router02Builds.router], [e.hookA, live02Builds.hookA], [e.hookB, live02Builds.hookB]] as const
  await Promise.all(builds.map(async ([entry, build]) => {
    const code = await client.getCode({ address: entry.address, blockNumber })
    if (!checkLive02Runtime(code, entry) || !matchesBuild(code!, [build])) {
      throw Error(`Incompatible ROUTER-02 runtime: ${entry.address}`)
    }
  }))
  const router = { address: e.router.address, abi: router02Abis.router, blockNumber } as const
  const shard = c.shard.address
  const [factory, depth, size, minWeight, position, active, legacyPosition] = await Promise.all([
    client.readContract({ ...router, functionName: 'factory' }),
    client.readContract({ ...router, functionName: 'depth' }),
    client.readContract({ ...router, functionName: 'size' }),
    client.readContract({ ...router, functionName: 'minWeight' }),
    client.readContract({ ...router, functionName: 'posOf', args: [shard] }),
    client.readContract({ ...router, functionName: 'isActive', args: [shard] }),
    client.readContract({ address: r.legacy.router.address, abi: abi.router, functionName: 'posOf', args: [shard], blockNumber }),
  ])
  if (!isAddressEqual(factory, c.factory.address) || BigInt(depth) !== BigInt(e.router.depth) ||
      size !== BigInt(e.router.size) || minWeight !== BigInt(e.router.minWeight) || position === 0n ||
      legacyPosition === 0n) {
    throw Error('ROUTER-02 router bindings or shard membership differ')
  }
  const factoryRead = { address: c.factory.address, abi: abi.factory, blockNumber } as const
  await Promise.all((['A', 'B'] as const).map(async hook => {
    const key = live02PoolKey(m, hook)
    const id = hook === 'A' ? m.pools.poolIdA : m.pools.poolIdB
    const slot = keccak256(encodeAbiParameters([{ type: 'bytes32' }, { type: 'uint256' }], [id, 6n]))
    const h = { address: key.hooks, abi: abi.hookA, blockNumber } as const
    const [registered, slot0, manager, registry, hookRouter, adapter, funded, counter] = await Promise.all([
      client.readContract({ ...factoryRead, functionName: 'hookIdOf', args: [key.hooks] }),
      client.readContract({ address: m.poolManager.address, abi: abi.manager, functionName: 'extsload', args: [slot], blockNumber }),
      client.readContract({ ...h, functionName: 'manager' }),
      client.readContract({ ...h, functionName: 'registry' }),
      client.readContract({ ...h, functionName: 'router' }),
      client.readContract({ ...h, functionName: 'adapter' }),
      client.readContract({ ...h, functionName: 'U' }),
      client.readContract({ ...h, functionName: 'W' }),
    ])
    if (poolId(key) !== id || registered !== e.hookIds[hook] ||
        (BigInt(key.hooks) & 0x3fffn) !== BigInt(m.pools.hookPermissionBits) ||
        (BigInt(slot0) & ((1n << 160n) - 1n)) === 0n ||
        !isAddressEqual(manager, m.poolManager.address) || !isAddressEqual(registry, c.factory.address) ||
        !isAddressEqual(hookRouter, e.router.address) || !isAddressEqual(adapter, c.adapter.address) ||
        !isAddressEqual(funded, m.tokens.funded.address) || !isAddressEqual(counter, m.tokens.counter.address)) {
      throw Error(`ROUTER-02 replacement pool, hook or registry bindings differ: ${hook}`)
    }
  }))
  const replacement: Live02 = {
    client, manifest: m, deployment: legacyContext.deployment,
    verifiedAt: { blockNumber, blockHash, routerPosition: position, routerActive: active },
  }
  return { manifest: r, default: r.clientDefault, replacement, legacy: legacyContext, verifiedAt: { blockNumber, blockHash } }
}

/** The verified context for a release; new trades default to the manifest's client default. */
export function releaseContext(pf: Router02, release: Release = pf.default): Live02 {
  if (release !== 'replacement' && release !== 'legacy') throw Error('Unknown release')
  return pf[release]
}
