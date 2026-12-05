import { dashboardLink, liveLink } from '../build/links.js';
import { TOKEN_REQUEST_TERMS, tokenRequestUrl } from '../../rc1-dashboard/live/token-request.js';

const escape = (value) => String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;')
  .replaceAll('>', '&gt;').replaceAll('"', '&quot;');

function mascot() {
  return `<span class="mascot" aria-hidden="true">
    <img class="mascot-base" src="/brand/pedestal.webp" width="722" height="299" alt="">
    <img class="mascot-coin" src="/brand/coin.webp" width="129" height="132" alt="">
    <img class="mascot-pig" src="/brand/pig.webp" width="584" height="515" alt="">
  </span>`;
}
function motionControl() {
  return '<button class="motion" type="button" hidden aria-label="Pause animations" aria-pressed="false" title="Pause animations"><span aria-hidden="true"></span></button>';
}
function brand(mark = '<img src="/brand/pig.svg" width="38" height="38" alt="">') {
  return `<a href="#top" class="brand" aria-label="Porkfolio home">${mark}Porkfolio</a>`;
}
function header(dashboard) {
  return `<header class="shell site-header">${brand()}
    <nav class="pill-nav" aria-label="Main navigation"><a href="#protocol">Protocol</a><a href="#judges">Try it</a><a href="#demo">Demo</a><a href="/docs/">Docs</a></nav>
    <a class="button small" href="${escape(liveLink(dashboard, 'overview'))}">Open app</a></header>`;
}
function hero(dashboard) {
  return `<section class="hero shell" aria-labelledby="hero-title">
    <div class="hero-copy"><p class="kicker"><span aria-hidden="true"></span>Liquidity for Uniswap v4</p>
    <h1 id="hero-title">One reserve.<br><em>Many pools.</em></h1>
    <p class="intro">Porkfolio lets independent hooks draw from the same capital. Each pool keeps its own quotes.</p>
    <div class="hero-actions"><a class="button pink" href="${escape(liveLink(dashboard, 'overview'))}">Open Sepolia app</a><a class="quiet-link" href="/docs/">Read the docs</a><a class="quiet-link" href="#demo">Explore the recorded demo</a></div></div>
    <div class="sculpture"><div class="orbits" aria-hidden="true"><i></i><i></i><i></i></div>
      ${mascot()}${motionControl()}
    </div></section>`;
}
function demoStats(data) {
  const metrics = [[data.deposited, 'tUSDC deposited'], [data.providers, 'Liquidity providers'], [data.hooks, 'Hooks used']];
  return `<aside class="stats shell" aria-label="Private local demo figures"><p class="scope"><i></i>Recorded demo</p>
    <dl>${metrics.map(([value, label]) => `<div><dt>${label}</dt><dd>${escape(value)}</dd></div>`).join('')}</dl></aside>`;
}
const steps = [
  ['Open Porkfolio', 'Open the live Sepolia dashboard. It reads the deployed contracts directly and works without a wallet.'],
  ['Connect a wallet', 'Use MetaMask or another browser wallet. The dashboard signs only from a direct account and asks you to review every transaction.'],
  ['Switch to Ethereum Sepolia', 'Chain ID 11155111. The dashboard offers the switch and never sends on another network.'],
  ['Get Sepolia ETH for gas', 'Use a public Sepolia faucet. The whole journey needs an estimated 6.3 million gas; 0.05 Sepolia ETH leaves ample room.'],
  ['Request Porkfolio test tokens', 'Open a public GitHub issue with your Sepolia address. After review, the team transfers 3,000 pUSD and 1 pETH with ordinary ERC-20 transfers. There is no faucet.'],
  ['Choose your path', 'Provide liquidity, trade through both hooks, or explore read-only.'],
];
/**
 * Demo-token request: a prefilled public GitHub issue (no address here; the live app's Wallet page fills in the connected
 * address and offers a copy button). Nothing is sent automatically.
 */
function tokenRequest(dashboard) {
  return `<article id="request-tokens" class="glass token-request" aria-labelledby="request-tokens-title">
    <div><p class="kicker">Demo tokens</p><h3 id="request-tokens-title">Request 3,000 pUSD and 1 pETH.</h3>
      <ul>${TOKEN_REQUEST_TERMS.map(t => `<li>${escape(t)}</li>`).join('')}</ul></div>
    <div class="token-request-actions"><a class="button pink" href="${escape(tokenRequestUrl())}" target="_blank" rel="noopener noreferrer">Request demo tokens<span class="sr"> (opens a public GitHub issue in a new tab)</span></a>
      <a class="quiet-link" href="${escape(liveLink(dashboard, 'wallet'))}">Fill in your address from the app’s Wallet page</a></div>
  </article>`;
}
function judges(dashboard) {
  return `<section id="judges" class="shell section"><div class="section-title"><div><p class="kicker">Judge quickstart</p>
    <h2>Try it on Sepolia.</h2></div><p class="sub">Ethereum Sepolia · Test tokens with no value</p></div>
    <ol class="quick-steps">${steps.map(([title, body], i) => `<li class="glass"><span class="step-no" aria-hidden="true">${i + 1}</span>
      <strong>${title}</strong><p>${body}</p></li>`).join('')}</ol>
    ${tokenRequest(dashboard)}
    <p class="token-note"><strong>pUSD and pETH are Porkfolio test tokens.</strong> They have a fixed supply and no value, and they cannot be
      redeemed for USDC, ETH or anything else. This is an unaudited testnet demonstration.</p>
    <div class="paths">
      <article class="glass path"><p class="kicker">Liquidity provider</p><h3>Fund the shared reserve.</h3><ol>
        <li>Deposit at least 1,000 pUSD in four reviewed steps.</li>
        <li>See your position, your share of the reserve, and free and committed balances.</li>
        <li>Follow the 24-hour maturity countdown, measured in block time.</li>
        <li>After maturity, preview and make a withdrawal, then convert the claims back to tokens.</li></ol>
        <a class="button small" href="${escape(liveLink(dashboard, 'lp'))}">Open the LP panel</a></article>
      <article class="glass path"><p class="kicker">Trader</p><h3>Trade through two hooks.</h3><ol>
        <li>Hook A: sell an exact pETH input at the oracle mid, widened by the oracle's uncertainty and a fixed edge; check the minimum output.</li>
        <li>Hook B: receive an exact pUSD output priced by trade size; check the maximum input.</li>
        <li>Both draw from the same reserve and open a commitment for their funders.</li>
        <li>Recycle each commitment and see its original funders credited.</li></ol>
        <a class="button small" href="${escape(liveLink(dashboard, 'trade'))}">Open the trade panel</a></article>
      <article class="glass path"><p class="kicker">No wallet</p><h3>Explore read-only.</h3><ol>
        <li>Live reserve metrics and both hooks' quotes.</li>
        <li>Confirmed Sepolia receipts with per-LP funding and settlement.</li>
        <li>The recorded research replay, including the optional lending sleeve.</li></ol>
        <a class="button small" href="${escape(liveLink(dashboard, 'receipts'))}">Open confirmed receipts</a></article>
    </div>
    <p class="fallback">If the price reference is stale or the public RPC is unavailable, new trades pause and the dashboard says so.
      The confirmed receipts and the recorded replay stay available. <a class="quiet-link" href="${escape(liveLink(dashboard, 'start'))}">Start on the live dashboard</a></p>
  </section>`;
}
function protocol() {
  return `<section id="protocol" class="shell section split">
    <div><p class="kicker">The protocol</p><h2>One deposit.<br>Separate quotes.</h2>
    <p class="body-copy">Liquidity providers fund a shared reserve. Each hook draws what its quote needs. The reserve tracks each provider’s share.</p></div>
    <figure class="route-card glass"><figcaption>How capital moves</figcaption>
      <div class="route"><div class="source-node"><img src="/brand/pig.svg" width="54" height="54" alt=""><strong>Shared reserve</strong></div>
      <div class="wires" aria-hidden="true"><i></i></div><div class="pool-nodes"><span><i> A </i>Hook A</span><span><i> B </i>Hook B</span></div></div></figure>
    </section>`;
}
function demo(data, dashboard) {
  return `<section id="demo" class="shell section"><div class="section-title"><div><p class="kicker">Recorded demo</p>
    <h2>Follow the capital.</h2></div><p class="sub">Private local chain · Test assets</p></div>
    <div class="replay glass"><fieldset><legend>Choose a recorded stage</legend><div class="switches">
      ${data.phases.map(p => `<label><input type="radio" name="phase" value="${p.key}" aria-controls="panel-${p.key}" ${p.key === 'lend' ? 'checked' : ''}><span>${p.title}</span></label>`).join('')}</div></fieldset>
      ${data.phases.map(p => `<article class="phase" id="panel-${p.key}" aria-label="${p.title} stage">
        <div class="phase-story"><p class="block">Block ${escape(p.block)}</p><h3>${p.description}</h3>
        <a class="quiet-link" href="${escape(dashboardLink(dashboard, p.index))}">View this stage in the research replay</a></div>
        <div class="ledger"><span class="ledger-label">LP capital at cost</span><strong class="total">${escape(p.total)} <small>tUSDC</small></strong>
        <div class="allocation" aria-hidden="true">${p.parts.map((part,i) => `<i class="series-${i}" style="width:${escape(part.share)}"></i>`).join('')}</div>
        <dl>${p.parts.map((part,i) => `<div><dt><i class="swatch series-${i}"></i>${part.name}</dt><dd>${escape(part.amount)} <small>tUSDC</small></dd></div>`).join('')}</dl></div></article>`).join('')}
    </div></section>`;
}
function questions() {
  const items = [
    ['Where do the numbers come from?', 'They come from the same private Anvil recording as the Porkfolio dashboard. Each stage points to its recorded block.'],
    ['What happens to idle capital?', 'In the demo, a controller can lend some free test USDC to a lending vault and recall it. Lending income comes from a simulated mint.'],
    ['Can I deposit here?', 'This site is read-only. Deposits and trades happen in the live Sepolia dashboard, with test tokens that have no monetary value. You can explore the recording and the live dashboard without a wallet.'],
    ['Why can I not withdraw a new deposit at once?', 'Each deposit keeps a value floor for 24 hours of block time. This stops an LP from joining just before trades and leaving with part of their result. After maturity, capital that funds open commitments still waits for them to settle, so a withdrawal is not guaranteed to be paid in full in pUSD.'],
    ['Is lending live?', 'No. The lending sleeve is part of the architecture but is disabled on Sepolia. Its results come from recorded fork research with simulated income.'],
  ];
  return `<section id="questions" class="shell section split faq"><div><p class="kicker">FAQ</p><h2>A few answers.</h2></div>
  <div>${items.map(([q,a])=>`<details><summary>${q}</summary><p>${a}</p></details>`).join('')}</div></section>`;
}
export function renderPage(data, dashboard) {
  return `<div id="top"></div><a class="skip" href="#main">Skip to content</a>${header(dashboard)}
    <main id="main">${hero(dashboard)}${protocol()}${judges(dashboard)}${demo(data,dashboard)}${demoStats(data)}${questions()}</main>
    <footer class="shell">${brand(mascot())}<div class="footer-actions">${motionControl()}<a href="/docs/">Docs</a><a href="/docs/sdk/">SDK</a><a href="#questions">FAQ</a><a href="#top">Back to top</a></div></footer>`;
}
