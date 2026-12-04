import { decodeEventLog, encodeFunctionData, isAddressEqual, type Address, type Block, type TransactionReceipt } from 'viem'
import { live02Abis as abi } from './generated/live02.ts'
import { checkLive02Runtime, live02PoolKey, type Hook, type Live02, type Live02Manifest } from './live02.ts'
import { getLive02Commitment } from './live02-reads.ts'
import { lpMaturity, LOT_TENURE } from './live02-maturity.ts'
import { getLpPosition } from './queries.ts'

type Token = 'funded' | 'counter'
/**
 * One LP lifecycle transaction. Deposits need ERC-6909 claims: approve the ClaimGateway for the exact token amount,
 * mint claims, approve the shard for the exact claim amount, then deposit. `redeem` returns claims to the LP;
 * `redeem-claims` turns claims back into tokens; the gateway burns them on the LP's behalf, so it first needs an exact
 * ERC-6909 allowance (`approve-claims-gateway`). `recover` (filled) and `lapse` (reserved) settle an expired
 * commitment in kind to its original funders; anyone may send them.
 */
export type Live02LpAction =
  | { kind: 'lp'; action: 'approve-gateway' | 'mint-claims' | 'approve-claims' | 'approve-claims-gateway' | 'redeem-claims'
      owner: Address; token: Token; amount: bigint }
  | { kind: 'lp'; action: 'deposit'; owner: Address; fundedAmount: bigint; counterAmount: bigint }
  | { kind: 'lp'; action: 'redeem'; owner: Address; fraction: bigint }
  | { kind: 'lp'; action: 'recover' | 'lapse'; owner: Address; hook: Hook; quoteId: bigint }

/** Research reference prices of the deposit minimum (RuleXLedger PX0, PX1), value units per raw token unit. */
export const DEPOSIT_PRICE = { funded: 10n ** 18n, counter: 3_000_000_000n } as const
export const PPM = 1_000_000n

export function depositValue(fundedAmount: bigint, counterAmount: bigint) {
  return fundedAmount * DEPOSIT_PRICE.funded + counterAmount * DEPOSIT_PRICE.counter
}

function positive(amount: bigint, label = 'amount') {
  if (amount <= 0n || amount >= 1n << 96n) throw Error(`Enter a positive ${label} below the shard's 96-bit limit.`)
}

/** Encodes the exact call; `owner` is the connected account and the recipient of minted or redeemed tokens. */
export function encodeLive02LpAction(m: Live02Manifest, intent: Live02LpAction) {
  const shard = m.contracts.shard.address
  if (intent.kind !== 'lp') throw Error('Not an LP action')
  switch (intent.action) {
    case 'approve-gateway': case 'mint-claims': case 'approve-claims': case 'approve-claims-gateway': case 'redeem-claims': {
      if (intent.token !== 'funded' && intent.token !== 'counter') throw Error('Unsupported LP token')
      positive(intent.amount)
      const token = m.tokens[intent.token]
      if (intent.action === 'approve-gateway') {
        return { to: token.address, value: 0n, spender: m.contracts.gateway.address,
          data: encodeFunctionData({ abi: abi.token, functionName: 'approve', args: [m.contracts.gateway.address, intent.amount] }) }
      }
      if (intent.action === 'approve-claims' || intent.action === 'approve-claims-gateway') {
        const spender = intent.action === 'approve-claims' ? shard : m.contracts.gateway.address
        return { to: m.poolManager.address, value: 0n, spender,
          data: encodeFunctionData({ abi: abi.claims, functionName: 'approve', args: [spender, BigInt(token.claimId), intent.amount] }) }
      }
      return { to: m.contracts.gateway.address, value: 0n, spender: null,
        data: encodeFunctionData({ abi: abi.gateway, functionName: intent.action === 'mint-claims' ? 'mintClaims' : 'redeemClaims',
          args: [token.address, intent.amount, intent.owner] }) }
    }
    case 'deposit':
      if (intent.fundedAmount < 0n || intent.counterAmount < 0n || intent.fundedAmount + intent.counterAmount === 0n) {
        throw Error('Enter a deposit amount.')
      }
      for (const amount of [intent.fundedAmount, intent.counterAmount]) if (amount) positive(amount)
      return { to: shard, value: 0n, spender: null,
        data: encodeFunctionData({ abi: abi.shard, functionName: 'deposit', args: [intent.fundedAmount, intent.counterAmount] }) }
    case 'redeem':
      if (intent.fraction <= 0n || intent.fraction > PPM) throw Error('Choose a withdrawal from 0.0001% to 100%.')
      return { to: shard, value: 0n, spender: null,
        data: encodeFunctionData({ abi: abi.shard, functionName: 'redeem', args: [intent.fraction] }) }
    case 'recover': case 'lapse':
      if (intent.quoteId <= 0n || intent.quoteId >= 1n << 256n) throw Error('Invalid quote ID')
      return { to: shard, value: 0n, spender: null,
        data: encodeFunctionData({ abi: abi.shard, functionName: intent.action, args: [live02PoolKey(m, intent.hook).hooks, intent.quoteId] }) }
    default:
      throw Error('Unknown LP action')
  }
}

/** Wallet balances and both approval layers an LP deposit or withdrawal depends on, at one block. */
export async function getLive02LpWallet(pf: Live02, owner: Address, blockNumber?: bigint) {
  blockNumber ??= await pf.client.getBlockNumber({ cacheTime: 0 })
  const m = pf.manifest
  const read = async (key: Token) => {
    const token = m.tokens[key]
    const id = BigInt(token.claimId)
    const [balance, gatewayAllowance, claims, claimAllowance, claimGatewayAllowance] = await Promise.all([
      pf.client.readContract({ address: token.address, abi: abi.token, functionName: 'balanceOf', args: [owner], blockNumber }),
      pf.client.readContract({ address: token.address, abi: abi.token, functionName: 'allowance',
        args: [owner, m.contracts.gateway.address], blockNumber }),
      pf.client.readContract({ address: m.poolManager.address, abi: abi.claims, functionName: 'balanceOf', args: [owner, id], blockNumber }),
      pf.client.readContract({ address: m.poolManager.address, abi: abi.claims, functionName: 'allowance',
        args: [owner, m.contracts.shard.address, id], blockNumber }),
      pf.client.readContract({ address: m.poolManager.address, abi: abi.claims, functionName: 'allowance',
        args: [owner, m.contracts.gateway.address, id], blockNumber }),
    ])
    return { balance, gatewayAllowance, claims, claimAllowance, claimGatewayAllowance }
  }
  const [funded, counter, block] = await Promise.all([read('funded'), read('counter'), pf.client.getBlock({ blockNumber })])
  return { funded, counter, blockNumber, timestamp: block.timestamp }
}

type LpWallet = Awaited<ReturnType<typeof getLive02LpWallet>>
export type DepositStep = Extract<Live02LpAction, { token: Token }> | Extract<Live02LpAction, { action: 'deposit' }>

/**
 * The next transaction a deposit needs, from the wallet snapshot: token approval to the gateway, claim minting, claim
 * approval to the shard, then the deposit. Approvals are exact and never unlimited. Returns null when no step applies.
 */
export function nextDepositStep(owner: Address, wallet: LpWallet, fundedAmount: bigint, counterAmount: bigint): DepositStep | null {
  if (fundedAmount + counterAmount === 0n) return null
  for (const [token, amount] of [['funded', fundedAmount], ['counter', counterAmount]] as const) {
    if (!amount) continue
    const w = wallet[token]
    if (w.claims < amount) {
      const missing = amount - w.claims
      if (w.balance < missing) throw Error(`Insufficient ${token === 'funded' ? 'pUSD' : 'pETH'} balance for this deposit.`)
      if (w.gatewayAllowance < missing) return { kind: 'lp', action: 'approve-gateway', owner, token, amount: missing }
      return { kind: 'lp', action: 'mint-claims', owner, token, amount: missing }
    }
    if (w.claimAllowance < amount) return { kind: 'lp', action: 'approve-claims', owner, token, amount }
  }
  return { kind: 'lp', action: 'deposit', owner, fundedAmount, counterAmount }
}

/** The next transaction to turn `amount` claims back into tokens: exact gateway claim allowance, then the conversion. */
export function nextClaimsStep(owner: Address, wallet: LpWallet, token: Token, amount: bigint):
  Extract<Live02LpAction, { token: Token }> {
  if (wallet[token].claims < amount) throw Error('Insufficient claims to convert.')
  return wallet[token].claimGatewayAllowance < amount
    ? { kind: 'lp', action: 'approve-claims-gateway', owner, token, amount }
    : { kind: 'lp', action: 'redeem-claims', owner, token, amount }
}

const deadlineError = 'This commitment has not passed its deadline yet.'

/**
 * Preflight for the transaction manager. Re-verifies the contracts the call touches against the pinned runtime hashes,
 * checks the preconditions at the review block and returns what the review shows. Simulation and gas are the manager's.
 */
export async function validateLive02LpAction(pf: Live02, owner: Address, intent: Live02LpAction, block: Block) {
  const m = pf.manifest
  encodeLive02LpAction(m, intent)
  if (!isAddressEqual(owner, intent.owner)) throw Error('The connected account differs from the reviewed LP account.')
  if (block.number === null) throw Error('Missing preflight block number')
  const blockNumber = block.number
  const contracts = [m.contracts.shard, m.poolManager, m.contracts.gateway, m.tokens.funded, m.tokens.counter,
    ...('hook' in intent ? [m.contracts[intent.hook === 'A' ? 'hookA' : 'hookB']] : [])]
  const code = await Promise.all(contracts.map(({ address }) => pf.client.getCode({ address, blockNumber })))
  if (contracts.some((entry, i) => !checkLive02Runtime(code[i], entry))) throw Error('LP contract runtime differs from the verified deployment.')
  const wallet = await getLive02LpWallet(pf, owner, blockNumber)
  switch (intent.action) {
    case 'approve-gateway': return { wallet }
    case 'mint-claims': {
      const w = wallet[intent.token]
      if (w.balance < intent.amount) throw Error('Insufficient token balance to mint these claims.')
      if (w.gatewayAllowance < intent.amount) throw Error('Approve the claim gateway for this amount first.')
      return { wallet }
    }
    case 'approve-claims': case 'approve-claims-gateway': return { wallet }
    case 'redeem-claims':
      if (wallet[intent.token].claims < intent.amount) throw Error('Insufficient claims to convert.')
      if (wallet[intent.token].claimGatewayAllowance < intent.amount) throw Error('Approve the claim gateway to burn these claims first.')
      return { wallet }
    case 'deposit': {
      const minimum = await pf.client.readContract({ address: m.contracts.shard.address, abi: abi.shard, functionName: 'minValue', blockNumber })
      if (depositValue(intent.fundedAmount, intent.counterAmount) < minimum) {
        throw Error('Deposits must be worth at least 1,000 pUSD at the reference price (1 pETH = 3,000 pUSD).')
      }
      for (const [token, amount] of [['funded', intent.fundedAmount], ['counter', intent.counterAmount]] as const) {
        if (wallet[token].claims < amount) throw Error('Mint enough claims for this deposit first.')
        if (wallet[token].claimAllowance < amount) throw Error('Approve the shard for these claims first.')
      }
      return { wallet, maturesAt: block.timestamp + LOT_TENURE }
    }
    case 'redeem': {
      const position = await getLpPosition(pf, m.contracts.shard.address, owner, blockNumber)
      if (position.index === 0n) throw Error('This account has no LP position in the shared shard.')
      const { result } = await pf.client.simulateContract({ address: m.contracts.shard.address, abi: abi.shard,
        functionName: 'redeem', account: owner, args: [intent.fraction], blockNumber })
      const [funded, counter] = result
      if (funded === 0n && counter === 0n) {
        throw Error(position.lotFloor > 0n ? 'Nothing is withdrawable until the unexpired lots mature.'
          : position.exposedFunded > 0n ? 'The unlocked balance funds open commitments.' : 'Nothing is withdrawable now.')
      }
      return { wallet, position, preview: { funded, counter } }
    }
    case 'recover': case 'lapse': {
      const leg = await getLive02Commitment(pf, intent.hook, intent.quoteId, undefined, blockNumber)
      const wanted = intent.action === 'recover' ? 2 : 1
      if (leg.state !== wanted) throw Error(intent.action === 'recover' ? 'Only a filled, unsettled commitment can be recovered.'
        : 'Only an unfilled reservation can lapse.')
      if (block.timestamp <= leg.deadline) throw Error(deadlineError)
      return { wallet, leg }
    }
  }
}

function logs(receipt: TransactionReceipt, address: Address) {
  return receipt.logs.filter(log => isAddressEqual(log.address, address))
}

function decoded<T extends readonly unknown[]>(receipt: TransactionReceipt, address: Address, contract: T, eventName: string) {
  return logs(receipt, address).flatMap(log => {
    try {
      const event = decodeEventLog({ ...log, abi: contract as never, eventName: eventName as never }) as unknown as { args: Record<string, unknown> }
      return [event.args]
    } catch {
      return []
    }
  })
}

/** Reconciles the confirmed effect: exact event, exact end-of-block approval or balance change. */
export async function verifyLive02LpAction(pf: Live02, owner: Address, intent: Live02LpAction, receipt: TransactionReceipt) {
  if (receipt.status !== 'success') return false
  const m = pf.manifest
  const block = receipt.blockNumber
  const [before, after] = await Promise.all([getLive02LpWallet(pf, owner, block - 1n), getLive02LpWallet(pf, owner, block)])
  switch (intent.action) {
    case 'approve-gateway': {
      const event = decoded(receipt, m.tokens[intent.token].address, abi.token, 'Approval')
      return event.length === 1 && isAddressEqual(event[0].owner as Address, owner) &&
        isAddressEqual(event[0].spender as Address, m.contracts.gateway.address) && event[0].amount === intent.amount &&
        after[intent.token].gatewayAllowance === intent.amount && { action: intent.action }
    }
    case 'approve-claims': case 'approve-claims-gateway': {
      const toShard = intent.action === 'approve-claims'
      const event = decoded(receipt, m.poolManager.address, abi.claims, 'Approval')
      return event.length === 1 && isAddressEqual(event[0].owner as Address, owner) &&
        isAddressEqual(event[0].spender as Address, toShard ? m.contracts.shard.address : m.contracts.gateway.address) &&
        event[0].id === BigInt(m.tokens[intent.token].claimId) && event[0].amount === intent.amount &&
        after[intent.token][toShard ? 'claimAllowance' : 'claimGatewayAllowance'] === intent.amount && { action: intent.action }
    }
    case 'mint-claims': case 'redeem-claims': {
      const minted = intent.action === 'mint-claims'
      const event = decoded(receipt, m.contracts.gateway.address, abi.gateway, minted ? 'ClaimsMinted' : 'ClaimsRedeemed')
      const t = intent.token
      const ok = event.length === 1 && isAddressEqual(event[0].owner as Address, owner) &&
        isAddressEqual(event[0].to as Address, owner) && event[0].amount === intent.amount &&
        after[t].claims - before[t].claims === (minted ? intent.amount : -intent.amount) &&
        before[t].balance - after[t].balance === (minted ? intent.amount : -intent.amount)
      return ok && { action: intent.action, claims: after[t].claims }
    }
    case 'deposit': {
      const event = decoded(receipt, m.contracts.shard.address, abi.shard, 'Deposited')
      const [header, position] = await Promise.all([pf.client.getBlock({ blockNumber: block }),
        getLpPosition(pf, m.contracts.shard.address, owner, block)])
      const ok = event.length === 1 && isAddressEqual(event[0].lp as Address, owner) &&
        event[0].a0 === intent.fundedAmount && event[0].a1 === intent.counterAmount &&
        before.funded.claims - after.funded.claims === intent.fundedAmount &&
        before.counter.claims - after.counter.claims === intent.counterAmount && position.index > 0n
      const lot = lpMaturity([{ depositedAt: header.timestamp, funded: intent.fundedAmount, counter: intent.counterAmount }], header.timestamp).lots[0]
      return ok && { action: intent.action, depositedAt: header.timestamp, maturesAt: lot.maturesAt }
    }
    case 'redeem': {
      const event = decoded(receipt, m.contracts.shard.address, abi.shard, 'Exited')
      if (event.length !== 1 || !isAddressEqual(event[0].lp as Address, owner)) return false
      const paid = [event[0].p0 as bigint, event[0].p1 as bigint] as const
      const ok = after.funded.claims - before.funded.claims === paid[0] && after.counter.claims - before.counter.claims === paid[1]
      return ok && { action: intent.action, funded: paid[0], counter: paid[1] }
    }
    case 'recover': case 'lapse': {
      const [previous, current, header] = await Promise.all([
        getLive02Commitment(pf, intent.hook, intent.quoteId, undefined, block - 1n),
        getLive02Commitment(pf, intent.hook, intent.quoteId, undefined, block),
        pf.client.getBlock({ blockNumber: block }),
      ])
      const ok = previous.state === (intent.action === 'recover' ? 2 : 1) && current.state === 0 && header.timestamp > previous.deadline
      return ok && { action: intent.action, hook: intent.hook, quoteId: intent.quoteId, funded: previous.funded,
        counterInventory: previous.counterInventory, funders: previous.funders }
    }
  }
}

export const LP_ACTION_LABEL: Record<Live02LpAction['action'], string> = {
  'approve-gateway': 'Approve the claim gateway', 'mint-claims': 'Mint ERC-6909 claims',
  'approve-claims': 'Approve the shard for claims', 'approve-claims-gateway': 'Approve the claim gateway to convert claims',
  deposit: 'Deposit to the shared shard',
  redeem: 'Withdraw from the shared shard', 'redeem-claims': 'Convert claims to tokens',
  recover: 'Recover an expired commitment in kind', lapse: 'Lapse an expired reservation',
}

