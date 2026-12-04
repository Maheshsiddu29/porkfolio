// Research, read-only: can one LP's settlement result be split per commitment from archive state?
// Run: node --experimental-strip-types scripts/investigate-lp-attribution.mjs <lp> [rpc-url] > out.json
//
// Method (no transaction, no key):
// 1. Every commitment starts with Reserved(hook, k). For each, binary-search the block where commitmentOf(hook, k).state
//    became 0 (settled by recycle, recovery or lapse; only recycle emits an event).
// 2. At each settlement block b read lpState and owedTo for the LP at b - 1 and b. With lending off, the LP's holdings
//    (free0 + E + owed0, free1 + owed1) change in b only by settlements, its own deposits and its payouts; the latter are
//    in the logs and are netted out. If two of the LP's commitments settle in the same block the split is ambiguous.
// 3. The per-commitment results must add up to the verified net settlement result of getLive02LpPortfolio.
import { createPublicClient, http } from 'viem'
import { connectRouter02 } from '../src/router02.ts'
import { getLive02LpPortfolio } from '../src/live02-lp-portfolio.ts'
import { scanLive02Logs, dedupeLive02Logs } from '../src/live02-discovery.ts'
import { live02Abis as abi } from '../src/generated/live02.ts'

const lp = process.argv[2]
const url = process.argv[3] ?? 'https://sepolia.gateway.tenderly.co'
let calls = 0
// The public archive endpoint rate-limits bursts: send one request at a time, 80 ms apart, and retry 429s with backoff.
let queue = Promise.resolve()
const throttled = (input, init) => {
  const run = queue.then(() => new Promise(r => setTimeout(r, 80))).then(() => fetch(input, init))
  queue = run.catch(() => {})
  return run
}
const client = createPublicClient({ transport: http(url, { timeout: 60_000, retryCount: 6, retryDelay: 1_000, batch: false,
  fetchFn: throttled, onFetchRequest: () => { calls++ } }) })
const r = await connectRouter02(client)
const pf = r.replacement
const m = pf.manifest
const shard = m.contracts.shard.address
const tip = await client.getBlockNumber()
const portfolio = await getLive02LpPortfolio(r, lp, { blockNumber: tip })
const start = BigInt(m.eventStartBlock)
const reserved = event => abi.shard.find(e => e.type === 'event' && e.name === event)
const scan = await scanLive02Logs(client, { address: shard, event: reserved('Reserved') }, start, tip, { chunk: 50_000n })
const keys = dedupeLive02Logs(scan.logs).map(l => ({ hook: l.args.hook, k: l.args.k, opened: l.blockNumber }))
const read = (functionName, args, blockNumber) => client.readContract({ address: shard, abi: abi.shard, functionName, args, blockNumber })
const holdings = async b => {
  const [[f0, f1, , , e], owed] = await Promise.all([read('lpState', [lp], b), read('owedTo', [lp], b)])
  return { funded: f0 + e + owed[0], counter: f1 + owed[1] }
}

const settlements = []
for (const key of keys) {
  const part = await read('partOf', [key.hook, key.k, lp], key.opened)
  if (part === 0n) continue
  const [state] = await read('commitmentOf', [key.hook, key.k], tip)
  if (state !== 0) { settlements.push({ ...key, part, settledAt: null, note: 'open at tip' }); continue }
  let lo = key.opened, hi = tip
  while (hi - lo > 1n) {
    const mid = (lo + hi) / 2n
    const [s] = await read('commitmentOf', [key.hook, key.k], mid)
    if (s === 0) hi = mid; else lo = mid
  }
  settlements.push({ ...key, part, settledAt: hi })
}
// Net out the LP's own deposits and payouts in each settlement block.
const results = []
for (const s of settlements.filter(x => x.settledAt !== null)) {
  const sameBlock = settlements.filter(x => x.settledAt === s.settledAt).length
  const [before, after] = await Promise.all([holdings(s.settledAt - 1n), holdings(s.settledAt)])
  const dep = portfolio.history.deposits.filter(d => d.blockNumber === s.settledAt)
  const pay = portfolio.history.payouts.filter(p => p.blockNumber === s.settledAt)
  const delta = {
    funded: after.funded - before.funded - dep.reduce((x, d) => x + d.funded, 0n) + pay.filter(p => p.token === 'funded').reduce((x, p) => x + p.amount, 0n),
    counter: after.counter - before.counter - dep.reduce((x, d) => x + d.counter, 0n) + pay.filter(p => p.token === 'counter').reduce((x, p) => x + p.amount, 0n),
  }
  // Hook A and Hook B declare different Recycled events (Hook B adds edgePips): match either.
  const recycledEvents = [abi.hookA, abi.hookB].map(a => a.find(e => e.type === 'event' && e.name === 'Recycled'))
  const recycled = await client.getLogs({ address: s.hook, events: recycledEvents, fromBlock: s.settledAt, toBlock: s.settledAt })
    .then(logs => logs.filter(l => l.args.k === s.k))
  results.push({ hook: s.hook, quoteId: s.k, part: s.part, settledAt: s.settledAt, kind: recycled.length ? 'recycled' : 'recovered or lapsed',
    ambiguous: sameBlock > 1, delta })
}
const sum = results.reduce((x, r2) => ({ funded: x.funded + r2.delta.funded, counter: x.counter + r2.delta.counter }), { funded: 0n, counter: 0n })
const report = { lp, rpc: new URL(url).host, tip, commitmentsScanned: keys.length, lpCommitments: settlements.length, open: settlements.filter(s => s.settledAt === null).length,
  results, sumOfParts: sum, verifiedNet: portfolio.settlement, reconciles: portfolio.settlement.status === 'verified' &&
    sum.funded === portfolio.settlement.net.funded && sum.counter === portfolio.settlement.net.counter, rpcRequests: calls }
console.log(JSON.stringify(report, (_, v) => typeof v === 'bigint' ? v.toString() : v, 2))
