import assert from 'node:assert/strict'
import test from 'node:test'
import { createPublicClient, custom, encodeErrorResult, encodeEventTopics, keccak256, type Address } from 'viem'
import {
  connect, customRevertAbi, decodeEvent, decodeRevert, fixedPriceRc1HookAbi, parseManifest, RC1_SOURCE_REVISION,
  ruleXShardAbi,
} from '../src/index.ts'

const addr: Address = '0x0000000000000000000000000000000000001000'
const other: Address = '0x0000000000000000000000000000000000001001'
const hash = keccak256('0x1234')
const manifest = {
  schema: 'porkfolio-deployment/1', protocol: 'rc1', sourceRevision: RC1_SOURCE_REVISION, environment: 'anvil',
  chainId: 31337, factory: addr, implementation: addr, funded: addr, counter: other, poolManager: addr,
  poolManagerCodeHash: hash,
}

test('manifest validates its version, addresses and fork anchor before RPC access', () => {
  assert.equal(parseManifest(manifest).factory, addr)
  assert.throws(() => parseManifest({ ...manifest, protocol: 'rc2' }), /Unsupported/)
  assert.throws(() => parseManifest({ ...manifest, funded: '0xdead' }), /Invalid funded/)
  assert.throws(() => parseManifest({ ...manifest, counter: addr }), /must differ/)
  assert.throws(() => parseManifest({ ...manifest, environment: 'anvil-fork' }), /manifest object/)
  assert.throws(() => parseManifest({ ...manifest, environment: 'anvil-fork',
    fork: { blockHash: hash, blockNumber: '18446744073709551616' } }), /uint64/)
})

test('wrong chain fails before deployment reads', async () => {
  const client = createPublicClient({ transport: custom({
    async request({ method }) {
      assert.equal(method, 'eth_chainId')
      return '0x82'
    },
  }) })
  await assert.rejects(connect(client, manifest), /chain id differs/)
})

test('decodes ERC-7751 wrapper and preserves the inner bigint arguments', () => {
  const raw = encodeErrorResult({ abi: fixedPriceRc1HookAbi, errorName: 'CapacityShortfall', args: [10n ** 22n, 12n] })
  const wrapped = encodeErrorResult({ abi: customRevertAbi, errorName: 'WrappedError',
    args: [addr, '0x575e24b4', raw, '0xa9e35b2f'] })
  assert.deepEqual(decodeRevert(wrapped)?.cause, { name: 'CapacityShortfall', args: [10n ** 22n, 12n] })
  assert.equal(decodeRevert('0xdeadbeef'), undefined)
})

test('decodes indexed hook and quote id plus raw reserves from a shard event', () => {
  const topics = encodeEventTopics({ abi: ruleXShardAbi, eventName: 'Reserved', args: { hook: addr, k: 5n } })
  assert.equal(topics[1]?.slice(-40), addr.slice(2))
  if (typeof topics[1] !== 'string' || typeof topics[2] !== 'string') throw Error('Missing indexed topics')
  const event = decodeEvent('ruleXShard', { topics: [topics[0], topics[1], topics[2]],
    data: '0x00000000000000000000000000000000000000000000000000000000000000ff' })
  assert.equal(event.eventName, 'Reserved')
  if (event.eventName !== 'Reserved') throw Error('Unexpected event')
  assert.deepEqual(event.args, { hook: addr, k: 5n, q: 255n })
})
