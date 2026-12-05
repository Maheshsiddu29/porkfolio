import { liveLink } from '../../build/links.js';
import { source } from '../../build/docs-data.js';
import { badge, callout, esc, ext, figure, table } from './layout.js';
import { TOKEN_REQUEST_TERMS, tokenRequestUrl } from '../../../rc1-dashboard/live/token-request.js';

const P = '/docs/figures/protocol/';
const R = '/docs/figures/research/';
const src = (path, text, line) => ext(source(path, line), text ?? `<code>${path}</code>`);

export function overview({ router02 }, dashboard) {
  const app = (section) => liveLink(dashboard, section);
  return {
    slug: 'overview', group: 'Start here', title: 'Porkfolio documentation',
    summary: 'Porkfolio is a shared liquidity reserve for Uniswap v4 hooks. Independent hooks fund their trades from one reserve. Rule-X records who funded each trade and settles its proceeds back to those providers.',
    sections: [
      { id: 'at-a-glance', title: 'At a glance', html: `
        ${callout('network', `<strong>Ethereum Sepolia testnet, chain ID 11155111.</strong> pUSD and pETH are fixed-supply test tokens with no value.
          The deployment is a hackathon prototype. It is not audited for production use and not deployed on mainnet.`)}
        <ul class="principles">
          <li><strong>Share capital, not ownership.</strong> Several hooks can draw on one reserve. Capital committed to one trade is not available to another.</li>
          <li><strong>Settle with the original funders.</strong> Each trade records the providers who funded it, and its proceeds return to them in the same proportions.</li>
          <li><strong>Liquidity first.</strong> An exposure cap, deposit maturity and oracle checks limit when capital can be used. Lending is optional and disabled on Sepolia.</li>
        </ul>` },
      { id: 'how-it-works', title: 'How it works', html: `
        ${figure({ src: `${P}01-shared-reserve.svg`, editable: `${P}source/01-shared-reserve.excalidraw`, evidence: 'conceptual',
          alt: 'Liquidity providers deposit claims into one Rule-X shared reserve. Hook A sells a fixed input with a fixed edge; Hook B requests a fixed output with an edge that rises with order size. Either hook can fund a trade from the reserve, and settlement credits go to the LPs who funded that trade.',
          caption: 'Two hooks spend from one reserve. Money committed to one hook is unavailable to the other until it is released.' })}
        <ol class="steps">
          <li>An LP converts tokens to Uniswap v4 PoolManager claims (ERC-6909) and deposits the claims into the shared shard.</li>
          <li>A trader swaps through the UniversalRouter. The pool's hook prices the trade from an oracle reference, and the funding router picks eligible capital. The trade goes through only if it is fully funded.</li>
          <li>The shard records a commitment: the trade's quote ID and each LP's contribution. Other hooks can use only the capital that is still free.</li>
          <li>A later trade recycles the commitment, or anyone recovers it in kind after its deadline. Either way, Rule-X credits the original funders.</li>
        </ol>` },
      { id: 'why-share', title: 'Why share a reserve?', html: `
        <p>With isolated reserves, one pool can fail an order while capital sits idle in another. A shared reserve lets either hook request the eligible balance.</p>
        ${figure({ src: `${R}fragmentation.svg`, size: [1200, 700], evidence: 'illustrative',
          alt: 'Isolated reserves: Pool A holds 60 eligible USDC with no order, Pool B holds 20 and cannot fill an order for 60. Shared reserve: 80 USDC is eligible and the 60 USDC order is funded, leaving 20 eligible.',
          caption: 'Illustrative balances, not measured data. The modelled effect is on the <a href="/docs/evidence/#capital-efficiency">evidence page</a>.' })}` },
      { id: 'paths', title: 'Choose your path', html: `
        <div class="path-cards">
          <a class="path-card" href="/docs/app/"><strong>Use the app</strong><span>Provide liquidity, trade through both hooks and settle commitments on Sepolia.</span></a>
          <a class="path-card" href="/docs/sdk/"><strong>Integrate with the SDK</strong><span>Verify the deployment, read the reserve, quote and build a trade, check receipts.</span></a>
          <a class="path-card" href="/docs/hooks/"><strong>Build a compatible hook</strong><span>The shard interface, registration, funding and settlement obligations.</span></a>
          <a class="path-card" href="/docs/evidence/"><strong>Check the evidence</strong><span>Simulations, benchmarks, fork experiments and public receipts, each labelled.</span></a>
        </div>
        <p>No wallet needed to look around: the <a href="${app('overview')}">live app</a> reads the reserve, and the research replay shows a recorded run.</p>` },
      { id: 'support', title: 'Supported today and future work', html: `
        <p>What works on the public deployment now, and what is design or future work.</p>
        ${table(['Capability', 'Status', 'Where'], [
          ['Verify the deployment and read the reserve', '<span class="status ok">Supported</span>', '<code>connectRouter02</code>, <code>getLive02Shard</code>'],
          ['Quote Hook A (exact input) and Hook B (exact output)', '<span class="status ok">Supported</span>', '<code>quoteLive02Trade</code>'],
          ['Build unsigned UniversalRouter calldata with exact Permit2 approvals', '<span class="status ok">Supported</span>', '<code>encodeLive02Trade</code>, <code>encodeLive02Approval</code>'],
          ['Preflight a trade and reconcile its receipt, including per-LP funding and settlement', '<span class="status ok">Supported</span>', '<code>validateLive02Trade</code>, <code>verifyLive02Trade</code>'],
          ['LP deposit, withdrawal, claim conversion, recovery and lapse', '<span class="status ok">Supported</span>', '<code>encodeLive02LpAction</code> and the live app'],
          [`Settle commitments of the legacy release (registry IDs ${router02.legacy.hookIds.A} and ${router02.legacy.hookIds.B})`, '<span class="status ok">Supported</span>', '<code>releaseContext(releases, \'legacy\')</code>'],
          ['Find the commitments a wallet opened', '<span class="status ok">Supported</span>', '<code>discoverLive02Commitments</code>: trades sent directly from the wallet; relayed trades are not covered'],
          ['LP net settlement result over the scanned blocks', '<span class="status ok">Supported</span>', '<code>getLive02LpPortfolio</code>: token quantities from deposits, shard payouts and current balances; withheld when the scan is incomplete'],
          ['Per-trade LP earnings history and valuation change', '<span class="status no">Not available</span>', 'Settlement emits no per-LP event; needs an indexer of historical state and prices'],
          ['Register a new hook on the public deployment', '<span class="status owner">Owner only</span>', '<code>ShardFactory.registerHook</code> is restricted to the admin'],
          ['Routing across several public shards', '<span class="status future">Not exercised</span>', `One shard on Sepolia; the replacement router has ${router02.replacement.router.size} positions`],
          ['Lending idle capital', '<span class="status future">Disabled on Sepolia</span>', 'Tested on a Unichain mainnet fork only'],
          ['npm package and mainnet deployment', '<span class="status no">Not available</span>', 'Install the SDK from source; no mainnet contracts'],
        ])}` },
    ],
  };
}

export function app({ live02, router02 }, dashboard) {
  const a = (section, text) => `<a href="${liveLink(dashboard, section)}">${text}</a>`;
  const [base, slope, , max] = live02.params.edgeB;
  return {
    slug: 'app', group: 'Start here', title: 'Using the app',
    summary: 'The live app reads the Sepolia deployment directly and asks your wallet to review every transaction. You can explore it without a wallet.',
    sections: [
      { id: 'before-you-start', title: 'Before you start', html: `
        <ul>
          <li>Use a browser wallet with a directly controlled account on Ethereum Sepolia (chain ID 11155111), and some Sepolia ETH for gas.</li>
          <li>pUSD (6 decimals) and pETH (18 decimals) have a fixed supply. There is no mint function and no faucet. The team distributes test tokens by ordinary transfers after a request (see <a href="#test-tokens">Request test tokens</a>).</li>
          <li>Every transaction is reviewed before your wallet signs it, and a quote can expire before it is included in a block.</li>
        </ul>
        <p>The app has four views: ${a('overview', 'Overview')}, ${a('trade', 'Trade')}, ${a('liquidity', 'Liquidity')} and ${a('activity', 'Activity')}. Activity lists transactions confirmed during the current page session only.</p>` },
      { id: 'test-tokens', title: 'Request test tokens', html: `
        <p>To trade or provide liquidity you need 3,000 pUSD and 1 pETH on Ethereum Sepolia. Request them with a prefilled GitHub issue. The app's ${a('wallet', 'Wallet')} page fills in your connected address and has a copy button; the button below opens the same issue with a placeholder for the address.</p>
        <p><a class="button pink" href="${esc(tokenRequestUrl())}" target="_blank" rel="noopener noreferrer">Request demo tokens<span class="sr"> (opens a public GitHub issue in a new tab)</span></a></p>
        ${callout('warning', `<ul>${TOKEN_REQUEST_TERMS.map(t => `<li>${esc(t)}</li>`).join('')}</ul>`)}` },
      { id: 'liquidity', title: 'Providing liquidity', html: `
        <p>A pUSD deposit takes four reviewed transactions:</p>
        <ol class="steps"><li>Approve the ClaimGateway for the exact amount.</li><li>Convert the amount to PoolManager ERC-6909 claims.</li>
          <li>Approve the shard for that claim ID and amount.</li><li>Deposit the claims into the shard.</li></ol>
        <p>A deposit must be worth at least 1,000 pUSD at the fixed reference price of 1 pETH = 3,000 pUSD. Each deposit is a lot that holds a value floor for 86,400 seconds of block time. Before maturity, an instant withdrawal cannot take the position below that floor.</p>
        ${callout('note', '<strong>Mature does not mean fully paid out.</strong> A withdrawal pays your unlocked free balance. Capital committed to open trades stays with those trades until they settle, and settlement or recovery can return pETH instead of pUSD.')}
        ${figure({ src: `${R}safeguards.svg`, size: [1200, 700], evidence: 'conceptual',
          alt: 'Timeline: a deposit gets a 24-hour reference-value floor, then reaches maturity, after which available assets and existing commitments still determine withdrawals. Trade commitments: apply the 90% exposure cap and require full funding, record the original funders, then credit them at settlement or expiry.',
          caption: 'When capital can move. The 90% exposure cap applies when a trade is funded.' })}
        <p>Open ${a('liquidity', 'Liquidity')} to see, from one verified block: your position, what a withdrawal would pay now (simulated by the contract), capital committed to open trades, each deposit's maturity in block time, and the net settlement result over the scanned blocks. pUSD and pETH are combined only at the oracle reference of that block, never at the fixed admission reference.</p>
        <p>Deposits are guided: the app works out which of the four transactions your wallet still needs (approve the claim converter, convert tokens to claims, approve the reserve, deposit), reuses claims and allowances you already have, and asks for each one separately with an exact amount. If you reload or reconnect midway, the remaining steps are rebuilt from the chain. Withdrawals are chosen as a share of what you can withdraw now and arrive as claims; convert claims back to tokens at any time.</p>` },
      { id: 'trading', title: 'Trading', html: `
        ${table(['', 'Hook A · fixed edge', 'Hook B · size-dependent edge'], [
          ['Instruction', 'Sell an exact amount of pETH', 'Receive an exact amount of pUSD'],
          ['Pricing', `Oracle mid widened by its uncertainty and a fixed ${live02.params.edgeA}-pip edge`, `Oracle mid widened by its uncertainty and ${base} + ${slope} pips per 10,000 pUSD, at most ${max} pips`],
          ['Your protection', 'Minimum pUSD output', 'Maximum pETH input'],
          ['Funding', 'Shared reserve, fully funded or reverted', 'Shared reserve, fully funded or reverted'],
          ['Registry IDs', `${router02.replacement.hookIds.A} (legacy ${router02.legacy.hookIds.A})`, `${router02.replacement.hookIds.B} (legacy ${router02.legacy.hookIds.B})`],
        ])}
        <p>Slippage is entered in basis points, from 0 to 500 (default 50). A quote is valid for 120 seconds. If capital is short, the price moved outside your bounds or the oracle is stale, the transaction reverts and nothing is filled.</p>
        ${figure({ src: `${P}01b-swap-overview.svg`, editable: `${P}source/01b-swap-overview.excalidraw`, evidence: 'conceptual',
          alt: 'Sequence: the trader submits a swap to the UniversalRouter, which requests a Uniswap v4 swap from the PoolManager. The PoolManager invokes the pricing hook, which requests eligible backing from shared funding and records the original funders. The PoolManager settles the swap deltas and delivers the output.',
          caption: 'From a trader\'s request to a funded swap. Permit2 supplies the spending authorization.' })}
        ${figure({ src: `${P}04-pricing.svg`, editable: `${P}source/04-pricing.excalidraw`, evidence: 'illustrative',
          alt: 'Line chart of Hook B pricing edge against requested output: 10 pips at zero, 50 pips at 10,000 pUSD and 200 pips at 47,500 pUSD.',
          caption: `Hook B's edge e(q) = ${base} + ${slope}·q / 10,000 pUSD, capped at ${max} pips. The plotted points follow the deployed parameters; 47,500 pUSD is the largest order accepted in the reported boundary test. Intermediate points are not execution measurements.` })}
        <p>Open ${a('trade', 'Trade')} to quote either hook without a wallet.</p>` },
      { id: 'settlement', title: 'Recycling and recovery', html: `
        <p>A funded trade opens a commitment, identified by its hook and quote ID. It holds the counter asset the trader paid in and the LP contributions that funded it. Routed quotes live for 600 seconds.</p>
        <ul>
          <li><strong>Recycle.</strong> A later trade buys the counter asset back for pUSD. The commitment closes and Rule-X credits the original funders.</li>
          <li><strong>Recover.</strong> After the deadline, anyone can recover a filled commitment. The original funders are credited in kind with the assets it holds.</li>
          <li><strong>Lapse.</strong> After the deadline, an unfilled reservation returns its pUSD to its funders.</li>
        </ul>
        ${figure({ src: `${P}07-commitment.svg`, editable: `${P}source/07-commitment.excalidraw`, evidence: 'conceptual',
          alt: 'State diagram: Reserved (funding asset set aside) to Filled (counter asset held) through fillReserved, Filled to Settled (original LPs credited) through recycle. Unfilled past the deadline, lapse returns the funding asset; filled past the deadline, recover settles in kind.',
          caption: 'Commitment lifecycle. A hook can also cancel its own unfilled reservation early.' })}
        <p>Each release settles its own commitments. Legacy commitments use the legacy hooks, which the app selects for you. Both releases' recycle paths have run on public Sepolia, and legacy recovery has too. Replacement recovery has been run on a local fork only.</p>` },
    ],
  };
}

export function protocol({ live02 }) {
  const [base, slope, , max] = live02.params.edgeB;
  return {
    slug: 'protocol', group: 'Protocol', title: 'How the reserve works',
    summary: 'Porkfolio separates pricing, routing, custody and accounting. Hooks price trades, a router orders eligible shards, the shard keeps Rule-X accounts, and the PoolManager holds the tokens as claims.',
    sections: [
      { id: 'architecture', title: 'Architecture', html: `
        ${figure({ src: `${R}architecture.svg`, size: [1400, 920], editable: `${R}source/architecture.excalidraw`, evidence: 'conceptual',
          alt: 'Architecture: liquidity providers deposit through the ClaimGateway into PoolManager claims held by the RuleXShard. A funding router selects eligible capital for Hook A (FairShardHook, fixed margin) and Hook B (ImpactShardHook, exact output, margin rising with size). Traders use the UniversalRouter with Permit2. Chainlink and RedStone feed the PriceRiskAdapter. An optional LendingSleeve to Euler is drawn separately.',
          caption: 'Component relationships. The optional lending branch is disabled on Sepolia.' })}
        ${table(['Component', 'Responsibility', 'Source'], [
          ['RuleXShard', 'LP accounts, deposit lots, commitments, funding and settlement; custody of claims', src('src/rc/RuleXShard.sol', 'RuleXShard.sol')],
          ['RuleXLedger', 'Rule-X accounting inherited by the shard: capacity, funding, settlement, largest-remainder rounding', src('src/rc/RuleXLedger.sol', 'RuleXLedger.sol')],
          ['ShardFactory', 'Shard clones, the hook registry and the lending-vault allowlist', src('src/rc/ShardFactory.sol', 'ShardFactory.sol')],
          ['Replacement router', 'Orders eligible shards for new trades (eligibility-aware scan)', src('src/rc2/LegacyScanRouter.sol', 'LegacyScanRouter.sol')],
          ['Legacy router', 'Fair-queue router of the first release; still settles its commitments', src('src/rc2/FairRouter.sol', 'FairRouter.sol')],
          ['Hook A', 'Exact-input sale and recycle at an oracle price with a fixed edge', src('src/rc2/FairShardHook.sol', 'FairShardHook.sol')],
          ['Hook B', 'Exact-output sale and recycle with a size-dependent edge', src('src/rc2/ImpactShardHook.sol', 'ImpactShardHook.sol')],
          ['ClaimGateway', 'Converts ERC-20 tokens to PoolManager claims and back', src('src/periphery/ClaimGateway.sol', 'ClaimGateway.sol')],
          ['PriceRiskAdapter', 'Combines Chainlink and RedStone into a mid price and an uncertainty; refuses stale or conflicting data', src('src/oracle/PriceRiskAdapter.sol', 'PriceRiskAdapter.sol')],
          ['LendingSleeve', 'Optional ERC-4626 lending of idle capital; not attached on Sepolia', src('src/rc/LendingSleeve.sol', 'LendingSleeve.sol')],
          ['Uniswap v4', 'PoolManager custody and settlement, UniversalRouter v2.1.2, Permit2', '<a href="/docs/reference/#addresses">Addresses</a>'],
        ])}
        ${figure({ src: `${R}custody.svg`, size: [1200, 700], evidence: 'conceptual',
          alt: 'Custody flow: an LP supplies ERC-20 tokens, the ClaimGateway converts them to claims, the PoolManager keeps ERC-6909 balances, the RuleXShard tracks backing and available funding, a trade commitment records each funder\'s contribution, and the settlement credit is allocated by weight.',
          caption: 'Tokens stay in the PoolManager as ERC-6909 claims. The shard keeps the accounts and checks after every transfer that its claims cover them.' })}` },
      { id: 'rule-x', title: 'Rule-X: settlement follows the original funding', html: `
        <p>LP balances change between a trade and its settlement, so splitting proceeds by balances at settlement would credit the wrong people. Rule-X stores each commitment's original funding split. Let <var>f<sub>i</sub></var> be provider <var>i</var>'s contribution, <var>F</var> the total and <var>R</var> the amount of an asset returned:</p>
        <div class="math" role="math" aria-label="F equals the sum of f i; w i equals f i over F; s i equals R times w i; the sum of s i equals R">
          <math display="block"><mrow><mi>F</mi><mo>=</mo><munder><mo>∑</mo><mi>i</mi></munder><msub><mi>f</mi><mi>i</mi></msub><mo separator="true">,</mo><mspace width="1.2em"/><msub><mi>w</mi><mi>i</mi></msub><mo>=</mo><mfrac><msub><mi>f</mi><mi>i</mi></msub><mi>F</mi></mfrac><mo separator="true">,</mo><mspace width="1.2em"/><msub><mi>s</mi><mi>i</mi></msub><mo>=</mo><mi>R</mi><mo>·</mo><msub><mi>w</mi><mi>i</mi></msub><mo separator="true">,</mo><mspace width="1.2em"/><munder><mo>∑</mo><mi>i</mi></munder><msub><mi>s</mi><mi>i</mi></msub><mo>=</mo><mi>R</mi></mrow></math>
        </div>
        <p>In raw token units the ledger floors each share, then hands the leftover units to the largest remainders. Ties go to the account that joined first (smaller sequence). The credits therefore add up exactly to <var>R</var>. The split is applied separately to each returned asset, so a recovery in kind uses the same weights. ${src('src/rc/RuleXLedger.sol', 'Settlement', 870)} · ${src('src/rc/RuleXLedger.sol', 'Largest remainder', 1035)}</p>
        ${figure({ src: `${P}02-rule-x.svg`, editable: `${P}source/02-rule-x.excalidraw`, evidence: 'illustrative',
          alt: 'Chart of credit to each LP against the amount returned, for a 70/30 split: LP1 receives 63 of 90 or 77 of 110 USDC; LP2 receives 27 of 90 or 33 of 110.',
          caption: 'A 70/30 funding split shares both gains and losses in the same proportions.' })}
        ${table(['Original provider', 'Funded', 'Share', 'If 110 returned', 'If 90 returned'], [
          ['LP1', '70 USDC', '70%', '77 USDC', '63 USDC'], ['LP2', '30 USDC', '30%', '33 USDC', '27 USDC'], ['Total', '100 USDC', '100%', '110 USDC', '90 USDC'],
        ], { numeric: [1, 2, 3, 4], caption: `${badge('illustrative')} Proportional settlement, not an expected return.` })}` },
      { id: 'capacity', title: 'Funding capacity', html: `
        <p>When a trade is funded, each LP's extra exposure is limited by a 90% cap on its unlocked free pUSD <var>U</var> plus its existing exposure <var>E</var>:</p>
        <div class="math" role="math" aria-label="capacity equals the maximum of zero and the floor of 0.9 U minus 0.1 E">
          <math display="block"><mrow><mi>cap</mi><mo>=</mo><mo>max</mo><mo>(</mo><mn>0</mn><mo>,</mo><mo>⌊</mo><mn>0.9</mn><mi>U</mi><mo>−</mo><mn>0.1</mn><mi>E</mi><mo>⌋</mo><mo>)</mo></mrow></math>
        </div>
        <p>In the contract this is <code>floor((900,000·U − 100,000·E) / 1,000,000)</code> in raw units. Pending deposit tranches and queued-exit locks can lower it further. ${src('src/rc/RuleXLedger.sol', 'Capacity', 252)}</p>
        ${figure({ src: `${P}03-funding-capacity.svg`, editable: `${P}source/03-funding-capacity.excalidraw`, evidence: 'source',
          alt: 'Line chart of additional capacity against existing exposure with U plus E fixed at 100 USDC: 90 at E equals 0, 50 at E equals 40, 0 at E equals 90 and above.',
          caption: 'At E = 40 USDC and U = 60 USDC, 0.9 × 60 − 0.1 × 40 = 50 USDC of additional headroom. The portfolio is illustrative; the bound is the source formula.' })}` },
      { id: 'pricing', title: 'Prices and quote bounds', html: `
        <p>The PriceRiskAdapter needs both configured sources, Chainlink and RedStone. It normalizes them into a mid price <var>M</var> and a multiplicative uncertainty <var>u</var>, so every source fits within [<var>M</var>/(1+<var>u</var>), <var>M</var>(1+<var>u</var>)]. A hook trades at the side of that band that is worse for the trader, widened by its edge <var>e</var>:</p>
        ${table(['Direction', 'Price (pUSD per pETH)', 'Rounding'], [
          ['Sale (trader pays pETH)', 'M / ((1 + u)(1 + e))', 'Down'],
          ['Recycle (trader pays pUSD)', 'M · (1 + u)(1 + e)', 'Up, per leg'],
        ])}
        <p>Hook A's edge is ${live02.params.edgeA} pips. Hook B's edge for an order of <var>q</var> raw pUSD is ${base} + ⌈${slope} · q / 10,000 pUSD⌉ pips, and orders above ${max} pips are refused. Hook B's edge is a per-swap fee schedule, not an impact model: splitting an order avoids most of it, at most 190 pips (0.019%) with the deployed parameters. Both hooks refuse a reading with uncertainty above ${live02.params.maxUncertaintyPips.toLocaleString('en-US')} pips (2%), and any adapter error, such as stale, missing or conflicting sources. ${src('src/rc2/FairShardHook.sol', 'Hook A pricing', 34)} · ${src('src/rc2/ImpactShardHook.sol', 'Hook B edge', 226)}</p>` },
      { id: 'protection', title: 'Liquidity protection', html: `
        ${table(['Control', 'Why it exists', 'What it does not promise'], [
          ['90% exposure cap at funding time', 'Limits how much of an LP\'s capital one trade can commit', 'A permanent 10% cash buffer'],
          ['24-hour lot floor', 'Stops an LP from joining just before trades and leaving with part of their result', 'A lock, or full payout at maturity'],
          ['Full funding or revert', 'No trade executes without backing', 'A fill for every order'],
          ['Original-funder accounting', 'Proceeds and recoveries go to the LPs who funded the trade', 'Profit'],
          ['Public expiry recovery', 'Anyone can clear an expired commitment in kind', 'Recovery at the original price'],
          ['Oracle freshness and uncertainty cap', 'Trading stops when no valid price exists', 'Manipulation-proof pricing'],
        ])}
        <p>Both hooks draw from the same accounts, so committed capital cannot be counted twice. Withdrawal is limited by unexpired lots, not by commitments: capital in open commitments is not part of the unlocked balance.</p>` },
      { id: 'lending', title: 'Optional lending', html: `
        <p>A LendingSleeve can lend idle pUSD-side capital to an approved ERC-4626 vault and recall it, keeping each LP's share attributable. <strong>No sleeve is attached to the Sepolia shard, and no lending income exists there.</strong></p>
        ${figure({ src: `${R}lending.svg`, size: [1200, 700], evidence: 'fork',
          alt: 'Flow from the shared reserve to the LendingSleeve to an Euler vault. Fork experiment: 39,500 USDC lent, fork time advanced 30 days, redemption returned 39,504.663789 USDC, a gain of 4.663789 USDC.',
          caption: 'A pinned Unichain mainnet fork with time advanced by 30 days. This is not an expected return. The net economics are on the <a href="/docs/evidence/#replay">evidence page</a>.' })}` },
    ],
  };
}
