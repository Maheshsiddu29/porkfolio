import assert from 'node:assert/strict'
import test from 'node:test'
import { decodeAbiParameters, decodeFunctionData, isAddressEqual, type PublicClient } from 'viem'
import {
  EXIT_MATURITY, LOT_TENURE, connectRouter02, encodeLive02Trade, live02Abis, live02PoolKey, lpMaturity,
  parseLive02Manifest, parseRouter02Manifest, poolId, releaseHookId, releaseManifest, releaseOfHook, withdrawalEligibility,
} from '../src/index.ts'

const live02 = parseLive02Manifest()
const r = parseRouter02Manifest()

test('the pinned ROUTER-02 projection rejects any edit and defaults new trades to the replacement', () => {
  assert.equal(r.clientDefault, 'replacement')
  assert.equal(r.acceptance.status, 'passed')
  assert.equal(r.acceptance.transactions.length, 7)
  assert.doesNotThrow(() => parseRouter02Manifest(JSON.parse(JSON.stringify(r))))
  const edited = structuredClone(r) as { replacement: { hookA: { address: string } } }
  edited.replacement.hookA.address = r.legacy.hookA.address
  assert.throws(() => parseRouter02Manifest(edited), /pinned ROUTER-02/)
})

test('release views share the reserve and swap only router, hooks and pool IDs', () => {
  const legacy = releaseManifest('legacy')
  assert.deepEqual(legacy, live02)
  const next = releaseManifest('replacement')
  for (const key of ['shard', 'shardImplementation', 'sleeveImplementation', 'factory', 'adapter', 'gateway'] as const) {
    assert.deepEqual(next.contracts[key], live02.contracts[key])
  }
  assert.deepEqual(next.tokens, live02.tokens)
  assert.deepEqual(next.universalRouter, live02.universalRouter)
  assert.ok(isAddressEqual(next.contracts.router.address, r.replacement.router.address))
  assert.ok(isAddressEqual(next.contracts.hookA.address, r.replacement.hookA.address))
  assert.ok(isAddressEqual(next.contracts.hookB.address, r.replacement.hookB.address))
  // The pool keys differ only in the hook; their IDs must be the initialized replacement pools.
  assert.equal(poolId(live02PoolKey(next, 'A')), r.replacement.pools.poolIdA)
  assert.equal(poolId(live02PoolKey(next, 'B')), r.replacement.pools.poolIdB)
  assert.notEqual(r.replacement.pools.poolIdA, live02.pools.poolIdA)
  assert.equal(next.params.routerDepth, 7)
  assert.throws(() => releaseManifest('other' as 'legacy'), /Unknown release/)
})

test('hook IDs and commitment ownership distinguish the releases', () => {
  assert.deepEqual([releaseHookId('legacy', 'A'), releaseHookId('legacy', 'B')], [1, 2])
  assert.deepEqual([releaseHookId('replacement', 'A'), releaseHookId('replacement', 'B')], [3, 4])
  assert.deepEqual(releaseOfHook(r.replacement.hookB.address), { release: 'replacement', hook: 'B' })
  assert.deepEqual(releaseOfHook(r.legacy.hookA.address.toLowerCase() as `0x${string}`), { release: 'legacy', hook: 'A' })
  assert.equal(releaseOfHook('0x0000000000000000000000000000000000000001'), null)
})

function swapKey(m: ReturnType<typeof releaseManifest>, data: `0x${string}`) {
  const { args } = decodeFunctionData({ abi: live02Abis.universalRouter, data })
  const [, params] = decodeAbiParameters([{ type: 'bytes' }, { type: 'bytes[]' }], (args as unknown as readonly [string, readonly `0x${string}`[]])[1][0])
  const [swap] = decodeAbiParameters([{ type: 'tuple', components: [
    { type: 'tuple', name: 'poolKey', components: [{ type: 'address', name: 'currency0' }, { type: 'address', name: 'currency1' },
      { type: 'uint24', name: 'fee' }, { type: 'int24', name: 'tickSpacing' }, { type: 'address', name: 'hooks' }] },
    { type: 'bool', name: 'zeroForOne' }, { type: 'uint128', name: 'amount' }, { type: 'uint128', name: 'limit' },
    { type: 'uint256', name: 'minHopPriceX36' }, { type: 'bytes', name: 'hookData' }] }], params[0])
  return { key: swap.poolKey, manifest: m }
}

test('new trades encode the replacement pool; legacy recycles keep the legacy pool', () => {
  const next = releaseManifest('replacement')
  const deadline = 1_796_400_000n
  const sell = encodeLive02Trade(next, { kind: 'sellA', counterIn: 10n ** 17n, minFundedOut: 1n, deadline })
  assert.ok(isAddressEqual(sell.to, live02.universalRouter.address))
  assert.ok(isAddressEqual(swapKey(next, sell.data).key.hooks, r.replacement.hookA.address))
  const legacy = releaseManifest('legacy')
  const recycle = encodeLive02Trade(legacy, { kind: 'recycle', hook: 'B', quoteId: 2n, counterOut: 1n, maxFundedIn: 2n, deadline })
  assert.ok(isAddressEqual(swapKey(legacy, recycle.data).key.hooks, r.legacy.hookB.address))
})

test('the connector fails closed when the ROUTER-02 anchor block differs', async () => {
  const client = { getBlock: async () => ({ hash: '0x' + '11'.repeat(32) }) } as unknown as PublicClient
  await assert.rejects(connectRouter02(client), /anchor differs/)
})

test('lot countdowns use the block timestamp and mature exactly at deposit + 86,400 s', () => {
  const t0 = 1_796_274_720n
  const deposits = [{ depositedAt: t0, funded: 10n, counter: 0n }, { depositedAt: t0 + 100n, funded: 5n, counter: 1n }]
  const before = lpMaturity(deposits, t0 + LOT_TENURE - 1n)
  assert.equal(before.unexpiredLots, 2)
  assert.equal(before.nextMaturityAt, t0 + LOT_TENURE)
  assert.equal(before.lots[0].remaining, 1n)
  const boundary = lpMaturity(deposits, t0 + LOT_TENURE)
  assert.equal(boundary.lots[0].mature, true)
  assert.equal(boundary.fullyMatureAt, t0 + 100n + LOT_TENURE)
  assert.equal(boundary.secondsUntilFullyMature, 100n)
  const after = lpMaturity(deposits, t0 + 100n + LOT_TENURE)
  assert.equal(after.unexpiredLots, 0)
  assert.equal(after.fullyMatureAt, null)
  assert.equal(after.secondsUntilFullyMature, 0n)
})

test('withdrawal eligibility explains floors, commitments and queue locks without inventing amounts', () => {
  const maturity = lpMaturity([{ depositedAt: 100n, funded: 10n, counter: 0n }], 200n)
  const base = { index: 1n, freeFunded: 1_000n, freeCounter: 50n, lockedFunded: 0n, lockedCounter: 0n, exposedFunded: 0n, lotFloor: 0n }
  assert.equal(withdrawalEligibility({ ...base, index: 0n }, null, maturity).status, 'no-position')
  const full = withdrawalEligibility(base, { funded: 1_000n, counter: 50n }, maturity)
  assert.equal(full.status, 'withdrawable')
  assert.equal(full.status === 'withdrawable' && full.queuedExitCompletesAt, 200n + EXIT_MATURITY)
  const floored = withdrawalEligibility({ ...base, lotFloor: 7n, exposedFunded: 3n, lockedFunded: 100n },
    { funded: 20n, counter: 1n }, maturity)
  assert.equal(floored.status, 'partially-withdrawable')
  assert.deepEqual(floored.reasons, ['unexpired-lots', 'open-commitments', 'queued-exit-locks'])
  assert.equal('unlocked' in floored && floored.unlocked.funded, 900n)
  assert.equal(withdrawalEligibility({ ...base, lotFloor: 9n }, { funded: 0n, counter: 0n }, maturity).status, 'not-withdrawable')
  assert.equal(withdrawalEligibility({ ...base, freeFunded: 0n, freeCounter: 0n }, { funded: 0n, counter: 0n }, maturity).status,
    'nothing-unlocked')
})
