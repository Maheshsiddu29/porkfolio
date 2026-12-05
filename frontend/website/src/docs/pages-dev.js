import { REPOSITORY, source } from '../../build/docs-data.js';
import { callout, code, ext, figure, table } from './layout.js';

const P = '/docs/figures/protocol/';
const src = (path, text, line) => ext(source(path, line), text ?? `<code>${path}</code>`);

/** SDK exports the guide documents. A website test checks that each one is exported by sdk/src/index.ts. */
export const API = [
  ['Connect and verify', [
    ['connectRouter02(client, at?)', 'Verifies both releases at one block (runtime bytecode, build fingerprints, registry IDs, pool IDs, router membership). Throws on any mismatch.'],
    ['releaseContext(releases, release?)', 'The verified context for one release; the replacement by default.'],
    ['releaseOfHook(address)', 'Maps a hook address to its release and letter, or null.'],
  ]],
  ['Read', [
    ['getLive02Shard(pf, block?)', 'Physical claims, backing, available capacity, open commitments, LP count and router state at one block.'],
    ['getLive02Capital(pf, snapshot)', 'Committed pUSD and queued-exit locks summed over occupied LP slots.'],
    ['getLive02Oracle(pf, block?)', 'The adapter reference with validAtBlock and withinHookLimit flags.'],
    ['valueLive02Reserve(manifest, physical, oracle)', 'Reserve value in raw pUSD at the oracle mid, or null when the oracle is unusable.'],
    ['getLive02Lending(pf, block?)', 'Confirms no lending sleeve is attached.'],
    ['getLive02Commitment(pf, hook, quoteId, lp?, block?)', 'One commitment by hook and quote ID, and optionally one LP\'s part.'],
    ['getLive02LpEligibility(pf, lp, block?)', 'Balances, lots, block-time countdowns and the simulated redeem at one block.'],
    ['getLive02LpPortfolio(releases, lp, options?)', 'One LP at one block: capital parts, simulated withdrawal, lots checked against lotFloor, exposures checked against the committed balance, net settlement result and oracle valuation.'],
    ['getLive02Allowances(pf, owner, block?)', 'Every approval layer the trade and LP flows use.'],
  ]],
  ['Trade', [
    ['quoteLive02Trade(pf, selection, bps?, atBlock?, deadline?)', 'Quotes sellA, sellB or recycle with slippage bounds and a deadline at most 120 s ahead.'],
    ['live02MaximumPayment(order)', 'The most the trader can pay for an order.'],
    ['encodeLive02Approval(manifest, approval)', 'Exact ERC-20 to Permit2 or Permit2 to UniversalRouter approval; never unlimited.'],
    ['planLive02Approvals(token, allowance, need, at, deadline, window?, cap?)', 'Only the missing approvals for a payment, exact by default or up to an explicit cap no larger than the balance, with a 30-minute router authorization.'],
    ['discoverLive02Commitments(releases, account)', 'Commitments opened by transactions the account sent, checked against current state; reports gaps and reorgs.'],
    ['validateLive02Trade(pf, account, intent, block)', 'Requotes and checks bounds, balance, both allowances and runtime code before signing.'],
    ['encodeLive02Trade(manifest, order)', 'Unsigned UniversalRouter v2.1.2 execute calldata.'],
    ['verifyLive02Trade(pf, account, intent, receipt)', 'Reconciles a receipt: commitment ID, status, per-LP funding or settlement.'],
    ['proveLive02Settlement(pf, hook, quoteId, hash)', 'Proves from a receipt how a commitment was settled.'],
  ]],
  ['Provide liquidity', [
    ['getLive02LpWallet(pf, owner, block?)', 'Balances and allowances the deposit and claim steps need.'],
    ['nextDepositStep(owner, wallet, pUSD, pETH)', 'The next of the four deposit transactions, or null when done; refuses deposits under 1,000 pUSD.'],
    ['nextClaimsStep(owner, wallet, token, amount)', 'The next step to convert claims back to tokens.'],
    ['planLive02Deposit(owner, wallet, pUSD, pETH, minValue)', 'Every deposit step with whether the wallet still needs it; reuses claims and allowances; flags below-minimum and short balances.'],
    ['planLive02ClaimConversion(owner, wallet, token, amount)', 'The claim allowance (if missing) and conversion steps.'],
    ['eligibleWithdrawalFraction(share, unlocked, instant)', 'The redeem fraction that pays a share of what is withdrawable now.'],
    ['previewLive02Withdrawal(pf, lp, fraction, block?)', 'The exact claims a redeem would pay at one block, by simulation.'],
    ['encodeLive02LpAction(manifest, action)', 'One LP transaction: approvals, mint or redeem claims, deposit, redeem, recover, lapse.'],
    ['validateLive02LpAction / verifyLive02LpAction', 'Preflight with the exact simulated result, and receipt reconciliation.'],
  ]],
];

export function sdk({ examples, outputs }) {
  const run = `Recorded output on a local fork of Sepolia block ${outputs.block.toLocaleString('en-US')}. Values change with chain state.`;
  return {
    slug: 'sdk', group: 'Developers', title: 'SDK guide',
    summary: 'The TypeScript SDK, built on viem, verifies the deployed contracts before it reads anything, quotes both hooks, builds unsigned transactions and reconciles receipts. Every example here is an executable file in the repository.',
    sections: [
      { id: 'install', title: 'Install', html: `
        <p>The SDK is not published to npm. Build it from the repository and install the packed tarball into your project. You need Node 22.6 or later, Foundry's <code>anvil</code> to run the fork examples, and viem 2.57.13.</p>
        ${code(`git clone ${REPOSITORY}.git
cd porkfolio
npm --prefix sdk ci
npm --prefix sdk run build
npm pack ./sdk                       # writes porkfolio-sdk-0.3.0-rc2.tgz

cd ../your-app
npm install ../porkfolio/porkfolio-sdk-0.3.0-rc2.tgz viem@2.57.13`, { title: 'shell', lang: 'sh' })}
        <p>The package is ESM. It exports TypeScript declarations, the generated ABIs (<code>live02Abis</code>, <code>router02Abis</code>) and the pinned deployment manifests.</p>
        ${callout('note', '<strong>Test tokens for Sepolia.</strong> The read and quote examples need no tokens. To send transactions from your own account on Sepolia, request 3,000 pUSD and 1 pETH with a public GitHub issue (<a href="/docs/app/#test-tokens">Request test tokens</a>); distribution is manual, and Sepolia ETH for gas comes from a public faucet. The fork examples fund their own accounts.')}` },
      { id: 'concepts', title: 'Concepts', html: `
        <ul>
          <li><strong>Two releases share one shard.</strong> <code>replacement</code> (hooks 3 and 4, the eligibility-aware router) is the default for new trades. <code>legacy</code> (hooks 1 and 2) is used only to settle its own commitments.</li>
          <li><strong>Verification comes first.</strong> <code>connectRouter02</code> compares on-chain bytecode and bindings with the receipt-backed manifest pinned in the package, and throws on any difference. Pass the client of the network you intend to use; the SDK never switches networks.</li>
          <li><strong>Raw units.</strong> Amounts are <code>bigint</code> raw units: pUSD has 6 decimals, pETH 18. Prices from the adapter are Q64.96.</li>
          <li><strong>One block per view.</strong> Reads take an optional block number. Pass the same one to every read that must reconcile.</li>
          <li><strong>Commitments</strong> are identified by (chain, hook address, quote ID); a quote ID repeats across hooks.</li>
          <li><strong>Errors.</strong> A stale or too-uncertain oracle, a capacity shortfall or an expired deadline throws a plain <code>Error</code> with the reason. A transaction should not be offered after a throw.</li>
        </ul>` },
      { id: 'read', title: 'Tutorial 1: read the reserve', html: `
        <p>Read-only. Set <code>RPC_URL</code> to an Ethereum Sepolia RPC, or to a local fork.</p>
        ${code(examples['read-reserve'], { title: 'sdk/examples/live02/read-reserve.ts' })}
        ${code(outputs['read-reserve'], { title: 'output', lang: 'text' })}<p class="note">${run}</p>` },
      { id: 'prepare', title: 'Tutorial 2: quote and prepare a trade', html: `
        <p>Quotes both hooks and encodes the UniversalRouter transaction without signing it. A wallet would sign <code>{ to, data, value }</code> after the checks in Tutorial 4.</p>
        ${code(examples['prepare-trade'], { title: 'sdk/examples/live02/prepare-trade.ts' })}
        ${code(outputs['prepare-trade'], { title: 'output', lang: 'text' })}
        <p class="note">${run} Hook B's 18-pip edge for 2,000 pUSD is the deployed formula: 10 + 40 × 2,000 / 10,000.</p>` },
      { id: 'lp', title: 'Tutorial 3: read an LP position', html: `
        ${code(examples['lp-position'], { title: 'sdk/examples/live02/lp-position.ts' })}
        ${code(outputs['lp-position'], { title: 'output', lang: 'text' })}
        <p class="note">${run} This LP also funds open commitments. They appear as a reason, while the whole unlocked balance remains withdrawable.</p>` },
      { id: 'execute', title: 'Tutorial 4: approve, preflight, send and verify', html: `
        <p>Runs the complete trade path on a <strong>local</strong> anvil fork. anvil signs for a public test account, so no key is needed. The program refuses any RPC that is not a loopback anvil node.</p>
        ${code(`anvil --fork-url <Sepolia RPC> --port 8545
RPC_URL=http://127.0.0.1:8545 node --experimental-strip-types examples/live02/execute-on-fork.ts`, { title: 'shell', lang: 'sh' })}
        ${code(examples['execute-on-fork'], { title: 'sdk/examples/live02/execute-on-fork.ts' })}
        ${code(outputs['execute-on-fork'], { title: 'output', lang: 'text' })}<p class="note">${run}</p>
        <p>To run all four against a fresh fork: <code>npm --prefix sdk run examples:fork</code> (set <code>EXAMPLES_FORK_BLOCK</code> to pin a block).</p>` },
      { id: 'wallet', title: 'Wallet integration checklist', html: `
        <ol class="steps">
          <li>Connect with <code>connectRouter02</code> and refuse to continue if it throws.</li>
          <li>Quote with <code>quoteLive02Trade</code>. Show the user the input, output, bound and edge from the quote.</li>
          <li>Request exact approvals only: the token to Permit2, then Permit2 to the UniversalRouter, with an expiry after the order deadline.</li>
          <li>Immediately before signing, call <code>validateLive02Trade</code> at the latest block. If it throws, get a new quote.</li>
          <li>Send exactly <code>encodeLive02Trade(manifest, order)</code> from the reviewed account and chain.</li>
          <li>After confirmation, call <code>verifyLive02Trade</code>. Show success only if it returns a result, and keep the quote ID for settlement.</li>
        </ol>
        <p>The live app follows these steps in ${src('frontend/rc1-dashboard/live/transaction.js', 'transaction.js')} and ${src('frontend/rc1-dashboard/live/wallet.js', 'wallet.js')}.</p>` },
      { id: 'api', title: 'API reference', html: `
        ${API.map(([group, rows]) => table([group, 'Purpose'], rows.map(([sig, text]) => [`<code>${sig}</code>`, text]))).join('')}
        <p>Source: ${src('sdk/src/index.ts', 'sdk/src/index.ts')}. Constants: <code>DEFAULT_TRADE_BPS</code> (50), <code>MAX_TRADE_BPS</code> (500), <code>LOT_TENURE</code> (86,400 s), <code>EXIT_MATURITY</code> (3,600 s).</p>` },
      { id: 'limits', title: 'Limits', html: `
        <ul>
          <li>Commitments have no on-chain owner. <code>discoverLive02Commitments</code> finds those opened by transactions the account sent; trades sent through a relayer or smart account are not found, and the result says when any range could not be read.</li>
          <li>No durable history or complete LP earnings. Proceeds can be verified per receipt, but the SDK does not index past settlements.</li>
          <li>Queued exits emit no event, so their request IDs cannot be listed from logs.</li>
          <li>The manifests pin the four deployed hooks. The SDK does not verify or trade through any other hook.</li>
          <li>The legacy RC1 API (<code>connect</code>, <code>getReserve</code>, …) remains for existing callers and targets the local research deployment, not Sepolia.</li>
        </ul>` },
      { id: 'testing', title: 'Test your integration', html: `
        ${table(['Command', 'What it runs'], [
          ['<code>npm --prefix sdk test</code>', 'Offline unit tests: manifests, encoders, bounds, maturity.'],
          ['<code>npm --prefix sdk run examples:check</code>', 'Builds the package and typechecks the examples against it.'],
          ['<code>npm --prefix sdk run examples:fork</code>', 'Runs the four examples on a loopback Sepolia fork.'],
          ['<code>npm --prefix sdk run test:fork</code>', 'Deposit, both hooks\' swap and recycle, legacy recovery and withdrawal on a loopback fork. <code>ROUTER02_FORK_BLOCK</code> pins the block.'],
        ])}
        ${callout('note', 'The fork suites run against current public state. Two expectations that depended on it were corrected, with the reasoning, in <code>docs/sdk/SDK_FORK_FAILURES.md</code>.')}` },
    ],
  };
}

export function hooks({ shardInterface, live02 }) {
  return {
    slug: 'hooks', group: 'Developers', title: 'Build a compatible hook',
    summary: 'A compatible hook is a Uniswap v4 hook that prices its own trades and funds them from Rule-X shards through the shard interface. The shard keeps custody and accounting; the hook brings the price.',
    sections: [
      { id: 'scope', title: 'What is supported', html: `
        ${table(['', 'Status'], [
          ['Write a hook against <code>IRcShard</code> and test it locally or on a fork', '<span class="status ok">Supported</span>: the deployed hooks are the reference implementations and the Foundry suites show the setup'],
          ['Use a hook with the public Sepolia shard', '<span class="status owner">Owner only</span>: <code>ShardFactory.registerHook</code> is restricted to the factory admin'],
          ['Permissionless hook registration', '<span class="status no">Not implemented</span>'],
          ['SDK support for third-party hooks', '<span class="status no">Not implemented</span>: the SDK verifies and trades through the four deployed hooks only'],
        ])}
        <p>On Sepolia the factory has four registered hooks and one shard. That shard accepts every registered hook (<code>acceptAll</code>), so registration is the only gate.</p>
        ${callout('warning', '<strong>Registered hooks are fully trusted.</strong> A shard pays the reserved pUSD for whatever counter amount a registered hook mints to it, so a faulty or malicious hook could fill quotes for dust. Registration is permanent. A production design needs a timelock, a guardian and a registration delay (known limitation A01-L3).')}` },
      { id: 'interface', title: 'The shard interface', html: `
        <p>These are the shard functions a hook calls. Each commitment is keyed by <code>keccak(hook, k)</code>, so a hook can only touch its own quotes.</p>
        ${code(shardInterface, { title: 'src/rc/interfaces/IRcShard.sol', lang: 'solidity' })}
        <p>${src('src/rc/interfaces/IRcShard.sol', 'IRcShard.sol')} · ${src('src/rc/RuleXShard.sol', 'Implementation', 221)}</p>` },
      { id: 'obligations', title: 'Obligations of a hook', html: `
        <ol class="steps">
          <li><strong>Registration and acceptance.</strong> The hook's address needs a factory registry ID (1 to 255). Each shard accepts all registered hooks or a bitmask of IDs, and the curator can pause new commitments. A call from an unaccepted hook reverts <code>HookNotAccepted</code>. A paused shard reverts <code>Paused</code>.</li>
          <li><strong>Route through the router.</strong> Call <code>open(k, q)</code>, which only a registered hook may do. Take candidates with <code>next()</code> and finish with <code>close()</code>. Reserve each leg with <code>reserveUpTo(k, remaining, deadline)</code>. The deadline must be in the future and at most one day ahead.</li>
          <li><strong>Fund fully or revert.</strong> If the quote is not fully reserved, revert the swap. EVM atomicity then leaves every shard and the router unchanged.</li>
          <li><strong>Pay in first.</strong> Mint the counter-asset claims to the shard, then call <code>fillReserved(k, a)</code>; the shard sends the reserved pUSD claims to the hook. To recycle, mint <code>back</code> pUSD claims to the shard and call <code>recycle(k, back)</code>; the shard sends the counter asset and settles the funders.</li>
          <li><strong>Bring your own price.</strong> The shard has no price source. The deployed hooks read <code>PriceRiskAdapter.currentReference()</code> and refuse stale or too-uncertain data.</li>
          <li><strong>Expiry is public.</strong> After the deadline anyone can <code>lapse</code> a reservation or <code>recover</code> a filled commitment. A hook can <code>cancel(k)</code> its own unfilled reservation.</li>
          <li><strong>No LP liquidity in the pool.</strong> The deployed hooks use permission flags <code>0x${live02.pools.hookPermissionBits.toString(16)}</code> (beforeAddLiquidity, beforeSwap, beforeSwapReturnDelta), and their addresses end in those bits. <code>beforeAddLiquidity</code> reverts, so all liquidity comes from the shard.</li>
        </ol>` },
      { id: 'call-paths', title: 'Call paths', html: `
        ${figure({ src: `${P}05-routed-sale.svg`, editable: `${P}source/05-routed-sale.excalidraw`, evidence: 'callpath',
          alt: 'Sequence for a fully funded sale: PoolManager calls FairShardHook.beforeSwap with mode 3; the hook reads currentReference from the risk adapter, calls open on the router, then per candidate next and reserveUpTo on RuleXShard, then close; if remaining is above zero it reverts Fragmented; per funded leg it mints input claims to the shard, calls fillReserved and receives the funded asset, burns the output, and returns the swap delta.',
          caption: `Hook A sale (mode 3). U is the funding asset, W the counter asset, k the quote and q the funding required. The replacement release routes through ${src('src/rc2/LegacyScanRouter.sol', 'LegacyScanRouter', 178)}, which has the same <code>open</code>/<code>next</code>/<code>close</code> interface as the FairRouter drawn here.`,
          links: [src('src/rc2/FairShardHook.sol', 'Sell path', 218)] })}
        ${figure({ src: `${P}06-recycling.svg`, editable: `${P}source/06-recycling.excalidraw`, evidence: 'callpath',
          alt: 'Sequence for recycling: PoolManager calls beforeSwap with mode 1; per named shard the hook reads commitmentOf and currentReference, mints the returned funding asset to the shard and calls recycle, inside which the shard settles with largest remainder and transfers the counter asset; the hook burns the output and pokes each shard.',
          caption: 'Hook A recycle (mode 1). The shard settles to the original contributions, then the hook pokes each shard so it can rejoin routing.',
          links: [src('src/rc2/FairShardHook.sol', 'Recycling loop', 267), src('src/rc/RuleXShard.sol', 'Shard recycle', 243)] })}` },
      { id: 'start', title: 'Start from the reference hooks', html: `
        <ul>
          <li>${src('src/rc2/FairShardHook.sol', 'FairShardHook')}: exact-input sale and recycle with a fixed edge (Hook A).</li>
          <li>${src('src/rc2/ImpactShardHook.sol', 'ImpactShardHook')}: exact-output sale and recycle with a size-dependent edge (Hook B).</li>
          <li>${src('test/rc2/Rc2Base.sol', 'Rc2Base.sol')}: deploys the router and Hook A at a flag-encoded address, registers the hook with the factory and initializes its pool. ${src('test/rc/RcBase.sol', 'RcBase.sol')} supplies the PoolManager, factory, shards and LPs.</li>
        </ul>
        ${code(`forge test --offline --match-path 'test/rc2/Rc2Router.t.sol'    # 16 routing tests
forge test --offline --match-path 'test/rc2/Rc2Pricing.t.sol'   # 5 pricing tests`, { title: 'shell', lang: 'sh' })}
        ${callout('note', 'Building a hook does not require changing the shard. A new hook still needs the factory admin to register it before any shard will fund it.')}` },
    ],
  };
}
