import { esc } from '../lib/render.js';
import { int, units, utc } from '../lib/num.js';
import { valueLive02Reserve } from '../../../sdk/src/live02-reads.ts';
import { defaultRelease, deployment, explorer, releaseLabel, releases, router02 } from './deployments.js';
import { freshness, rpcStats } from './read.js';
import { siteLinks } from './site-links.js';
import { historyCoverage, openByHook, renderCapital, renderHistoryCache, renderHookActivity, renderHookDiagram, renderMetrics,
  renderReserveHistory } from './analytics.js';
import { approx, banner, chip, clock, coin, icon, pigMark } from './ui.js';

/* global __PORKFOLIO_WEBSITE__ */
// Replaced at build time; undefined when the module is loaded directly (unit tests).
const website = typeof __PORKFOLIO_WEBSITE__ === 'string' ? __PORKFOLIO_WEBSITE__ : null;

export const NAV = [
  ['overview', 'Overview'], ['trade', 'Trade'], ['liquidity', 'Liquidity'], ['activity', 'Activity'],
];
const NAV_ICON = { overview: icon.layers, trade: icon.swap, liquidity: icon.pig, activity: icon.receipt };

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

export function liveHeader(site = website) {
  return `<header class="site-header"><div class="app-bar">
    <a class="wordmark" href="#overview"><span class="wm-pig">${pigMark}</span>Porkfolio</a>
    <nav id="site-nav" class="primary-nav" aria-label="Primary">${NAV.map(([key, label]) =>
      `<a href="#${key}"><span class="nav-ic" aria-hidden="true">${NAV_ICON[key]}</span>${label}</a>`).join('')}</nav>
    ${siteLinks(site).slice(0, 1).map(([label, href]) => `<a class="docs-link" href="${esc(href)}">${label}</a>`).join('')}
    <div class="bar-right"><span class="net" id="net-status" data-status="loading" aria-label="Ethereum Sepolia: connecting"><span class="dot"></span><span>Ethereum Sepolia</span></span>
      <a class="wallet-link" href="#wallet" id="wallet-link" data-connected="false">Connect wallet</a></div>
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

const ago = (ms) => ms < 90_000 ? `${Math.max(1, Math.round(ms / 1000))} s ago` : ms < 5_400_000 ? `${Math.round(ms / 60_000)} min ago`
  : `${Math.round(ms / 3_600_000)} h ago`;

/** Why prices are missing, kept apart from chain connectivity: the chain can be live while the oracle refuses a price. */
function oracleNote(snapshot, status) {
  if (status !== 'live' || !snapshot) return '';
  const text = {
    refused: 'The price adapter refused a price at this block (its sources are stale or the sequencer check failed). Chain data is live; only valuations and new quotes wait for a fresh price.',
    unreadable: 'The oracle could not be read at this block. Chain data is live; valuations are hidden until it can be read.',
    expired: 'The last oracle reference has expired. Chain data is live; valuations and new quotes wait for a fresh price.',
    uncertain: 'The oracle reference is too uncertain for the hooks. Chain data is live; valuations are hidden.',
  }[snapshot.oracleStatus];
  return text ? banner('warn', icon.signal, 'Price reference is out of date', esc(text), '', `data-oracle="${snapshot.oracleStatus}"`) : '';
}

/** Network chip in the header: one word for the snapshot state; the page's own status line is the live region. */
export function networkLabel(status) {
  return { live: 'Live', stale: 'Stale', loading: 'Connecting', unavailable: 'Offline' }[status] ?? 'Offline';
}

/** Price of one pETH in pUSD (raw pUSD units) at a valid oracle mid, from the same conversion the reserve value uses. */
const midPrice = oracle => oracle ? valueLive02Reserve(deployment, [0n, 10n ** BigInt(deployment.tokens.counter.decimals)], oracle) : null;

function loadingState() {
  const line = (w, h = 12, mt = 10) => `<div class="skel" style="width:${w};height:${h}px;margin-top:${mt}px"></div>`;
  return `<div aria-busy="true" aria-label="Loading the shared reserve"><div class="row row-hero">
      <section class="glass skeleton-card" style="min-height:300px">${line('40%', 12, 0)}${line('70%', 44, 18)}${line('55%', 12)}</section>
      <section class="glass skeleton-card">${line('30%', 12, 0)}<div class="skel" style="height:170px;margin-top:18px;border-radius:14px"></div></section></div>
    <div class="row"><section class="glass skeleton-card" style="display:grid;grid-template-columns:repeat(4,1fr);gap:16px">${[0, 1, 2, 3].map(() =>
      `<div>${line('60%', 10, 0)}${line('80%', 22, 8)}</div>`).join('')}</section></div></div>`;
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
  const mid = midPrice(oracle);
  const availability = execution(reserve, status, oracle);
  const retryScheduled = state.error || snapshot?.rateLimited;
  const refreshLabel = state.busy ? 'Refreshing…' : retryScheduled ? 'Retry scheduled' : 'Refresh';
  const read = snapshot ? `block ${int(reserve.blockNumber)}, read ${utc(BigInt(Math.floor(snapshot.refreshedAt / 1000)))} (${ago(now - snapshot.refreshedAt)})` : '';
  const notices = {
    loading: ['Loading', 'Verifying the Sepolia deployment and reading its contracts.'],
    live: ['Live', ''],
    stale: ['Stale', snapshot?.restored
      ? `Showing the snapshot saved in this browser: ${read}. It is not current and cannot be used for transactions.${state.error ? ` ${state.error}` : ' Refreshing…'}`
      : `Showing the last verified snapshot: ${read}. ${state.error || 'It is more than two minutes old.'} Transactions read the chain again before review.`],
    unavailable: ['Unavailable', state.error || 'The live deployment could not be verified.'],
  };
  const [label, note] = notices[status];
  const retry = `<button type="button" class="btn btn-secondary btn-sm" data-refresh ${(state.busy || retryScheduled) ? 'aria-disabled="true"' : ''}>${icon.refresh}${state.busy ? 'Refreshing…' : 'Try again'}</button>`;
  const stateBanner = status === 'stale'
    ? banner('warn', icon.clock, snapshot?.restored ? 'Showing the snapshot saved in this browser' : 'Showing the last verified snapshot', `<span class="status-note">${esc(note)}</span>`, retry,
      `data-stale-at="${reserve.blockNumber}"`)
    : status === 'unavailable' ? banner('bad', icon.cloudoff, 'Can’t reach Sepolia right now',
      `<span class="status-note">${esc(note)}</span> Nothing can be sent while the network is unreachable.`, retry, 'data-stale-at=""')
    : '';
  const metadata = snapshot ? `<dl class="live-meta">
    <div><dt>Snapshot block</dt><dd data-metric="block">${block(reserve.blockNumber)}</dd></div>
    <div><dt>Last deployment verification</dt><dd>${block(snapshot.deploymentVerifiedAt.blockNumber)}</dd></div>
    <div><dt>Last refreshed</dt><dd>${esc(utc(BigInt(Math.floor(snapshot.refreshedAt / 1000))))}</dd></div>
  </dl>` : '';
  // Pink glass carries a real lead value only; without a verified snapshot the hero is plain dark glass (Design 11, state 01).
  const hero = `<section class="${reserve ? 'rose' : 'glass no-value'} hero${status === 'stale' ? ' stale-values' : ''}" id="reserve-hero" aria-labelledby="hero-title">${reserve ? coin() : ''}
    <div><div class="hero-title"><h2 id="hero-title">Total shared reserve</h2>${reserve ? `<span class="chip">${oracle ? 'Oracle mid · valid' : 'No valid oracle mid'}</span>` : ''}</div>
      <p class="display reserve-value">${value == null ? '<span aria-label="Value unavailable">—</span>' :
        `<span data-metric="reserve-value" data-raw="${value}">${approx(value, u)}</span>`} <small>pUSD equiv.</small></p>
      <p class="hero-caption reserve-caption">${!reserve ? 'No verified snapshot yet.'
        : value == null ? `${approx(reserve.physical[0], u)} pUSD + ${approx(reserve.physical[1], w)} pETH. No combined value without a valid oracle price; the token amounts do not need one.`
        : `${approx(reserve.physical[0], u)} pUSD + ${approx(reserve.physical[1], w)} pETH at 1 pETH = ${approx(mid, u)} pUSD. Testnet-equivalent value at the oracle mid; one reserve funds both hooks.`}</p></div>
    <div class="rule hero-foot"><span class="muted" style="font-size:13px">${reserve ? `${status === 'live' ? 'Verified at' : 'As of'} block <b>${int(reserve.blockNumber)}</b> · ${clock(reserve.timestamp)}` : 'Waiting for a verified snapshot'}</span>
      <span class="hero-actions"><a class="btn btn-plum btn-sm" href="#trade">${icon.swap}Trade</a><a class="btn btn-plum btn-sm" href="#deposit">${icon.plus}Add liquidity</a></span></div>
  </section>`;
  const historyLine = historyCoverage(state.history);
  const network = `<section id="network-snapshot" class="panel" aria-labelledby="snapshot-title">
    <div class="panel-head"><h2 id="snapshot-title">Network snapshot</h2>${status === 'live' ? chip('ok', 'Verified', icon.check)
      : status === 'stale' ? chip('warn', 'Stale', icon.clock) : status === 'loading' ? chip('neutral', 'Connecting') : chip('bad', 'Unavailable', icon.alert)}</div>
    <dl class="kv plain" style="margin-top:12px">
      <div class="kv-row"><dt>Network</dt><dd>Ethereum Sepolia</dd></div>
      <div class="kv-row"><dt>Snapshot</dt><dd>${reserve ? `Block ${int(reserve.blockNumber)} · ${clock(reserve.timestamp)}` : '—'}</dd></div>
      <div class="kv-row"><dt>Oracle reference</dt><dd>${oracle ? `${approx(mid, u)} pUSD / pETH · valid` : snapshot ? '<span class="chip warn">No valid price</span>' : '—'}</dd></div>
      <div class="kv-row"><dt>Lending</dt><dd>${lending ? 'Inactive on this deployment' : '—'}</dd></div>
      <div class="kv-row"><dt>History indexed</dt><dd>${historyLine}</dd></div>
      <div class="kv-row"><dt>Shared funding path</dt><dd><span class="tag ${availability[0]}">${availability[1]}</span></dd></div>
    </dl></section>`;
  return `<section id="overview" aria-labelledby="live-title">
    <div class="page-head section-head"><div><h1 id="live-title">Overview</h1><p>Shared liquidity across both Uniswap v4 hooks.</p></div>
      <div class="head-actions"><div class="live-status status-chip" data-status="${status}" ${snapshot?.restored ? 'data-restored="true"' : ''} role="status"><span class="dot"></span><span>Sepolia · ${label}${reserve ? ` · block ${int(reserve.blockNumber)}` : ''}</span>
        <button id="refresh-live" type="button" aria-label="${refreshLabel}" title="${refreshLabel}" ${(state.busy || retryScheduled) ? 'aria-disabled="true"' : ''}>${icon.refresh}</button>
      </div></div></div>
    ${stateBanner}
    ${oracleNote(snapshot, status)}
    ${!snapshot && status === 'loading' ? loadingState() : `<div class="row row-hero">${hero}${renderHookDiagram(state.history, state.period)}</div>
    <div class="row">${renderMetrics(snapshot, openByHook(state.history), approx)}</div>`}
  </section>
  ${snapshot ? `<div class="row row-2">${renderCapital(snapshot)}${renderReserveHistory(state.history, state.period) || ''}</div>
  <div class="row row-21">${renderHookActivity(state.history, state.period)}${network}</div>` : ''}
  <div class="page-details">
  <details class="disclosure" id="accounting"><summary>Reserve accounting</summary><dl class="kv">
    ${row('Physical pUSD backing', token(reserve?.physical[0], u, 'physical-pusd'))}
    ${row('Physical pETH backing', token(reserve?.physical[1], w, 'physical-peth'))}
    ${row('Available inventory', 'Active pUSD capacity at the snapshot block. Each quote still needs a fresh price and a valid route.')}
    ${row('Committed capital', 'Original pUSD funding assigned to outstanding commitments.')}
    ${row('Open commitments', count(reserve?.openCommitments, 'open-accounting'))}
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
        ${row('RPC', `Primary publicnode; secondary Tenderly gateway after it proves this chain and deployment${rpcStats.switch || rpcStats.failover
          ? ` · ${int(rpcStats.failover)} failed-over and ${int(rpcStats.switch)} switched requests this session` : ''}`)}
      </dl>
    </section>
  </div>${renderHistoryCache(state.history, now)}</details>
  </div>`;
}
