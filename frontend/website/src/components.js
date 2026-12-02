import { dashboardLink } from '../build/links.js';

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
    <nav class="pill-nav" aria-label="Main navigation"><a href="#protocol">Protocol</a><a href="#demo">Demo</a><a href="#questions">FAQ</a></nav>
    <a class="button small" href="${escape(dashboardLink(dashboard))}">Open dashboard</a></header>`;
}
function hero() {
  return `<section class="hero shell" aria-labelledby="hero-title">
    <div class="hero-copy"><p class="kicker"><span aria-hidden="true"></span>Liquidity for Uniswap v4</p>
    <h1 id="hero-title">One reserve.<br><em>Many pools.</em></h1>
    <p class="intro">Porkfolio lets independent hooks draw from the same capital. Each pool keeps its own quotes.</p>
    <div class="hero-actions"><a class="button pink" href="#demo">Explore the demo</a><a class="quiet-link" href="#protocol">How it works</a></div></div>
    <div class="sculpture"><div class="orbits" aria-hidden="true"><i></i><i></i><i></i></div>
      ${mascot()}${motionControl()}
    </div></section>`;
}
function demoStats(data) {
  const metrics = [[data.deposited, 'tUSDC deposited'], [data.providers, 'Liquidity providers'], [data.hooks, 'Hooks used']];
  return `<aside class="stats shell" aria-label="Private local demo figures"><p class="scope"><i></i>Recorded demo</p>
    <dl>${metrics.map(([value, label]) => `<div><dt>${label}</dt><dd>${escape(value)}</dd></div>`).join('')}</dl></aside>`;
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
        <a class="quiet-link" href="${escape(dashboardLink(dashboard, p.index))}">View this stage in the dashboard</a></div>
        <div class="ledger"><span class="ledger-label">LP capital at cost</span><strong class="total">${escape(p.total)} <small>tUSDC</small></strong>
        <div class="allocation" aria-hidden="true">${p.parts.map((part,i) => `<i class="series-${i}" style="width:${escape(part.share)}"></i>`).join('')}</div>
        <dl>${p.parts.map((part,i) => `<div><dt><i class="swatch series-${i}"></i>${part.name}</dt><dd>${escape(part.amount)} <small>tUSDC</small></dd></div>`).join('')}</dl></div></article>`).join('')}
    </div></section>`;
}
function questions() {
  const items = [
    ['Where do the numbers come from?', 'They come from the same private Anvil recording as the Porkfolio dashboard. Each stage points to its recorded block.'],
    ['What happens to idle capital?', 'In the demo, a controller can lend some free test USDC to a lending vault and recall it. Lending income comes from a simulated mint.'],
    ['Can I deposit here?', 'The site and dashboard are read-only. You can explore the recording without connecting a wallet. The test tokens have no monetary value.'],
  ];
  return `<section id="questions" class="shell section split faq"><div><p class="kicker">FAQ</p><h2>A few answers.</h2></div>
  <div>${items.map(([q,a])=>`<details><summary>${q}</summary><p>${a}</p></details>`).join('')}</div></section>`;
}
export function renderPage(data, dashboard) {
  return `<div id="top"></div><a class="skip" href="#main">Skip to content</a>${header(dashboard)}
    <main id="main">${hero()}${demoStats(data)}${protocol()}${demo(data,dashboard)}${questions()}</main>
    <footer class="shell">${brand(mascot())}<div class="footer-actions">${motionControl()}<a href="#top">Back to top</a></div></footer>`;
}
