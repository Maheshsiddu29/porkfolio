import { isAddressEqual, zeroAddress, type AbiEvent, type Address, type Hex } from 'viem'
import { live02Abis as abi } from './generated/live02.ts'
import { type Hook, type Live02 } from './live02.ts'
import { getLive02Oracle, valueLive02Reserve } from './live02-reads.ts'
import { dedupeLive02Logs, scanLive02Logs, type DiscoveryGap } from './live02-discovery.ts'
import { depositValue, getLive02LpWallet, PPM, type Live02LpAction } from './live02-lp.ts'
import { lpMaturity, withdrawalEligibility } from './live02-maturity.ts'
import { getLpPosition } from './queries.ts'
import { RELEASES, type Release, type Router02 } from './router02.ts'

/*
 * LP portfolio reconstruction for the shared LIVE-02 shard.
 *
 * What the chain records, and therefore what this module can verify:
 *
 * - Current state at one block: `lpState` (free, locked and committed balances), `lotFloor`, `owedTo`, the LP's wallet
 *   claims and allowances, and an exact simulation of `redeem` from the LP.
 * - Inflows: `Deposited(lp, a0, a1)` for every deposit.
 * - Outflows: every payment from the shard to an LP is an ERC-6909 `Transfer(caller, shard, lp, id, amount)` on the
 *   PoolManager (`redeem`, `complete`, `claimOwed` and displacement all pay through `manager.transfer`). Only `redeem`
 *   and `displace` also emit a shard event.
 * - Commitments: every commitment starts with `Reserved(hook, k, q)`; `partOf(hook, k, lp)` gives the LP's remaining part.
 *
 * What the chain does not record: the per-LP result of a settlement. `_settle` changes balances without an event. With
 * lending disabled (no sleeve), an account's balances change only through deposits, payouts and settlements, so the
 * net settlement result per token is the accounting identity
 *
 *   settlement0 = free0 + committed + owed0 + paid0 - deposited0      (pUSD; committed counted at its original amount)
 *   settlement1 = free1 + owed1 + paid1 - deposited1                    (pETH)
 *
 * It is a net amount over the scanned blocks, in token quantities. It mixes recycles (pUSD back, a gain or loss against
 * the original funding), in-kind recoveries and leaver releases (pUSD funding swapped for pETH, a conversion rather than
 * a gain), and lapses (exactly zero). No per-commitment split is possible without an indexer of historical state.
 */

type Token = 'funded' | 'counter'
type Client = Live02['client']
type LogArgs = Record<string, unknown>
/** Logs collected elsewhere (viem-decoded shape), and the block ranges they do not cover, up to `toBlock`. */
export type Live02PortfolioHistory = Readonly<{ toBlock: bigint; shardLogs: readonly unknown[]; payoutLogs: readonly unknown[]
  gaps: readonly DiscoveryGap[]; requests: number }>
type ScannedLog = Readonly<{ address: Address; blockNumber: bigint | null; blockHash: Hex | null; transactionHash: Hex | null
  logIndex: number | null; eventName?: string; args?: LogArgs }>

const event = (source: readonly unknown[], name: string) =>
  source.find((e): e is AbiEvent => (e as AbiEvent).type === 'event' && (e as AbiEvent).name === name)!
const SHARD_EVENTS = ['Deposited', 'Exited', 'Displaced', 'Reserved'].map(name => event(abi.shard, name))
const CLAIM_TRANSFER = event(abi.claims, 'Transfer')
/** Most commitments whose part is read for one portfolio; more makes the exposure list incomplete, never wrong. */
export const PORTFOLIO_COMMITMENT_LIMIT = 512

// ------------------------------------------------------------------ planning (pure)

type LpWallet = Readonly<Record<Token, Readonly<{ balance: bigint; gatewayAllowance: bigint; claims: bigint; claimAllowance: bigint
  claimGatewayAllowance: bigint }>>>
type DepositAction = 'approve-gateway' | 'mint-claims' | 'approve-claims' | 'deposit'
export type Live02DepositPlanStep = Readonly<{ action: DepositAction; token: Token | null; amount: bigint; required: boolean
  intent: Live02LpAction }>
export type Live02DepositPlan = Readonly<{
  status: 'empty' | 'below-minimum' | 'insufficient-balance' | 'ready'
  fundedAmount: bigint; counterAmount: bigint; value: bigint; minValue: bigint
  /** Claims already in the wallet that the deposit uses instead of minting, raw units. */
  reusedClaims: Readonly<Record<Token, bigint>>
  shortfall: Readonly<{ token: Token; need: bigint; balance: bigint }> | null
  steps: readonly Live02DepositPlanStep[]
}>

/**
 * Every transaction a deposit of (fundedAmount, counterAmount) still needs, judged from one wallet snapshot. Steps are
 * returned in execution order with `required` set only where the snapshot does not already satisfy them:
 *
 *   per token with a non-zero amount: approve the ClaimGateway for the missing tokens, mint the missing claims, approve
 *   the shard for the full claim amount; then one `deposit`.
 *
 * Claims already held are reused before any token is converted, and every approval is for an exact amount, so a plan
 * rebuilt after an interruption (reload, rejection, reconnection) asks only for what is still missing. The deposit itself
 * is always required: no snapshot can show that it was already sent for these amounts. `minValue` is the shard's
 * admission minimum in value units at the fixed reference price (`depositValue`), not a market valuation.
 */
export function planLive02Deposit(owner: Address, wallet: LpWallet, fundedAmount: bigint, counterAmount: bigint,
  minValue: bigint): Live02DepositPlan {
  for (const amount of [fundedAmount, counterAmount]) {
    if (amount < 0n || amount >= 1n << 96n) throw Error("Enter amounts below the shard's 96-bit limit.")
  }
  const value = depositValue(fundedAmount, counterAmount)
  const reusedClaims = { funded: 0n, counter: 0n }
  const base = { fundedAmount, counterAmount, value, minValue, reusedClaims }
  if (fundedAmount + counterAmount === 0n) return { ...base, status: 'empty', shortfall: null, steps: [] }
  const steps: Live02DepositPlanStep[] = []
  let shortfall: Live02DepositPlan['shortfall'] = null
  for (const [token, amount] of [['funded', fundedAmount], ['counter', counterAmount]] as const) {
    if (!amount) continue
    const w = wallet[token]
    reusedClaims[token] = w.claims < amount ? w.claims : amount
    const missing = amount - reusedClaims[token]
    if (missing > w.balance && !shortfall) shortfall = { token, need: missing, balance: w.balance }
    const step = (action: 'approve-gateway' | 'mint-claims' | 'approve-claims', stepAmount: bigint, required: boolean) =>
      steps.push({ action, token, amount: stepAmount, required,
        intent: { kind: 'lp', action, owner, token, amount: stepAmount } })
    if (missing > 0n) {
      step('approve-gateway', missing, w.gatewayAllowance < missing)
      step('mint-claims', missing, true)
    }
    step('approve-claims', amount, w.claimAllowance < amount)
  }
  steps.push({ action: 'deposit', token: null, amount: 0n, required: true,
    intent: { kind: 'lp', action: 'deposit', owner, fundedAmount, counterAmount } })
  const status = value < minValue ? 'below-minimum' : shortfall ? 'insufficient-balance' : 'ready'
  return { ...base, status, shortfall, steps }
}

export type Live02ClaimsPlan = Readonly<{ status: 'empty' | 'insufficient-claims' | 'ready'; token: Token; amount: bigint
  steps: readonly Readonly<{ action: 'approve-claims-gateway' | 'redeem-claims'; required: boolean; intent: Live02LpAction }>[] }>

/**
 * Converting `amount` ERC-6909 claims back to tokens: the ClaimGateway burns the claims on the owner's behalf, so it
 * needs an exact ERC-6909 allowance first (skipped when the existing allowance already covers `amount`).
 */
export function planLive02ClaimConversion(owner: Address, wallet: LpWallet, token: Token, amount: bigint): Live02ClaimsPlan {
  if (token !== 'funded' && token !== 'counter') throw Error('Unsupported LP token')
  if (amount <= 0n) return { status: 'empty', token, amount, steps: [] }
  const w = wallet[token]
  const status = w.claims < amount ? 'insufficient-claims' : 'ready'
  return { status, token, amount, steps: [
    { action: 'approve-claims-gateway', required: w.claimGatewayAllowance < amount,
      intent: { kind: 'lp', action: 'approve-claims-gateway', owner, token, amount } },
    { action: 'redeem-claims', required: true, intent: { kind: 'lp', action: 'redeem-claims', owner, token, amount } },
  ] }
}

type Pair = Readonly<{ funded: bigint; counter: bigint }>

/**
 * The `redeem` fraction (ppm of the unlocked balance, the contract's unit) that pays `eligiblePpm` of what is
 * withdrawable now.
 *
 * `redeem(f)` asks for w = floor(unlocked * f / 1e6) of each token and pays it in full when its reference value V(w) fits
 * the headroom h = V(unlocked) + V(committed) - floor; otherwise it scales both tokens down to h. The full simulation
 * (`instant`, f = 1e6) therefore pays V(instant) ~= min(h, V(unlocked)). Choosing f = floor(p * V(instant) / V(unlocked))
 * gives V(w) <= p * V(instant) <= h, so the request is paid in full: about p of `instant`, rounded down, in the same
 * token mix. 100% maps to 1e6, which the contract limits to exactly `instant`. Because the contract's fraction is a
 * whole ppm of the unlocked balance, the payout can fall short of the exact share by about one millionth of the unlocked
 * balance per token (rounding favours the LPs who stay), and exceed it by at most one raw unit; it never exceeds
 * `instant`. The preview simulation of the chosen fraction is the authority for the amount.
 *
 * Example: unlocked 1,000 pUSD, eligible 400 pUSD (an unexpired lot floor binds). 50% of eligible -> f = 200,000 ppm ->
 * the contract pays 200 pUSD.
 */
export function eligibleWithdrawalFraction(eligiblePpm: bigint, unlocked: Pair, instant: Pair) {
  if (eligiblePpm <= 0n || eligiblePpm > PPM) throw Error('Choose a withdrawal from 0.0001% to 100%.')
  if (instant.funded === 0n && instant.counter === 0n) throw Error('Nothing is withdrawable now.')
  if (instant.funded > unlocked.funded || instant.counter > unlocked.counter) throw Error('Withdrawable amount exceeds the unlocked balance')
  if (eligiblePpm === PPM) return PPM
  const all = depositValue(unlocked.funded, unlocked.counter)
  const now = depositValue(instant.funded, instant.counter)
  const fraction = now >= all ? eligiblePpm : eligiblePpm * now / all
  if (fraction === 0n) throw Error('This share of the withdrawable amount rounds to zero. Choose a larger share.')
  return fraction
}

/** Simulates `redeem(fraction)` from the LP at one block: the exact claims a withdrawal would pay there. */
export async function previewLive02Withdrawal(pf: Live02, lp: Address, fraction: bigint, blockNumber?: bigint) {
  if (fraction <= 0n || fraction > PPM) throw Error('Choose a withdrawal from 0.0001% to 100%.')
  blockNumber ??= await pf.client.getBlockNumber({ cacheTime: 0 })
  const [{ result }, block] = await Promise.all([
    pf.client.simulateContract({ address: pf.manifest.contracts.shard.address, abi: abi.shard, functionName: 'redeem',
      account: lp, args: [fraction], blockNumber }),
    pf.client.getBlock({ blockNumber }),
  ])
  return { fraction, funded: result[0], counter: result[1], blockNumber, timestamp: block.timestamp }
}

// ------------------------------------------------------------------ portfolio snapshot

export type Live02Exposure = Readonly<{
  hookAddress: Address; release: Release | null; hook: Hook | null; quoteId: bigint
  state: 'reserved' | 'filled'; deadline: bigint; expired: boolean
  /** The LP's part: pUSD it originally committed, raw. */
  part: bigint
  /** Whole commitment: pUSD funded and, once filled, the pETH it now holds, raw. */
  commitmentFunded: bigint; commitmentCounter: bigint
  /** What the LP would receive if the commitment settled in kind now: floor(pool * part / funded) (reserved: pUSD back). */
  inKind: Pair
}>

async function canonicalHeaders(client: Client, numbers: readonly bigint[]) {
  const headers = new Map<bigint, { hash: Hex | null; timestamp: bigint } | null>()
  await Promise.all([...new Set(numbers)].map(async n => {
    try { headers.set(n, await client.getBlock({ blockNumber: n })) } catch { headers.set(n, null) }
  }))
  return headers
}

/**
 * Everything the Liquidity view shows for one LP, read at a single block (default: latest) through the verified
 * context of the client's default release. Every amount is raw token units.
 *
 * - `capital`: non-overlapping parts of the shard position per token: unlocked free, queued-exit lock, committed (pUSD,
 *   original amount) and unclaimed leaver payments. They add up to the position.
 * - `withdrawal`: the exact `redeem(100%)` simulation and why it falls short of the unlocked balance. The part of the
 *   unlocked balance held back by unexpired lots (`maturityRestricted`) overlaps the unlocked balance; never add them.
 * - `lots`: deposit lots rebuilt from `Deposited` logs; `verified` means their unexpired reference value equals the
 *   shard's `lotFloor` at this block exactly.
 * - `exposures`: open commitments the LP funds; `verified` means their parts add up to the committed balance.
 * - `settlement`: the net settlement result (see the module notes), only when the scan is complete and lending is off.
 * - `valuation`: pUSD-equivalent values at the oracle reference mid of this block, or null when the reference is not
 *   valid at this block, exceeds the hook uncertainty limit or is refused by the adapter (`reference-invalid`), or could
 *   not be read (`reference-unavailable`). The fixed admission reference price is never used here.
 *
 * `history` replaces the two full log scans with logs already collected (for example by the log index): shard events and
 * claim transfers from the shard, with the block ranges that could not be read as `gaps`. The snapshot is then read at
 * `history.toBlock`, so logs and state describe the same block. Every log is still checked against the canonical header,
 * and any gap withholds the settlement result exactly as a failed scan does.
 */
export async function getLive02LpPortfolio(r: Router02, lp: Address, { blockNumber, chunk, minChunk,
  commitmentLimit = PORTFOLIO_COMMITMENT_LIMIT, history }: { blockNumber?: bigint; chunk?: bigint; minChunk?: bigint
    commitmentLimit?: number; history?: Live02PortfolioHistory } = {}) {
  const pf = r[r.default]
  const client = pf.client
  const m = pf.manifest
  const shard = m.contracts.shard.address
  if (history && blockNumber !== undefined && blockNumber !== history.toBlock) throw Error('History and snapshot blocks differ')
  blockNumber ??= history?.toBlock ?? await client.getBlockNumber({ cacheTime: 0 })
  const start = BigInt(m.eventStartBlock)
  const scanned = (logs: readonly unknown[], gaps: readonly DiscoveryGap[], requests: number) => ({ logs, gaps, requests })
  const [header, position, wallet, sleeve, eth, oracle, shardScan, payoutScan] = await Promise.all([
    client.getBlock({ blockNumber }),
    getLpPosition(pf, shard, lp, blockNumber),
    getLive02LpWallet(pf, lp, blockNumber),
    client.readContract({ address: shard, abi: abi.shard, functionName: 'sleeve', blockNumber }),
    client.getBalance({ address: lp, blockNumber }),
    // The adapter fails closed: with too few fresh sources (or the sequencer down) `currentReference` reverts. A revert
    // is a refused price, not an unreadable one; only a transport error means the reference could not be read.
    getLive02Oracle(pf, blockNumber).then(value => ({ value, refused: false }), (error: Error & { walk?: (f: (e: unknown) => boolean) => unknown }) =>
      ({ value: null, refused: !!error.walk?.(e => (e as Error).name === 'ContractFunctionRevertedError') || /revert/i.test(error.message ?? '') })),
    history ? scanned(history.shardLogs, history.gaps, history.requests)
      : scanLive02Logs(client, { address: shard, events: SHARD_EVENTS }, start, blockNumber, { chunk, minChunk }),
    history ? scanned(history.payoutLogs.filter(l => isAddressEqual((l as ScannedLog).args!.to as Address, lp)), [], 0)
      : scanLive02Logs(client, { address: m.poolManager.address, event: CLAIM_TRANSFER, args: { from: shard, to: lp } },
        start, blockNumber, { chunk, minChunk }),
  ])
  if (header.hash === null) throw Error('Snapshot block is unavailable')
  const lending = !isAddressEqual(sleeve, zeroAddress)

  // ---- logs: deduplicate, keep this LP's, check each against the canonical block header
  const shardLogs = dedupeLive02Logs(shardScan.logs as readonly ScannedLog[])
  const payoutLogs = dedupeLive02Logs(payoutScan.logs as readonly ScannedLog[])
    .filter(log => isAddressEqual(log.address, m.poolManager.address))
  const mine = (log: ScannedLog) => ['Deposited', 'Exited', 'Displaced'].includes(log.eventName ?? '') &&
    isAddressEqual(log.args!.lp as Address, lp)
  const lpLogs = [...shardLogs.filter(log => isAddressEqual(log.address, shard) && mine(log)), ...payoutLogs]
    .filter(log => log.blockNumber !== null && log.blockNumber <= blockNumber!)
  const headers = await canonicalHeaders(client, lpLogs.map(log => log.blockNumber!))
  let reorged = 0
  let unreadBlocks = 0
  const canonical = lpLogs.filter(log => {
    const h = headers.get(log.blockNumber!)
    if (!h) { unreadBlocks++; return false }
    if (h.hash !== log.blockHash) { reorged++; return false }
    return true
  })
  const gaps: DiscoveryGap[] = [...shardScan.gaps, ...payoutScan.gaps]
  const complete = gaps.length === 0 && reorged === 0 && unreadBlocks === 0

  const deposits = canonical.filter(log => log.eventName === 'Deposited').map(log => ({
    blockNumber: log.blockNumber!, transactionHash: log.transactionHash!, depositedAt: headers.get(log.blockNumber!)!.timestamp,
    funded: log.args!.a0 as bigint, counter: log.args!.a1 as bigint,
  })).sort((a, b) => Number(a.blockNumber - b.blockNumber))
  const exitTx = new Map(canonical.filter(log => log.eventName === 'Exited' || log.eventName === 'Displaced')
    .map(log => [log.transactionHash!, log.eventName === 'Exited' ? 'withdrawal' as const : 'displaced' as const]))
  const claimId = { funded: BigInt(m.tokens.funded.claimId), counter: BigInt(m.tokens.counter.claimId) }
  const payouts = canonical.filter(log => log.eventName === 'Transfer').flatMap(log => {
    const id = log.args!.id as bigint
    const token: Token | null = id === claimId.funded ? 'funded' : id === claimId.counter ? 'counter' : null
    return token ? [{ blockNumber: log.blockNumber!, transactionHash: log.transactionHash!, token, amount: log.args!.amount as bigint,
      // Queued-exit completions and leaver claims pay without a shard event.
      kind: exitTx.get(log.transactionHash!) ?? 'other' as const }] : []
  }).sort((a, b) => Number(a.blockNumber - b.blockNumber))

  // ---- lots, checked against the shard's own floor
  const maturity = lpMaturity(deposits, header.timestamp)
  const floorFromLogs = maturity.lots.filter(lot => !lot.mature).reduce((sum, lot) => sum + depositValue(lot.funded, lot.counter), 0n)
  const lotsVerified = complete && floorFromLogs === position.lotFloor

  // ---- withdrawal: exact simulation, never reconstructed
  let instant: Pair | null = null
  let simulationError: string | null = null
  if (position.index !== 0n) {
    try {
      const { result } = await client.simulateContract({ address: shard, abi: abi.shard, functionName: 'redeem', account: lp,
        args: [PPM], blockNumber })
      instant = { funded: result[0], counter: result[1] }
    } catch (error) {
      simulationError = (error as { shortMessage?: string }).shortMessage ?? (error as Error).message?.split('\n')[0] ?? 'Simulation failed'
    }
  }
  const withdrawal = withdrawalEligibility(position, instant, maturity)
  const unlocked = { funded: position.freeFunded - position.lockedFunded, counter: position.freeCounter - position.lockedCounter }
  const maturityRestricted = instant && position.lotFloor > 0n
    ? { funded: unlocked.funded - instant.funded, counter: unlocked.counter - instant.counter } : { funded: 0n, counter: 0n }

  // ---- exposures: every commitment starts with Reserved(hook, k); read this LP's remaining part at the snapshot
  const hookLabel = (address: Address) => {
    for (const release of RELEASES) {
      for (const hook of ['A', 'B'] as const) {
        if (isAddressEqual(r[release].manifest.contracts[hook === 'A' ? 'hookA' : 'hookB'].address, address)) return { release, hook }
      }
    }
    return { release: null, hook: null }
  }
  const keys = [...new Map(shardLogs.filter(log => log.eventName === 'Reserved' && isAddressEqual(log.address, shard))
    .map(log => [`${(log.args!.hook as Address).toLowerCase()}:${log.args!.k}`, { hook: log.args!.hook as Address, k: log.args!.k as bigint }]))
    .values()]
  const exposures: Live02Exposure[] = []
  let exposureComplete = shardScan.gaps.length === 0
  let unreadParts = 0
  if (position.exposedFunded > 0n) {
    const read = keys.length > commitmentLimit ? keys.slice(-commitmentLimit) : keys
    if (read.length < keys.length) exposureComplete = false
    const parts = await Promise.all(read.map(({ hook, k }) => client.readContract({ address: shard, abi: abi.shard,
      functionName: 'partOf', args: [hook, k, lp], blockNumber }).catch(() => null)))
    unreadParts = parts.filter(part => part === null).length
    await Promise.all(read.map(async ({ hook, k }, i) => {
      const part = parts[i]
      if (!part) return
      try {
        const [state, q, p0, p1, , deadline] = await client.readContract({ address: shard, abi: abi.shard, functionName: 'commitmentOf',
          args: [hook, k], blockNumber })
        if (state !== 1 && state !== 2) return
        const label = hookLabel(hook)
        exposures.push({ hookAddress: hook, ...label, quoteId: k, state: state === 1 ? 'reserved' : 'filled', deadline,
          expired: header.timestamp > deadline, part, commitmentFunded: q, commitmentCounter: p1,
          inKind: { funded: q ? p0 * part / q : 0n, counter: q ? p1 * part / q : 0n } })
      } catch {
        unreadParts++
      }
    }))
    exposures.sort((a, b) => Number(a.deadline - b.deadline) || (a.hookAddress.toLowerCase() < b.hookAddress.toLowerCase() ? -1 : 1))
  }
  if (unreadParts) exposureComplete = false
  const exposureVerified = exposures.reduce((sum, e) => sum + e.part, 0n) === position.exposedFunded

  // ---- settlement result by accounting identity
  const deposited = { funded: deposits.reduce((s, d) => s + d.funded, 0n), counter: deposits.reduce((s, d) => s + d.counter, 0n) }
  const paidIn = (token: Token) => payouts.reduce((s, p) => s + (p.token === token ? p.amount : 0n), 0n)
  const paid = { funded: paidIn('funded'), counter: paidIn('counter') }
  const held = { funded: position.freeFunded + position.exposedFunded + position.owed[0], counter: position.freeCounter + position.owed[1] }
  const settlement = lending
    ? { status: 'unsupported' as const, reason: 'lending' as const, net: null }
    : !complete
    ? { status: 'incomplete' as const, reason: 'scan' as const, net: null }
    : { status: 'verified' as const, reason: null, net: { funded: held.funded + paid.funded - deposited.funded,
      counter: held.counter + paid.counter - deposited.counter } }

  // ---- valuation at this block's oracle reference, if valid
  const reference = oracle.value
  const priced = reference && reference.validAtBlock && reference.withinHookLimit && reference.priceX96 > 0n ? reference : null
  const value = (pair: Pair) => priced ? valueLive02Reserve(m, [pair.funded, pair.counter], priced) : null
  const reservedParts = exposures.filter(e => e.state === 'reserved').reduce((s, e) => s + e.inKind.funded, 0n)
  const filledShares = exposures.filter(e => e.state === 'filled').reduce((s, e) => s + e.inKind.counter, 0n)
  const valuation = {
    status: priced ? 'priced' as const : reference || oracle.refused ? 'reference-invalid' as const : 'reference-unavailable' as const,
    oracle: reference ? { priceX96: reference.priceX96, validUntil: reference.validUntil, uncertaintyPips: reference.uncertaintyPips,
      validAtBlock: reference.validAtBlock, withinHookLimit: reference.withinHookLimit } : null,
    free: value({ funded: position.freeFunded, counter: position.freeCounter }),
    withdrawable: instant ? value(instant) : null,
    committedInKind: exposureVerified && exposureComplete ? value({ funded: reservedParts, counter: filledShares }) : null,
    position: exposureVerified && exposureComplete
      ? value({ funded: position.freeFunded + position.owed[0] + reservedParts, counter: position.freeCounter + position.owed[1] + filledShares })
      : null,
  }

  return {
    lp, block: { number: blockNumber, hash: header.hash, timestamp: header.timestamp },
    position, wallet: { ...wallet, eth }, lending: { enabled: lending, sleeve: lending ? sleeve : null },
    capital: {
      funded: { unlocked: unlocked.funded, queuedExit: position.lockedFunded, committed: position.exposedFunded, owed: position.owed[0],
        total: held.funded },
      counter: { unlocked: unlocked.counter, queuedExit: position.lockedCounter, owed: position.owed[1], total: held.counter },
    },
    withdrawal: { ...withdrawal, instant, unlocked, maturityRestricted, simulationError },
    lots: { ...maturity, verified: lotsVerified, floor: position.lotFloor, floorFromLogs },
    exposures: { items: exposures, verified: exposureVerified && exposureComplete, complete: exposureComplete,
      committed: position.exposedFunded },
    history: { fromBlock: start, toBlock: blockNumber, complete, gaps, reorged, unreadBlocks,
      requests: shardScan.requests + payoutScan.requests, deposits, payouts, deposited, paid },
    settlement,
    valuation,
  }
}

export type Live02LpPortfolio = Awaited<ReturnType<typeof getLive02LpPortfolio>>
