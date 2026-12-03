import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import {
  concatHex, decodeAbiParameters, decodeFunctionData, formatUnits, keccak256, type Address, type Hex, type PublicClient,
} from 'viem'
import {
  checkLive02Runtime, connectLive02, encodeLive02Trade, getCommitment, getLive02Allowances, getLive02Commitment, getLive02Lending,
  getLive02Lp, getLive02Oracle, getLive02SellQuote, getLive02Shard, live02Abis, live02PoolKey, parseLive02Manifest,
  poolId, poolKeyParameter, poolManagerAbi, ruleXShardAbi, shardFactoryAbi, sortedPoolKey, type Live02, type Live02Trade,
} from '../src/index.ts'

const m = parseLive02Manifest()
const c = m.contracts
const blockNumber = 12_262_569n
const blockHash = m.receiptAnchor.blockHash
const lp: Address = '0x0000000000000000000000000000000000001000'

function testClient(overrides: Record<string, unknown> = {}) {
  const client = {
    getChainId: async () => 11155111,
    getBlock: async () => ({ hash: blockHash, timestamp: 1796361120n }),
    getBlockNumber: async () => blockNumber,
    getCode: async ({ address }: { address: Address }) => address === c.shard.address
      ? concatHex(['0x363d3d373d3d3d363d73', c.shardImplementation.address, '0x5af43d82803e903d91602b57fd5bf3'])
      : '0x00',
    ...overrides,
  } as unknown as PublicClient
  const pf: Live02 = { client, manifest: m, verifiedAt: { blockNumber, blockHash, routerActive: true, routerPosition: 1n },
    deployment: {
      chainId: m.chainId, factory: c.factory.address, implementation: c.shardImplementation.address,
      poolManager: m.poolManager.address, funded: m.tokens.funded.address, counter: m.tokens.counter.address,
    } }
  return pf
}

test('pinned manifest rejects substitutions and wrong chain or receipt anchor before runtime reads', async () => {
  assert.throws(() => parseLive02Manifest({ ...m, chainId: 1 }), /pinned/)
  assert.throws(() => parseLive02Manifest({ ...m, schemaVersion: 2 }), /pinned/)
  assert.throws(() => parseLive02Manifest({ ...m, permit2: { ...m.permit2, address: lp } }), /pinned/)
  const wrongChain = testClient({ getChainId: async () => 1, getBlock: assert.fail })
  await assert.rejects(connectLive02(wrongChain.client, m), /chain id/)
  const wrongAnchor = testClient({ getBlock: async () => ({ hash: keccak256('0x1234') }), getCode: assert.fail })
  await assert.rejects(connectLive02(wrongAnchor.client, m), /receipt anchor/)
})

test('runtime verification rejects missing, different and wrong-length code even on the correct chain', async () => {
  assert.equal(checkLive02Runtime(undefined, c.hookA), false)
  assert.equal(checkLive02Runtime('0x', { codeHash: keccak256('0x') }), false)
  const example = { codeHash: keccak256('0x1234'), codeSize: 2 }
  assert.equal(checkLive02Runtime('0x1234', example), true)
  assert.equal(checkLive02Runtime('0x1235', example), false)
  assert.equal(checkLive02Runtime('0x1234', { ...example, codeSize: 3 }), false)
  const pf = testClient()
  await assert.rejects(connectLive02(pf.client), /Incompatible LIVE-02 runtime/)
})

test('pool ordering and direction follow currency addresses while LP balances stay in semantic order', () => {
  const u = m.tokens.funded.address
  const w = m.tokens.counter.address
  assert.equal(live02PoolKey(m, 'A').currency0, w)
  assert.equal(live02PoolKey(m, 'A').currency1, u)
  assert.equal(poolId(live02PoolKey(m, 'A')), m.pools.poolIdA)
  assert.equal(poolId(live02PoolKey(m, 'B')), m.pools.poolIdB)
  assert.equal(sortedPoolKey(w, u, c.hookA.address, 0, 60).currency0, w)
  const alternate = { ...m, tokens: { funded: m.tokens.counter, counter: m.tokens.funded } }
  const order = { kind: 'sellA', counterIn: 10n, minFundedOut: 9n, deadline: 100n } as const
  for (const [manifest, expected] of [[m, true], [alternate, false]] as const) {
    const tx = encodeLive02Trade(manifest, order)
    const args = decodeFunctionData({ abi: live02Abis.universalRouter, data: tx.data }).args
    const [actions, [params, settle, take]] = decodeAbiParameters([{ type: 'bytes' }, { type: 'bytes[]' }], args[1][0]!)
    assert.equal(actions, '0x060c0f')
    const pay = [{ type: 'address' }, { type: 'uint256' }] as const
    assert.deepEqual(decodeAbiParameters(pay, settle!), [manifest.tokens.counter.address, 10n])
    assert.deepEqual(decodeAbiParameters(pay, take!), [manifest.tokens.funded.address, 9n])
    assert.equal(decodeAbiParameters([poolKeyParameter, { type: 'bool' }], `0x${params!.slice(66)}`)[1], expected)
  }
})

test('bigint-backed LP reads use the requested block, preserve maturity and propagate unavailable state', async () => {
  const counter = 2_272_942_921_196_593_689n
  const readContract = async (p: { address: Address; functionName: string; blockNumber: bigint }) => {
    assert.equal(p.blockNumber, blockNumber)
    const values: Record<string, unknown> = {
      isShard: true, idxOfLp: 1n, lpState: [9_000_001n, counter, 0n, 0n, 0n, false],
      lotFloor: 0n, pendingTranches: 1n, owedTo: [0n, 0n], fundable: 1_000_000n, capacityHint: 2_000_000n,
      capacityOf: [32n, 1n], totals: [[9_000_001n, counter], [0n, 0n], [0n, 0n], 0n, 1n], paused: false,
      balanceOf: p.address === m.poolManager.address ? counter : 0n, isActive: true, posOf: 1n, routerWeight: 2_000_000n,
    }
    assert.ok(p.functionName in values, p.functionName)
    return values[p.functionName]
  }
  const pf = testClient({
    readContract,
    getLogs: async ({ fromBlock }: { fromBlock: bigint }) => fromBlock === BigInt(m.eventStartBlock)
      ? [{ blockNumber, blockHash, transactionHash: keccak256('0x01'), args: { a0: 9_000_001n, a1: 0n } }] : [],
    getBlock: async ({ blockNumber: b }: { blockNumber: bigint }) => ({
      hash: blockHash, timestamp: b === blockNumber ? 1796274720n : 0n,
    }),
    simulateContract: async (p: { account: Address; args: bigint[]; blockNumber: bigint }) => {
      assert.deepEqual([p.account, p.args[0], p.blockNumber], [lp, 500_000n, blockNumber])
      return { result: [4_500_000n, counter / 2n] }
    },
  })
  const result = await getLive02Lp(pf, lp, 500_000n, blockNumber)
  assert.equal(result.freeCounter, counter)
  assert.equal(formatUnits(result.freeCounter, m.tokens.counter.decimals), '2.272942921196593689')
  assert.equal(formatUnits(result.freeFunded, m.tokens.funded.decimals), '9.000001')
  assert.equal(result.deposits[0]?.maturesAt, 1796361120n)
  assert.equal(result.deposits[0]?.mature, false)
  assert.equal(result.deposits[0]?.activatesAt, 1796274732n)
  assert.equal(result.pendingFunded, null)
  assert.deepEqual(result.withdrawal, { status: 'quoted', fraction: 500_000n, funded: 4_500_000n, counter: counter / 2n })
  assert.equal((await getLive02Shard(pf, blockNumber)).pendingCapacity, 1_000_000n)
  const failed = testClient({ readContract: async () => { throw Error('unavailable') } })
  await assert.rejects(getLive02Lending(failed, blockNumber), /unavailable/)
  await assert.rejects(getLive02Oracle(failed, blockNumber), /unavailable/)
})

test('Permit2 distinguishes stored allowances from usable allowance at expiration', async () => {
  const expiration = 1796361120
  let timestamp = BigInt(expiration)
  const pf = testClient({
    getBlock: async () => ({ hash: blockHash, timestamp }),
    readContract: async ({ address }: { address: Address }) =>
      address === m.permit2.address ? [900n, expiration, 3] : 400n,
  })
  const atExpiry = await getLive02Allowances(pf, lp, blockNumber)
  assert.equal(atExpiry.funded.permit2ToRouter.effectiveAmount, 400n)
  timestamp += 1n
  const expired = await getLive02Allowances(pf, lp, blockNumber + 1n)
  assert.deepEqual(expired.funded.permit2ToRouter, { amount: 900n, expiration: BigInt(expiration), nonce: 3n,
    effectiveAmount: 0n })
})

test('hook-local quote IDs preserve attribution and each sell amount has its own denomination', async () => {
  const pf = testClient({ readContract: async ({ address, functionName, args }: {
    address: Address; functionName: string; args: readonly unknown[]
  }) => {
    if (functionName === 'isShard') return true
    if (functionName === 'commitmentOf') {
      assert.equal(args[1], 1n)
      return [2, args[0] === c.hookA.address ? 100n : 200n, 0n, 10n, 1n, 50n]
    }
    if (functionName === 'sellQuote') {
      assert.deepEqual(args, [10n])
      return address === c.hookA.address ? 123n : 456n
    }
    assert.fail(functionName)
  } })
  const [a, b] = await Promise.all([getLive02Commitment(pf, 'A', 1n), getLive02Commitment(pf, 'B', 1n)])
  assert.deepEqual([a.hook, a.quoteId, a.funded], [c.hookA.address, 1n, 100n])
  assert.deepEqual([b.hook, b.quoteId, b.funded], [c.hookB.address, 1n, 200n])
  assert.equal((await getCommitment(pf, c.shard.address, c.hookA.address, 1n)).funded, 100n)
  assert.equal((await getLive02SellQuote(pf, 'A', 10n)).fundedOut, 123n)
  assert.equal((await getLive02SellQuote(pf, 'B', 10n)).counterIn, 456n)
})

test('shared SDK-02 methods remain ABI compatible with their LIVE-02 artifacts', () => {
  const tested = [
    [ruleXShardAbi, live02Abis.shard, ['fundable', 'capacityHint', 'capacityOf', 'totals', 'paused', 'acceptAll', 'acceptMask',
      'idxOfLp', 'lpState', 'lotFloor', 'pendingTranches', 'owedTo', 'commitmentOf', 'partOf', 'deposit', 'redeem',
      'request', 'complete', 'claimOwed', 'lapse', 'recover', 'release']],
    [shardFactoryAbi, live02Abis.factory, ['isShard', 'shardCount', 'hookCount', 'shards', 'hooks', 'hookIdOf']],
    [poolManagerAbi, live02Abis.claims, ['balanceOf', 'approve']],
  ] as const
  for (const [legacy, live, names] of tested) for (const name of names) {
    const signatures = (abi: readonly { type: string; name?: string }[]) => abi.filter(
      item => item.type === 'function' && item.name === name,
    ).map(item => {
      const fn = item as typeof ruleXShardAbi[number] & { type: 'function' }
      return [fn.stateMutability, fn.inputs.map(x => x.type), fn.outputs.map(x => x.type)]
    })
    assert.equal(signatures(live).length, 1, name)
    assert.deepEqual(signatures(legacy), signatures(live), name)
  }
})

test('four confirmed LIVE-02 trades reproduce UniversalRouter calldata byte for byte', () => {
  const fixtures: { stage: string; hash: Hex; order: Record<string, string>; input: Hex }[] = JSON.parse(
    readFileSync(new URL('./fixtures/live02-calldata.json', import.meta.url), 'utf8'),
  )
  assert.equal(fixtures.length, 4)
  for (const { stage, input, order } of fixtures) {
    const typed = Object.fromEntries(Object.entries(order).map(([k, v]) =>
      [k, k === 'kind' || k === 'hook' ? v : BigInt(v)])) as unknown as Live02Trade
    assert.equal(encodeLive02Trade(m, typed).data, input, stage)
  }
})
