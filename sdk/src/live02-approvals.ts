import { decodeEventLog, encodeFunctionData, isAddressEqual, parseAbi,
  type Address, type Block, type PublicClient, type TransactionReceipt } from 'viem'
import { checkLive02Runtime, permit2Abi, type Live02Manifest } from './live02.ts'
import { getLive02RouterAllowances } from './live02-reads.ts'
import { live02Abis as abi } from './generated/live02.ts'

export type Live02Approval =
  { kind: 'erc20'; token: 'funded' | 'counter'; amount: bigint } |
  { kind: 'permit2'; token: 'funded' | 'counter'; amount: bigint; expiration: bigint }

/** Encodes an exact, non-unlimited approval for the two pinned spenders. */
export function encodeLive02Approval(m: Live02Manifest, intent: Live02Approval) {
  if (intent.token !== 'funded' && intent.token !== 'counter') throw Error('Unsupported approval token')
  const token = m.tokens[intent.token]
  if (intent.amount <= 0n || intent.amount > BigInt(token.totalSupply) || intent.amount >= (1n << 160n) - 1n) {
    throw Error('Enter a positive amount up to the token’s fixed supply')
  }
  if (intent.kind === 'erc20') {
    const spender = m.permit2.address
    return { to: token.address, spender, value: 0n, data: encodeFunctionData({
      abi: abi.token, functionName: 'approve', args: [spender, intent.amount],
    }) }
  }
  if (intent.kind !== 'permit2' || intent.expiration <= 0n || intent.expiration >= 1n << 48n) {
    throw Error('Enter a valid Permit2 expiration')
  }
  const spender = m.universalRouter.address
  return { to: m.permit2.address, spender, value: 0n, data: encodeFunctionData({
    abi: permit2Abi, functionName: 'approve', args: [token.address, spender, intent.amount, Number(intent.expiration)],
  }) }
}

/** Approval-specific preflight independent of the dashboard’s oracle status. */
export async function validateLive02Approval(
  client: PublicClient, m: Live02Manifest, owner: Address, intent: Live02Approval, block: Block,
) {
  encodeLive02Approval(m, intent)
  if (block.number === null) throw Error('Missing preflight block number')
  const blockNumber = block.number
  const token = m.tokens[intent.token]
  const contracts = [token, m.permit2, m.universalRouter]
  const [anchor, ...code] = await Promise.all([
    client.getBlock({ blockNumber: BigInt(m.receiptAnchor.blockNumber) }),
    ...contracts.map(({ address }) => client.getCode({ address, blockNumber })),
  ])
  if (anchor.hash !== m.receiptAnchor.blockHash ||
      contracts.some((entry, index) => !checkLive02Runtime(code[index], entry))) {
    throw Error('Could not verify LIVE-02 approval contracts')
  }
  if (intent.kind === 'permit2') {
    if (intent.expiration <= block.timestamp) throw Error('Permit2 expiration must be in the future')
    const allowances = await getLive02RouterAllowances(client, m, owner, token.address, blockNumber, block.timestamp)
    if (allowances.erc20ToPermit2 < intent.amount) throw Error('Approve at least this amount for Permit2 on the token first')
  }
}

const permit2ApprovalEvent = parseAbi([
  'event Approval(address indexed owner, address indexed token, address indexed spender, uint160 amount, uint48 expiration)',
])

/** Matches the expected event and exact end-of-block allowance. */
export async function verifyLive02Approval(
  client: PublicClient, m: Live02Manifest, owner: Address, intent: Live02Approval, receipt: TransactionReceipt,
) {
  const { to, spender } = encodeLive02Approval(m, intent)
  const token = m.tokens[intent.token].address
  const found = receipt.logs.some(log => {
    if (!isAddressEqual(log.address, to)) return false
    try {
      if (intent.kind === 'erc20') {
        const { args } = decodeEventLog({ ...log, abi: abi.token, eventName: 'Approval' })
        return isAddressEqual(args.owner, owner) && isAddressEqual(args.spender, spender) && args.amount === intent.amount
      }
      const { args } = decodeEventLog({ ...log, abi: permit2ApprovalEvent, eventName: 'Approval' })
      return isAddressEqual(args.owner, owner) && isAddressEqual(args.token, token) &&
        isAddressEqual(args.spender, spender) && args.amount === intent.amount && BigInt(args.expiration) === intent.expiration
    } catch {
      return false
    }
  })
  if (!found) return false
  const state = await getLive02RouterAllowances(client, m, owner, token, receipt.blockNumber, 0n)
  return intent.kind === 'erc20' ? state.erc20ToPermit2 === intent.amount :
    state.permit2ToRouter.amount === intent.amount && state.permit2ToRouter.expiration === intent.expiration
}

export async function getLive02Wallet(client: PublicClient, m: Live02Manifest, owner: Address) {
  if (await client.getChainId() !== m.chainId) throw Error('Wallet reads require Ethereum Sepolia')
  const blockNumber = await client.getBlockNumber({ cacheTime: 0 })
  const block = await client.getBlock({ blockNumber })
  const read = async (token: Live02Manifest['tokens']['funded']) => {
    const [balance, allowances] = await Promise.all([
      client.readContract({ address: token.address, abi: abi.token, functionName: 'balanceOf',
        args: [owner], blockNumber }),
      getLive02RouterAllowances(client, m, owner, token.address, blockNumber, block.timestamp),
    ])
    return { balance, ...allowances }
  }
  const [eth, code, funded, counter] = await Promise.all([
    client.getBalance({ address: owner, blockNumber }), client.getCode({ address: owner, blockNumber }),
    read(m.tokens.funded), read(m.tokens.counter),
  ])
  if (!block.hash || (await client.getBlock({ blockNumber })).hash !== block.hash) throw Error('Wallet block changed')
  return { eth, code, funded, counter, blockNumber, timestamp: block.timestamp }
}

/** How long a guided router authorization stays valid, seconds. Long enough to review a refreshed quote; never open-ended. */
export const GUIDED_PERMIT2_WINDOW = 1_800n

type TokenAllowance = Readonly<{ balance: bigint; erc20ToPermit2: bigint;
  permit2ToRouter: Readonly<{ amount: bigint; expiration: bigint }> }>

/**
 * The approvals still missing before a trade can pay `need` raw units of `token` by `deadline`, judged from one wallet
 * snapshot taken at block time `at`. Returns only missing steps, in the order Permit2 requires: the token allowance to
 * Permit2 first, then the expiring Permit2 allowance to the UniversalRouter. Both are for `cap` raw units, never
 * unlimited, and the router authorization expires `window` seconds after `at`. An insufficient balance returns no
 * steps, because no approval can fix it. `validateLive02Trade` repeats the allowance checks before signing.
 *
 * `cap` defaults to `need` (exact approvals). A larger cap is an explicit choice that lets later trades within the
 * window skip the approval steps; it must cover `need` and may not exceed the wallet balance, so it is always bounded.
 * Only the Permit2 authorization expires: the ERC-20 allowance to Permit2 stays until it is spent or changed. An
 * existing allowance that already covers `need` is never raised to the cap.
 */
export function planLive02Approvals(token: 'funded' | 'counter', state: TokenAllowance, need: bigint, at: bigint,
  deadline: bigint, window = GUIDED_PERMIT2_WINDOW, cap = need) {
  if (token !== 'funded' && token !== 'counter') throw Error('Unsupported approval token')
  if (need <= 0n) throw Error('Nothing to approve')
  if (window <= 0n || at + window <= deadline) throw Error('The authorization window must outlast the trade deadline')
  const reasons: string[] = []
  const steps: Live02Approval[] = []
  if (state.balance < need) {
    return { status: 'insufficient-balance' as const, need, reasons: ['insufficient-balance'], steps }
  }
  if (cap < need) throw Error('A custom spending cap must cover this trade’s maximum payment.')
  if (cap > state.balance) throw Error('A custom spending cap cannot exceed your wallet balance.')
  if (state.erc20ToPermit2 < need) {
    reasons.push('token-allowance-low')
    steps.push({ kind: 'erc20', token, amount: cap })
  }
  const permit = state.permit2ToRouter
  const expired = permit.expiration < deadline
  if (expired || permit.amount < need) {
    reasons.push(expired && permit.expiration !== 0n ? 'router-allowance-expired'
      : permit.expiration === 0n ? 'router-allowance-unset' : 'router-allowance-low')
    steps.push({ kind: 'permit2', token, amount: cap, expiration: at + window })
  }
  return { status: steps.length ? 'approvals-needed' as const : 'ready' as const, need, reasons, steps }
}
