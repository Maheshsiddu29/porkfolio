// Read-only Sepolia verification. Runs from the checkout with the receipt-backed LIVE-02 evidence.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createPublicClient, decodeAbiParameters, decodeFunctionData, custom, http, isAddressEqual, keccak256 } from 'viem'
import {
  connectLive02, encodeLive02Trade, getLive02Allowances, getLive02Commitment, getLive02Lending,
  getLive02Lp, getLive02Oracle, getLive02RecycleQuote, getLive02SellQuote, getLive02Shard, live02Abis, parseLive02Manifest, poolKeyParameter,
} from '../src/index.ts'

const root = new URL('../../', import.meta.url)
const read = path => JSON.parse(readFileSync(new URL(path, root), 'utf8'), (_, value, context) =>
  typeof value === 'number' && !Number.isSafeInteger(value) ? BigInt(context.source) : value)
const evidence = name => read(`data/live02/public/execution/${name}.json`)
const raw = evidence('manifest')
const acceptance = evidence('normal-recycling-50bps-acceptance')
const dual = evidence('dual-commitment-block-12261820')
const archivedDeposits = read('data/liq01/public-deposits.json')
const client = createPublicClient({
  transport: http(process.env.SDK03_PUBLIC_RPC ?? 'https://ethereum-sepolia-rpc.publicnode.com',
    { batch: { batchSize: 10, wait: 20 }, retryCount: 2, timeout: 20_000 }),
})

const entry = raw.receiptBacked
const serialize = value => JSON.stringify(value, (_, v) => typeof v === 'bigint' ? v.toString() : v, 2)
const fixtures = await readFixtures(parseLive02Manifest())
if (process.argv.includes('--fixtures')) {
  console.log(serialize(fixtures))
  process.exit(0)
}

// The public archival endpoint rate-limits bursts. Pace historical calls and keep live/receipt RPC separate.
const archive = createPublicClient({ transport: http('https://sepolia.gateway.tenderly.co',
  { retryCount: 4, retryDelay: 1000, timeout: 20_000 }) })
let queue = Promise.resolve()
const archiveClient = createPublicClient({ transport: custom({
  request(request) {
    const read = queue.then(() => archive.request(request))
    queue = read.catch(() => {}).then(() => new Promise(resolve => setTimeout(resolve, 300)))
    return read
  },
}, { retryCount: 0 }) })
assert.equal(await archiveClient.getChainId(), 11155111)
const checkedAt = BigInt(entry.receiptsCheckedAtBlock)
const pf = await connectLive02(client)
const current = pf.verifiedAt.blockNumber
const old = { ...pf, client: archiveClient }
assert.equal((await archiveClient.getBlock({ blockNumber: checkedAt })).hash, pf.manifest.receiptAnchor.blockHash)
const historical = await getLive02Shard(old, checkedAt)
assert.deepEqual(historical.physical, [BigInt(acceptance.physicalPUSDRaw), BigInt(acceptance.physicalPETHRaw)])
assert.equal(historical.active, BigInt(acceptance.fundablePUSDRaw))
assert.equal(historical.openCommitments, 0n)
assert.equal(historical.router.active, true)
assert.deepEqual(historical.backing, historical.physical)
const concurrentAt = BigInt(dual.blockNumber)
const concurrent = await getLive02Shard(old, concurrentAt)
assert.equal(concurrent.hash, dual.blockHash)
assert.equal(concurrent.openCommitments, 2n)
assert.deepEqual(concurrent.physical, [BigInt(dual.state.claim_pUSD[0]), BigInt(dual.state.claim_pETH[0])])
assert.equal(concurrent.active, BigInt(dual.state.fundable[0]))
const commitments = { A: [], B: [] }
for (const hook of ['A', 'B']) {
  for (const [index, lp] of ['lp1', 'lp2', 'lp3'].entries()) {
    const leg = await getLive02Commitment(old, hook, 1n, dual.accounts[lp], concurrentAt)
    const expected = dual.state[`commit_${hook}`]
    assert.deepEqual([Number(leg.state), leg.funded, leg.fundedInventory, leg.counterInventory, leg.funders,
      leg.deadline], [expected[0], ...expected.slice(1).map(BigInt)])
    assert.equal(leg.lpPart, BigInt(dual.state[`parts_${hook}`][index]))
    commitments[hook].push(leg)
  }
}
assert.notEqual(commitments.A[0].hook, commitments.B[0].hook)
const [oracle, quoteA, quoteB, recycleA, recycleB, historicAllowances] = await Promise.all([
  getLive02Oracle(old, concurrentAt), getLive02SellQuote(old, 'A', 500_000_000_000_000_000n, concurrentAt),
  getLive02SellQuote(old, 'B', 2_000_000_000n, concurrentAt), getLive02RecycleQuote(old, 'A', 1n, concurrentAt),
  getLive02RecycleQuote(old, 'B', 1n, concurrentAt), getLive02Allowances(old, dual.accounts.trader, concurrentAt),
])
assert.deepEqual([oracle.priceX96, oracle.uncertaintyPips, oracle.validUntil, oracle.liveSources], dual.state.reference.map(BigInt))
assert.equal(quoteA.fundedOut, BigInt(dual.state.hookA_quote[0]))
assert.equal(quoteB.counterIn, BigInt(dual.state.quote_B))
for (const [token, symbol] of [['funded', 'pUSD'], ['counter', 'pETH']]) {
  const a = historicAllowances[token]
  assert.equal(a.erc20ToPermit2, BigInt(dual.state[`allowance_${symbol}`][0]))
  const permit = a.permit2ToRouter
  assert.deepEqual([permit.amount, permit.expiration, permit.nonce], dual.state[`permit_${symbol}`].map(BigInt))
}

const lpReads = []
for (const [idx, lp] of ['lp1', 'lp2', 'lp3'].entries()) {
  const fraction = idx === 1 ? 500_000n : 1_000_000n
  const [past, now] = await Promise.all([
    getLive02Lp(old, dual.accounts[lp], fraction, concurrentAt),
    getLive02Lp(pf, dual.accounts[lp], fraction, current),
  ])
  const expected = dual.state[`state_${lp}`]
  assert.deepEqual([past.freeFunded, past.freeCounter, past.lockedFunded, past.lockedCounter, past.exposedFunded,
    past.leaving], [...expected.slice(0, 5).map(BigInt), expected[5]])
  const original = past.deposits.find(d => d.transactionHash === archivedDeposits[`${lp}Receipt`].transactionHash)
  assert.ok(original)
  assert.equal(original.depositedAt, BigInt(archivedDeposits[`${lp}Block`].timestamp))
  assert.equal(original.maturesAt, original.depositedAt + 86_400n)
  lpReads.push({ lp, past, now })
}


const entries = [...entry.deploymentTransactions, ...entry.demonstrationTransactions]
for (let i = 0; i < entries.length; i += 8) {
  await Promise.all(entries.slice(i, i + 8).map(async expected => {
    const receipt = await client.getTransactionReceipt({ hash: expected.hash })
    assert.equal(receipt.transactionHash, expected.hash)
    assert.equal(receipt.blockNumber, BigInt(expected.blockNumber))
    assert.equal(receipt.blockHash, expected.blockHash)
    assert.equal(receipt.status, expected.status === 1 ? 'success' : 'reverted')
    assert.equal(receipt.from.toLowerCase(), expected.from.toLowerCase())
    assert.equal(receipt.to?.toLowerCase() ?? null, expected.to?.toLowerCase() ?? null)
    assert.equal(receipt.gasUsed, BigInt(expected.gasUsed))
    assert.equal(receipt.effectiveGasPrice, BigInt(expected.effectiveGasPrice))
    assert.equal(receipt.contractAddress?.toLowerCase() ?? null, expected.contractAddress?.toLowerCase() ?? null)
  }))
}
assert.equal(entries.length, entry.totals.transactions)

async function observe(read) {
  try { return { status: 'available', value: await read() } }
  catch (error) {
    const revert = error.walk?.(e => e.name === 'ContractFunctionRevertedError')
    if (!revert || !['InsufficientSources', 'ReferenceDivergence', 'FeedUnusable', 'Uncertain', 'SequencerUnavailable']
      .includes(revert.data?.errorName)) throw error
    return { status: 'unavailable', error: revert.data.errorName, args: revert.data.args }
  }
}

const currentState = await getLive02Shard(pf, current)
const liveReads = await Promise.all([
  getLive02Lending(pf, current), getLive02Allowances(pf, dual.accounts.trader, current),
  observe(() => getLive02Oracle(pf, current)),
  observe(() => getLive02SellQuote(pf, 'A', 500_000_000_000_000_000n, current)),
  observe(() => getLive02SellQuote(pf, 'B', 2_000_000_000n, current)),
])
const receiptListHash = keccak256(`0x${entries.map(tx => tx.hash.slice(2)).join('')}`)
console.log(serialize({
  provenance: pf.verifiedAt, receipts: { count: entries.length, receiptListHash },
  historical, dual: { shard: concurrent, commitments, oracle, quoteA, quoteB, recycleA, recycleB, historicAllowances },
  lpReads, current: { shard: currentState, lending: liveReads[0], allowances: liveReads[1],
    oracle: liveReads[2], sellA: liveReads[3], sellB: liveReads[4] }, fixtures,
}))

async function readFixtures(manifest) {
  const wrappers = [{ type: 'bytes' }, { type: 'bytes[]' }]
  const swap = [{ type: 'tuple', components: [
    { ...poolKeyParameter, name: 'key' }, { type: 'bool', name: 'zeroForOne' }, { type: 'uint128', name: 'amount' },
    { type: 'uint128', name: 'limit' }, { type: 'uint256', name: 'minHopPriceX36' }, { type: 'bytes', name: 'hookData' },
  ] }]
  const fixtures = []
  const uint = { type: 'uint256' }
  for (const [stage, kind, hook] of [
    ['roundtrip_50bps_swap_hookA', 'sellA', 'A'], ['roundtrip_50bps_swap_hookB', 'sellB', 'B'],
    ['roundtrip_50bps_recycle_hookA', 'recycle', 'A'], ['roundtrip_50bps_recycle_hookB', 'recycle', 'B'],
  ]) {
    const expected = entry.demonstrationTransactions.find(tx => tx.stage === stage)
    const tx = await client.getTransaction({ hash: expected.hash })
    const receipt = await client.getTransactionReceipt({ hash: expected.hash })
    assert.equal(receipt.status, 'success')
    assert.equal(tx.blockHash, expected.blockHash)
    assert.ok(isAddressEqual(tx.to, manifest.universalRouter.address))
    const [commands, [input], deadline] = decodeFunctionData({ abi: live02Abis.universalRouter, data: tx.input }).args
    assert.equal(commands, '0x10')
    const [actions, [params]] = decodeAbiParameters(wrappers, input)
    assert.equal(actions, kind === 'sellA' ? '0x060c0f' : '0x080c0f')
    const [{ amount, limit, hookData }] = decodeAbiParameters(swap, params)
    const order = kind === 'sellA' ? { kind, counterIn: amount, minFundedOut: limit, deadline }
      : kind === 'sellB' ? { kind, fundedOut: amount, maxCounterIn: limit, deadline }
      : { kind, hook, quoteId: decodeAbiParameters([uint, uint], hookData)[1],
        counterOut: amount, maxFundedIn: limit, deadline }
    assert.equal(encodeLive02Trade(manifest, order).data, tx.input)
    fixtures.push({ stage, hash: tx.hash, blockNumber: tx.blockNumber, blockHash: tx.blockHash, input: tx.input, order })
  }
  return fixtures
}
