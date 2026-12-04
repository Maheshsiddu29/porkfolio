import assert from 'node:assert/strict'
import test from 'node:test'
import { concatHex, isAddressEqual, zeroAddress, type Address, type Hex } from 'viem'
import {
  DEPOSIT_PRICE, PPM, depositValue, eligibleWithdrawalFraction, getLive02LpPortfolio, live02PoolKey, parseRouter02Manifest,
  planLive02ClaimConversion, planLive02Deposit, previewLive02Withdrawal, releaseManifest, valueLive02Reserve, type Router02,
} from '../src/index.ts'

const m = releaseManifest('replacement')
const legacy = releaseManifest('legacy')
const r02 = parseRouter02Manifest()
const c = m.contracts
const lp: Address = '0x00000000000000000000000000000000000000a1'
const START = BigInt(m.eventStartBlock)
const TIP = START + 9_000n
const T0 = 1_800_000_000n
const ts = (n: bigint) => T0 + (n - START) * 12n
const NOW = ts(TIP)
const hex = (n: bigint | number, salt = 'b') => `0x${salt.repeat(2)}${BigInt(n).toString(16).padStart(62, '0')}` as Hex
const MIN = BigInt(m.params.minValue)
const USD = 1_000_000n
const ETH = 10n ** 18n
const q96 = 1n << 96n
const counterIsCurrency0 = isAddressEqual(live02PoolKey(m, 'A').currency0, m.tokens.counter.address)
// 1 pETH = 3,000 pUSD, as raw pUSD per raw pETH in Q96, oriented like the pool.
const PRICE = counterIsCurrency0 ? 3_000n * USD * q96 / ETH : ETH * q96 / (3_000n * USD)

type Log = { address: Address; blockNumber: bigint; blockHash: Hex; transactionHash: Hex; logIndex: number; eventName: string
  args: Record<string, unknown> }
let logIndex = 0
const shardLog = (eventName: string, block: bigint, tx: Hex, args: Record<string, unknown>): Log =>
  ({ address: c.shard.address, blockNumber: block, blockHash: hex(block), transactionHash: tx, logIndex: logIndex++, eventName, args })
const deposited = (block: bigint, a0: bigint, a1 = 0n, who = lp) => shardLog('Deposited', block, hex(block, 'd'), { lp: who, a0, a1 })
const payout = (block: bigint, token: 'funded' | 'counter', amount: bigint, tx = hex(block, 'e')): Log =>
  ({ address: m.poolManager.address, blockNumber: block, blockHash: hex(block), transactionHash: tx, logIndex: logIndex++,
    eventName: 'Transfer', args: { caller: c.shard.address, from: c.shard.address, to: lp, id: BigInt(m.tokens[token].claimId), amount } })

type State = {
  index?: bigint; free0?: bigint; free1?: bigint; lock0?: bigint; lock1?: bigint; E?: bigint; floor?: bigint; owed?: [bigint, bigint]
  instant?: [bigint, bigint] | Error; sleeve?: Address; oracle?: { validUntil: bigint; uncertaintyPips?: bigint } | Error
  logs?: Log[]; parts?: Record<string, bigint>; commitments?: Record<string, [number, bigint, bigint, bigint, bigint, bigint]>
  getLogs?: (p: { fromBlock: bigint; toBlock: bigint; event?: { name: string } }) => Log[]
  headerHash?: (n: bigint) => Hex; wallet?: Partial<Record<'funded' | 'counter', Partial<Record<string, bigint>>>>
}

function fakeRouter(s: State) {
  const logs = s.logs ?? []
  const key = (hook: Address, k: bigint) => `${hook.toLowerCase()}:${k}`
  const w = (token: 'funded' | 'counter', field: string, fallback: bigint) => s.wallet?.[token]?.[field] ?? fallback
  const tokenOf = (address: Address) => isAddressEqual(address, m.tokens.funded.address) ? 'funded' : 'counter'
  const claimToken = (id: bigint) => id === BigInt(m.tokens.funded.claimId) ? 'funded' : 'counter'
  const client = {
    getBlockNumber: async () => TIP,
    getBlock: async ({ blockNumber }: { blockNumber: bigint }) =>
      ({ hash: s.headerHash?.(blockNumber) ?? hex(blockNumber), timestamp: ts(blockNumber), number: blockNumber }),
    getCode: async ({ address }: { address: Address }) => isAddressEqual(address, c.shard.address)
      ? concatHex(['0x363d3d373d3d3d363d73', c.shardImplementation.address, '0x5af43d82803e903d91602b57fd5bf3']) : '0x00',
    getBalance: async () => ETH / 10n,
    getLogs: async (p: { fromBlock: bigint; toBlock: bigint; event?: { name: string }; args?: { to?: Address } }) => {
      const hit = s.getLogs ? s.getLogs(p) : logs
      return hit.filter(l => l.blockNumber >= p.fromBlock && l.blockNumber <= p.toBlock &&
        (p.event?.name === 'Transfer' ? l.eventName === 'Transfer' && isAddressEqual(l.args.to as Address, p.args!.to!)
          : l.eventName !== 'Transfer'))
    },
    simulateContract: async ({ args }: { args: [bigint] }) => {
      if (s.instant instanceof Error) throw s.instant
      const [a, b] = s.instant ?? [0n, 0n]
      return { result: args[0] === PPM ? [a, b] : [a * args[0] / PPM, b * args[0] / PPM] }
    },
    readContract: async ({ address, functionName, args = [] }: { address: Address; functionName: string; args?: readonly unknown[] }) => {
      switch (functionName) {
        case 'isShard': return true
        case 'idxOfLp': return s.index ?? 0n
        case 'lpState': return [s.free0 ?? 0n, s.free1 ?? 0n, s.lock0 ?? 0n, s.lock1 ?? 0n, s.E ?? 0n, false]
        case 'lotFloor': return s.floor ?? 0n
        case 'pendingTranches': return 0n
        case 'owedTo': return s.owed ?? [0n, 0n]
        case 'sleeve': return s.sleeve ?? zeroAddress
        case 'currentReference':
          if (s.oracle instanceof Error) throw s.oracle
          return { priceX96: PRICE, uncertaintyPips: s.oracle?.uncertaintyPips ?? 10n, validUntil: s.oracle?.validUntil ?? NOW + 600n, liveSources: 2n }
        case 'partOf': return s.parts?.[key(args[0] as Address, args[1] as bigint)] ?? 0n
        case 'commitmentOf': return s.commitments?.[key(args[0] as Address, args[1] as bigint)] ?? [0, 0n, 0n, 0n, 0n, 0n]
        case 'balanceOf':
          return isAddressEqual(address, m.poolManager.address) ? w(claimToken(args[1] as bigint), 'claims', 0n)
            : w(tokenOf(address), 'balance', 0n)
        case 'allowance':
          if (isAddressEqual(address, m.poolManager.address)) {
            const toShard = isAddressEqual(args[1] as Address, c.shard.address)
            return w(claimToken(args[2] as bigint), toShard ? 'claimAllowance' : 'claimGatewayAllowance', 0n)
          }
          return w(tokenOf(address), 'gatewayAllowance', 0n)
      }
      assert.fail(`unexpected read ${functionName}`)
    },
  }
  return { manifest: r02, default: 'replacement', replacement: { client, manifest: m,
    deployment: { chainId: m.chainId, factory: c.factory.address, implementation: c.shardImplementation.address,
      poolManager: m.poolManager.address, funded: m.tokens.funded.address, counter: m.tokens.counter.address } },
  legacy: { client, manifest: legacy } } as unknown as Router02
}

// ------------------------------------------------------------------ portfolio snapshot

test('a new LP has no position, no lots and a zero settlement result over a complete scan', async () => {
  const p = await getLive02LpPortfolio(fakeRouter({}), lp)
  assert.equal(p.position.index, 0n)
  assert.equal(p.withdrawal.status, 'no-position')
  assert.equal(p.withdrawal.instant, null, 'no simulation without an account')
  assert.deepEqual(p.lots.lots, [])
  assert.equal(p.lots.verified, true)
  assert.equal(p.history.complete, true)
  assert.deepEqual(p.settlement.net, { funded: 0n, counter: 0n })
  assert.equal(p.valuation.status, 'priced')
  assert.equal(p.valuation.position, 0n)
  assert.equal(p.block.number, TIP)
})

test('a mature LP: every lot is past maturity, the floor is zero and the whole unlocked balance is withdrawable', async () => {
  const block = TIP - 8_000n // 96,000 s earlier: past the 86,400 s lot
  const p = await getLive02LpPortfolio(fakeRouter({ index: 1n, free0: 1_500n * USD, instant: [1_500n * USD, 0n],
    logs: [deposited(block, 1_500n * USD)] }), lp)
  assert.equal(p.lots.lots.length, 1)
  assert.equal(p.lots.lots[0].mature, true)
  assert.equal(p.lots.lots[0].maturesAt, ts(block) + 86_400n, 'maturity from the deposit block timestamp')
  assert.equal(p.lots.verified, true, 'no unexpired lot and a zero on-chain floor agree')
  assert.equal(p.withdrawal.status, 'withdrawable')
  assert.deepEqual(p.withdrawal.maturityRestricted, { funded: 0n, counter: 0n })
  assert.deepEqual(p.settlement.net, { funded: 0n, counter: 0n })
})

// Two lots with different maturities: only the unexpired one holds a floor, and the rebuilt floor must equal the shard's.
test('multiple deposits keep separate maturities; the unexpired lot alone is the floor and is cross-checked on-chain', async () => {
  const old = TIP - 8_000n
  const recent = TIP - 300n // 3,600 s ago
  const floor = depositValue(0n, ETH / 2n)
  const logs = [deposited(old, 1_500n * USD), deposited(recent, 0n, ETH / 2n), deposited(recent - 1n, 2_000n * USD, 0n,
    '0x00000000000000000000000000000000000000b2')]
  const s: State = { index: 2n, free0: 1_500n * USD, free1: ETH / 2n, floor, instant: [500n * USD, ETH / 6n], logs }
  const p = await getLive02LpPortfolio(fakeRouter(s), lp)
  assert.equal(p.lots.lots.length, 2, 'other LPs’ deposits are excluded')
  assert.deepEqual(p.lots.lots.map(l => l.mature), [true, false])
  assert.equal(p.lots.nextMaturityAt, ts(recent) + 86_400n)
  assert.equal(p.lots.verified, true)
  assert.equal(p.withdrawal.status, 'partially-withdrawable')
  assert.deepEqual(p.withdrawal.reasons, ['unexpired-lots'])
  assert.deepEqual(p.withdrawal.maturityRestricted, { funded: 1_000n * USD, counter: ETH / 2n - ETH / 6n })
  const mismatch = await getLive02LpPortfolio(fakeRouter({ ...s, floor: floor + 1n }), lp)
  assert.equal(mismatch.lots.verified, false, 'a lot list that does not reproduce lotFloor is not presented as verified')
})

test('partially committed liquidity: exposures come from Reserved logs and partOf, and must add up to the committed balance', async () => {
  const A = c.hookA.address
  const B = legacy.contracts.hookB.address
  const logs = [deposited(TIP - 8_000n, 1_500n * USD),
    shardLog('Reserved', TIP - 50n, hex(1, 'f'), { hook: A, k: 7n, q: 600n * USD }),
    shardLog('Reserved', TIP - 40n, hex(2, 'f'), { hook: B, k: 7n, q: 100n * USD }),
    shardLog('Reserved', TIP - 30n, hex(3, 'f'), { hook: A, k: 8n, q: 50n * USD })]
  const deadline = NOW + 120n
  const s: State = { index: 1n, free0: 1_100n * USD, E: 400n * USD, instant: [1_100n * USD, 0n], logs,
    parts: { [`${A.toLowerCase()}:7`]: 300n * USD, [`${B.toLowerCase()}:7`]: 100n * USD },
    commitments: { [`${A.toLowerCase()}:7`]: [2, 600n * USD, 0n, ETH / 5n, 2n, deadline],
      [`${B.toLowerCase()}:7`]: [1, 100n * USD, 100n * USD, 0n, 1n, NOW - 1n] } }
  const p = await getLive02LpPortfolio(fakeRouter(s), lp)
  assert.equal(p.exposures.verified, true)
  assert.equal(p.exposures.items.length, 2, 'the settled commitment (part 0) is not an exposure')
  const filled = p.exposures.items.find(e => e.state === 'filled')!
  assert.deepEqual([filled.release, filled.hook, filled.quoteId], ['replacement', 'A', 7n])
  assert.deepEqual(filled.inKind, { funded: 0n, counter: ETH / 10n }, 'half the pool’s pETH for half the funding')
  const reserved = p.exposures.items.find(e => e.state === 'reserved')!
  assert.deepEqual([reserved.release, reserved.hook, reserved.expired], ['legacy', 'B', true], 'quote 7 on two hooks stays separate')
  assert.deepEqual(reserved.inKind, { funded: 100n * USD, counter: 0n })
  assert.equal(p.capital.funded.committed, 400n * USD)
  assert.equal(p.capital.funded.total, 1_500n * USD, 'parts of the position do not overlap: unlocked + committed')
  assert.deepEqual(p.settlement.net, { funded: 0n, counter: 0n }, 'open commitments are counted at their original amount')
  const inKind = valueLive02Reserve(m, [100n * USD, ETH / 10n], { priceX96: PRICE, validAtBlock: true, withinHookLimit: true })
  assert.equal(p.valuation.committedInKind, inKind)
  const short = await getLive02LpPortfolio(fakeRouter({ ...s, E: 401n * USD }), lp)
  assert.equal(short.exposures.verified, false)
  assert.equal(short.valuation.position, null, 'no total value while a committed part is unaccounted for')
})

// The settlement identity: holdings + payouts - deposits. Negative pUSD with positive pETH is an in-kind recovery.
test('settlement results are net token quantities from deposits, payouts and current balances, and can be negative', async () => {
  const logs = [deposited(TIP - 8_000n, 1_500n * USD), deposited(TIP - 7_000n, 500n * USD),
    shardLog('Exited', TIP - 100n, hex(9, 'e'), { lp, p0: 200n * USD, p1: 0n }), payout(TIP - 100n, 'funded', 200n * USD, hex(9, 'e')),
    payout(TIP - 90n, 'counter', ETH / 100n)]
  const p = await getLive02LpPortfolio(fakeRouter({ index: 1n, free0: 1_290n * USD, free1: ETH / 20n, E: 0n,
    instant: [1_290n * USD, ETH / 20n], logs }), lp)
  assert.deepEqual(p.history.deposited, { funded: 2_000n * USD, counter: 0n })
  assert.deepEqual(p.history.paid, { funded: 200n * USD, counter: ETH / 100n })
  assert.deepEqual(p.history.payouts.map(x => x.kind), ['withdrawal', 'other'], 'a payout without a shard event is a completion or claim')
  // 1,290 + 200 - 2,000 = -510 pUSD; 0.05 + 0.01 = +0.06 pETH
  assert.deepEqual(p.settlement.net, { funded: -510n * USD, counter: 6n * ETH / 100n })
  assert.equal(p.settlement.status, 'verified')
})

test('lending, an incomplete scan and a replaced block each withhold the settlement result instead of guessing', async () => {
  const lending = await getLive02LpPortfolio(fakeRouter({ sleeve: '0x00000000000000000000000000000000000000c3' }), lp)
  assert.deepEqual([lending.settlement.status, lending.lending.enabled], ['unsupported', true])
  const bad = START + 3_100n
  const gappy = await getLive02LpPortfolio(fakeRouter({ index: 1n, free0: USD * 1_000n, instant: [0n, 0n],
    getLogs: p => { if (p.fromBlock <= bad && bad <= p.toBlock) throw Error('upstream timeout'); return [] } }), lp,
  { chunk: 2_000n, minChunk: 500n })
  assert.equal(gappy.history.complete, false)
  assert.ok(gappy.history.gaps.length >= 1)
  assert.equal(gappy.settlement.status, 'incomplete')
  assert.equal(gappy.lots.verified, false)
  const reorg = await getLive02LpPortfolio(fakeRouter({ logs: [payout(TIP - 5n, 'funded', USD)],
    headerHash: n => n === TIP - 5n ? hex(n, 'f') : hex(n) }), lp)
  assert.equal(reorg.history.reorged, 1)
  assert.deepEqual(reorg.history.payouts, [])
  assert.equal(reorg.settlement.status, 'incomplete')
})

test('a stale or unreadable price keeps token quantities and withholds every equivalent value', async () => {
  const stale = await getLive02LpPortfolio(fakeRouter({ index: 1n, free0: 1_000n * USD, free1: ETH, instant: [1_000n * USD, ETH],
    oracle: { validUntil: NOW - 1n } }), lp)
  assert.equal(stale.valuation.status, 'reference-invalid')
  assert.deepEqual([stale.valuation.position, stale.valuation.free, stale.valuation.withdrawable], [null, null, null])
  assert.equal(stale.capital.counter.unlocked, ETH, 'quantities are unaffected')
  const uncertain = await getLive02LpPortfolio(fakeRouter({ oracle: { validUntil: NOW + 60n, uncertaintyPips: 10n ** 9n } }), lp)
  assert.equal(uncertain.valuation.status, 'reference-invalid')
  // The adapter fails closed by reverting (InsufficientSources) when its sources are stale: a refused price.
  const refused = await getLive02LpPortfolio(fakeRouter({ oracle: Error('execution reverted: InsufficientSources(0, 1)') }), lp)
  assert.equal(refused.valuation.status, 'reference-invalid')
  const down = await getLive02LpPortfolio(fakeRouter({ oracle: Error('HTTP request failed. Status: 503') }), lp)
  assert.equal(down.valuation.status, 'reference-unavailable')
  const priced = await getLive02LpPortfolio(fakeRouter({ index: 1n, free0: 1_000n * USD, free1: ETH, instant: [1_000n * USD, ETH] }), lp)
  const expected = valueLive02Reserve(m, [1_000n * USD, ETH], { priceX96: PRICE, validAtBlock: true, withinHookLimit: true })!
  assert.equal(priced.valuation.position, expected)
  assert.ok(4_000n * USD - expected <= 1n, '1,000 pUSD + 1 pETH at 3,000, less the Q96 rounding of the test price')
})

test('a failing redeem simulation is reported, not replaced by a frontend estimate', async () => {
  const p = await getLive02LpPortfolio(fakeRouter({ index: 1n, free0: USD * 1_000n, instant: Error('execution reverted: Unbacked') }), lp)
  assert.equal(p.withdrawal.instant, null)
  assert.match(p.withdrawal.simulationError!, /Unbacked/)
  assert.equal(p.withdrawal.status, 'no-position')
})

test('withdrawal previews simulate the exact fraction at one block', async () => {
  const r = fakeRouter({ index: 1n, instant: [1_000n * USD, 0n] })
  const preview = await previewLive02Withdrawal(r.replacement, lp, 250_000n)
  assert.deepEqual([preview.funded, preview.counter, preview.blockNumber], [250n * USD, 0n, TIP])
  await assert.rejects(previewLive02Withdrawal(r.replacement, lp, 0n), /0\.0001% to 100%/)
})

// ------------------------------------------------------------------ guided deposit and claims plans

const owner = lp
const fresh = (over: Partial<Record<'funded' | 'counter', Partial<Record<string, bigint>>>> = {}) => ({
  funded: { balance: 5_000n * USD, gatewayAllowance: 0n, claims: 0n, claimAllowance: 0n, claimGatewayAllowance: 0n, ...over.funded },
  counter: { balance: ETH, gatewayAllowance: 0n, claims: 0n, claimAllowance: 0n, claimGatewayAllowance: 0n, ...over.counter },
})
const required = (plan: ReturnType<typeof planLive02Deposit>) => plan.steps.filter(s => s.required).map(s => `${s.action}:${s.token ?? ''}:${s.amount}`)

// After each confirmed transaction the plan is rebuilt from the wallet; it must resume at exactly the next step.
test('a deposit plan resumes after an interruption at every step from wallet state alone', () => {
  const amount = 1_500n * USD
  assert.deepEqual(required(planLive02Deposit(owner, fresh(), amount, 0n, MIN)),
    [`approve-gateway:funded:${amount}`, `mint-claims:funded:${amount}`, `approve-claims:funded:${amount}`, 'deposit::0'])
  assert.deepEqual(required(planLive02Deposit(owner, fresh({ funded: { gatewayAllowance: amount } }), amount, 0n, MIN)),
    [`mint-claims:funded:${amount}`, `approve-claims:funded:${amount}`, 'deposit::0'], 'after the gateway approval')
  // The mint used the ERC-20 allowance and returned claims; the gateway approval is no longer listed at all.
  assert.deepEqual(required(planLive02Deposit(owner, fresh({ funded: { claims: amount, balance: 3_500n * USD } }), amount, 0n, MIN)),
    [`approve-claims:funded:${amount}`, 'deposit::0'], 'after minting')
  const ready = planLive02Deposit(owner, fresh({ funded: { claims: amount, claimAllowance: amount } }), amount, 0n, MIN)
  assert.deepEqual(required(ready), ['deposit::0'], 'after the shard approval only the deposit remains')
  assert.equal(ready.status, 'ready')
  assert.deepEqual(ready.steps.at(-1)!.intent, { kind: 'lp', action: 'deposit', owner, fundedAmount: amount, counterAmount: 0n })
})

test('existing claims are used before any token is converted, and only the shortfall is minted', () => {
  const plan = planLive02Deposit(owner, fresh({ funded: { claims: 400n * USD, claimAllowance: 10_000n * USD } }), 1_500n * USD, 0n, MIN)
  assert.deepEqual(plan.reusedClaims, { funded: 400n * USD, counter: 0n })
  assert.deepEqual(required(plan), [`approve-gateway:funded:${1_100n * USD}`, `mint-claims:funded:${1_100n * USD}`, 'deposit::0'])
  const both = planLive02Deposit(owner, fresh({ counter: { claims: ETH / 2n } }), 1_000n * USD, ETH / 2n, MIN)
  assert.deepEqual(both.steps.map(s => `${s.action}:${s.token ?? ''}`),
    ['approve-gateway:funded', 'mint-claims:funded', 'approve-claims:funded', 'approve-claims:counter', 'deposit:'])
})

test('below-minimum deposits and insufficient balances are identified before any wallet request', () => {
  const low = planLive02Deposit(owner, fresh(), 999_999_999n, 0n, MIN)
  assert.equal(low.status, 'below-minimum')
  assert.equal(planLive02Deposit(owner, fresh(), 0n, MIN / DEPOSIT_PRICE.counter + 1n, MIN).status, 'ready',
    'just over 1/3 pETH meets the minimum')
  const poor = planLive02Deposit(owner, fresh({ funded: { balance: 100n * USD, claims: 50n * USD } }), 1_500n * USD, 0n, MIN)
  assert.equal(poor.status, 'insufficient-balance')
  assert.deepEqual(poor.shortfall, { token: 'funded', need: 1_450n * USD, balance: 100n * USD })
  assert.equal(planLive02Deposit(owner, fresh(), 0n, 0n, MIN).status, 'empty')
  assert.throws(() => planLive02Deposit(owner, fresh(), 1n << 96n, 0n, MIN), /96-bit/)
})

test('claim conversion asks for the gateway allowance only when it is missing', () => {
  const amount = 1_234n
  const missing = planLive02ClaimConversion(owner, fresh({ funded: { claims: amount } }), 'funded', amount)
  assert.deepEqual(missing.steps.map(s => [s.action, s.required]), [['approve-claims-gateway', true], ['redeem-claims', true]])
  const enough = planLive02ClaimConversion(owner, fresh({ counter: { claims: amount, claimGatewayAllowance: 10n ** 30n } }), 'counter', amount)
  assert.deepEqual(enough.steps.map(s => [s.action, s.required]), [['approve-claims-gateway', false], ['redeem-claims', true]])
  assert.equal(planLive02ClaimConversion(owner, fresh(), 'funded', amount).status, 'insufficient-claims')
  assert.equal(planLive02ClaimConversion(owner, fresh(), 'funded', 0n).status, 'empty')
})

// ------------------------------------------------------------------ eligible-share withdrawals

/** The shard's `_want` and `_limit` (RuleXLedger), used only to check the fraction mapping numerically. */
function redeemModel(u0: bigint, u1: bigint, E: bigint, floor: bigint, frac: bigint) {
  const [w0, w1] = frac >= PPM ? [u0, u1] : [u0 * frac / PPM, u1 * frac / PPM]
  const need = depositValue(w0, w1)
  const h = depositValue(u0, u1) + E * DEPOSIT_PRICE.funded - floor
  if (need <= h) return [w0, w1]
  if (h <= 0n) return [0n, 0n]
  return [w0 * h / need, w1 * h / need]
}

test('a share of the eligible amount maps to the redeem fraction that pays close to that share and never more than eligible', () => {
  let seed = 7n
  let binding = 0
  const draw = () => (seed = (seed * 6364136223846793005n + 1442695040888963407n) % (1n << 64n))
  const rand = (n: bigint) => ((draw() << 64n) | draw()) % n
  for (let i = 0; i < 400; i++) {
    const u0 = rand(5_000n * USD) + 1n
    const u1 = rand(2n * ETH)
    const E = rand(500n * USD)
    const floor = rand(depositValue(u0, u1) + 1n)
    const [i0, i1] = redeemModel(u0, u1, E, floor, PPM)
    if (i0 === 0n && i1 === 0n) continue
    for (const p of [1n, 250_000n, 500_000n, 999_999n, PPM]) {
      let fraction: bigint
      try { fraction = eligibleWithdrawalFraction(p, { funded: u0, counter: u1 }, { funded: i0, counter: i1 }) } catch { continue }
      const [p0, p1] = redeemModel(u0, u1, E, floor, fraction)
      assert.ok(p0 <= i0 && p1 <= i1, 'never more than the eligible amount')
      // 100% asks for everything and the contract scales it to the eligible amount; any smaller share is paid in full
      // (not scaled by the floor), so the requested amounts are what arrives.
      if (p === PPM) assert.deepEqual([p0, p1], [i0, i1])
      else assert.deepEqual([p0, p1], [u0 * fraction / PPM, u1 * fraction / PPM])
      // Close to p of the eligible amount: over by at most one raw unit, under by about one ppm of the unlocked balance
      // (the contract's fraction is whole ppm; the mixed-token value ratio adds a little).
      for (const [paid, all, unlocked] of [[p0, i0, u0], [p1, i1, u1]]) {
        const target = all * p / PPM
        assert.ok(paid <= target + 1n, `over target: ${paid} > ${target}`)
        if (all < unlocked) binding++
        assert.ok(target - paid <= (unlocked / PPM + 1n) * 1_001n / 1_000n + 1n, `under target by ${target - paid}`)
      }
    }
  }
  assert.ok(binding > 100, `the floor must bind in many cases for this check to mean anything (${binding})`)
  assert.throws(() => eligibleWithdrawalFraction(PPM, { funded: 1n, counter: 0n }, { funded: 0n, counter: 0n }), /Nothing is withdrawable/)
  assert.throws(() => eligibleWithdrawalFraction(0n, { funded: 1n, counter: 0n }, { funded: 1n, counter: 0n }), /0\.0001% to 100%/)
  assert.throws(() => eligibleWithdrawalFraction(1n, { funded: 10n ** 12n, counter: 0n }, { funded: 1n, counter: 0n }), /rounds to zero/)
})

// ------------------------------------------------------------------ history from the log index

test('settlement from indexed logs equals the scanned result, with no log scan, and any index gap withholds it', async () => {
  const other: Address = '0x00000000000000000000000000000000000000b2'
  const logs = [deposited(TIP - 8_000n, 1_500n * USD), deposited(TIP - 7_000n, 500n * USD),
    shardLog('Exited', TIP - 100n, hex(9, 'e'), { lp, p0: 200n * USD, p1: 0n }), payout(TIP - 100n, 'funded', 200n * USD, hex(9, 'e')),
    payout(TIP - 90n, 'counter', ETH / 100n)]
  const state: State = { index: 1n, free0: 1_290n * USD, free1: ETH / 20n, E: 0n, instant: [1_290n * USD, ETH / 20n], logs }
  const scanned = await getLive02LpPortfolio(fakeRouter(state), lp)
  // The index holds every shard payout, including one to another LP; the portfolio must count only this LP's.
  const toOther = { ...payout(TIP - 80n, 'funded', 999n * USD), args: { caller: c.shard.address, from: c.shard.address, to: other,
    id: BigInt(m.tokens.funded.claimId), amount: 999n * USD } }
  const history = { toBlock: TIP, requests: 0, gaps: [],
    shardLogs: logs.filter(l => l.eventName !== 'Transfer'), payoutLogs: [...logs.filter(l => l.eventName === 'Transfer'), toOther] }
  const noScan = fakeRouter({ ...state, getLogs: () => assert.fail('no log scan when history is supplied') })
  const indexed = await getLive02LpPortfolio(noScan, lp, { history })
  assert.deepEqual(indexed.settlement, scanned.settlement)
  assert.deepEqual(indexed.history.paid, scanned.history.paid)
  assert.deepEqual(indexed.lots, scanned.lots)
  assert.equal(indexed.block.number, TIP)
  assert.equal(indexed.history.requests, 0)

  const gap = await getLive02LpPortfolio(noScan, lp, { history: { ...history, gaps: [{ fromBlock: START, toBlock: START + 10n, reason: 'not indexed' }] } })
  assert.equal(gap.settlement.status, 'incomplete')
  await assert.rejects(getLive02LpPortfolio(noScan, lp, { history, blockNumber: TIP - 1n }), /blocks differ/)
})
