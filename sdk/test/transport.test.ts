import assert from 'node:assert/strict'
import test from 'node:test'
import { createPublicClient } from 'viem'
import { classifyRpcError, makeLive02Transport, type RpcEndpoint, type RpcEvent } from '../src/live02-transport.ts'

/*
 * Endpoints are scripted: each call pops the next behaviour for that method, or uses the default. Time and sleep are
 * virtual, so backoff and cooldown are checked without waiting.
 */
function endpoint(id: string, script: Record<string, (Error | unknown)[]> = {}, fallback: unknown = '0x1') {
  const calls: string[] = []
  const e: RpcEndpoint & { calls: string[] } = {
    id, calls,
    async request({ method }) {
      calls.push(method)
      const next = script[method]?.length ? script[method].shift() : fallback
      if (next instanceof Error) throw next
      return next
    },
  }
  return e
}
const err = (message: string, extra: Record<string, unknown> = {}) => Object.assign(Error(message), extra)
function harness(endpoints: RpcEndpoint[], verify = async (_: RpcEndpoint) => true) {
  const events: RpcEvent[] = []
  const sleeps: number[] = []
  let clock = 0
  const t = makeLive02Transport({ endpoints, verify, retries: 2, backoffMs: 100, maxBackoffMs: 1_000, cooldownMs: 30_000,
    onEvent: e => events.push(e), now: () => clock, sleep: async ms => { sleeps.push(ms); clock += ms }, random: () => 1 })
  return { t, events, sleeps, advance: (ms: number) => { clock += ms } }
}

test('errors are classified so that only transient failures are retried', () => {
  assert.equal(classifyRpcError(err('HTTP request failed', { status: 429 })), 'rate-limit')
  assert.equal(classifyRpcError(err('x', { code: -32005 })), 'rate-limit')
  assert.equal(classifyRpcError(err('pruned history unavailable')), 'history')
  assert.equal(classifyRpcError(err('missing trie node 0xabc')), 'history')
  assert.equal(classifyRpcError(err('eth_getLogs is limited to 0 - 50 blocks range')), 'range')
  assert.equal(classifyRpcError(err('query returned more than 10000 results')), 'range')
  assert.equal(classifyRpcError(err('The request took too long', { name: 'TimeoutError' })), 'unavailable')
  assert.equal(classifyRpcError(err('HTTP request failed', { name: 'HttpRequestError', status: 503 })), 'unavailable')
  assert.equal(classifyRpcError(err('fetch failed')), 'unavailable')
  assert.equal(classifyRpcError(err('execution reverted: Deadline()', { code: 3 })), 'fatal')
  assert.equal(classifyRpcError(err('invalid params', { code: -32602 })), 'fatal')
})

test('a rate-limited request is retried with bounded exponential backoff, then succeeds on the same endpoint', async () => {
  const a = endpoint('a', { eth_blockNumber: [err('429', { status: 429 }), err('429', { status: 429 }), '0x10'] })
  const { t, sleeps } = harness([a])
  assert.equal(await t.request({ method: 'eth_blockNumber' }), '0x10')
  assert.deepEqual(sleeps, [200, 400], 'rate limits wait twice the base backoff: 2 x 100, then 2 x 200')
  assert.equal(a.calls.length, 3)
})

test('identical concurrent reads share one request; writes are never shared or retried', async () => {
  let release!: () => void
  const gate = new Promise<void>(r => { release = r })
  const calls: string[] = []
  const slow: RpcEndpoint = { id: 's', async request({ method }) { calls.push(method); await gate; return '0x2' } }
  const { t, events } = harness([slow])
  const reads = [1, 2, 3].map(() => t.request({ method: 'eth_call', params: [{ to: '0x1', data: '0x' }, '0x10'] }))
  const other = t.request({ method: 'eth_call', params: [{ to: '0x1', data: '0x' }, '0x11'] })
  release()
  assert.deepEqual(await Promise.all(reads), ['0x2', '0x2', '0x2'])
  await other
  assert.equal(calls.length, 2, 'one call per distinct parameter set')
  assert.equal(events.filter(e => e.type === 'dedupe').length, 2)

  const failing = endpoint('w', { eth_sendRawTransaction: [err('fetch failed'), err('fetch failed')] })
  const w = harness([failing, endpoint('b')])
  await assert.rejects(w.t.request({ method: 'eth_sendRawTransaction', params: ['0x00'] }))
  assert.equal(failing.calls.length, 1, 'a write is sent once')
})

test('a pruned log range fails over to a verified secondary; an unverified one is never used', async () => {
  const primary = endpoint('primary', { eth_getLogs: [err('pruned history unavailable')] })
  const secondary = endpoint('secondary', { eth_getLogs: [[{ logIndex: '0x0' }]] })
  const verified: string[] = []
  const { t, events } = harness([primary, secondary], async e => { verified.push(e.id); return true })
  assert.deepEqual(await t.request({ method: 'eth_getLogs', params: [{ fromBlock: '0x1', toBlock: '0x2' }] }), [{ logIndex: '0x0' }])
  assert.deepEqual(verified, ['secondary'])
  assert.equal(t.active(), 'primary', 'a history error does not move recent reads off the primary')
  assert.ok(events.some(e => e.type === 'failover' && e.endpoint === 'secondary'))

  const p2 = endpoint('primary', { eth_getLogs: [err('pruned history unavailable')] })
  const rogue = endpoint('rogue', {}, [{ logIndex: '0x9' }])
  const r = harness([p2, rogue], async () => false)
  await assert.rejects(r.t.request({ method: 'eth_getLogs', params: [{}] }), /pruned/)
  assert.equal(rogue.calls.length, 0)
})

test('a failing state read is not answered by another provider mid-snapshot: the active endpoint switches and the read fails', async () => {
  const down = err('fetch failed')
  const primary = endpoint('primary', { eth_call: [down, down, down], eth_getBalance: [] }, '0xp')
  const secondary = endpoint('secondary', {}, '0xs')
  const { t, advance } = harness([primary, secondary])
  await assert.rejects(t.request({ method: 'eth_call', params: [{}, '0x10'] }), /fetch failed/)
  assert.equal(secondary.calls.length, 0, 'the failed snapshot read was not completed elsewhere')
  assert.equal(t.active(), 'secondary')
  assert.equal(await t.request({ method: 'eth_getBalance', params: ['0x1', '0x10'] }), '0xs', 'the next attempt runs on the secondary')
  advance(30_001)
  assert.equal(t.active(), 'primary', 'the primary is preferred again after its cooldown')
  assert.equal(await t.request({ method: 'eth_getBalance', params: ['0x1', '0x11'] }), '0xp')
})

test('reverts and range errors are returned unchanged: no retry, no failover', async () => {
  const primary = endpoint('primary', { eth_call: [err('execution reverted', { code: 3 })],
    eth_getLogs: [err('eth_getLogs is limited to a 50 block range')] })
  const secondary = endpoint('secondary')
  const { t } = harness([primary, secondary])
  await assert.rejects(t.request({ method: 'eth_call', params: [{}, 'latest'] }), /reverted/)
  await assert.rejects(t.request({ method: 'eth_getLogs', params: [{}] }), /limited/)
  assert.equal(primary.calls.length, 2)
  assert.equal(secondary.calls.length, 0)
  assert.equal(t.active(), 'primary')
})

test('the transport plugs into a viem client', async () => {
  const e = endpoint('a', { eth_chainId: ['0xaa36a7'] })
  const { t } = harness([e])
  const client = createPublicClient({ transport: t.transport })
  assert.equal(await client.getChainId(), 11155111)
})
