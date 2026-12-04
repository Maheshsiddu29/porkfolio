// Read-only sizing of the per-judge pUSD/pETH allocation for the DEMO-01 judge journey on Ethereum Sepolia.
//
// It verifies the ROUTER-02 replacement release with the SDK (exact runtimes, bindings, anchor block), reads one block's
// oracle reference and the replacement hooks' own quote functions, and walks a judge's token balances through the
// whole demonstration: deposit, Hook A exact-input sale, its recycle, Hook B exact-output buy, its recycle. Each
// payment uses the bound the dashboard would sign (quote +/- the slippage tolerance), not the bare quote.
//
// Stress cases re-price the same flow by scaling the fresh quotes:
//   - uncertainty at the hooks' cap: sales x (1e6 + u) / (1e6 + uMax), payments x (1e6 + uMax) / (1e6 + u)
//     (both hooks price at mid x (1 + u)(1 + e), FairShardHook._reading / ImpactShardHook._factor);
//   - an ETH/USD move of -25 % (Hook B costs more pETH) and +25 % (recycling Hook A's pETH costs more pUSD).
// The scaling is an approximation of a re-read, stated as such in the output; it does not replace a fresh quote.
//
// Nothing is signed or sent. Usage, from the repository root (Node 22.6+, `npm --prefix sdk ci` done):
//   node --disable-warning=ExperimentalWarning --experimental-strip-types script/demo01/judge-allocation.ts [out.json]
// DEMO01_RPC overrides the public RPC (credential-free endpoints only: the URL is written to the output).

import { createRequire } from 'node:module'
import { writeFileSync } from 'node:fs'
import { connectRouter02, releaseContext } from '../../sdk/src/router02.ts'
import { getLive02Oracle, getLive02SellQuote, getLive02Shard } from '../../sdk/src/live02-reads.ts'
import { depositValue } from '../../sdk/src/live02-lp.ts'
import { live02TradeBounds } from '../../sdk/src/live02-trades.ts'
import { live02Abis as abi } from '../../sdk/src/generated/live02.ts'

const require = createRequire(new URL('../../sdk/package.json', import.meta.url))
const { createPublicClient, http, erc20Abi, formatUnits } = await import(require.resolve('viem'))

const RPC = process.env.DEMO01_RPC ?? 'https://ethereum-sepolia-rpc.publicnode.com'
if (/[?@]|key|token/i.test(new URL(RPC).pathname + new URL(RPC).search + new URL(RPC).username)) {
  throw Error('DEMO01_RPC looks credentialed; use a public endpoint')
}
const CHAIN_ID = 11155111
const DEPLOYER = '0xa5b709025224ba08b8efff1b0d1d28e970a34cf3'
const OPERATORS = {
  L1: '0xac0a549a286bb3b1037e66a026847c35fc1d6e36', L2: '0x17c86fc823d1dfc04905214c40ab048cfdd263dd',
  L3: '0x7a2dc5e677e6e15364fde967a878ac3ed2586192', T: '0x3a0428c3eb806dbc2bb1816526c4374055013648',
} as const

// The demonstration sizes. Hook A: the accepted ROUTER-02 sale size. Hook B: an exact 500 pUSD output.
const SELL_A = 500_000_000_000_000_000n // 0.5 pETH, raw
const BUY_B = 500_000_000n // 500 pUSD, raw
const DEPOSIT = 1_000_000_000n // 1,000 pUSD, raw: the minimum at the reference price
const BPS = 50n // the dashboard's default slippage tolerance
const PIPS = 1_000_000n
const STRESS_MOVE_PCT = 25n

const client = createPublicClient({ transport: http(RPC, { retryCount: 2, timeout: 20_000 }) })
const chainId = await client.getChainId()
if (chainId !== CHAIN_ID) throw Error(`Wrong chain ${chainId}; expected Ethereum Sepolia ${CHAIN_ID}`)

const r2 = await connectRouter02(client)
const pf = releaseContext(r2, 'replacement')
const m = pf.manifest
const at = r2.verifiedAt.blockNumber
const block = await client.getBlock({ blockNumber: at })
const pusd = m.tokens.funded.address
const peth = m.tokens.counter.address
const hookA = m.contracts.hookA.address
const hookB = m.contracts.hookB.address

const [oracle, reserve, minValue, edgeA, quoteA, quoteB, edgeB] = await Promise.all([
  getLive02Oracle(pf, at),
  getLive02Shard(pf, at),
  client.readContract({ address: m.contracts.shard.address, abi: abi.shard, functionName: 'minValue', blockNumber: at }),
  client.readContract({ address: hookA, abi: abi.hookA, functionName: 'edgePips', blockNumber: at }).catch(() => null),
  getLive02SellQuote(pf, 'A', SELL_A, at),
  getLive02SellQuote(pf, 'B', BUY_B, at),
  client.readContract({ address: hookB, abi: abi.hookB, functionName: 'edgeOf', args: [BUY_B], blockNumber: at }),
])
if (!oracle.validAtBlock || !oracle.withinHookLimit) throw Error('Oracle reference stale or above the hook limit: quotes unavailable')
// A filled leg's counter inventory is exactly the pETH the trader paid (sale) for both hooks.
const [recycleA, recycleB] = await Promise.all([
  client.readContract({ address: hookA, abi: abi.hookA, functionName: 'recycleQuote', args: [SELL_A], blockNumber: at }),
  client.readContract({ address: hookB, abi: abi.hookB, functionName: 'recycleQuote', args: [quoteB.counterIn, BUY_B], blockNumber: at }),
])

const balances = async (who: string) => {
  const [u, w, eth, nonce] = await Promise.all([
    client.readContract({ address: pusd, abi: erc20Abi, functionName: 'balanceOf', args: [who], blockNumber: at }),
    client.readContract({ address: peth, abi: erc20Abi, functionName: 'balanceOf', args: [who], blockNumber: at }),
    client.getBalance({ address: who, blockNumber: at }),
    client.getTransactionCount({ address: who, blockNumber: at }),
  ])
  return { pUSD: u, pETH: w, ETH: eth, nonce }
}
const deployer = await balances(DEPLOYER)
const operators = Object.fromEntries(await Promise.all(Object.entries(OPERATORS).map(async ([k, a]) => [k, await balances(a)])))

const u = oracle.uncertaintyPips
const uMax = BigInt(m.params.maxUncertaintyPips)
const up = (x: bigint, n: bigint, d: bigint) => (x * n + d - 1n) / d

/** Balance walk for one pricing case. All amounts raw. Payments use the signed bound, receipts the quoted amount. */
function walk(c: { outA: bigint; recA: bigint; inB: bigint; recB: bigint }) {
  const recAMax = live02TradeBounds(c.recA, BPS).max
  const inBMax = live02TradeBounds(c.inB, BPS).max
  const recBMax = live02TradeBounds(c.recB, BPS).max
  // pUSD needed before each payment, starting from U0: deposit, then +outA, -recA, +BUY_B, -recB.
  const needU = [DEPOSIT, DEPOSIT - c.outA + recAMax, DEPOSIT - c.outA + c.recA - BUY_B + recBMax]
  const minPUSD = needU.reduce((a, b) => (b > a ? b : a), 0n)
  // pETH: the sale pays SELL_A and the recycle returns it; the Hook B buy pays at most inBMax and its recycle returns it.
  const minPETH = SELL_A > inBMax ? SELL_A : inBMax
  const netPUSD = -DEPOSIT + c.outA - c.recA + BUY_B - c.recB // excluding the deposit's later withdrawal
  return { ...c, recAMax, inBMax, recBMax, minPUSD, minPETH, spreadPUSD: c.recA - c.outA + c.recB - BUY_B, netPUSD }
}

const now = walk({ outA: quoteA.fundedOut, recA: recycleA, inB: quoteB.counterIn, recB: recycleB })
const capU = walk({
  outA: quoteA.fundedOut * (PIPS + u) / (PIPS + uMax), recA: up(recycleA, PIPS + uMax, PIPS + u),
  inB: up(quoteB.counterIn, PIPS + uMax, PIPS + u), recB: up(recycleB, PIPS + uMax, PIPS + u),
})
const down = walk({ // ETH -25 % at the cap: Hook B needs more pETH, Hook A receives less pUSD
  outA: capU.outA * (100n - STRESS_MOVE_PCT) / 100n, recA: up(capU.recA, 100n - STRESS_MOVE_PCT, 100n),
  inB: up(capU.inB, 100n, 100n - STRESS_MOVE_PCT), recB: capU.recB,
})
const upMove = walk({ // ETH +25 % at the cap between the sale and its recycle: recycling Hook A's pETH costs more
  outA: capU.outA, recA: up(capU.recA, 100n + STRESS_MOVE_PCT, 100n), inB: capU.inB, recB: capU.recB,
})

const priceUsdPerEth = (() => {
  // Adapter orientation is pool currency1 per currency0; pETH is currency0 here (checked), pUSD currency1.
  if (!m.tokens.counter.address || BigInt(peth) >= BigInt(pusd)) throw Error('Unexpected currency order')
  return Number(oracle.priceX96 * 10n ** 18n / (1n << 96n)) / 1e6
})()

const fmt = (raw: bigint, d: number) => formatUnits(raw, d)
const out = {
  schema: 'demo01-judge-allocation/1',
  readOnly: true,
  rpc: RPC,
  chainId,
  block: { number: Number(at), hash: block.hash, timestamp: Number(block.timestamp) },
  release: 'replacement',
  hooks: { A: hookA, B: hookB },
  oracle: { priceX96: oracle.priceX96.toString(), usdPerEth: priceUsdPerEth, uncertaintyPips: Number(u),
    validUntil: Number(oracle.validUntil), maxUncertaintyPips: Number(uMax) },
  reserve: { fundablePUSD: fmt(reserve.active, 6), physicalPUSD: fmt(reserve.physical[0], 6),
    physicalPETH: fmt(reserve.physical[1], 18), openCommitments: Number(reserve.openCommitments),
    lpSlotsUsed: Number(reserve.slots.used), lpSlotsLimit: Number(reserve.slots.limit),
    routerWeightPUSD: fmt(reserve.router.weight, 6), routerActive: reserve.router.active, paused: reserve.paused },
  deposit: { amountPUSD: fmt(DEPOSIT, 6), value: depositValue(DEPOSIT, 0n).toString(), minValue: minValue.toString(),
    admitted: depositValue(DEPOSIT, 0n) >= minValue },
  edges: { hookAEdgePips: edgeA === null ? null : Number(edgeA), hookBEdgePipsAt500: Number(edgeB[0]),
    hookBAccepted: edgeB[1] },
  fresh: {
    sellA: { pETHIn: fmt(SELL_A, 18), pUSDOut: fmt(quoteA.fundedOut, 6) },
    recycleA: { pETHOut: fmt(SELL_A, 18), pUSDIn: fmt(recycleA, 6) },
    buyB: { pUSDOut: fmt(BUY_B, 6), pETHIn: fmt(quoteB.counterIn, 18) },
    recycleB: { pETHOut: fmt(quoteB.counterIn, 18), pUSDIn: fmt(recycleB, 6) },
  },
  cases: Object.fromEntries(Object.entries({ now, capU, ethDown25AtCap: down, ethUp25AtCap: upMove }).map(([k, c]) => [k, {
    minPUSD: fmt(c.minPUSD, 6), minPETH: fmt(c.minPETH, 18), spreadPUSD: fmt(c.spreadPUSD, 6),
    sellAOut: fmt(c.outA, 6), recycleAMax: fmt(c.recAMax, 6), buyBInMax: fmt(c.inBMax, 18), recycleBMax: fmt(c.recBMax, 6),
  }])),
  stressNote: 'capU/ethDown25/ethUp25 scale the fresh quotes; they are approximations, not re-reads.',
  deployer: { address: DEPLOYER, pUSD: fmt(deployer.pUSD, 6), pETH: fmt(deployer.pETH, 18), ETH: fmt(deployer.ETH, 18),
    nonce: deployer.nonce },
  operators: Object.fromEntries(Object.entries(operators).map(([k, b]: [string, any]) =>
    [k, { pUSD: fmt(b.pUSD, 6), pETH: fmt(b.pETH, 18), ETH: fmt(b.ETH, 18), nonce: b.nonce }])),
}
const json = JSON.stringify(out, null, 2)
if (process.argv[2]) writeFileSync(process.argv[2], json + '\n')
console.log(json)
