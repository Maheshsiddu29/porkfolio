import { type Address } from 'viem'
import { getLive02Lp } from './live02-reads.ts'
import { type Live02 } from './live02.ts'

/** Lot lifetime from a deposit's block timestamp (RuleXLedger TENURE), seconds. */
export const LOT_TENURE = 86_400n
/** A deposit's tranche joins active capacity this long after its block (RuleXLedger ACT_DELAY), seconds. */
export const ACTIVATION_DELAY = 12n
/** A queued exit (`request`) can be completed this long after its block (RuleXLedger EXIT_MATURITY), seconds. */
export const EXIT_MATURITY = 3_600n

type Deposit = Readonly<{ depositedAt: bigint; funded: bigint; counter: bigint }>

/**
 * Lot maturity measured against a block timestamp. Each deposit creates its own lot expiring at its block timestamp +
 * 86,400 s (deposits in the same block share one lot with the same expiry). An unexpired lot holds a value floor that
 * instant redemptions cannot go below; the floor is zero once every lot has expired.
 */
export function lpMaturity<D extends Deposit>(deposits: readonly D[], timestamp: bigint) {
  const lots = deposits.map(d => {
    const maturesAt = d.depositedAt + LOT_TENURE
    return { ...d, maturesAt, mature: timestamp >= maturesAt, remaining: timestamp >= maturesAt ? 0n : maturesAt - timestamp }
  })
  const open = lots.filter(lot => !lot.mature)
  const fullyMatureAt = open.length ? open.reduce((max, lot) => lot.maturesAt > max ? lot.maturesAt : max, 0n) : null
  const nextMaturityAt = open.length ? open.reduce((min, lot) => lot.maturesAt < min ? lot.maturesAt : min, open[0].maturesAt) : null
  return { timestamp, lots, unexpiredLots: open.length, nextMaturityAt, fullyMatureAt,
    secondsUntilFullyMature: fullyMatureAt === null ? 0n : fullyMatureAt - timestamp }
}

type Position = Readonly<{
  index: bigint; freeFunded: bigint; freeCounter: bigint; lockedFunded: bigint; lockedCounter: bigint
  exposedFunded: bigint; lotFloor: bigint
}>
type Instant = Readonly<{ funded: bigint; counter: bigint }> | null

/**
 * Classifies what the LP can withdraw at the snapshot block. `instant` is the exact result of simulating
 * `redeem(1,000,000 ppm)` from the LP at that block; the reasons explain any shortfall against its unlocked balance.
 */
export function withdrawalEligibility(position: Position, instant: Instant, maturity: ReturnType<typeof lpMaturity>) {
  if (position.index === 0n || instant === null) return { status: 'no-position' as const, reasons: [] as string[] }
  const unlocked = { funded: position.freeFunded - position.lockedFunded, counter: position.freeCounter - position.lockedCounter }
  const reasons: string[] = []
  if (position.lotFloor > 0n) reasons.push('unexpired-lots')
  if (position.exposedFunded > 0n) reasons.push('open-commitments')
  if (position.lockedFunded > 0n || position.lockedCounter > 0n) reasons.push('queued-exit-locks')
  const none = instant.funded === 0n && instant.counter === 0n
  const full = instant.funded === unlocked.funded && instant.counter === unlocked.counter
  const status = none && unlocked.funded === 0n && unlocked.counter === 0n ? 'nothing-unlocked' as const
    : full ? 'withdrawable' as const : none ? 'not-withdrawable' as const : 'partially-withdrawable' as const
  return {
    status, reasons, unlocked, instant,
    fullExitAt: maturity.fullyMatureAt,
    queuedExitCompletesAt: maturity.timestamp + EXIT_MATURITY,
  }
}

/** Reads an LP's lots, countdowns and withdrawal eligibility at one block (default: latest) of a verified context. */
export async function getLive02LpEligibility(pf: Live02, lp: Address, blockNumber?: bigint) {
  const lpState = await getLive02Lp(pf, lp, 1_000_000n, blockNumber)
  const maturity = lpMaturity(lpState.deposits, lpState.timestamp)
  const instant = lpState.withdrawal.status === 'quoted'
    ? { funded: lpState.withdrawal.funded, counter: lpState.withdrawal.counter } : null
  return { lp, blockNumber: lpState.blockNumber, timestamp: lpState.timestamp, position: lpState,
    maturity, withdrawal: withdrawalEligibility(lpState, instant, maturity) }
}
