import { custom, http, type Transport } from 'viem'

/*
 * Read transport with bounded retries, in-flight deduplication and verified failover across public RPC endpoints.
 *
 * Consistency rule. A snapshot (several reads pinned to one block number) must come from one provider: two providers can
 * disagree about the block at a recent height, and an `eth_call` result carries no block hash to check. So state reads
 * (`eth_call`, `eth_getBalance`, `eth_getCode`, gas estimates, ...) always go to the *active* endpoint. When it fails
 * after its retries, the transport makes the next verified endpoint active and rethrows; the caller's next attempt then
 * runs entirely on that endpoint.
 *
 * Only self-identifying reads fail over inside one call: logs, blocks and transactions carry their block hash, which the
 * log index and the activity checks compare with canonical headers. A history error ("pruned history unavailable",
 * "missing trie node") on any read also fails over, because the active endpoint cannot serve that block at all.
 *
 * An endpoint is used for failover only after `verify` accepted it (chain ID, deployment anchor hash, contract code), and
 * an endpoint that fails verification is never used. Transactions are not sent through this transport: wallets submit
 * them, and no write method is deduplicated or retried.
 */

export type RpcErrorClass = 'rate-limit' | 'unavailable' | 'history' | 'range' | 'fatal'
export type RpcEndpoint = Readonly<{ id: string; request: (args: { method: string; params?: unknown }) => Promise<unknown> }>
export type RpcEvent = Readonly<{
  type: 'request' | 'retry' | 'failover' | 'switch' | 'dedupe' | 'error' | 'verified' | 'rejected'
  endpoint: string; method: string; errorClass?: RpcErrorClass; message?: string
}>

/** Reads whose results name their own block hash or transaction hash, so any verified endpoint may answer them. */
const SELF_IDENTIFYING = new Set(['eth_getLogs', 'eth_getBlockByNumber', 'eth_getBlockByHash', 'eth_getTransactionByHash',
  'eth_getTransactionReceipt', 'eth_chainId', 'eth_blockNumber'])
/** Never deduplicated, retried or failed over. */
const WRITES = new Set(['eth_sendRawTransaction', 'eth_sendTransaction', 'eth_sign', 'personal_sign', 'eth_signTypedData_v4'])

type Walkable = { status?: number; code?: number; name?: string; message?: string; shortMessage?: string; details?: string
  cause?: unknown; walk?: (fn: (e: unknown) => boolean) => unknown }

/** Classifies a transport error. Only `rate-limit` and `unavailable` are retried on the same endpoint. */
export function classifyRpcError(error: unknown): RpcErrorClass {
  const chain: Walkable[] = []
  for (let e = error as Walkable | undefined; e && chain.length < 8; e = e.cause as Walkable | undefined) chain.push(e)
  const text = chain.map(e => `${e.message ?? ''} ${e.details ?? ''} ${e.shortMessage ?? ''}`).join(' ').toLowerCase()
  if (chain.some(e => e.status === 429 || e.code === -32005 || e.code === -32016) || /rate limit|too many requests/.test(text)) {
    return 'rate-limit'
  }
  if (/pruned|missing trie node|history (is )?not available|historical state|header not found|unknown block/.test(text)) return 'history'
  if (/block range|range (is )?too (large|wide)|limited to|more than \d+ (results|logs)|query returned more than|exceed(s|ed)? .*(range|limit|results)|too many (results|logs|blocks)/.test(text)) {
    return 'range'
  }
  if (chain.some(e => e.name === 'TimeoutError' || e.name === 'HttpRequestError' && !(e.status && e.status < 500) ||
      (e.status !== undefined && e.status >= 500)) || /fetch failed|failed to fetch|network|timed? ?out|econnre|socket/.test(text)) {
    return 'unavailable'
  }
  return 'fatal'
}

/** A viem `http` endpoint with no retries of its own; retries and failover belong to `makeLive02Transport`. */
export function httpEndpoint(url: string, { timeout = 8_000, batch = { batchSize: 8, wait: 20 } }:
  { timeout?: number; batch?: false | { batchSize: number; wait: number } } = {}): RpcEndpoint {
  const transport = http(url, { batch, retryCount: 0, timeout })({ retryCount: 0 })
  return { id: new URL(url).host, request: transport.request as RpcEndpoint['request'] }
}

export type Live02TransportOptions = Readonly<{
  endpoints: readonly RpcEndpoint[]
  /** Proves an endpoint serves the expected chain and deployment. Called once per endpoint before it is used for failover. */
  verify?: (endpoint: RpcEndpoint) => Promise<boolean>
  /** Retries per endpoint for rate-limit and unavailable errors. */
  retries?: number
  /** First backoff in ms; doubles per retry up to `maxBackoffMs`, with jitter in [50%, 100%]. Rate limits wait twice as long. */
  backoffMs?: number
  maxBackoffMs?: number
  /** How long an endpoint that exhausted its retries stays out of the active slot, in ms. */
  cooldownMs?: number
  onEvent?: (event: RpcEvent) => void
  now?: () => number
  sleep?: (ms: number) => Promise<void>
  random?: () => number
}>

/**
 * Builds the transport. The first endpoint is the primary: after its cooldown it becomes active again, so a temporary
 * outage does not move all reads to a secondary for the rest of the session.
 */
export function makeLive02Transport(options: Live02TransportOptions) {
  const { endpoints, verify, retries = 2, backoffMs = 300, maxBackoffMs = 4_000, cooldownMs = 30_000, onEvent = () => {},
    now = Date.now, sleep = ms => new Promise(r => setTimeout(r, ms)), random = Math.random } = options
  if (!endpoints.length) throw Error('At least one RPC endpoint is required')
  const health = endpoints.map(() => ({ until: 0 }))
  // The primary is trusted as configured; every other endpoint is checked before its first use.
  const verdict = new Map<number, Promise<boolean>>([[0, Promise.resolve(true)]])
  const inflight = new Map<string, Promise<unknown>>()
  let active = 0

  const verified = (i: number) => {
    if (!verdict.has(i)) {
      verdict.set(i, (verify ? verify(endpoints[i]) : Promise.resolve(false)).then(ok => {
        onEvent({ type: ok ? 'verified' : 'rejected', endpoint: endpoints[i].id, method: 'verify' })
        return ok
      }, () => {
        verdict.delete(i)
        return false
      }))
    }
    return verdict.get(i)!
  }
  function current() {
    if (active !== 0 && health[0].until <= now()) active = 0
    return active
  }
  async function nextActive(failed: number) {
    for (let step = 1; step < endpoints.length; step++) {
      const i = (failed + step) % endpoints.length
      if (health[i].until <= now() && await verified(i)) return i
    }
    return null
  }

  async function attempt(i: number, method: string, params: unknown) {
    for (let n = 0; ; n++) {
      onEvent({ type: 'request', endpoint: endpoints[i].id, method })
      try {
        return await endpoints[i].request({ method, params })
      } catch (error) {
        const kind = classifyRpcError(error)
        if ((kind !== 'rate-limit' && kind !== 'unavailable') || n >= retries || WRITES.has(method)) throw error
        const base = Math.min(maxBackoffMs, backoffMs * 2 ** n) * (kind === 'rate-limit' ? 2 : 1)
        onEvent({ type: 'retry', endpoint: endpoints[i].id, method, errorClass: kind })
        await sleep(Math.round(base * (0.5 + random() / 2)))
      }
    }
  }

  async function send(method: string, params: unknown): Promise<unknown> {
    const first = current()
    try {
      return await attempt(first, method, params)
    } catch (error) {
      const kind = classifyRpcError(error)
      onEvent({ type: 'error', endpoint: endpoints[first].id, method, errorClass: kind,
        message: (error as Walkable).shortMessage ?? (error as Walkable).message?.split('\n')[0] })
      if (WRITES.has(method) || kind === 'fatal' || kind === 'range') throw error
      if (kind !== 'history') health[first].until = now() + cooldownMs
      const next = await nextActive(first)
      if (next === null) throw error
      if (kind !== 'history' && active === first) {
        active = next
        onEvent({ type: 'switch', endpoint: endpoints[next].id, method })
      }
      if (!SELF_IDENTIFYING.has(method) && kind !== 'history') throw error
      onEvent({ type: 'failover', endpoint: endpoints[next].id, method, errorClass: kind })
      return attempt(next, method, params)
    }
  }

  async function request({ method, params }: { method: string; params?: unknown }) {
    if (WRITES.has(method)) return send(method, params)
    const key = `${method}:${JSON.stringify(params ?? [])}`
    const shared = inflight.get(key)
    if (shared) {
      onEvent({ type: 'dedupe', endpoint: endpoints[current()].id, method })
      return shared
    }
    const pending = send(method, params).finally(() => inflight.delete(key))
    inflight.set(key, pending)
    return pending
  }

  const transport: Transport = custom({ request } as never, { retryCount: 0, key: 'live02-failover', name: 'LIVE-02 failover' })
  return { transport, request, active: () => endpoints[current()].id, verified: (id: string) => {
    const i = endpoints.findIndex(e => e.id === id)
    return i < 0 ? Promise.resolve(false) : verified(i)
  } }
}
