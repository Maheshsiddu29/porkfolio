import assert from 'node:assert/strict'
import test from 'node:test'
import { decodeFunctionData, isAddressEqual, type Address } from 'viem'
import {
  DEPOSIT_PRICE, depositValue, encodeLive02LpAction, live02Abis as abi, nextClaimsStep, nextDepositStep, releaseManifest,
} from '../src/index.ts'

const m = releaseManifest('replacement')
const legacy = releaseManifest('legacy')
const owner: Address = '0x0000000000000000000000000000000000000011'
const wallet = (over: Record<string, Partial<Record<'balance' | 'gatewayAllowance' | 'claims' | 'claimAllowance' | 'claimGatewayAllowance', bigint>>> = {}) => ({
  funded: { balance: 5_000_000_000n, gatewayAllowance: 0n, claims: 0n, claimAllowance: 0n, claimGatewayAllowance: 0n, ...over.funded },
  counter: { balance: 10n ** 18n, gatewayAllowance: 0n, claims: 0n, claimAllowance: 0n, claimGatewayAllowance: 0n, ...over.counter },
  blockNumber: 1n, timestamp: 1n,
})

test('each LP action targets its contract with an exact amount and the owner as recipient', () => {
  const approve = encodeLive02LpAction(m, { kind: 'lp', action: 'approve-gateway', owner, token: 'funded', amount: 7n })
  assert.ok(isAddressEqual(approve.to, m.tokens.funded.address))
  assert.deepEqual(decodeFunctionData({ abi: abi.token, data: approve.data }).args, [m.contracts.gateway.address, 7n])
  const mint = encodeLive02LpAction(m, { kind: 'lp', action: 'mint-claims', owner, token: 'counter', amount: 9n })
  assert.ok(isAddressEqual(mint.to, m.contracts.gateway.address))
  assert.deepEqual(decodeFunctionData({ abi: abi.gateway, data: mint.data }).args, [m.tokens.counter.address, 9n, owner])
  const claims = encodeLive02LpAction(m, { kind: 'lp', action: 'approve-claims', owner, token: 'funded', amount: 3n })
  assert.ok(isAddressEqual(claims.to, m.poolManager.address))
  assert.deepEqual(decodeFunctionData({ abi: abi.claims, data: claims.data }).args,
    [m.contracts.shard.address, BigInt(m.tokens.funded.claimId), 3n])
  const deposit = encodeLive02LpAction(m, { kind: 'lp', action: 'deposit', owner, fundedAmount: 1n, counterAmount: 2n })
  assert.deepEqual(decodeFunctionData({ abi: abi.shard, data: deposit.data }).args, [1n, 2n])
  const redeem = encodeLive02LpAction(m, { kind: 'lp', action: 'redeem', owner, fraction: 250_000n })
  assert.deepEqual(decodeFunctionData({ abi: abi.shard, data: redeem.data }).args, [250_000n])
  const back = encodeLive02LpAction(m, { kind: 'lp', action: 'redeem-claims', owner, token: 'funded', amount: 4n })
  assert.equal(decodeFunctionData({ abi: abi.gateway, data: back.data }).functionName, 'redeemClaims')
})

test('recovery targets the commitment’s own release hook', () => {
  const next = encodeLive02LpAction(m, { kind: 'lp', action: 'recover', owner, hook: 'B', quoteId: 1n })
  const old = encodeLive02LpAction(legacy, { kind: 'lp', action: 'lapse', owner, hook: 'A', quoteId: 2n })
  assert.deepEqual(decodeFunctionData({ abi: abi.shard, data: next.data }).args, [m.contracts.hookB.address, 1n])
  const decoded = decodeFunctionData({ abi: abi.shard, data: old.data })
  assert.equal(decoded.functionName, 'lapse')
  assert.deepEqual(decoded.args, [legacy.contracts.hookA.address, 2n])
})

test('invalid amounts, fractions and empty deposits are refused before any wallet request', () => {
  assert.throws(() => encodeLive02LpAction(m, { kind: 'lp', action: 'approve-gateway', owner, token: 'funded', amount: 0n }), /positive/)
  assert.throws(() => encodeLive02LpAction(m, { kind: 'lp', action: 'mint-claims', owner, token: 'funded', amount: 1n << 96n }), /96-bit/)
  assert.throws(() => encodeLive02LpAction(m, { kind: 'lp', action: 'redeem', owner, fraction: 0n }), /0\.0001% to 100%/)
  assert.throws(() => encodeLive02LpAction(m, { kind: 'lp', action: 'redeem', owner, fraction: 1_000_001n }), /100%/)
  assert.throws(() => encodeLive02LpAction(m, { kind: 'lp', action: 'deposit', owner, fundedAmount: 0n, counterAmount: 0n }), /deposit amount/)
  assert.throws(() => encodeLive02LpAction(m, { kind: 'lp', action: 'approve-gateway', owner, token: 'other' as 'funded', amount: 1n }), /token/)
})

test('deposit steps run approve, mint, approve-claims, deposit with exact remaining amounts', () => {
  const amount = 1_500_000_000n
  assert.equal(nextDepositStep(owner, wallet(), 0n, 0n), null)
  assert.deepEqual(nextDepositStep(owner, wallet(), amount, 0n), { kind: 'lp', action: 'approve-gateway', owner, token: 'funded', amount })
  assert.deepEqual(nextDepositStep(owner, wallet({ funded: { gatewayAllowance: amount } }), amount, 0n),
    { kind: 'lp', action: 'mint-claims', owner, token: 'funded', amount })
  // Existing claims reduce the mint to the shortfall.
  assert.deepEqual(nextDepositStep(owner, wallet({ funded: { claims: 500_000_000n } }), amount, 0n),
    { kind: 'lp', action: 'approve-gateway', owner, token: 'funded', amount: 1_000_000_000n })
  assert.deepEqual(nextDepositStep(owner, wallet({ funded: { claims: amount } }), amount, 0n),
    { kind: 'lp', action: 'approve-claims', owner, token: 'funded', amount })
  assert.deepEqual(nextDepositStep(owner, wallet({ funded: { claims: amount, claimAllowance: amount } }), amount, 0n),
    { kind: 'lp', action: 'deposit', owner, fundedAmount: amount, counterAmount: 0n })
  assert.throws(() => nextDepositStep(owner, wallet({ funded: { balance: 1n } }), amount, 0n), /Insufficient pUSD/)
  // pETH steps follow once pUSD is ready.
  assert.equal(nextDepositStep(owner, wallet({ funded: { claims: amount, claimAllowance: amount } }), amount, 10n)?.action, 'approve-gateway')
})

test('the deposit minimum uses the shard reference prices: 1,000 pUSD or 1/3 pETH', () => {
  const minimum = 10n ** 27n
  assert.equal(depositValue(1_000_000_000n, 0n), minimum)
  assert.equal(depositValue(0n, minimum / DEPOSIT_PRICE.counter + 1n) >= minimum, true)
  assert.equal(depositValue(999_999_999n, 0n) < minimum, true)
})

test('claims convert to tokens only after an exact gateway claim allowance, because the gateway burns them', () => {
  const amount = 1_234n
  assert.deepEqual(nextClaimsStep(owner, wallet({ funded: { claims: amount } }), 'funded', amount),
    { kind: 'lp', action: 'approve-claims-gateway', owner, token: 'funded', amount })
  assert.deepEqual(nextClaimsStep(owner, wallet({ funded: { claims: amount, claimGatewayAllowance: amount } }), 'funded', amount),
    { kind: 'lp', action: 'redeem-claims', owner, token: 'funded', amount })
  assert.throws(() => nextClaimsStep(owner, wallet(), 'counter', 1n), /Insufficient claims/)
  const approve = encodeLive02LpAction(m, { kind: 'lp', action: 'approve-claims-gateway', owner, token: 'counter', amount })
  assert.ok(isAddressEqual(approve.to, m.poolManager.address))
  assert.deepEqual(decodeFunctionData({ abi: abi.claims, data: approve.data }).args,
    [m.contracts.gateway.address, BigInt(m.tokens.counter.claimId), amount])
})
