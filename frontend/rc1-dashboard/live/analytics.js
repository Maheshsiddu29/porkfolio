import { live02HookTotals, live02SalesSeries } from '../../../sdk/src/live02-history.ts';
import { esc } from '../lib/render.js';
import { int, units, utc } from '../lib/num.js';
import { deployment } from './deployments.js';
import { labels } from './history.js';
import { banner, coin, day, icon, legendAmount } from './ui.js';

/*
 * Overview analytics: what the shared reserve holds now (one verified snapshot) and what the two hooks did with it
 * (indexed logs). Rules kept here:
 * - pUSD and pETH are never added together. The only combined figure is the hero value, and only at a valid oracle mid.
 * - Parts drawn in one bar never overlap. Overlapping quantities (fundable capacity is part of the free balance) are
 *   drawn on a separate hatched row on the same scale and labelled "part of …, not added".
 * - Historical figures appear only when the index covers every block of the chosen period, and reserve balances over
 *   time only when their reconstruction equals the on-chain balance at the sync block.
 */

const U = deployment.tokens.funded;
const W = deployment.tokens.counter;
// Chart series of the UX-05 palette, validated with the dataviz checker on #1A1116 (dark mode, all checks pass):
// rose (Hook A, free, pUSD), iris (Hook B, committed), jade, amber. SVG presentation attributes need literal colours.
export const SERIES = ['#DD5E93', '#8473E0', '#1E9E76', '#BC7E12'];
const HOOK_COLOR = { A: SERIES[0], B: SERIES[1] };
const DAY = 86_400;
export const PERIODS = [['24h', '24 h', DAY], ['7d', '7 d', 7 * DAY], ['all', 'All', null]];
const PERIOD_TEXT = { '24h': 'Last 24 hours', '7d': 'Last 7 days', all: 'All indexed history' };

const amount = (raw, token) => `${units(raw, token.decimals)} ${token.symbol}`;
const share = (part, total) => total > 0n ? Number(part * 10_000n / total) / 100 : 0;

// ------------------------------------------------------------------ current composition (one snapshot)

/**
 * Non-overlapping parts of the shard's physical claims per token at the snapshot block:
 *   LP unlocked  = backing - commitment pools - queued-exit locks
 *   queued exit  = locks (part of LP free balances, held for a queued exit)
 *   commitments  = commitment pools (pUSD reserved for unfilled trades; pETH received by filled trades)
 *   leaver owed  = unclaimed leaver payments
 *   unallocated  = physical - backing - owed (claims sent to the shard outside its accounting)
 * They add up to the physical balance. Returns null (never a guess) when a part would be negative or an input is missing.
 */
export function reserveComposition(reserve, capital) {
  if (!reserve?.backing || !reserve?.pools || !reserve?.owed || !reserve?.physical || !capital) return null;
  const locks = [capital.lockedFunded, capital.lockedCounter];
  const out = [0, 1].map(i => {
    const lpFree = reserve.backing[i] - reserve.pools[i];
    return { unlocked: lpFree - locks[i], queuedExit: locks[i], commitments: reserve.pools[i], owed: reserve.owed[i],
      unallocated: reserve.physical[i] - reserve.backing[i] - reserve.owed[i], total: reserve.physical[i], lpFree };
  });
  if (out.some(p => Object.values(p).some(v => v < 0n))) return null;
  return { funded: out[0], counter: out[1] };
}

// Colour per part: LP balances rose, commitment pools iris (as committed capital), queued exits amber, leaver payments
// jade, unallocated a neutral grey (rare; named in the legend).
const PARTS = [['unlocked', 'LP unlocked', SERIES[0]], ['queuedExit', 'Queued exits', SERIES[3]], ['commitments', 'Commitment pools', SERIES[1]],
  ['owed', 'Leaver payments', SERIES[2]], ['unallocated', 'Unallocated', '#988690']];

function segmentedBar(parts, token, label) {
  const present = PARTS.map(([id, name, color]) => ({ id, name, color, value: parts[id] })).filter(p => p.value > 0n);
  if (parts.total === 0n) return `<p class="note">No ${token.symbol} in the reserve.</p>`;
  return `<div class="cap-bar" role="img" aria-label="${esc(`${label}: ${present.map(p => `${p.name} ${amount(p.value, token)}`).join(', ')}`)}">
    ${present.map(p => `<span class="cap-seg" style="width:${share(p.value, parts.total)}%;background:${p.color}"
      data-tip="${esc(`${p.name} · ${amount(p.value, token)} · ${share(p.value, parts.total)}%`)}" tabindex="0"></span>`).join('')}</div>
    <ul class="cap-legend">${present.map(p => `<li title="${esc(amount(p.value, token))}"><i class="swatch" style="background:${p.color}"></i>${p.name}
      <b>${legendAmount(p.value, token)}</b> <small>${share(p.value, parts.total)}%</small></li>`).join('')}</ul>`;
}

const metricSpan = (name, raw, html) => `<span class="amt" data-metric="${name}" data-raw="${raw}">${html}</span>`;

/**
 * The metric strip under the hero: fundable now (part of free capital), committed capital (original pUSD funding of open
 * trades), LP accounts and open commitments. `open` is the per-hook split of open commitments from the index, if known.
 */
export function renderMetrics(snapshot, open = null, short = (raw, token) => units(raw, token.decimals)) {
  const reserve = snapshot?.reserve;
  const committed = snapshot?.capital?.committedFunded;
  const dash = '<span class="na" aria-label="Unavailable">—</span>';
  const cell = (label, value, unit, sub) => `<div><dt>${label}</dt><dd><span class="value">${value}${unit ? ` <small>${unit}</small>` : ''}</span>
    <span class="sub">${sub}</span></dd></div>`;
  return `<dl class="glass metrics-strip" id="capital-metrics">
    ${cell('Fundable now', reserve ? metricSpan('fundable', reserve.active, short(reserve.active, U)) : dash, reserve ? 'pUSD' : '', 'Part of free capital, after risk limits')}
    ${cell('Committed capital', committed != null ? metricSpan('committed', committed, short(committed, U)) : dash, committed != null ? 'pUSD' : '', 'Original funding of open trades')}
    ${cell('Liquidity providers', reserve ? metricSpan('lp-count', reserve.lpCount, int(reserve.lpCount)) : dash,
      reserve?.slots ? `of ${int(reserve.slots.limit)} slots` : '', 'Active LP accounts')}
    ${cell('Open commitments', reserve ? metricSpan('open', reserve.openCommitments, int(reserve.openCommitments)) : dash,
      open ? `${int(open.A)} Hook A · ${int(open.B)} Hook B` : '', 'Awaiting recycle or recovery')}
  </dl>`;
}

/** Capital allocation at the snapshot block: committed vs free pUSD, fundable capacity, and composition per token. */
export function renderCapital(snapshot) {
  const reserve = snapshot?.reserve;
  const capital = snapshot?.capital;
  if (!reserve) return '';
  const c = reserveComposition(reserve, capital);
  const committed = capital?.committedFunded;
  const free = c?.funded.lpFree;
  const scale = committed != null && free != null ? committed + free : null;
  const fundable = reserve.active;
  const utilization = scale ? share(committed, scale) : null;
  return `<section id="shared-capital" class="panel" aria-labelledby="capital-title">
    <div class="panel-head"><h2 id="capital-title">Capital allocation</h2><span class="faint">Block ${int(reserve.blockNumber)}</span></div>
    ${scale ? `<figure class="cap-token utilization" style="margin-top:18px"><figcaption><span>pUSD funding · committed vs free</span><b>${utilization}% committed</b></figcaption>
      <div class="cap-bar thick" role="img" aria-label="${esc(`Committed ${amount(committed, U)}, free ${amount(free, U)}`)}">
        <span class="cap-seg" style="width:${share(committed, scale)}%;background:${SERIES[1]}" tabindex="0"
          data-tip="${esc(`Committed (original funding) · ${amount(committed, U)}`)}"></span>
        <span class="cap-seg" style="width:${share(free, scale)}%;background:${SERIES[0]}" tabindex="0"
          data-tip="${esc(`Free LP pUSD · ${amount(free, U)}`)}"></span></div>
      <div class="cap-bar cap-overlay" role="img" aria-label="${esc(`Fundable now ${amount(fundable, U)}, part of the free pUSD`)}">
        <span class="cap-seg cap-fundable" style="margin-left:${share(committed, scale)}%;width:${share(fundable > free ? free : fundable, scale)}%"
          tabindex="0" data-tip="${esc(`Fundable now · ${amount(fundable, U)} · part of free pUSD, not added`)}"></span></div>
      <ul class="cap-legend"><li title="${esc(amount(committed, U))}"><i class="swatch" style="background:${SERIES[1]}"></i>Committed <b>${legendAmount(committed, U, 2)}</b></li>
        <li title="${esc(amount(free, U))}"><i class="swatch" style="background:${SERIES[0]}"></i>Free <b>${legendAmount(free, U, 2)}</b></li>
        <li title="${esc(amount(fundable, U))}"><i class="swatch cap-fundable"></i>Fundable now <b>${legendAmount(fundable, U, 2)}</b> <small>part of free pUSD, not added</small></li></ul>
      </figure>` : ''}
    <hr class="divider">
    ${c ? `<div class="grid2 composition">
      <figure class="cap-token" data-token="funded"><figcaption><span>pUSD held</span><b title="${esc(amount(c.funded.total, U))}">${legendAmount(c.funded.total, U)}</b></figcaption>
        ${segmentedBar(c.funded, U, 'pUSD held')}</figure>
      <figure class="cap-token" data-token="counter"><figcaption><span>pETH held</span><b title="${esc(amount(c.counter.total, W))}">${legendAmount(c.counter.total, W)}</b></figcaption>
        ${segmentedBar(c.counter, W, 'pETH held')}</figure></div>`
      : '<p class="note">The reserve composition could not be reconciled at this block, so it is not drawn.</p>'}
    <details class="disclosure" style="margin-top:18px"><summary>What these parts mean</summary>
      <p class="note">Committed capital is the pUSD originally paid out for open trades; it is now held as pETH in the commitment pools
        until each trade is recycled or recovered. Fundable capacity is what a new quote can draw now, after risk limits; it is part of
        the free balance, not extra.</p></details>
  </section>`;
}

// ------------------------------------------------------------------ history: periods and coverage

/** Periods the indexed history supports: complete coverage, and a history that reaches back the full period. */
export function supportedPeriods(view) {
  if (!view?.complete || view.startTime == null) return [];
  const span = view.head.tip.timestamp - view.startTime;
  return PERIODS.filter(([, , seconds]) => seconds === null || span >= seconds).map(([id]) => id);
}

export function chosenPeriod(view, requested) {
  const supported = supportedPeriods(view);
  return supported.includes(requested) ? requested : supported[0] ?? null;
}

const missingRanges = v => [...new Set(['core', 'claims-out', 'claims-in']
  .flatMap(n => (v.coverage[n]?.missing ?? []).map(([a, b]) => `${int(a)}–${int(b)}`)))];

/** Indexing, unavailable or incomplete history, as a banner (Design 11, state 07) or a quiet loading line. */
function historyNotice(h) {
  if (!h || (!h.view && ['idle', 'syncing'].includes(h.status))) {
    const p = h?.progress;
    const pct = p ? Math.min(100, Math.floor(100 * p.covered.reduce((s, [a, b]) => s + b - a + 1, 0) / Math.max(1, p.toBlock - p.startBlock + 1))) : 0;
    return `<p class="note history-state" data-history="loading">Indexing deployment history${p ? ` (${esc(p.stream)}: ${pct}%)` : ''}…
      Current balances do not depend on it.</p>`;
  }
  if (!h.view) {
    return banner('warn', icon.layers, 'History is unavailable right now', `${esc(h.error ?? 'network error')}. It will retry. Current balances do not depend on it.`,
      '', 'data-history="error"');
  }
  if (!h.view.complete) {
    return banner('warn', icon.layers, 'Some history couldn’t be read', `<strong>History incomplete.</strong> Blocks ${missingRanges(h.view).join(', ')} could not be read from the available providers,
      so historical charts and totals are withheld. Everything shown is verified. The index retries on each refresh.`, '', 'data-history="incomplete"');
  }
  return '';
}

function periodControls(supported, period) {
  return `<div class="segmented" role="group" aria-label="Period">${PERIODS.map(([id, name]) => supported.includes(id)
    ? `<button type="button" data-period="${id}" aria-pressed="${id === period}">${name}</button>` : '').join('')}</div>`;
}

function periodText(period, from, to) {
  const span = `${utc(BigInt(from)).slice(0, 16)} – ${utc(BigInt(to)).slice(0, 16)} UTC`;
  return `${PERIOD_TEXT[period]}: ${span}.`;
}

// ------------------------------------------------------------------ per-hook totals for a period

/**
 * Hook A and Hook B totals for the chosen period from the indexed events, or null when no period is supported. `open`
 * per hook is read from the shard at the tip block ("Open now"), not from logs.
 */
export function hookPeriod(h, requested) {
  const v = h?.view;
  const period = chosenPeriod(v, requested);
  if (!period) return null;
  const seconds = PERIODS.find(([id]) => id === period)[2];
  const to = v.head.tip.timestamp;
  const from = seconds ? to - seconds : v.startTime;
  const { hooks } = live02HookTotals(labels, v.events, v.headers, seconds ? from : null);
  const by = strategy => {
    const list = hooks.filter(x => x.hook.strategy === strategy);
    const sum = f => list.reduce((s, x) => s + f(x), 0n);
    const n = f => list.reduce((s, x) => s + f(x), 0);
    return { sales: n(x => x.sales.count), fundedOut: sum(x => x.sales.fundedOut), counterIn: sum(x => x.sales.counterIn),
      filled: n(x => x.filled.count), funding: sum(x => x.filled.funded), recycles: n(x => x.recycles.count),
      recycledBack: sum(x => x.recycles.fundedIn), open: v.open?.known ? list.reduce((s, x) => s + (v.open.byHook[x.hook.address.toLowerCase()] ?? 0), 0) : null,
      releases: list };
  };
  return { v, period, seconds, from, to, supported: supportedPeriods(v), A: by('A'), B: by('B') };
}

/** Open commitments per hook at the index tip, when the index knows them. */
export function openByHook(h) {
  const p = hookPeriod(h, 'all');
  return p && p.A.open != null && p.B.open != null ? { A: p.A.open, B: p.B.open } : null;
}

// ------------------------------------------------------------------ charts

/** A column path with a 4 px rounded top (data end) and a square base, or square on both ends for a lower segment. */
function col(x, top, w, h, rounded) {
  const r = rounded ? Math.min(4, h, w / 2) : 0;
  return `M${x},${top + h}V${top + r}${r ? `Q${x},${top} ${x + r},${top}` : ''}H${x + w - r}${r ? `Q${x + w},${top} ${x + w},${top + r}` : ''}V${top + h}Z`;
}

const hourLabel = t => utc(BigInt(t)).slice(11, 16);
const dateLabel = t => day(t, false);

/** Stacked columns of trades per bucket by hook. Hover or focus a column for its values; the table view lists them all. */
function salesChart(buckets, bucketSeconds, { w = 560, h = 180, hourly = false } = {}) {
  const pad = { l: 34, r: 8, t: 10, b: 24 };
  const max = Math.max(1, ...buckets.map(b => b.A.count + b.B.count));
  const step = (w - pad.l - pad.r) / buckets.length;
  const bar = Math.min(16, Math.max(2, step - 4));
  const y = v => h - pad.b - (v / max) * (h - pad.t - pad.b);
  const ticks = [0, Math.ceil(max / 2), max].filter((v, i, a) => a.indexOf(v) === i);
  const label = t => utc(BigInt(t)).replace(/:\d\d UTC$/, ' UTC');
  const cols = buckets.map((b, i) => {
    const x = pad.l + i * step + (step - bar) / 2;
    const a = b.A.count, bb = b.B.count;
    const tip = `${label(b.start)} · ${bucketSeconds / 3600} h · Hook A ${a} trade${a === 1 ? '' : 's'} (${units(b.A.fundedOut, U.decimals)} pUSD) · Hook B ${bb} (${units(b.B.fundedOut, U.decimals)} pUSD)`;
    const hA = a ? y(0) - y(a) : 0;
    const hB = bb ? y(0) - y(bb) : 0;
    // Hook A sits on the baseline; Hook B stacks above it with a 2 px surface gap. Only the top segment gets the round end.
    const segA = a ? `<path d="${col(x, y(0) - hA, bar, hA, !bb)}" fill="${HOOK_COLOR.A}"/>` : '';
    const segB = bb ? `<path d="${col(x, y(0) - hA - (a ? 2 : 0) - hB, bar, hB, true)}" fill="${HOOK_COLOR.B}"/>` : '';
    return `<g class="mark" tabindex="0" data-tip="${esc(tip)}"><rect x="${x - (step - bar) / 2}" y="${pad.t}" width="${step}" height="${h - pad.t - pad.b}" fill="transparent"/>${segA}${segB}</g>`;
  }).join('');
  const grid = ticks.map(t => `<line x1="${pad.l}" x2="${w - pad.r}" y1="${y(t)}" y2="${y(t)}" class="grid"/>
    <text x="${pad.l - 8}" y="${y(t) + 4}" text-anchor="end" class="tick">${t}</text>`).join('');
  const fmt = hourly ? hourLabel : dateLabel;
  const marks = buckets.length > 1 ? [0, Math.floor((buckets.length - 1) / 3), Math.floor(2 * (buckets.length - 1) / 3)] : [0];
  const xLabels = [...new Set(marks)].map(i => `<text x="${pad.l + i * step + step / 2}" y="${h - 6}" text-anchor="${i ? 'middle' : 'start'}" class="tick">${esc(fmt(buckets[i].start))}</text>`).join('');
  return `<svg class="chart chart-wide" viewBox="0 0 ${w} ${h}" role="img" aria-label="Trades per ${bucketSeconds / 3600}-hour period by hook">
    ${grid}${cols}${xLabels}
    <text x="${w - pad.r}" y="${h - 6}" text-anchor="end" class="tick">Now</text></svg>`;
}

let gradientId = 0;
const compactTick = (raw, token) => {
  const v = Number(raw) / 10 ** token.decimals;
  return v >= 1e6 ? `${(v / 1e6).toFixed(v >= 1e7 ? 0 : 1)}M` : v >= 1e3 ? `${(v / 1e3).toFixed(v >= 1e4 ? 0 : 1)}K` : `${+v.toPrecision(3)}`;
};

/** A step area of one token's physical balance (balances change only at blocks with transfers), on its own scale. */
function balanceChart(points, key, token, from, to, color) {
  const W0 = 300, H0 = 140, pad = { l: 40, r: 8, t: 12, b: 26 };
  if (!points.length) return '<p class="note">No balance changes in this period.</p>';
  const values = points.map(p => p[key]);
  const max = values.reduce((m, v) => v > m ? v : m, 0n) || 1n;
  const x = t => pad.l + (W0 - pad.l - pad.r) * (to === from ? 1 : (t - from) / (to - from));
  const y = v => H0 - pad.b - Number(v * 1000n / max) / 1000 * (H0 - pad.t - pad.b);
  let d = `M${x(from)},${y(points[0][key])}`;
  for (const p of points) d += `H${x(Math.max(from, p.timestamp))}V${y(p[key])}`;
  d += `H${x(to)}`;
  const area = `${d}V${y(0n)}H${x(from)}Z`;
  const id = `ux05-area-${++gradientId}`;
  const end = points[points.length - 1][key];
  const dots = points.map(p => `<circle cx="${x(Math.max(from, p.timestamp))}" cy="${y(p[key])}" r="9" fill="transparent" class="hit"
    tabindex="0" data-tip="${esc(`${utc(BigInt(p.timestamp))} · block ${int(p.blockNumber)} · ${amount(p[key], token)}`)}"/>`).join('');
  return `<svg class="chart" viewBox="0 0 ${W0} ${H0}" role="img" aria-label="${esc(`${token.symbol} held by the reserve over time`)}">
    <defs><linearGradient id="${id}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${color}" stop-opacity=".28"/><stop offset="1" stop-color="${color}" stop-opacity="0"/></linearGradient></defs>
    <line x1="${pad.l}" x2="${W0 - pad.r}" y1="${y(0n)}" y2="${y(0n)}" class="grid"/><line x1="${pad.l}" x2="${W0 - pad.r}" y1="${y(max)}" y2="${y(max)}" class="grid"/>
    <text x="${pad.l - 8}" y="${y(max) + 4}" text-anchor="end" class="tick">${compactTick(max, token)}</text>
    <text x="${pad.l - 8}" y="${y(0n) + 4}" text-anchor="end" class="tick">0</text>
    <path d="${area}" fill="url(#${id})"/>
    <path d="${d}" fill="none" stroke="${color}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>
    <circle cx="${x(to)}" cy="${y(end)}" r="4.5" fill="${color}" stroke="#1A1116" stroke-width="2"/>${dots}
    <text x="${pad.l}" y="${H0 - 6}" class="tick">${esc(dateLabel(from))}</text>
    <text x="${W0 - pad.r}" y="${H0 - 6}" text-anchor="end" class="tick">Now</text></svg>`;
}

// ------------------------------------------------------------------ panels

/**
 * "One reserve, two hooks": both hook cards wire into one coin, and the bar is the pUSD each hook drew from the shared
 * reserve in the period (never two balances). Without a supported period the cards show only the strategies.
 */
export function renderHookDiagram(h, requested) {
  const p = hookPeriod(h, requested);
  const count = x => p ? `${int(x.sales)} trade${x.sales === 1 ? '' : 's'}` : '—';
  const total = p ? p.A.funding + p.B.funding : 0n;
  const bar = p && total > 0n ? `<div><div class="label" style="margin-bottom:8px">pUSD each hook drew from the shared reserve</div>
      <div class="cap-bar" role="img" aria-label="${esc(`Hook A ${amount(p.A.funding, U)}, Hook B ${amount(p.B.funding, U)}`)}">
        ${[['A', p.A.funding], ['B', p.B.funding]].filter(([, f]) => f > 0n).map(([s, f]) => `<span class="cap-seg" style="width:${share(f, total)}%;background:${HOOK_COLOR[s]}"
          tabindex="0" data-tip="${esc(`Hook ${s} · ${amount(f, U)} · ${share(f, total)}%`)}"></span>`).join('')}</div>
      <ul class="cap-legend"><li title="${esc(amount(p.A.funding, U))}"><i class="swatch" style="background:${HOOK_COLOR.A}"></i>Hook A <b>${legendAmount(p.A.funding, U, 2)}</b></li>
        <li title="${esc(amount(p.B.funding, U))}"><i class="swatch" style="background:${HOOK_COLOR.B}"></i>Hook B <b>${legendAmount(p.B.funding, U, 2)}</b></li></ul></div>`
    : `<p class="note">${p ? 'Neither hook drew pUSD from the reserve in this period.' : 'Per-hook totals appear once the indexed history is complete.'}</p>`;
  return `<section class="panel" id="hook-diagram" aria-labelledby="diagram-title">
    <div class="panel-head"><h2 id="diagram-title">One reserve, two hooks</h2>${p ? `<span class="chip neutral">${PERIOD_TEXT[p.period]}</span>` : ''}</div>
    <div class="diagram" aria-hidden="true">
      <div class="hook-card"><span class="tag-hook" data-hook="A"><i></i>Hook A</span><small>Exact input</small><b>${count(p?.A)}</b></div>
      <div class="wire"><div class="ring"></div>${coin('flat')}</div>
      <div class="hook-card"><span class="tag-hook" data-hook="B"><i></i>Hook B</span><small>Exact output</small><b>${count(p?.B)}</b></div>
    </div>
    <p class="cap diagram-cap">Shared reserve · not two pools</p>
    <p class="sr">Hook A and Hook B draw from the same shared reserve${p ? `: Hook A ${count(p.A)}, Hook B ${count(p.B)} in the period` : ''}.</p>
    ${bar}
  </section>`;
}

const fmtHook = strategy => strategy === 'A' ? 'Hook A · fixed edge' : 'Hook B · size-based edge';

/** Trading activity: trades per period stacked by hook, with per-hook totals and the method in a table view. */
export function renderHookActivity(h, requested) {
  const notice = historyNotice(h);
  const p = hookPeriod(h, requested);
  const head = period => `<div class="panel-head"><h2 id="hooks-activity-title">Trading activity</h2>${period ? periodControls(p.supported, period) : ''}</div>`;
  if (!p) {
    return `<section id="hook-activity" class="panel" aria-labelledby="hooks-activity-title" data-period="none">${head(null)}
      ${notice}<div class="empty-chart">Not shown until history is complete</div></section>`;
  }
  const { v, period, seconds, from, to, A, B } = p;
  const bucket = seconds === DAY ? 3_600 : seconds ? 6 * 3_600 : Math.max(3_600, Math.ceil((to - from) / 48 / 3_600) * 3_600);
  const series = live02SalesSeries(v.events, v.headers, { from: to - Math.floor((to - from) / bucket) * bucket, to, bucket });
  const any = A.sales + B.sales + A.recycles + B.recycles > 0;
  const hookCard = (strategy, x) => `<article class="hook-stat" data-hook="${strategy}">
    <h3><span class="tag-hook" data-hook="${strategy}"><i></i>${fmtHook(strategy)}</span></h3>
    <dl>
      <div><dt>Trades</dt><dd data-metric="sales-${strategy}" data-raw="${x.sales}">${int(x.sales)}</dd></div>
      <div><dt>pUSD paid to traders</dt><dd data-metric="volume-${strategy}" data-raw="${x.fundedOut}">${units(x.fundedOut, U.decimals)}</dd></div>
      <div><dt>pETH received</dt><dd>${units(x.counterIn, W.decimals)}</dd></div>
      <div><dt>Funded from the reserve</dt><dd>${int(x.filled)} · ${units(x.funding, U.decimals)} pUSD</dd></div>
      <div><dt>Recycled (settled to funders)</dt><dd>${int(x.recycles)} · ${units(x.recycledBack, U.decimals)} pUSD back</dd></div>
      <div><dt>Open now</dt><dd>${x.open == null ? '<span class="na">Unavailable</span>' : int(x.open)}</dd></div>
    </dl></article>`;
  const rows = ['A', 'B'].flatMap(s => (s === 'A' ? A : B).releases.map(x => `<tr><td>${fmtHook(s)}</td><td>${x.hook.release}</td>
    <td>${int(x.sales.count)}</td><td>${units(x.sales.fundedOut, U.decimals)}</td><td>${units(x.sales.counterIn, W.decimals)}</td>
    <td>${int(x.filled.count)}</td><td>${units(x.filled.funded, U.decimals)}</td><td>${int(x.recycles.count)}</td></tr>`)).join('');
  return `<section id="hook-activity" class="panel" aria-labelledby="hooks-activity-title" data-period="${period}">${head(period)}
    <ul class="cap-legend chart-legend" style="margin:10px 0 6px"><li><i class="swatch" style="background:${HOOK_COLOR.A}"></i>Hook A</li>
      <li><i class="swatch" style="background:${HOOK_COLOR.B}"></i>Hook B</li><li class="faint">Trades per ${bucket / 3600 === 1 ? 'hour' : `${bucket / 3600} hours`}</li></ul>
    ${any ? salesChart(series, bucket, { hourly: period === '24h' }) : '<div class="empty-chart">No trades or recycles in this period.</div>'}
    <p class="panel-sub" style="margin-bottom:0">${esc(periodText(period, from, to))}</p>
    <details class="disclosure" style="margin-top:14px"><summary>Per-hook totals and table view</summary>
      <div class="hook-totals">${hookCard('A', A)}${hookCard('B', B)}</div>
      <div class="table-scroll" style="margin-top:14px"><table class="data-table"><thead><tr><th>Hook</th><th>Release</th><th>Trades</th><th>pUSD out</th>
        <th>pETH in</th><th>Fills</th><th>pUSD funded</th><th>Recycles</th></tr></thead><tbody>${rows}</tbody></table></div>
      <p class="note">From the hooks' <code>Routed</code>/<code>Sold</code> and <code>Recycled</code> events and the shard's
        <code>Funded</code> events, indexed from block ${int(v.startBlock)} to ${int(v.head.tip.number)}. Quote IDs are counted per hook
        address, so #2 on Hook A and #2 on Hook B are different trades. Recoveries and lapses emit no event and are not
        counted here; "Open now" is read from the shard at block ${int(v.head.tip.number)}.</p></details>
  </section>`;
}

/** Physical pUSD and pETH held by the reserve over the chosen period, from the verified transfer reconstruction. */
export function renderReserveHistory(h, requested) {
  const v = h?.view;
  const period = chosenPeriod(v, requested);
  const head = controls => `<div class="panel-head"><h2 id="reserve-history-title">Reserve balance</h2>${controls}</div>`;
  if (!period) {
    if (!v) return '';
    return `<section id="reserve-history" class="panel" aria-labelledby="reserve-history-title" data-verified="false">${head('')}
      <div class="empty-chart">Not shown until history is complete</div></section>`;
  }
  const r = v.reserve;
  if (!r?.verified) {
    return `<section id="reserve-history" class="panel" aria-labelledby="reserve-history-title" data-verified="false">${head('')}
      <div class="empty-chart">Not shown: ${r?.error ? `the on-chain balance could not be read (${esc(r.error)})`
        : r && !r.matches ? `the balance rebuilt from transfers (${amount(r.reconstructed.funded, U)}, ${amount(r.reconstructed.counter, W)}) does not equal the on-chain balance at block ${int(r.atBlock)}`
        : 'the transfer history is incomplete'}. Balances are never estimated from incomplete history.</div></section>`;
  }
  const seconds = PERIODS.find(([id]) => id === period)[2];
  const to = v.head.tip.timestamp;
  const from = seconds ? to - seconds : v.startTime;
  const before = r.points.filter(p => p.timestamp < from).pop();
  const points = [...(before ? [{ ...before, timestamp: from }] : []), ...r.points.filter(p => p.timestamp >= from)];
  const table = r.points.filter(p => p.timestamp >= from).slice(-60).reverse().map(p => `<tr><td>${int(p.blockNumber)}</td>
    <td>${utc(BigInt(p.timestamp))}</td><td>${units(p.funded, U.decimals)}</td><td>${units(p.counter, W.decimals)}</td></tr>`).join('');
  return `<section id="reserve-history" class="panel" aria-labelledby="reserve-history-title" data-verified="true">${head(periodControls(supportedPeriods(v), period))}
    <p class="panel-sub">Rebuilt from every transfer and matched to the on-chain balance. Each token on its own scale; they are not added.</p>
    <div class="grid2" style="gap:18px"><figure class="chart-figure"><figcaption>pUSD · <b title="${esc(amount(r.onchain.funded, U))}">${legendAmount(r.onchain.funded, U)}</b></figcaption>
      ${balanceChart(points, 'funded', U, from, to, SERIES[0])}</figure>
      <figure class="chart-figure"><figcaption>pETH · <b title="${esc(amount(r.onchain.counter, W))}">${legendAmount(r.onchain.counter, W)}</b></figcaption>
      ${balanceChart(points, 'counter', W, from, to, SERIES[1])}</figure></div>
    <details class="disclosure" style="margin-top:14px"><summary>Table view and method</summary>
      <p class="note">Rebuilt from every ERC-6909 transfer into and out of the shard since block ${int(v.startBlock)}. Accepted
        because the rebuilt balances equal <code>balanceOf</code> on the PoolManager at block ${int(r.atBlock)} exactly, with no
        missing blocks. Committed capital and utilization over time are not shown: settlements by recovery or lapse emit no
        event, so they cannot be rebuilt from logs.</p>
      <div class="table-scroll"><table class="data-table"><thead><tr><th>Block</th><th>Time</th><th>pUSD</th><th>pETH</th></tr></thead>
        <tbody>${table}</tbody></table></div></details>
  </section>`;
}

/** History coverage in one line for the network snapshot: complete since a date, indexing, or incomplete. */
export function historyCoverage(h) {
  const v = h?.view;
  if (v?.complete && v.startTime != null) return `Complete since ${day(v.startTime, false)}`;
  if (v && !v.complete) return '<span class="chip warn">Incomplete</span>';
  if (h?.status === 'error') return '<span class="chip warn">Unavailable · retrying</span>';
  return 'Indexing…';
}

let resetArmedUntil = 0;

/** History cache status and reset, shown in the network details. */
export function renderHistoryCache(h, now = Date.now()) {
  const v = h?.view;
  const storage = h?.storage === 'indexeddb' ? 'Saved in this browser (IndexedDB)' : h?.storage === 'memory' ? 'This session only (the browser refused storage)' : 'Opening…';
  const coverage = v ? Object.values(v.coverage).map(c => `${esc(c.name.replace(/^account-.*/, 'your approvals'))}: ${c.complete
    ? `complete to block ${int(c.toBlock)}` : `missing ${c.missing.map(([a, b]) => `${int(a)}–${int(b)}`).join(', ')}`}`).join('; ') : 'not indexed yet';
  return `<section id="history-cache" class="panel" aria-labelledby="history-cache-title">
    <h2 id="history-cache-title">History cache</h2>
    <dl class="kv">
      <div class="kv-row"><dt>Storage</dt><dd>${storage}</dd></div>
      <div class="kv-row"><dt>Indexed</dt><dd>${coverage}</dd></div>
      ${h?.lastReorg ? `<div class="kv-row" data-reorg="${h.lastReorg.from}"><dt>Reorganization</dt><dd>Last reorganization handled: blocks
        ${int(h.lastReorg.from)}–${int(h.lastReorg.to)} were dropped and read again (${esc(utc(BigInt(Math.floor(h.lastReorg.at / 1000))))})</dd></div>` : ''}
      <div class="kv-row"><dt>Last sync</dt><dd>${h?.syncedAt ? esc(utc(BigInt(Math.floor(h.syncedAt / 1000)))) : '—'}${h?.status === 'syncing' || h?.status === 'refreshing' ? ' · syncing…' : ''}</dd></div>
    </dl>
    <p class="note">Logs from finalized blocks are kept; newer ones are checked against the chain on every sync and dropped if a
      block was replaced. Cached history is used for display only: reviews and signing always read the chain again.</p>
    <button type="button" class="btn btn-secondary btn-sm" style="margin-top:12px" id="history-reset" data-armed="${resetArmedUntil > now}">${resetArmedUntil > now
      ? 'Press again to clear and rebuild' : 'Clear cached history and rebuild'}</button>
  </section>`;
}

// ------------------------------------------------------------------ interaction

/** Period buttons, cache reset and one tooltip for every `[data-tip]` mark (hover and keyboard focus). */
export function bindAnalytics(root, { period, reset, rerender }) {
  const tip = document.createElement('div');
  tip.className = 'chart-tip';
  tip.setAttribute('role', 'tooltip');
  tip.hidden = true;
  document.body.append(tip);
  const show = (el, x, y) => {
    tip.textContent = el.dataset.tip;
    tip.hidden = false;
    const w = tip.offsetWidth;
    tip.style.left = `${Math.max(8, Math.min(innerWidth - w - 8, x - w / 2))}px`;
    tip.style.top = `${Math.max(8, y - tip.offsetHeight - 12)}px`;
  };
  root.addEventListener('pointermove', e => {
    const el = e.target.closest?.('[data-tip]');
    if (el) show(el, e.clientX, e.clientY); else tip.hidden = true;
  });
  root.addEventListener('pointerleave', () => { tip.hidden = true; });
  root.addEventListener('focusin', e => {
    const el = e.target.closest?.('[data-tip]');
    if (!el) return;
    const r = el.getBoundingClientRect();
    show(el, r.left + r.width / 2, r.top);
  });
  root.addEventListener('focusout', () => { tip.hidden = true; });
  root.addEventListener('click', e => {
    const button = e.target.closest('[data-period]');
    if (button) period(button.dataset.period);
    // Two steps, inline: the first press asks (for 10 s), the second clears. Nothing else in the browser is touched.
    if (e.target.closest('#history-reset')) {
      if (resetArmedUntil > Date.now()) {
        resetArmedUntil = 0;
        reset();
      } else {
        resetArmedUntil = Date.now() + 10_000;
        rerender();
      }
    }
  });
}
