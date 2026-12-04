import { live02HookTotals, live02SalesSeries } from '../../../sdk/src/live02-history.ts';
import { esc } from '../lib/render.js';
import { int, units, utc } from '../lib/num.js';
import { deployment } from './deployments.js';
import { labels } from './history.js';

/*
 * Overview analytics: what the shared reserve holds now (one verified snapshot) and what the two hooks did with it
 * (indexed logs). Rules kept here:
 * - pUSD and pETH are never added together. The only combined figure is the hero value, and only at a valid oracle mid.
 * - Parts drawn in one bar never overlap. Overlapping quantities (fundable capacity is part of the unlocked balance) are
 *   drawn on a separate row on the same scale and labelled "part of …, not added".
 * - Historical figures appear only when the index covers every block of the chosen period, and reserve balances over
 *   time only when their reconstruction equals the on-chain balance at the sync block.
 */

const U = deployment.tokens.funded;
const W = deployment.tokens.counter;
// Categorical slots 1-5 of the validated dark palette (dataviz validator, surface #181518: all six checks pass).
export const SLOTS = ['#3987e5', '#d95926', '#199e70', '#c98500', '#9085e9'];
const HOOK_COLOR = { A: SLOTS[0], B: SLOTS[1] };
const DAY = 86_400;
export const PERIODS = [['24h', '24 hours', DAY], ['7d', '7 days', 7 * DAY], ['all', 'All available', null]];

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

const PARTS = [['unlocked', 'LP balances, unlocked'], ['queuedExit', 'Queued exits'], ['commitments', 'Open commitments'],
  ['owed', 'Leaver payments'], ['unallocated', 'Unallocated']];

function segmentedBar(parts, token, label) {
  const present = PARTS.map(([id, name], i) => ({ id, name, color: SLOTS[i], value: parts[id] })).filter(p => p.value > 0n);
  const total = parts.total;
  if (total === 0n) return `<p class="note">No ${token.symbol} in the reserve.</p>`;
  return `<div class="cap-bar" role="img" aria-label="${esc(`${label}: ${present.map(p => `${p.name} ${amount(p.value, token)}`).join(', ')}`)}">
    ${present.map(p => `<span class="cap-seg" style="width:${share(p.value, total)}%;background:${p.color}"
      data-tip="${esc(`${p.name} · ${amount(p.value, token)} · ${share(p.value, total)}%`)}" tabindex="0"></span>`).join('')}</div>
    <ul class="cap-legend">${present.map(p => `<li><i class="swatch" style="background:${p.color}"></i>${p.name}
      <b>${amount(p.value, token)}</b> <small>${share(p.value, total)}%</small></li>`).join('')}</ul>`;
}

/** Shared capital at the snapshot block: composition per token, committed vs free pUSD, and fundable capacity. */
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
  const metric = (name, raw, text) => `<span class="amt" data-metric="${name}" data-raw="${raw}">${text}</span>`;
  return `<section id="shared-capital" class="panel analytics-panel" aria-labelledby="capital-title">
    <div class="live-section-heading"><h2 id="capital-title">Shared capital</h2>
      <span class="note">Block ${int(reserve.blockNumber)}</span></div>
    <dl class="capital-stats">
      <div><dt>Fundable now</dt><dd>${metric('fundable', fundable, units(fundable, U.decimals))} <small>pUSD</small></dd></div>
      <div><dt>Committed to open trades</dt><dd>${committed == null ? '<span class="na">Unavailable</span>'
        : `${metric('committed', committed, units(committed, U.decimals))} <small>pUSD</small>`}</dd></div>
      <div><dt>Liquidity providers</dt><dd>${metric('lp-count', reserve.lpCount, int(reserve.lpCount))} ${reserve.slots ? `<small>of ${int(reserve.slots.limit)} slots</small>` : ""}</dd></div>
      <div><dt>Open commitments</dt><dd>${metric('open', reserve.openCommitments, int(reserve.openCommitments))}</dd></div>
    </dl>
    ${scale ? `<figure class="cap-token utilization"><figcaption>pUSD funding: committed vs free <b>${utilization}% committed</b></figcaption>
      <div class="cap-bar" role="img" aria-label="${esc(`Committed ${amount(committed, U)}, free ${amount(free, U)}`)}">
        <span class="cap-seg" style="width:${share(committed, scale)}%;background:${SLOTS[2]}" tabindex="0"
          data-tip="${esc(`Committed (original funding) · ${amount(committed, U)}`)}"></span>
        <span class="cap-seg" style="width:${share(free, scale)}%;background:${SLOTS[0]}" tabindex="0"
          data-tip="${esc(`Free LP pUSD · ${amount(free, U)}`)}"></span></div>
      <div class="cap-bar cap-overlay" role="img" aria-label="${esc(`Fundable now ${amount(fundable, U)}, part of the free pUSD`)}">
        <span class="cap-seg" style="margin-left:${share(committed, scale)}%;width:${share(fundable > free ? free : fundable, scale)}%;background:${SLOTS[0]};opacity:.55"
          tabindex="0" data-tip="${esc(`Fundable now · ${amount(fundable, U)} · part of free pUSD, not added`)}"></span></div>
      <ul class="cap-legend"><li><i class="swatch" style="background:${SLOTS[2]}"></i>Committed (original funding) <b>${amount(committed, U)}</b></li>
        <li><i class="swatch" style="background:${SLOTS[0]}"></i>Free LP pUSD <b>${amount(free, U)}</b></li>
        <li><i class="swatch cap-now" style="background:${SLOTS[0]}"></i>Fundable now <b>${amount(fundable, U)}</b> <small>part of free pUSD, not added</small></li></ul>
      <p class="note">Committed capital is the pUSD originally paid out for open trades; it is now held as pETH in the
        commitment pools until each trade is recycled or recovered. Fundable capacity is what a new quote can draw now,
        after risk limits; it is part of the free balance, not extra.</p></figure>` : ''}
    ${c ? `<div class="grid2 composition">
      <figure class="cap-token" data-token="funded"><figcaption>pUSD held by the reserve <b>${amount(c.funded.total, U)}</b></figcaption>
        ${segmentedBar(c.funded, U, 'pUSD held')}</figure>
      <figure class="cap-token" data-token="counter"><figcaption>pETH held by the reserve <b>${amount(c.counter.total, W)}</b></figcaption>
        ${segmentedBar(c.counter, W, 'pETH held')}</figure></div>`
      : '<p class="note">The reserve composition could not be reconciled at this block, so it is not drawn.</p>'}
  </section>`;
}

// ------------------------------------------------------------------ history: periods and coverage

/** Periods the indexed history supports: complete coverage, and a history that reaches back the full period. */
export function supportedPeriods(view) {
  if (!view?.complete || view.startTime == null) return [];
  const span = view.head.tip.timestamp - view.startTime;
  return PERIODS.filter(([, , seconds]) => seconds === null || span >= seconds).map(([id]) => id);
}

function historyNotice(h) {
  if (!h || (!h.view && ['idle', 'syncing'].includes(h.status))) {
    const p = h?.progress;
    const pct = p ? Math.min(100, Math.floor(100 * p.covered.reduce((s, [a, b]) => s + b - a + 1, 0) / Math.max(1, p.toBlock - p.startBlock + 1))) : 0;
    return `<p class="note history-state" data-history="loading">Indexing deployment history${p ? ` (${esc(p.stream)}: ${pct}%)` : ''}…
      Current balances above do not depend on it.</p>`;
  }
  if (!h.view) {
    return `<p class="note history-state" data-history="error">History is unavailable right now (${esc(h.error ?? 'network error')}).
      It will retry. Current balances above do not depend on it.</p>`;
  }
  const v = h.view;
  const missing = ['core', 'claims-out', 'claims-in'].flatMap(n => (v.coverage[n]?.missing ?? []).map(([a, b]) => `${int(a)}–${int(b)}`));
  if (!v.complete) {
    return `<p class="note history-state" data-history="incomplete"><strong>History incomplete.</strong> Blocks ${[...new Set(missing)].join(', ')}
      could not be read from the available providers, so historical charts and totals are withheld. The index retries on each refresh.</p>`;
  }
  return '';
}

// ------------------------------------------------------------------ charts

/** Stacked columns of sales per bucket by hook. Hover or focus a column for its values; the table view lists them all. */
function salesChart(buckets, bucketSeconds) {
  const W0 = 640, H0 = 160, pad = { l: 34, r: 8, t: 10, b: 22 };
  const max = Math.max(1, ...buckets.map(b => b.A.count + b.B.count));
  const step = (W0 - pad.l - pad.r) / buckets.length;
  const bar = Math.min(24, Math.max(2, step - 2));
  const y = v => H0 - pad.b - (v / max) * (H0 - pad.t - pad.b);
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
    return `<g class="mark" tabindex="0" data-tip="${esc(tip)}"><rect x="${x - (step - bar) / 2}" y="${pad.t}" width="${step}" height="${H0 - pad.t - pad.b}" fill="transparent"/>${segA}${segB}</g>`;
  }).join('');
  const grid = ticks.map(t => `<line x1="${pad.l}" x2="${W0 - pad.r}" y1="${y(t)}" y2="${y(t)}" class="grid"/>
    <text x="${pad.l - 6}" y="${y(t) + 4}" text-anchor="end" class="tick">${t}</text>`).join('');
  const first = buckets[0]?.start, last = buckets[buckets.length - 1]?.start;
  return `<svg class="chart chart-wide" viewBox="0 0 ${W0} ${H0}" role="img" aria-label="Trades per ${bucketSeconds / 3600}-hour period by hook">
    ${grid}${cols}
    <text x="${pad.l}" y="${H0 - 6}" class="tick">${esc(label(first))}</text>
    <text x="${W0 - pad.r}" y="${H0 - 6}" text-anchor="end" class="tick">${esc(label(last))}</text></svg>`;
}

/** A column path with a 4 px rounded top (data end) and a square base, or square on both ends for a lower segment. */
function col(x, top, w, h, rounded) {
  const r = rounded ? Math.min(4, h, w / 2) : 0;
  return `M${x},${top + h}V${top + r}${r ? `Q${x},${top} ${x + r},${top}` : ''}H${x + w - r}${r ? `Q${x + w},${top} ${x + w},${top + r}` : ''}V${top + h}Z`;
}

/** A step line of one token's physical balance (balances change only at blocks with transfers). */
function balanceChart(points, key, token, from, to) {
  const W0 = 300, H0 = 120, pad = { l: 8, r: 8, t: 12, b: 20 };
  if (!points.length) return '<p class="note">No balance changes in this period.</p>';
  const values = points.map(p => p[key]);
  const max = values.reduce((m, v) => v > m ? v : m, 0n) || 1n;
  const x = t => pad.l + (W0 - pad.l - pad.r) * (to === from ? 1 : (t - from) / (to - from));
  const y = v => H0 - pad.b - Number(v * 1000n / max) / 1000 * (H0 - pad.t - pad.b);
  let d = `M${x(from)},${y(points[0][key])}`;
  for (const p of points) d += `H${x(Math.max(from, p.timestamp))}V${y(p[key])}`;
  d += `H${x(to)}`;
  const end = points[points.length - 1][key];
  const dots = points.map(p => `<circle cx="${x(Math.max(from, p.timestamp))}" cy="${y(p[key])}" r="9" fill="transparent" class="hit"
    tabindex="0" data-tip="${esc(`${utc(BigInt(p.timestamp))} · block ${int(p.blockNumber)} · ${amount(p[key], token)}`)}"/>`).join('');
  return `<svg class="chart" viewBox="0 0 ${W0} ${H0}" role="img" aria-label="${esc(`${token.symbol} held by the reserve over time`)}">
    <line x1="${pad.l}" x2="${W0 - pad.r}" y1="${y(0n)}" y2="${y(0n)}" class="grid"/>
    <path d="${d}" fill="none" stroke="${SLOTS[0]}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>
    <circle cx="${x(to)}" cy="${y(end)}" r="4" fill="${SLOTS[0]}" stroke="#181518" stroke-width="2"/>${dots}
    <text x="${pad.l}" y="${H0 - 4}" class="tick">${esc(utc(BigInt(from)).slice(0, 16))}</text>
    <text x="${W0 - pad.r}" y="${H0 - 4}" text-anchor="end" class="tick">${esc(utc(BigInt(to)).slice(0, 16))}</text></svg>`;
}

// ------------------------------------------------------------------ hooks and history panel

function periodControls(supported, period) {
  return `<div class="segmented" role="group" aria-label="Period">${PERIODS.map(([id, name]) => supported.includes(id)
    ? `<button type="button" data-period="${id}" aria-pressed="${id === period}">${name}</button>` : '').join('')}</div>`;
}

export function chosenPeriod(view, requested) {
  const supported = supportedPeriods(view);
  return supported.includes(requested) ? requested : supported[0] ?? null;
}

const fmtHook = (strategy) => strategy === 'A' ? 'Hook A · fixed edge' : 'Hook B · size-based edge';

/** Hook A and Hook B trading, funding and settlement from the shared reserve, for the chosen period. */
export function renderHookActivity(h, requested) {
  const notice = historyNotice(h);
  const v = h?.view;
  const supported = supportedPeriods(v);
  const period = chosenPeriod(v, requested);
  const head = `<div class="live-section-heading"><h2 id="hooks-activity-title">Hook A and Hook B on one reserve</h2>
    ${period ? periodControls(supported, period) : ''}</div>`;
  if (!period) {
    return `<section id="hook-activity" class="panel analytics-panel" aria-labelledby="hooks-activity-title" data-period="none">${head}
      <p class="lede-s">Both hooks fund their trades from the same shared reserve.</p>${notice}</section>`;
  }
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
  const A = by('A'), B = by('B');
  const totalFunding = A.funding + B.funding;
  const bucket = seconds === DAY ? 3_600 : seconds ? 6 * 3_600 : Math.max(3_600, Math.ceil((to - from) / 48 / 3_600) * 3_600);
  const series = live02SalesSeries(v.events, v.headers, { from: to - Math.floor((to - from) / bucket) * bucket, to, bucket });
  const any = A.sales + B.sales + A.recycles + B.recycles > 0;
  const hookCard = (strategy, x) => `<article class="hook-stat" data-hook="${strategy}">
    <h3><i class="swatch" style="background:${HOOK_COLOR[strategy]}"></i>${fmtHook(strategy)}</h3>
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
  return `<section id="hook-activity" class="panel analytics-panel" aria-labelledby="hooks-activity-title" data-period="${period}">${head}
    <p class="lede-s">Both hooks fund their trades from the same shared reserve. ${esc(periodText(period, from, to))}</p>
    ${totalFunding > 0n ? `<figure class="cap-token"><figcaption>pUSD drawn from the shared reserve <b>${amount(totalFunding, U)}</b></figcaption>
      <div class="cap-bar" role="img" aria-label="${esc(`Hook A ${amount(A.funding, U)}, Hook B ${amount(B.funding, U)}`)}">
        ${[['A', A.funding], ['B', B.funding]].filter(([, f]) => f > 0n).map(([s, f]) => `<span class="cap-seg" style="width:${share(f, totalFunding)}%;background:${HOOK_COLOR[s]}"
          tabindex="0" data-tip="${esc(`Hook ${s} · ${amount(f, U)} · ${share(f, totalFunding)}%`)}"></span>`).join('')}</div></figure>` : ''}
    <div class="grid2 hook-stats">${hookCard('A', A)}${hookCard('B', B)}</div>
    ${any ? `<figure class="chart-figure"><figcaption>Trades per ${bucket / 3600}-hour period</figcaption>
      <ul class="cap-legend chart-legend"><li><i class="swatch" style="background:${HOOK_COLOR.A}"></i>Hook A</li>
        <li><i class="swatch" style="background:${HOOK_COLOR.B}"></i>Hook B</li></ul>
      ${salesChart(series, bucket)}</figure>` : '<p class="empty-state">No trades or recycles in this period.</p>'}
    <details class="disclosure"><summary>Table view and method</summary>
      <div class="table-scroll"><table class="data-table"><thead><tr><th>Hook</th><th>Release</th><th>Trades</th><th>pUSD out</th>
        <th>pETH in</th><th>Fills</th><th>pUSD funded</th><th>Recycles</th></tr></thead><tbody>${rows}</tbody></table></div>
      <p class="note">From the hooks' <code>Routed</code>/<code>Sold</code> and <code>Recycled</code> events and the shard's
        <code>Funded</code> events, indexed from block ${int(v.startBlock)} to ${int(v.head.tip.number)}. Quote IDs are counted per hook
        address, so #2 on Hook A and #2 on Hook B are different trades. Recoveries and lapses emit no event and are not
        counted here; "Open now" is read from the shard at block ${int(v.head.tip.number)}.</p></details>
  </section>`;
}

function periodText(period, from, to) {
  const span = `${utc(BigInt(from)).slice(0, 16)} – ${utc(BigInt(to)).slice(0, 16)} UTC`;
  return period === 'all' ? `All indexed history: ${span}.` : `Last ${period === '24h' ? '24 hours' : '7 days'}: ${span}.`;
}

/** Physical pUSD and pETH held by the reserve over the chosen period, from the verified transfer reconstruction. */
export function renderReserveHistory(h, requested) {
  const v = h?.view;
  const period = chosenPeriod(v, requested);
  if (!period) return '';
  const r = v.reserve;
  const head = `<div class="live-section-heading"><h2 id="reserve-history-title">Reserve balances over time</h2></div>`;
  if (!r?.verified) {
    return `<section id="reserve-history" class="panel analytics-panel" aria-labelledby="reserve-history-title" data-verified="false">${head}
      <p class="note">Not shown: ${r?.error ? `the on-chain balance could not be read (${esc(r.error)})`
        : r && !r.matches ? `the balance rebuilt from transfers (${amount(r.reconstructed.funded, U)}, ${amount(r.reconstructed.counter, W)}) does not equal the on-chain balance at block ${int(r.atBlock)}`
        : 'the transfer history is incomplete'}. Balances are never estimated from incomplete history.</p></section>`;
  }
  const seconds = PERIODS.find(([id]) => id === period)[2];
  const to = v.head.tip.timestamp;
  const from = seconds ? to - seconds : v.startTime;
  const before = r.points.filter(p => p.timestamp < from).pop();
  const points = [...(before ? [{ ...before, timestamp: from }] : []), ...r.points.filter(p => p.timestamp >= from)];
  const table = r.points.filter(p => p.timestamp >= from).slice(-60).reverse().map(p => `<tr><td>${int(p.blockNumber)}</td>
    <td>${utc(BigInt(p.timestamp))}</td><td>${units(p.funded, U.decimals)}</td><td>${units(p.counter, W.decimals)}</td></tr>`).join('');
  return `<section id="reserve-history" class="panel analytics-panel" aria-labelledby="reserve-history-title" data-verified="true">${head}
    <p class="lede-s">Claims the reserve held after every block that changed them. Each token on its own scale; they are not added.</p>
    <div class="grid2"><figure class="chart-figure"><figcaption>pUSD <b>${amount(r.onchain.funded, U)}</b></figcaption>
      ${balanceChart(points, 'funded', U, from, to)}</figure>
      <figure class="chart-figure"><figcaption>pETH <b>${amount(r.onchain.counter, W)}</b></figcaption>
      ${balanceChart(points, 'counter', W, from, to)}</figure></div>
    <details class="disclosure"><summary>Table view and method</summary>
      <p class="note">Rebuilt from every ERC-6909 transfer into and out of the shard since block ${int(v.startBlock)}. Accepted
        because the rebuilt balances equal <code>balanceOf</code> on the PoolManager at block ${int(r.atBlock)} exactly, with no
        missing blocks. Committed capital and utilization over time are not shown: settlements by recovery or lapse emit no
        event, so they cannot be rebuilt from logs.</p>
      <div class="table-scroll"><table class="data-table"><thead><tr><th>Block</th><th>Time</th><th>pUSD</th><th>pETH</th></tr></thead>
        <tbody>${table}</tbody></table></div></details>
  </section>`;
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
    <button type="button" class="btn btn-secondary" id="history-reset" data-armed="${resetArmedUntil > now}">${resetArmedUntil > now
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
