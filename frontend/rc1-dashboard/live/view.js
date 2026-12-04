import { esc, pig } from '../lib/render.js';
import { int, units, utc } from '../lib/num.js';
import { valueLive02Reserve } from '../../../sdk/src/live02-reads.ts';
import { defaultRelease, deployment, explorer, releaseLabel, releases, router02 } from './deployments.js';
import { freshness } from './read.js';
import { siteLinks } from './site-links.js';

/* global __PORKFOLIO_WEBSITE__ */
// Replaced at build time; undefined when the module is loaded directly (unit tests).
const website = typeof __PORKFOLIO_WEBSITE__ === 'string' ? __PORKFOLIO_WEBSITE__ : null;

export const NAV = [
  ['overview', 'Overview'], ['trade', 'Trade'], ['liquidity', 'Liquidity'], ['activity', 'Activity'],
];

const unavailable = '<span class="na">Unavailable</span>';
const toAddress = (address) => `${explorer}/address/${address}`;
const toBlock = (block) => `${explorer}/block/${block}`;
const link = (url, label, css = '') =>
  `<a class="${css}" href="${esc(url)}" target="_blank" rel="noopener noreferrer">${esc(label)}</a>`;
const address = (value) => link(toAddress(value), value, 'mono live-address');
const block = (value) => value == null ? unavailable : link(toBlock(value), int(value), 'mono');
const token = (raw, asset, metric = '') => raw == null ? unavailable :
  `<span class="amt"${metric ? ` data-metric="${metric}" data-raw="${raw}"` : ''}>${units(raw, asset.decimals)}</span>
  <span class="sym">${esc(asset.symbol)}</span>`;
const count = (raw, name) => raw == null ? unavailable :
  `<span class="amt" data-metric="${name}" data-raw="${raw}">${int(raw)}</span>`;
const row = (name, value) => `<div class="kv-row"><dt>${name}</dt><dd><span>${value}</span></dd></div>`;
const tile = (name, value) => `<div class="tile"><dt class="tile-label">${name}</dt><dd class="tile-value">${value}</dd></div>`;

export function liveHeader(site = website) {
  return `<header class="site-header"><div class="app-bar">
    <a class="wordmark" href="#overview"><span class="wm-pig">${pig}</span>Porkfolio</a>
    <nav id="site-nav" class="primary-nav" aria-label="Primary">${NAV.map(([key, label]) =>
      `<a href="#${key}">${label}</a>`).join('')}</nav>
    ${siteLinks(site).slice(0, 1).map(([label, href]) => `<a class="docs-link" href="${esc(href)}">${label}</a>`).join('')}
    <a class="wallet-link" href="#wallet" id="wallet-link">Connect wallet</a>
  </div></header>`;
}

/** Footer links to the website and documentation, when the build knows the website origin. */
export function liveFooterLinks(site = website) {
  return siteLinks(site).map(([label, href]) => `<a href="${esc(href)}">${label}</a>`).join('');
}

export function currentOracle(snapshot, status, now) {
  const oracle = snapshot?.oracle;
  return status === 'live' && oracle?.validAtBlock && oracle.withinHookLimit &&
    oracle.priceX96 > 0n && BigInt(Math.floor(now / 1000)) <= oracle.validUntil ? oracle : null;
}

function execution(reserve, status, oracle) {
  if (status !== 'live') return ['tag-warn', status === 'stale' ? 'Refresh required' : 'Unavailable'];
  if (reserve.paused) return ['tag-warn', 'Shard paused'];
  if (!reserve.router.active || reserve.router.weight < BigInt(deployment.params.minWeight)) {
    return ['tag-warn', 'Shard inactive'];
  }
  if (reserve.active === 0n) return ['tag-warn', 'No fundable capacity'];
  if (!oracle) return ['tag-warn', 'Pricing unavailable'];
  return ['tag-ok', 'Funding path available'];
}

function hookCard(hook, status) {
  const first = hook === 'A';
  const contract = deployment.contracts[first ? 'hookA' : 'hookB'].address;
  const pool = deployment.pools[first ? 'poolIdA' : 'poolIdB'];
  const entry = router02[defaultRelease];
  return `<article class="panel live-hook">
    <div class="live-section-heading"><h3>Hook ${hook}</h3><span class="tag ${status[0]}">${status[1]}</span></div>
    <p class="lede-s">${first ? 'Exact-input sell' : 'Exact-output sell · size-dependent edge'}</p>
    <dl class="kv live-identities">
      ${row('Hook address', address(contract))}
      ${row('Release', `${releaseLabel[defaultRelease]} · registry ID ${entry.hookIds[hook]}`)}
      ${row('Router', address(deployment.contracts.router.address))}
      ${row('Pool ID', `<code class="mono" data-pool="${hook}">${esc(pool)}</code>`)}
      ${row('Shared shard', address(deployment.contracts.shard.address))}
    </dl>
  </article>`;
}

/** Legacy contracts stay available to settle and recover their own commitments and for historical reads. */
function legacyPanel() {
  const legacy = releases.legacy;
  return `<section id="legacy" class="panel" aria-labelledby="legacy-title">
    <h2 id="legacy-title">Legacy settlement</h2>
    <p class="note">New trades use the replacement hooks. The legacy hooks share the same shard and remain available to
      recycle or recover their own commitments.</p>
    <dl class="kv">
      ${row('Legacy router', address(legacy.contracts.router.address))}
      ${row(`Legacy Hook A · registry ID ${router02.legacy.hookIds.A}`, address(legacy.contracts.hookA.address))}
      ${row('Legacy pool A', `<code class="mono" data-legacy-pool="A">${esc(legacy.pools.poolIdA)}</code>`)}
      ${row(`Legacy Hook B · registry ID ${router02.legacy.hookIds.B}`, address(legacy.contracts.hookB.address))}
      ${row('Legacy pool B', `<code class="mono" data-legacy-pool="B">${esc(legacy.pools.poolIdB)}</code>`)}
    </dl>
  </section>`;
}

export function renderLive(state, now) {
  const status = freshness(state, now);
  const snapshot = state.snapshot;
  const reserve = snapshot?.reserve;
  const capital = snapshot?.capital;
  const lending = snapshot?.lending;
  const oracle = currentOracle(snapshot, status, now);
  const u = deployment.tokens.funded;
  const w = deployment.tokens.counter;
  const value = oracle ? valueLive02Reserve(deployment, reserve.physical, oracle) : null;
  const availability = execution(reserve, status, oracle);
  const retryScheduled = state.error || snapshot?.rateLimited;
  const refreshLabel = state.busy ? 'Refreshing…' : retryScheduled ? 'Retry scheduled' : 'Refresh';
  const notices = {
    loading: ['Loading', 'Verifying the Sepolia deployment and reading its contracts.'],
    live: ['Live', ''],
    stale: ['Stale', state.error || 'The last verified snapshot is more than two minutes old.'],
    unavailable: ['Unavailable', state.error || 'The live deployment could not be verified.'],
  };
  const [label, note] = notices[status];
  const metadata = snapshot ? `<dl class="live-meta">
    <div><dt>Snapshot block</dt><dd data-metric="block">${block(reserve.blockNumber)}</dd></div>
    <div><dt>Last deployment verification</dt><dd>${block(snapshot.deploymentVerifiedAt.blockNumber)}</dd></div>
    <div><dt>Last refreshed</dt><dd>${esc(utc(BigInt(Math.floor(snapshot.refreshedAt / 1000))))}</dd></div>
  </dl>` : '';
  return `<section id="overview" aria-labelledby="live-title">
    <div class="section-head"><h1 id="live-title">Overview</h1>
      <div class="live-status" data-status="${status}" role="status"><span class="network-dot"></span>Sepolia · ${label}
        <button id="refresh-live" type="button" aria-label="${refreshLabel}" title="${refreshLabel}" ${(state.busy || retryScheduled) ? 'aria-disabled="true"' : ''}>↻</button>
      </div></div>
    ${note ? `<p class="status-note">${esc(note)}</p>` : ''}
    <div class="reserve-hero">
      <div class="reserve-copy"><h2>Total shared reserve</h2>
        <p class="reserve-value">${value == null ? '<span aria-label="Value unavailable">—</span>' :
          `<span data-metric="reserve-value" data-raw="${value}">${units(value, u.decimals)}</span>`} <small>pUSD equiv.</small></p>
        <p class="reserve-caption">${value == null ? 'Valuation needs a fresh oracle price.' : 'Testnet-equivalent value at the oracle mid.'}</p>
        <div class="hero-actions"><a class="btn btn-primary" href="#trade">Trade</a><a class="btn btn-secondary" href="#deposit">Add liquidity</a></div>
      </div>
      <figure class="reserve-map" aria-label="Hook A and Hook B draw from the same reserve">
        <div class="reserve-node"><img src="${new URL('../../website/public/brand/pig.webp', import.meta.url).href}" alt=""><span>Shared reserve</span></div>
        <div class="branches" aria-hidden="true"></div><div class="hook-nodes"><span>Hook A</span><span>Hook B</span></div>
      </figure>
    </div>
    <dl class="metrics">
      ${tile('Available trading liquidity', token(reserve?.active, u, 'fundable'))}
      ${tile('Committed capital', token(capital?.committedFunded, u, 'committed'))}
      ${tile('Active liquidity providers', count(reserve?.lpCount, 'lp-count'))}
    </dl>
  </section>
  <details class="disclosure" id="accounting"><summary>Reserve accounting</summary><dl class="kv">
    ${row('Physical pUSD backing', token(reserve?.physical[0], u, 'physical-pusd'))}
    ${row('Physical pETH backing', token(reserve?.physical[1], w, 'physical-peth'))}
    ${row('Available inventory', 'Active pUSD capacity at the snapshot block. Each quote still needs a fresh price and a valid route.')}
    ${row('Committed capital', 'Original pUSD funding assigned to outstanding commitments.')}
    ${row('Open commitments', count(reserve?.openCommitments, 'open'))}
    ${row('Risk-restricted inventory', 'Risk limits hold back part of free pUSD. The SDK does not report an isolated balance.')}
    ${row('Capacity awaiting activation', token(reserve?.pendingCapacity, u, 'pending'))}
    ${row('Queued exit locks', token(capital?.lockedFunded, u, 'locked-pusd') + ' · ' + token(capital?.lockedCounter, w, 'locked-peth'))}
    ${row('Lent capital', token(lending?.lentCapital, u, 'lent'))}
  </dl><p class="note">pUSD and pETH are test tokens with no redemption value.</p></details>
  <details id="deployment-details" class="disclosure"><summary>Contracts, pricing &amp; network</summary>
    <p>${releaseLabel[defaultRelease]} release · Ethereum Sepolia</p>${metadata}
  <section id="hooks" aria-labelledby="hooks-title">
    <div class="live-section-heading live-section-title"><h2 id="hooks-title">Hooks &amp; Curators</h2>
      ${link(toAddress(deployment.contracts.shard.address), 'View shared shard', 'text-link')}</div>
    <div class="grid2">${hookCard('A', availability)}${hookCard('B', availability)}</div>
    <p class="note">Both hooks use the same reserve. Funding depends on the quote size, route limits and trader approvals.</p>
  </section>
  ${legacyPanel()}
  <div class="grid2 live-bottom">
    <section id="lending" class="panel" aria-labelledby="lending-title">
      <h2 id="lending-title">Lending &amp; Earnings</h2>
      <dl class="kv">
        ${row('Lending sleeve', lending ? '<span class="tag">Not enabled</span>' : unavailable)}
        ${row('Live lending income', token(lending?.realizedLendingIncome, u, 'lending-income'))}
      </dl>
    </section>
    <section id="network" class="panel" aria-labelledby="network-title">
      <h2 id="network-title">Network</h2>
      <dl class="kv">
        ${row('Chain', `Ethereum Sepolia · ${deployment.chainId}`)}
        ${row('Oracle reference', oracle ? `<span class="tag tag-ok">Valid · ${int(oracle.uncertaintyPips)} pips</span>` : unavailable)}
        ${row('PoolManager', address(deployment.poolManager.address))}
        ${row('Router for new trades', address(deployment.contracts.router.address))}
        ${row('Deployment manifest', `ROUTER-02 v${router02.manifestVersion} · verified at block ${block(router02.verifiedAt.blockNumber)}`)}
      </dl>
    </section>
  </div></details>`;
}
