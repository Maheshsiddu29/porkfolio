import { EXPLORER, source } from '../../build/docs-data.js';
import { badge, callout, ext, figure, table } from './layout.js';

const P = '/docs/figures/protocol/';
const R = '/docs/figures/research/';
const src = (path, text, line) => ext(source(path, line), text ?? `<code>${path}</code>`);
const tx = (hash, text) => ext(`${EXPLORER}/tx/${hash}`, text ?? `<code>${hash.slice(0, 10)}…${hash.slice(-8)}</code>`);
const address = (a) => `<span class="addr"><code>${a}</code> ${ext(`${EXPLORER}/address/${a}`, 'Explorer')}</span>`;
const n = (v) => Number(v).toLocaleString('en-US');

export function evidence({ router02, live02 }) {
  const acceptance = router02.acceptance.transactions;
  return {
    slug: 'evidence', group: 'Evidence', title: 'Research and verification',
    summary: 'Every figure on this page carries its evidence class. Simulations, replays and fork experiments are research results, not live values, and test-token amounts are not money.',
    sections: [
      { id: 'classes', title: 'Evidence classes', html: `
        <dl class="evidence-legend">
          <div><dt>${badge('synthetic')}</dt><dd>Modelled outcomes on generated demand. Not observed trading.</dd></div>
          <div><dt>${badge('replay')}</dt><dd>Recorded historical swaps and vault prices replayed through a model.</dd></div>
          <div><dt>${badge('fork')}</dt><dd>Real contracts on a local copy of a public chain, with controlled time.</dd></div>
          <div><dt>${badge('benchmark')}</dt><dd>Gas measured in the local test environment for one operation.</dd></div>
          <div><dt>${badge('receipts')}</dt><dd>Confirmed public transactions with test tokens.</dd></div>
          <div><dt>${badge('snapshot')}</dt><dd>Public chain state at one labelled block. Not a live value.</dd></div>
        </dl>` },
      { id: 'capital-efficiency', title: 'Shared capital efficiency', html: `
        <p>192 paired synthetic worlds with the same demand tapes and starting capital: $5,000,000 USDC and $5,000,000 of WETH each. The study's status is PARTIAL, and its sealed holdout was not opened. ${src('docs/backtest01/VALIDATION_REPORT.md', 'Report')}</p>
        ${table(['Strategy', 'Fill share', 'Idle refusals', 'Utilization'], [
          ['Isolated reserves', '14.20%', '15.32%', '29.5%'], ['Shared reserve', '18.60%', '0.00%', '48.5%'],
          ['Shared + fixed lending (20%, 4%)', '17.69%', '0.00%', '51.1%'], ['Shared + conditional lending (2 gwei)', '18.60%', '0.00%', '48.5%'],
        ], { numeric: [1, 2, 3], caption: `${badge('synthetic')} Mean per world-week over 192 worlds.` })}
        <p>The shared reserve raised modelled fill share by 4.40 percentage points, about 31% relative to isolated reserves. Utilization rose by 19.0 points.</p>
        ${figure({ src: `${R}capital-efficiency.svg`, size: [1200, 700], evidence: 'synthetic',
          alt: 'Grouped bars for four strategies. Fill share: isolated 14.2%, shared 18.6%, shared with fixed lending 17.69%, shared with conditional lending 18.6%. Idle refusals: 15.32%, 0%, 0%, 0%. Utilization: 29.5%, 48.5%, 51.1%, 48.5%.',
          caption: 'Fill share, idle refusals and utilization by strategy.' })}
        ${figure({ src: `${P}08-fill-share.svg`, editable: `${P}source/08-fill-share.excalidraw`, evidence: 'synthetic',
          alt: 'Bars comparing isolated and shared reserves: fill share 14.2% versus 18.6%, utilization 29.5% versus 48.5%.',
          caption: 'Isolated versus shared. pp = percentage points. A comparison of policies, not a time series.' })}` },
      { id: 'gas', title: 'Gas', html: `
        ${figure({ src: `${R}gas.svg`, size: [1200, 700], evidence: 'benchmark',
          alt: 'Two bars: 593,160 gas before optimization and 284,592 after, for a matched 16-provider funding operation; 308,568 gas saved.',
          caption: `The funding frame (<code>reserveUpTo</code> with 16 providers) fell from 593,160 to 284,592 gas, −52.0%. This is the funding call only: not total swap gas, and not a Sepolia fee estimate. ${src('docs/gas01/GAS01_RULEX_GAS_REPORT.md', 'Report')}` })}
        <p>The heaviest targeted case for the replacement router, Hook A with 128 positions, used 13,588,358 gas, inside its 15,000,000 qualification gate. It is a measured stress case, not a proven upper bound. ${badge('benchmark')} ${src('docs/router01/RELEASE_QUALIFICATION.md', 'Qualification')}</p>` },
      { id: 'replay', title: 'Historical replay and lending', html: `
        <p>199,178 pinned Unichain swaps and 337 Euler share-price samples were replayed in timestamp order. Every swap with two non-zero legs filled in every strategy, so this flow shows no fill-share advantage for sharing. The replay does not run the pricing engine and does not show that these swaps would have reached Porkfolio. Status PARTIAL. ${src('docs/backtest02/VALIDATION_REPORT.md', 'Report')}</p>
        ${table(['Strategy', 'Fill share', 'Lending income', 'Net vs shared, observed fee', 'Net vs shared, 2 gwei'], [
          ['Isolated', '100.00%', '$0', '$0', '$0'],
          ['Shared', '100.00%', '$0', '—', '—'],
          ['Fixed 20%', '100.00%', '$477', '+$472', '−$3,613'],
          ['Fixed 40%', '100.00%', '$955', '+$949', '−$3,135'],
          ['Conditional', '100.00%', '$1,022', '+$1,017', '−$2,771'],
        ], { numeric: [1, 2, 3, 4], caption: `${badge('replay')} The shared reserve's own net was −$5,620 at the observed fee and −$359,200 at 2 gwei. Five-minute markout was −$5,423, and the reserve is not credited with the pool fee.` })}
        ${figure({ src: `${R}lending-economics.svg`, size: [1200, 700], evidence: 'replay',
          alt: 'Bars of lending net results: fixed 20% +$472 at the observed fee and −$3,613 at 2 gwei; fixed 40% +$949 and −$3,135; conditional +$1,017 and −$2,771.',
          caption: 'Gas can reverse the lending result. The replay assumes every recall succeeded, although the lent amounts were 37 to 86 times the vault\'s observed cash and no hourly cash series exists.' })}
        <p>On a pinned Unichain mainnet fork, 39,500 USDC lent to an Euler vault redeemed 39,504.663789 USDC after fork time advanced 30 days (+4.663789 USDC). ${badge('fork')} ${src('docs/mainnet01/VALIDATION_REPORT.md', 'Report')}</p>` },
      { id: 'sepolia', title: 'Public Sepolia settlement', html: `
        <p>Three LP accounts funded the shared shard with 10,000, 20,000 and 100,000 pUSD: 130,000 pUSD in test tokens. Rule-X credited each round trip's proceeds to its original funders.</p>
        ${table(['Provider', 'Legacy Hook A', 'Legacy Hook B', 'Replacement A + B'], [
          ['LP1', '0.300458', '0.294052', '0.847807'], ['LP2', '0.600915', '0.588104', '1.695612'],
          ['LP3', '3.004576', '2.940520', '8.478061'], ['Total', '3.905949', '3.822676', '11.021480'],
        ], { numeric: [1, 2, 3], caption: `${badge('receipts')} pUSD test-token credits. The legacy round trips total 7.728625 pUSD. The replacement acceptance total equals the trader's net cost in that round, and open commitments returned to zero after it.` })}
        ${figure({ src: `${R}sepolia.svg`, size: [1200, 700], evidence: 'receipts',
          alt: 'Combined settlement gain by original LP from two legacy round trips: LP1 0.594510, LP2 1.189019, LP3 5.945096 pUSD; 7.728625 pUSD total; 54 of 57 public receipts successful, 3 reverted.',
          caption: 'Legacy release, before the router cutover. 57 public receipts, 54 successful and 3 reverted.' })}
        ${figure({ src: `${R}availability.svg`, size: [1200, 700], evidence: 'snapshot',
          alt: 'Snapshot at block 12,262,569: 126,450.089411 pUSD physical backing, 113,805.080469 pUSD fundable, 2.272942921196593689 pETH, zero open commitments.',
          caption: 'Block 12,262,569, after the legacy round trips. Historical, not live.' })}
        <p>Sources: ${src('data/live02/public/execution/normal-recycling-50bps-acceptance.json', 'legacy round trips')} · ${src('data/router01/acceptance', 'replacement acceptance')} · ${tx('0xbe92a56fbb10bbc73ebb97ff092b94ae0820c5cc2ff36a1e6b8ff41af8f34763', 'Legacy Hook A recycle')} · ${tx('0x3fd03d00e0277d087a28281704014f487798dd647407c43715ecc7f0f5e0eaa8', 'Legacy Hook B recycle')}</p>` },
      { id: 'verification', title: 'Deployment verification', html: `
        <p>The replacement release was verified at finalized block ${n(router02.verifiedAt.blockNumber)} and passed public acceptance. The SDK and the app check every contract's runtime code hash, build fingerprint and binding against the pinned manifest before use (<a href="/docs/sdk/#concepts">how</a>).</p>
        ${table(['#', 'Acceptance transaction'], acceptance.map((h, i) => [String(i + 1), tx(h, `<code>${h}</code>`)]))}
        <p>Shared contracts were anchored at block ${n(live02.receiptAnchor.blockNumber)}. ${src('data/router01/release/router02-sepolia.manifest.v2.json', 'Release manifest')} · ${src('data/router01/cutover/finalized-verification.json', 'Cutover verification')} · <a href="/docs/reference/#addresses">Addresses</a></p>` },
      { id: 'security', title: 'Security and limitations', html: `
        <p>An independent review found one liveness defect (A01-H1): paused shards could halt every routed sale through the first router. The replacement router skips ineligible members. It was qualified locally and on a fork, deployed, and accepted on Sepolia against the original shard. The original router is immutable and remains on-chain for legacy settlement. ${src('docs/audit/AUDIT01_INDEPENDENT_REVIEW.md', 'Review')}</p>
        ${table(['Check', 'Result'], [
          ['Default Foundry suite', '1,134 passed, 0 failed, 177 skipped (environment-gated fork, gas and research tests)'],
          ['CI invariants (16,384 calls each)', '7 passed, zero unexpected reverts'],
          ['SDK ROUTER-02 fork suite', '5 passed at blocks 12,267,700 and 12,268,563'],
          ['Cutover', 'All eight transactions finalized; shard accounts unchanged since the join review'],
        ])}
        <ul>
          <li>No universal gas upper bound is established for every router state.</li>
          <li>Public multi-shard routing was not exercised: Sepolia has one shard. Replacement-release recovery has been exercised on forks only.</li>
          <li>Stale or uncertain oracle data stops trading until a fresh reading exists.</li>
          <li>A matured deposit can still be limited by commitments and by which assets are available.</li>
          <li>The factory admin is one account. Hooks it registers are fully trusted, and registration is permanent (A01-L3).</li>
          <li>A curator can block recycles by revoking hook acceptance. The shard's open quotes can then settle only in kind after their 600-second lifetime (A01-L5). See ${src('docs/KNOWN_LIMITATIONS.md', 'known limitations')}.</li>
          <li>Testnet results say nothing about real-world profitability or mainnet readiness.</li>
        </ul>
        ${callout('note', `At block 12,268,563 the shard held two filled replacement commitments past their deadlines (Hook A #2 and Hook B #2). Anyone can recover them in kind. This is an observation at that block, not live state.`)}
        <p class="note">Porkfolio is a tested hackathon prototype, not an audited production service.</p>` },
    ],
  };
}

export function reference({ live02, router02 }) {
  const c = live02.contracts;
  const r = router02.replacement;
  const l = router02.legacy;
  const t = live02.tokens;
  const p = live02.params;
  const [base, slope, size, max] = p.edgeB;
  const glossary = [
    ['Commitment', 'The funding a trade drew from the shard, with each LP\'s contribution. Identified by (hook, quote ID).'],
    ['Recycle', 'A trade that buys a commitment\'s counter asset back and credits the original funders.'],
    ['Recovery', 'Public settlement of a filled commitment after its deadline, credited in kind.'],
    ['Lapse', 'Public release of an unfilled reservation after its deadline.'],
    ['Lot', 'One deposit. It holds a value floor for 86,400 s of block time.'],
    ['Fundable', 'Capital the shard can commit to new trades now. Not the same as withdrawable.'],
    ['Shard', 'A Rule-X vault: LP accounts, commitments and claim custody.'],
    ['ERC-6909 claims', 'PoolManager balances that represent tokens held by Uniswap v4.'],
    ['Pip', 'One millionth (0.0001%).'],
    ['pUSD, pETH', 'Fixed-supply Sepolia test tokens with no redemption value.'],
  ];
  const faq = [
    ['Is this real money?', 'No. The deployment is on Ethereum Sepolia and pUSD and pETH are test tokens with no value.'],
    ['Can I explore without a wallet?', 'Yes. The docs, the research replay and the app\'s reserve overview and quotes need no wallet.'],
    ['Do the hooks share a pool?', 'No. Each hook has its own Uniswap v4 pool and pricing. They share the reserve that funds them.'],
    ['Can I withdraw everything at once?', 'Not necessarily. Unexpired lots hold a floor, and capital in open commitments stays there until they settle.'],
    ['Is 10% always free?', 'No. The 90% cap is checked when a trade is funded. It does not keep a cash buffer.'],
    ['What if a commitment expires?', 'Anyone can recover it. Its funders are credited in kind with what it holds.'],
    ['Do I earn lending yield?', 'No. Lending is disabled on Sepolia, and its net benefit was not established in the studies.'],
    ['Why did my transaction revert?', 'A stale oracle, a price move beyond your bound, insufficient funding, an expired deadline, an allowance or gas. A reverted transaction did not trade.'],
  ];
  return {
    slug: 'reference', group: 'Reference', title: 'Contracts, FAQ and glossary',
    summary: 'Addresses and parameters on this page are generated from the receipt-backed manifests pinned in the SDK at build time.',
    sections: [
      { id: 'addresses', title: 'Addresses (Ethereum Sepolia, chain ID 11155111)', html: `
        ${table(['Contract', 'Address'], [
          ['Replacement router', address(r.router.address)],
          [`Hook A · registry ID ${r.hookIds.A}`, address(r.hookA.address)],
          [`Hook B · registry ID ${r.hookIds.B}`, address(r.hookB.address)],
          ['Shared shard', address(c.shard.address)],
          ['ShardFactory', address(c.factory.address)],
          ['ClaimGateway', address(c.gateway.address)],
          ['PriceRiskAdapter', address(c.adapter.address)],
          [`pUSD (${t.funded.decimals} decimals)`, address(t.funded.address)],
          [`pETH (${t.counter.decimals} decimals)`, address(t.counter.address)],
          ['Uniswap v4 PoolManager', address(live02.poolManager.address)],
          [`UniversalRouter v${live02.universalRouter.version}`, address(live02.universalRouter.address)],
          ['Permit2', address(live02.permit2.address)],
        ])}
        <p>Pools use pETH as currency0 and pUSD as currency1, fee ${live02.pools.fee} and tick spacing ${live02.pools.tickSpacing}.</p>
        ${table(['Pool', 'Pool ID'], [['Hook A', `<code>${r.pools.poolIdA}</code>`], ['Hook B', `<code>${r.pools.poolIdB}</code>`]])}` },
      { id: 'legacy', title: 'Legacy release (settlement only)', html: `
        <p>The first release stays on-chain. Use it only to recycle or recover its own commitments. New trades use the replacement release.</p>
        ${table(['Contract', 'Address'], [
          ['Legacy router', address(l.router.address)],
          [`Legacy Hook A · registry ID ${l.hookIds.A}`, address(l.hookA.address)],
          [`Legacy Hook B · registry ID ${l.hookIds.B}`, address(l.hookB.address)],
          ['Legacy pool A', `<code>${l.pools.poolIdA}</code>`], ['Legacy pool B', `<code>${l.pools.poolIdB}</code>`],
        ])}` },
      { id: 'parameters', title: 'Parameters', html: `
        ${table(['Parameter', 'Value'], [
          ['Hook A edge', `${p.edgeA} pips`],
          ['Hook B edge', `${base} pips + ${slope} pips per ${n(BigInt(size) / 10n ** 6n)} pUSD, at most ${max} pips`],
          ['Largest oracle uncertainty accepted', `${n(p.maxUncertaintyPips)} pips`],
          ['Most funded legs / shard visits per quote', `${p.maxLegs} / ${p.maxVisits}`],
          ['LP accounts per shard', String(p.lpCap)],
          ['Minimum deposit value', '1,000 pUSD at 1 pETH = 3,000 pUSD'],
          ['Exposure cap at funding time', '90% (900,000 ppm)'],
          ['Lot maturity', '86,400 s of block time'],
          ['Commitment lifetime (routed quotes)', '600 s'],
          ['Replacement router positions', `${r.router.size} (depth ${r.router.depth})`],
          ['Hook permission flags', `0x${live02.pools.hookPermissionBits.toString(16)}`],
        ])}` },
      { id: 'faq', title: 'FAQ', html: `<div class="faq-list">${faq.map(([q, a]) => `<details><summary>${q}</summary><p>${a}</p></details>`).join('')}</div>` },
      { id: 'glossary', title: 'Glossary', html: `<dl class="glossary">${glossary.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join('')}</dl>` },
      { id: 'sources', title: 'Sources and reproducibility', html: `
        ${table(['Topic', 'Repository evidence'], [
          ['Source, build and tests', `${src('README.md', 'README')} · ${src('docs/STATUS.md', 'STATUS')}`],
          ['Liquidity and maturity', `${src('docs/liq01/LIQUIDITY_GUARANTEES.md', 'Guarantees')} · ${src('docs/liq01/VALIDATION_REPORT.md', 'Validation')}`],
          ['Lending', `${src('docs/lend01/VALIDATION_REPORT.md', 'Validation')} · ${src('docs/mainnet01/VALIDATION_REPORT.md', 'Mainnet fork')}`],
          ['Synthetic comparison', src('docs/backtest01/VALIDATION_REPORT.md', 'Backtest 01')],
          ['Historical replay', src('docs/backtest02/VALIDATION_REPORT.md', 'Backtest 02')],
          ['Independent review', src('docs/audit/AUDIT01_INDEPENDENT_REVIEW.md', 'Review')],
          ['Router release', src('docs/router01/RELEASE_QUALIFICATION.md', 'Qualification')],
          ['SDK', `${src('sdk/README.md', 'SDK README')} · ${src('docs/sdk/SDK03_VALIDATION_REPORT.md', 'Validation')}`],
          ['Figure data', '<a href="/docs/figures/protocol/plot-data.csv" download>plot-data.csv</a> · <a href="/docs/figures/protocol/Kalam-Font-License.txt">Kalam font licence</a>'],
        ])}
        <p class="note">Source links are pinned to the submitted revision. The executable examples and the fork-failure report are in <code>sdk/examples/live02</code> and <code>docs/sdk/SDK_FORK_FAILURES.md</code> of the repository.</p>` },
    ],
  };
}
