import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import {
  BaseError, createPublicClient, createTestClient, createWalletClient, defineChain, getAddress, http,
  isAddressEqual, keccak256,
} from 'viem'
import {
  connect, decodeEvent, decodeRevert, getCommitment, getHookAdmission, getLpPosition, getReserve,
  getShard, listRegistry, simulateClaimApproval, simulateShardAction,
} from '../src/index.ts'
import { simulateExistingSell, simulateIndependentOrder } from '../examples/swap.ts'

const dir = new URL('../../cache/sdk02-local/', import.meta.url)
const read = (name: string) => JSON.parse(readFileSync(new URL(name, dir), 'utf8'))
const f = read('fixture.json')
const manifest = read('deployment.json')
const address = (key: string) => getAddress(f[key])
const trader = address('trader')
const shard = address('shard')
const lpA = address('lpA')
const lpB = address('lpB')
const existing = address('existingHook')
const independent = address('independentHook')
const router = address('swapRouter')
const localPort = process.env.SDK02_PORT
const forkPort = process.env.SDK02_FORK_PORT
const anchorNumber = process.env.SDK02_ANCHOR
if (!localPort || !forkPort || !anchorNumber) throw Error('Run npm run test:anvil to start the isolated fixtures')
const url = `http://127.0.0.1:${localPort}`
const chain = defineChain({ id: 31337, name: 'SDK fixture', nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
  rpcUrls: { default: { http: [url] } } })
const client = createPublicClient({ chain, transport: http(url) })
const forkClient = createPublicClient({ transport: http(`http://127.0.0.1:${forkPort}`) })
const cu = 10n ** 6n
const cw = 10n ** 18n

test('verifies the pinned fork and rejects bad revision, code, bindings, shard and anchor', async () => {
  const anchor = await client.getBlock({ blockNumber: BigInt(anchorNumber) })
  assert.ok(anchor.hash)
  const fork = { ...manifest, environment: 'anvil-fork', chainId: 31338,
    fork: { blockNumber: anchorNumber, blockHash: anchor.hash } }
  const pinned = await connect(forkClient, fork)
  assert.equal((await getShard(pinned, shard)).active, 27000n * cu)
  await assert.rejects(connect(forkClient, { ...fork, fork: { ...fork.fork, blockHash: keccak256('0xdead') } }), /anchor differs/)
  await assert.rejects(connect(client, { ...manifest, poolManagerCodeHash: keccak256('0xbeef') }), /code hash differs/)
  await assert.rejects(connect(client, { ...manifest, counter: manifest.factory }), /bindings differ/)
  await assert.rejects(connect(client, { ...manifest, implementation: shard }), /supported RC1 builds/)
  const pf = await connect(client, manifest)
  await assert.rejects(getShard(pf, existing), /not a clone/)
})

test('two independent hooks share the LPs and recycle only their own quote', async () => {
  const pf = await connect(client, manifest)
  assert.deepEqual((await listRegistry(pf, 'shards')).addresses, [shard])
  const firstHook = await listRegistry(pf, 'hooks', 0n, 1)
  assert.deepEqual(firstHook.addresses, [existing])
  assert.equal(firstHook.next, 1n)
  assert.deepEqual((await listRegistry(pf, 'hooks', 1n, 1)).addresses, [independent])
  assert.equal((await getReserve(pf)).hooks, 2n)
  assert.equal((await getHookAdmission(pf, shard, independent)).active, 27000n * cu)
  assert.equal((await getLpPosition(pf, shard, lpA)).freeFunded, 20000n * cu)
  const approval = await simulateClaimApproval(pf, shard, lpA, 'funded', 1000n * cu)
  assert.equal(approval.result, true)
  assert.deepEqual(approval.request.args, [shard, BigInt(manifest.funded), 1000n * cu])
  const prepared = await simulateShardAction(pf, shard, lpA, 'redeem', [100000n])
  assert.equal(prepared.request.functionName, 'redeem')
  assert.equal(typeof prepared.result[0], 'bigint')

  const testClient = createTestClient({ chain, mode: 'anvil', transport: http(url) })
  const wallet = createWalletClient({ chain, account: trader, transport: http(url) })
  await testClient.impersonateAccount({ address: trader })
  try {
    const a = await simulateExistingSell(pf, router, trader, existing, shard, 2n * cw, 6000n * cu)
    const first = await client.waitForTransactionReceipt({ hash: await wallet.writeContract(a.request) })
    assert.equal(first.status, 'success')
    const order = { quoteId: 0n, counterAmount: cw, fundedLimit: 3000n * cu,
      deadline: (await client.getBlock()).timestamp + 600n }
    const b = await simulateIndependentOrder(pf, router, trader, independent, order)
    const second = await client.waitForTransactionReceipt({ hash: await wallet.writeContract(b.request) })
    assert.equal(second.status, 'success')
    const [sold] = second.logs.filter(log => isAddressEqual(log.address, independent))
    assert.ok(sold)
    const event = decodeEvent('fixedPriceHook', sold)
    assert.equal(event.eventName, 'Sold')
    assert.deepEqual(event.args, { quoteId: 1n, fundedOut: 3000n * cu, counterIn: cw })

    assert.equal((await getCommitment(pf, shard, existing, 1n, lpA)).lpPart, 4000n * cu)
    assert.equal((await getCommitment(pf, shard, independent, 1n, lpB)).lpPart, 1000n * cu)
    const beforeRecycle = await getShard(pf, shard)
    assert.deepEqual(beforeRecycle.physical, [21000n * cu, 3n * cw])
    assert.deepEqual(beforeRecycle.backing, beforeRecycle.physical)

    const recycle = { ...order, quoteId: 1n }
    const draft = await simulateIndependentOrder(pf, router, trader, independent, recycle)
    assert.equal((await client.waitForTransactionReceipt({ hash: await wallet.writeContract(draft.request) })).status, 'success')
    assert.equal((await getCommitment(pf, shard, independent, 1n)).state, 0)
    assert.equal((await getCommitment(pf, shard, existing, 1n)).state, 2)
    assert.equal((await getLpPosition(pf, shard, lpA)).freeFunded, 16000n * cu)
    assert.deepEqual((await getShard(pf, shard)).physical, [24000n * cu, 2n * cw])
    await assert.rejects(
      simulateIndependentOrder(pf, router, trader, independent, recycle),
      (error: unknown) => error instanceof BaseError && decodeRevert(error)?.cause?.name === 'CommitmentChanged',
    )
    assert.equal((await getShard(await connect(forkClient, {
      ...manifest, chainId: 31338, environment: 'anvil-fork',
      fork: { blockNumber: anchorNumber, blockHash: (await client.getBlock({ blockNumber: BigInt(anchorNumber) })).hash },
    }), shard)).active, 27000n * cu)
  } finally {
    await testClient.stopImpersonatingAccount({ address: trader })
  }
})
