import { LOT_TENURE } from '../../../sdk/src/live02-maturity.ts';
import { eligibleWithdrawalFraction, planLive02ClaimConversion, planLive02Deposit } from '../../../sdk/src/live02-lp-portfolio.ts';
import { esc } from '../lib/render.js';
import { int, units, utc } from '../lib/num.js';
import { deployment, explorer, releaseLabel } from './deployments.js';
import { renderMessage } from './messages.js';
import { banner, coin, dayClock, hookTag, icon, tokenIcon, tokenPill } from './ui.js';
import { bindDialog, dialogHead, SHOW_ON } from './dialogs.js';

const { funded, counter } = deployment.tokens;
const TOKENS = { funded, counter };
const MIN_VALUE = BigInt(deployment.params.minValue);
const row = (label, html) => `<div class="kv-row"><dt>${label}</dt><dd>${html}</dd></div>`;
const amount = (raw, token) => `${units(raw, token.decimals)} ${token.symbol}`;
const pair = (a0, a1) => `${amount(a0, funded)} · ${amount(a1, counter)}`;
const txLink = (hash, text) => `<a href="${explorer}/tx/${esc(hash)}" target="_blank" rel="noopener noreferrer">${esc(text)}</a>`;

/** A raw amount cut to `places` decimals for compact tiles; the exact value stays in the title and the breakdowns. */
export function compact(raw, token, places = token.decimals > 6 ? 4 : 2) {
  const step = 10n ** BigInt(token.decimals - places);
  const cut = raw / step * step;
  return `<span title="${esc(amount(raw, token))}">${cut === raw ? '' : '≈'}${units(cut, token.decimals)} ${token.symbol}</span>`;
}

const reasonText = {
  'unexpired-lots': 'deposits younger than 24 hours of block time hold a value floor',
  'open-commitments': 'part of your capital funds open trades until they settle',
  'queued-exit-locks': 'queued exits lock part of the balance',
};
const tileStatus = { withdrawable: 'All unlocked', 'partially-withdrawable': 'Partly', 'not-withdrawable': 'Not yet',
  'nothing-unlocked': 'Nothing unlocked' };
const statusText = {
  withdrawable: ['tag-ok', 'Fully withdrawable now · unlocked balance only'],
  'partially-withdrawable': ['tag-warn', 'Partially withdrawable now'],
  'not-withdrawable': ['tag-warn', 'Not withdrawable now'],
  'nothing-unlocked': ['tag', 'No unlocked balance'],
};

/** Whole seconds as d/h/min/s. */
export function duration(seconds) {
  if (seconds <= 0n) return '0 s';
  const parts = [[86_400n, 'd'], [3_600n, 'h'], [60n, 'min'], [1n, 's']];
  const out = [];
  let left = seconds;
  for (const [size, unit] of parts) {
    if (left >= size) {
      out.push(`${left / size} ${unit}`);
      left %= size;
    }
  }
  return out.join(' ');
}

/** Percentage with up to four decimals -> parts per million. */
export function percentToPpm(value) {
  if (!/^\d{1,3}(\.\d{1,4})?$/.test(value)) throw Error('Enter a percentage with at most four decimal places.');
  const [whole, fraction = ''] = value.split('.');
  const ppm = BigInt(whole) * 10_000n + BigInt(fraction.padEnd(4, '0'));
  if (ppm <= 0n || ppm > 1_000_000n) throw Error('Choose a withdrawal from 0.0001% to 100%.');
  return ppm;
}

/**
 * The block time countdowns are measured from: the newest verified block the page has seen (the portfolio snapshot or a
 * later wallet snapshot), never the device clock.
 */
export function blockClock(portfolio, ...later) {
  let at = { blockNumber: portfolio.block.number, timestamp: portfolio.block.timestamp };
  for (const snapshot of later) {
    if (snapshot?.timestamp > at.timestamp) at = { blockNumber: snapshot.blockNumber, timestamp: snapshot.timestamp };
  }
  return at;
}

// ------------------------------------------------------------------ capital allocation figure

// The UX-05 chart series (validated with the dataviz checker on #1A1116): unlocked rose, committed iris, queued exit amber,
// leaver payment jade. Every part is also named with its amount in the list beside the bar.
const PARTS = [
  ['unlocked', 'Unlocked', '#DD5E93'], ['queuedExit', 'Queued exit', '#BC7E12'],
  ['committed', 'Committed to open trades', '#8473E0'], ['owed', 'Leaver payment, unclaimed', '#1E9E76'],
];

const share = (part, total) => total > 0n ? Number(part * 10_000n / total) / 100 : 0;

/**
 * One thin segmented bar per token, its parts listed beside it, plus a separate bar for the maturity hold. The parts of
 * a token add up to its position. The maturity hold is a portion of "Unlocked" (it overlaps), so it is drawn on its own
 * row on the same scale, starting where "Unlocked" starts, and is never added to anything.
 */
export function renderCapital(p) {
  const tokens = [['funded', p.capital.funded], ['counter', { ...p.capital.counter, committed: 0n }]];
  const bars = tokens.map(([key, parts]) => {
    const token = TOKENS[key];
    const total = parts.total;
    const present = PARTS.filter(([id]) => parts[id] > 0n);
    const label = present.map(([id, name]) => `${name} ${units(parts[id], token.decimals)} ${token.symbol} (${share(parts[id], total)}%)`).join(', ');
    return `<figure class="cap-token" data-token="${key}"><figcaption><span style="display:inline-flex;gap:8px;align-items:center">${tokenIcon(token.symbol, true)}${token.symbol} <b>${amount(total, token)}</b></span></figcaption>
      ${total > 0n ? `<div class="cap-bar" role="img" aria-label="${esc(`${token.symbol}: ${label}`)}">${present.map(([id, name, color]) =>
        `<span class="cap-seg" style="width:${share(parts[id], total)}%;background:${color}" title="${esc(`${name} · ${amount(parts[id], token)} · ${share(parts[id], total)}%`)}"></span>`).join('')}</div>
      <ul class="cap-legend">${present.map(([id, name, color]) => `<li><i class="swatch" style="background:${color}"></i>${name}
        <b>${amount(parts[id], token)}</b> <small>${share(parts[id], total)}%</small></li>`).join('')}</ul>`
        : `<p class="note">No ${token.symbol} in the reserve.</p>`}</figure>`;
  }).join('');
  // The maturity hold is a portion of "Unlocked" (it overlaps), so it sits in its own well, hatched, on the same scale.
  const holds = tokens.map(([key, parts]) => {
    const token = TOKENS[key];
    const held = p.withdrawal.maturityRestricted[key];
    const now = p.withdrawal.instant?.[key] ?? 0n;
    if (held <= 0n) return '';
    return `<div class="hold-row" style="margin-top:10px"><div class="cap-bar cap-overlay" role="img" aria-label="Of the unlocked ${token.symbol}: ${
      units(now, token.decimals)} withdrawable now, ${units(held, token.decimals)} held by maturity">
        <span class="cap-seg cap-now" style="width:${share(now, parts.total)}%" title="Withdrawable now · ${esc(amount(now, token))}"></span>
        <span class="cap-seg cap-held" style="width:${share(held, parts.total)}%" title="Held by maturity · ${esc(amount(held, token))}"></span></div>
      <ul class="cap-legend"><li><i class="swatch cap-now"></i>Withdrawable now <b>${amount(now, token)}</b></li>
        <li><i class="swatch cap-held"></i>Held by maturity <b>${amount(held, token)}</b> <small>part of Unlocked, not added</small></li></ul></div>`;
  }).join('');
  return `${bars}${holds ? `<div class="well hold-well"><div class="hold-title">${icon.lock}<h3 style="font-size:13.5px">Maturity hold</h3>
      <span class="faint" style="font-size:12px">part of Unlocked · not added</span></div>${holds}
      <p class="note">Each deposit keeps a value floor, measured at the fixed admission reference, until it is 24 hours old in block
        time; the hold shrinks as deposits mature. The amounts are the simulated withdrawal at the snapshot block.</p></div>` : ''}`;
}

// ------------------------------------------------------------------ portfolio

function valuationNote(p) {
  const v = p.valuation;
  if (v.status === 'priced') {
    return `pUSD-equivalent at the oracle reference mid of block ${int(p.block.number)} (uncertainty ${v.oracle.uncertaintyPips} pips,
      valid until ${utc(v.oracle.validUntil)}).`;
  }
  return v.status === 'reference-invalid'
    ? 'No combined value: the price reference at this block is out of date or too uncertain, so the adapter does not offer one. Token amounts are unaffected.'
    : 'No combined value: the price reference could not be read. Token amounts are unaffected.';
}

function tile(label, value, sub = '', attrs = '') {
  return `<div class="stat-tile" ${attrs}><span class="stat-label">${label}</span><span class="stat-value">${value}</span>${sub ? `<span class="stat-sub">${sub}</span>` : ''}</div>`;
}

function renderLots(p, at) {
  const lots = p.lots.lots;
  if (!lots.length) return '<p class="note">No deposits found for this account since the deployment.</p>';
  const cards = [...lots].reverse().map((lot, i) => {
    const mature = at.timestamp >= lot.maturesAt;
    const left = mature ? 0n : lot.maturesAt - at.timestamp;
    return `<div class="lot" data-lot="${esc(lot.transactionHash)}" data-mature="${mature}">
      <div class="lot-head"><div><h3>Deposit ${lots.length - i}</h3><div class="num" style="font-size:13.5px">${pair(lot.funded, lot.counter)}</div>
        <small>Deposited ${dayClock(lot.depositedAt)} · ${txLink(lot.transactionHash, `block ${int(lot.blockNumber)}`)}</small></div>
        ${mature ? '<span class="tag tag-ok">Mature</span>' : `<span class="tag tag-warn" data-label="Remaining">${esc(duration(left))} left</span>`}</div>
      <div class="bar" role="progressbar" aria-label="Maturity of the block ${lot.blockNumber} deposit" aria-valuemin="0" aria-valuemax="${LOT_TENURE}"
        aria-valuenow="${LOT_TENURE - left}" title="Matures ${utc(lot.maturesAt)}"><i style="width:${Number((LOT_TENURE - left) * 1000n / LOT_TENURE) / 10}%"></i></div></div>`;
  }).join('');
  return `${cards}
    <p class="note" style="margin-top:14px">Countdowns as of block ${int(at.blockNumber)} (${utc(at.timestamp)}). Each deposit is held for 86,400 s of
    block time from its own block. ${p.lots.verified ? 'The unexpired lots reproduce the shard’s own floor at the snapshot block.'
    : '<strong>The lot list could not be cross-checked against the shard’s floor;</strong> treat it as indicative.'}</p>
    <p class="note">A matured deposit no longer holds a floor. That does not make it withdrawable: capital funding open trades stays in
      place until they settle, and settlement can return pETH in kind.</p>`;
}

function renderExposures(p, at, ready) {
  const { items, verified, committed } = p.exposures;
  if (committed === 0n) return '<p class="note">None of your capital funds an open trade.</p>';
  const cards = items.map(e => {
    const expired = at.timestamp > e.deadline;
    const action = e.state === 'filled' ? 'recover' : 'lapse';
    // Label and amount on one line; state and in-kind detail on full-width lines below, so long 18-decimal amounts never
    // squeeze the hook label into a narrow column.
    return `<li data-exposure="${esc(`${e.hookAddress.toLowerCase()}:${e.quoteId}`)}">
      <div class="exposure-head"><strong>${e.release ? `${hookTag(e.hook)} <span class="faint">${releaseLabel[e.release]}</span>` : 'Unknown hook'} · #${e.quoteId}</strong>
        <span class="exposure-part">${amount(e.part, funded)} committed</span></div>
      <small>${e.state === 'filled' ? 'Filled' : 'Reserved'} · ${expired ? 'deadline passed' : `settles or expires in ${esc(duration(e.deadline - at.timestamp))}`}</small>
      <small>${e.state === 'filled' ? `In kind now: ${amount(e.inKind.counter, counter)}` : `Returns ${amount(e.inKind.funded, funded)} if it lapses`}</small>
      ${expired && e.release ? `<button class="btn btn-secondary btn-sm" data-lp-settle="${action}" data-release="${e.release}" data-hook="${e.hook}"
        data-quote="${e.quoteId}" ${ready ? '' : 'disabled'}>${action === 'recover' ? 'Recover in kind' : 'Release reservation'}</button>` : ''}</li>`;
  }).join('');
  return `<ul class="activity-list exposure-list">${cards}</ul>
    <p class="note">${verified ? `These parts add up to your committed ${amount(committed, funded)}.`
      : `<strong>Only ${amount(items.reduce((s, e) => s + e.part, 0n), funded)} of the committed ${amount(committed, funded)} could be matched to
        commitments.</strong> The rest is still committed; the list is retried at the next refresh.`}
      In-kind amounts are your share of each pool now, rounded down; the final split can differ by one raw unit.</p>`;
}

function signed(raw, token) {
  return `${units(raw, token.decimals, { signed: true })} ${token.symbol}`;
}

function renderEarnings(p) {
  const s = p.settlement;
  const h = p.history;
  let settlement;
  if (s.status === 'verified') {
    const conversion = s.net.funded < 0n && s.net.counter > 0n;
    settlement = `<b data-settlement>${signed(s.net.funded, funded)} · ${signed(s.net.counter, counter)}</b>
      <small>Net over blocks ${int(h.fromBlock)}–${int(h.toBlock)} for this address in the shared reserve: your current balances plus everything
        the reserve paid you, minus everything you deposited. Open trades count at the pUSD they took.${conversion
        ? ' Less pUSD with more pETH can come from trades recovered in kind: pUSD exchanged for pETH, not necessarily a loss.' : ''}</small>`;
  } else if (s.status === 'incomplete') {
    settlement = `Not shown <small>Part of the history could not be read (${h.gaps.length ? `blocks ${h.gaps.map(g => `${int(g.fromBlock)}–${int(g.toBlock)}`).join(', ')}`
      : 'a block changed or was unavailable'}). An incomplete history would give a wrong result, so none is shown. Retried at the next refresh.</small>`;
  } else {
    settlement = 'Not supported <small>This reserve lends; lending changes balances without events this app reads.</small>';
  }
  const history = [...h.deposits.map(d => ({ ...d, label: 'Deposit', text: pair(d.funded, d.counter) })),
    ...h.payouts.map(x => ({ ...x, label: x.kind === 'withdrawal' ? 'Withdrawal paid' : x.kind === 'displaced' ? 'Displacement paid' : 'Payment (queued exit or leaver claim)',
      text: amount(x.amount, TOKENS[x.token]) }))].sort((a, b) => Number(b.blockNumber - a.blockNumber));
  return `<dl class="kv earnings">
    ${row('Trading settlement result', settlement)}
    ${row('Change in market value', 'Not computed <small>It needs the price at each deposit, payout and settlement. The app reads only the current reference.</small>')}
    ${row('Lending income', `None <small>Lending is inactive on this deployment: the reserve has no lending sleeve (read at block ${int(p.block.number)}).</small>`)}
    ${row('Research results', 'Not realized <small>The returns in <a href="#research">Research</a> come from simulations, not from this account.</small>')}
  </dl>
  <details class="disclosure" id="lp-history"><summary>Deposits and payouts (${history.length})</summary>
    ${history.length ? `<ul class="activity-list">${history.map(e => `<li><div><strong>${e.label}</strong><small>${txLink(e.transactionHash, `Block ${int(e.blockNumber)}`)}</small></div><div>${e.text}</div></li>`).join('')}</ul>`
      : '<p class="note">None found.</p>'}
    <p class="note">${h.complete ? 'Complete' : 'Incomplete'} scan of blocks ${int(h.fromBlock)}–${int(h.toBlock)} in ${int(h.requests)} log requests.
      Settlement payouts have no per-account event, which is why the result above is a net figure rather than a list.</p></details>`;
}

/**
 * The LP portfolio: one verified snapshot (`p`, from getLive02LpPortfolio) for every amount. Countdowns use `clock`, the
 * newest verified block seen, when it is newer than the snapshot. `ready` enables in-kind recovery of expired exposures.
 */
export function renderLp(p, clock, { ready = false, stale = null } = {}) {
  if (!p) return `<div aria-busy="true" aria-label="Reading LP maturity and balances"><p class="sr">Reading LP maturity and balances…</p><div class="row row-lp">
    <section class="glass skeleton-card" style="min-height:290px"><div class="skel" style="width:40%;height:12px"></div><div class="skel" style="width:70%;height:44px;margin-top:18px"></div></section>
    <section class="glass skeleton-card"><div class="skel" style="width:30%;height:12px"></div><div class="skel" style="height:120px;margin-top:18px;border-radius:12px"></div></section></div></div>
    <p class="note">Reading LP maturity and balances…</p>`;
  if (p.error) return banner('bad', icon.cloudoff, 'LP balances are unavailable', `Retrying automatically. ${renderMessage(typeof p.error === 'string' ? p.error : '')}`);
  const at = blockClock(p, clock);
  const { position } = p;
  const staleNote = stale ? `<div class="lp-stale">${banner('warn', icon.clock, 'Showing the last verified snapshot', `Showing the last verified snapshot, block ${int(p.block.number)}. The latest read failed: ${renderMessage(stale)}`)}</div>` : '';
  if (position.index === 0n && p.capital.funded.total === 0n && p.capital.counter.total === 0n) {
    return `${staleNote}<section class="empty-state" data-lp-state="new">${coin()}<h2>No liquidity yet</h2>
      <p>This account has no LP position in the shared reserve. Deposit at least 1,000 pUSD (or the equivalent in pETH at the fixed
      admission reference) to fund trades on both hooks. Each deposit is held for 24 hours of block time.</p>
      <button type="button" class="btn btn-primary" data-lp-open="deposit">${icon.deposit}Deposit liquidity</button>
      <p class="note lp-snapshot">Checked at block <a href="${explorer}/block/${p.block.number}" target="_blank" rel="noopener noreferrer">${int(p.block.number)}</a> for this wallet.</p></section>
      ${p.history.deposits.length ? `<section class="panel" style="margin-top:20px"><h2>Earlier activity</h2>${renderEarnings(p)}</section>` : ''}`;
  }
  const w = p.withdrawal;
  const [tag, label] = statusText[w.status] ?? ['tag', w.simulationError ? 'Withdrawal check failed' : 'Unknown'];
  const value = p.valuation.position;
  const next = p.lots.lots.filter(lot => lot.maturesAt > at.timestamp).reduce((min, lot) => min === null || lot.maturesAt < min ? lot.maturesAt : min, null);
  const last = p.lots.lots.reduce((max, lot) => lot.maturesAt > max ? lot.maturesAt : max, 0n);
  const c = p.capital;
  const free = [c.funded.unlocked + c.funded.queuedExit, c.counter.unlocked + c.counter.queuedExit];
  const priced = p.valuation.status === 'priced';
  return `${staleNote}
    <div class="row row-lp">
      <section class="rose lp-hero" data-tile="position" aria-labelledby="lp-hero-title">${coin()}
        <div><div class="hero-title"><h2 id="lp-hero-title">Your liquidity</h2><span class="chip">${priced ? 'Oracle mid · valid' : 'No valid oracle mid'}</span></div>
          <p class="display">${value === null ? '<span aria-label="Combined value unavailable">—</span>' : compact(value, funded).replace(` ${funded.symbol}<`, '<')} <small>pUSD equiv.</small></p>
          <p class="hero-caption">${value === null ? 'Combined value unavailable. ' : `Worth ${compact(value, funded)} at the oracle reference. `}Free ${compact(free[0], funded)} + ${compact(free[1], counter)} · Committed ${compact(c.funded.committed, funded)}</p></div>
        <div class="rule hero-stats">
          <div data-tile="withdrawable"><span class="label">Withdrawable now</span><b>${w.instant ? `${compact(w.instant.funded, funded)} · ${compact(w.instant.counter, counter)}` : '—'}</b>
            <span class="label">${tileStatus[w.status] ?? label}</span></div>
          <div data-tile="maturity"><span class="label">Next maturity</span><b>${next === null ? 'All matured' : `in ${esc(duration(next - at.timestamp))}`}</b>
            <span class="label">${next === null ? (last ? `Last lot matured ${dayClock(last)}` : 'No deposits') : `at ${dayClock(next)} · block time`}</span></div>
          <div class="hero-actions"><button type="button" class="btn btn-plum btn-sm" data-lp-open="deposit">${icon.deposit}Deposit</button>
            <button type="button" class="btn btn-plum btn-sm" data-lp-open="withdraw">${icon.withdraw}Withdraw</button></div>
        </div></section>
      <section class="panel lp-alloc" aria-labelledby="lp-alloc-title"><div class="panel-head"><h2 id="lp-alloc-title">Capital allocation</h2>
        <span class="tag ${tag}" data-tile="status">${label}</span></div>
        <div class="cap-grid" style="margin-top:14px">${renderCapital(p)}</div></section>
    </div>
    <p class="note lp-snapshot">Verified snapshot: block <a href="${explorer}/block/${p.block.number}" target="_blank" rel="noopener noreferrer">${int(p.block.number)}</a>
      · ${utc(p.block.timestamp)}. Every amount on this page is from this block. ${valuationNote(p)} The fixed admission reference (1 pETH = 3,000 pUSD) is used only for deposit minimums and the
      maturity floor; it is not a market price.</p>
    <div class="row row-3">
      <section class="panel" aria-labelledby="lots-title"><div class="panel-head"><h2 id="lots-title">Deposit maturity</h2><span class="faint" style="font-size:12px">By block time · 24 h per deposit</span></div>
        ${renderLots(p, at)}</section>
      <section class="panel" data-tile="committed" aria-labelledby="exposures-title"><div class="panel-head"><h2 id="exposures-title">Open trades you fund</h2>
        <b class="num">${compact(c.funded.committed, funded)}</b></div>
        <p class="sr">Committed to open trades: ${amount(c.funded.committed, funded)}, ${p.exposures.items.length} open trade${p.exposures.items.length === 1 ? '' : 's'}.</p>
        ${renderExposures(p, at, ready)}</section>
      <section class="panel" aria-labelledby="results-title"><h2 id="results-title">Results</h2>${renderEarnings(p)}
        <p class="note">Per token, over the indexed blocks. Not a dollar profit and not an APY.</p></section>
    </div>
    <div class="page-details">
      <details class="disclosure" id="lp-limits"><summary>LP maturity and withdrawal</summary>
        <dl class="kv">
          ${row('Status', `<span class="tag ${tag}">${label}</span>`)}
          ${w.reasons?.length ? row('Limited by', esc(w.reasons.map(r => reasonText[r] ?? r).join('; '))) : ''}
          ${w.instant ? row(`Instant redeem at block ${int(p.block.number)}`, pair(w.instant.funded, w.instant.counter)) +
            row('Unlocked balance', pair(w.unlocked.funded, w.unlocked.counter)) : ''}
          ${w.simulationError ? row('Withdrawal simulation', renderMessage(`Withdrawal simulation failed: ${w.simulationError}`)) : ''}
          ${p.lots.floor > 0n ? row('Maturity floor', `${amount(p.lots.floor / 10n ** 18n, funded)} at the fixed admission reference`) : ''}
          ${row('All lots mature', last <= at.timestamp ? 'Now' : `${utc(last)} · in ${esc(duration(last - at.timestamp))}`)}
        </dl>
        <div class="lp-why"><p><strong>Maturity</strong> is a holding period. Each deposit keeps a value floor for 24 hours of block time so that an LP who can
          predict trades cannot deposit just before them and leave at once. The floor ends on its own.</p>
          <p><strong>Commitments</strong> are capital that funds a trader's open trade. It returns when the trade is recycled, recovered in kind
          after its deadline, or lapses. It can return as pETH. Maturity does not release it.</p></div></details>
    </div>`;
}

// ------------------------------------------------------------------ guided deposit

const STEP_TEXT = {
  'approve-gateway': (a, t) => [`Allow the claim converter to take ${amount(a, t)}`, 'ERC-20 approve to the ClaimGateway, exact amount'],
  'mint-claims': (a, t) => [`Convert ${amount(a, t)} into reserve claims`, 'ClaimGateway.mintClaims: ERC-20 tokens to ERC-6909 claims'],
  'approve-claims': (a, t) => [`Allow the reserve to take ${amount(a, t)} claims`, 'ERC-6909 approve on the PoolManager to the shard, exact amount'],
  deposit: () => ['Deposit into the shared reserve', 'RuleXShard.deposit(pUSD, pETH): creates a lot held for 86,400 s'],
  verify: () => ['Check your new position and maturity', 'Reads Deposited logs and lotFloor at a new snapshot'],
};
export const depositStepKey = step => `${step.action}:${step.token ?? ''}`;

/**
 * Progress rows for a guided deposit. Rows come from the plan (what the wallet still needs) plus the steps this flow
 * already confirmed (`done`), so a step stays visible after the chain no longer needs it. States: `done` (confirmed in
 * this flow), `ready` (already satisfied before), `next` (the next wallet request), `pending`.
 */
export function depositProgress(plan, done = {}, deposited = null, verified = false) {
  if (!plan || plan.status === 'empty') return [];
  const order = [];
  for (const token of ['funded', 'counter']) for (const action of ['approve-gateway', 'mint-claims', 'approve-claims']) order.push(`${action}:${token}`);
  order.push('deposit:', 'verify:');
  const byKey = new Map(plan.steps.map(step => [depositStepKey(step), step]));
  let nextSeen = false;
  return order.flatMap(key => {
    const [action, token] = key.split(':');
    // Once deposited, the claims are spent and a fresh plan would list steps again: show only what this flow confirmed.
    const step = deposited ? null : byKey.get(key);
    if (!step && !done[key] && key !== 'verify:' && !(key === 'deposit:' && deposited)) return [];
    let status;
    if (key === 'verify:') status = verified ? 'done' : deposited ? 'next' : 'pending';
    else if (deposited) status = 'done';
    else if (done[key] && !step?.required) status = 'done';
    else if (step && !step.required) status = 'ready';
    else if (!nextSeen && plan.status === 'ready') { status = 'next'; nextSeen = true; }
    else status = 'pending';
    const tokenObj = token ? TOKENS[token] : null;
    const [label, detail] = STEP_TEXT[action](step?.amount ?? done[key]?.amount ?? 0n, tokenObj);
    return [{ key, action, token: token || null, status, label, detail, hash: done[key]?.hash ?? null, intent: step?.intent ?? null }];
  });
}

const progressText = { done: 'Done', ready: 'Already in place', next: 'Next', pending: '' };

/** The four-step bar of the deposit dialog: Amount, Approvals, Review, Confirmed (Design 08). */
function depositBar(stage) {
  return ['Amount', 'Approvals', 'Review', 'Confirmed'].map((label, i) => `<li data-state="${i < stage ? 'done' : i === stage ? 'current' : 'next'}">${i < stage ? '✓ ' : ''}${label}</li>`).join('');
}

// ------------------------------------------------------------------ withdrawal

/** Withdraw-panel figures from the snapshot; nothing here is computed from frontend assumptions except labels. */
export function renderWithdrawSummary(p, at) {
  if (!p || p.error) return '';
  const w = p.withdrawal;
  const c = p.capital;
  const heldUntil = p.lots.lots.filter(lot => lot.maturesAt > at.timestamp).reduce((max, lot) => lot.maturesAt > max ? lot.maturesAt : max, 0n);
  const earliest = p.exposures.items.reduce((min, e) => min === null || e.deadline < min ? e.deadline : min, null);
  return `<dl class="kv withdraw-summary">
    ${row('Free balance', pair(c.funded.unlocked + c.funded.queuedExit, c.counter.unlocked + c.counter.queuedExit))}
    ${row('Eligible to withdraw now', w.instant ? `<b>${pair(w.instant.funded, w.instant.counter)}</b>` : 'Unavailable')}
    ${w.maturityRestricted.funded + w.maturityRestricted.counter > 0n ? row('Held by maturity',
      `${pair(w.maturityRestricted.funded, w.maturityRestricted.counter)}<small>part of the free balance, until ${utc(heldUntil)} (block time)</small>`) : ''}
    ${c.funded.committed > 0n ? row('Unavailable: funds open trades', `${amount(c.funded.committed, funded)}<small>${earliest === null ? ''
      : `earliest deadline ${utc(earliest)}; `}returns when each trade settles, possibly as pETH</small>`) : ''}
    ${c.funded.queuedExit + c.counter.queuedExit > 0n ? row('Locked in queued exits', pair(c.funded.queuedExit, c.counter.queuedExit)) : ''}
    ${c.funded.owed + c.counter.owed > 0n ? row('Leaver payment, unclaimed', `${pair(c.funded.owed, c.counter.owed)}<small>claimed with the shard's claimOwed; not offered in this app</small>`) : ''}
    ${row('Transactions', `1 to withdraw (paid as ERC-6909 claims), then 1–2 per token to turn claims back into tokens.
      <small>Each pays gas in Sepolia ETH; your balance is ${units(p.wallet.eth, 18)} ETH. The exact estimate is shown at review.</small>`)}
  </dl>`;
}

/** Why nothing (or only part) can be withdrawn, in plain words, from the simulated amounts and the snapshot. */
export function withdrawExplanation(p, at) {
  if (!p || p.error) return '';
  const w = p.withdrawal;
  if (w.simulationError) return renderMessage(`Withdrawal simulation failed: ${w.simulationError}`);
  if (p.position.index === 0n) return 'This account has no LP position, so there is nothing to withdraw.';
  if (w.status === 'withdrawable') return '';
  const lot = p.lots.lots.filter(l => l.maturesAt > at.timestamp).reduce((max, l) => l.maturesAt > max ? l.maturesAt : max, 0n);
  const parts = [];
  if (w.reasons.includes('unexpired-lots')) parts.push(`Deposits younger than 24 hours hold a value floor until ${lot ? utc(lot) : 'they mature'} (block time).`);
  if (w.reasons.includes('open-commitments')) parts.push(`${amount(p.capital.funded.committed, funded)} funds open trades and returns only when they settle.`);
  if (w.reasons.includes('queued-exit-locks')) parts.push('A queued exit locks part of the balance until it completes.');
  if (w.status === 'nothing-unlocked') parts.push('No unlocked balance remains.');
  return `${w.status === 'partially-withdrawable' ? 'Only part of your free balance can be withdrawn now.' : 'Nothing can be withdrawn yet.'} ${parts.join(' ')}`;
}

// ------------------------------------------------------------------ storage of an unfinished deposit

/** Unfinished deposits are remembered per chain and account: the amounts and the steps confirmed, never keys or signatures. */
export const draftKey = (chainId, account) => `porkfolio-lp-deposit-v1:${chainId}:${account.toLowerCase()}`;
export function loadDraft(storage, chainId, account) {
  try {
    const value = JSON.parse(storage.getItem(draftKey(chainId, account)) ?? 'null');
    if (!value || typeof value.funded !== 'string' || typeof value.counter !== 'string') return null;
    return { funded: value.funded, counter: value.counter, done: value.done ?? {}, deposit: value.deposit ?? null };
  } catch {
    return null;
  }
}
export function saveDraft(storage, chainId, account, draft) {
  try {
    if (draft) storage.setItem(draftKey(chainId, account), JSON.stringify(draft, (_, v) => typeof v === 'bigint' ? v.toString() : v));
    else storage.removeItem(draftKey(chainId, account));
  } catch {
    // The flow still works without storage; it just cannot resume after a reload.
  }
}

// ------------------------------------------------------------------ mount

/**
 * The Liquidity page: portfolio, guided deposit, withdrawal and claim conversion. Every wallet request is one
 * transaction prepared through the shared transaction manager (`guide.run`): preflight with re-verified contracts and an
 * exact simulation, review inside this page, an explicit wallet confirmation and a verified receipt. Nothing is signed
 * or sent automatically; the next step appears only after the previous receipt was verified and balances re-read.
 */
export function mountLp(root, { data, wallet, parseAmount, guide, preview, settle, refresh, storage = globalThis.localStorage }) {
  root.innerHTML = `<div class="page-head"><div><h1 id="lp-title">Liquidity</h1>
      <p>Your share of the reserve that funds both hooks. Each deposit is held for 24 hours of block time.</p></div>
      <div class="head-actions"><button type="button" class="btn btn-secondary btn-sm" data-lp-open="deposit" id="lp-resume" hidden>${icon.deposit}Resume deposit</button>
        <button class="btn btn-secondary btn-sm" id="lp-refresh" type="button">${icon.refresh}Refresh balances</button></div></div>
    <p class="note" id="lp-status" role="status"></p>
    <div id="lp-position"></div>
    <div class="note lp-message" id="lp-message" role="status"></div>
    <dialog class="flow-dialog lp-action" id="deposit-panel" aria-labelledby="deposit-title">${dialogHead('deposit-title', 'Deposit liquidity')}
      <ol class="steps" id="lp-deposit-progress" aria-label="Deposit progress"></ol>
      <p class="lp-connect"><a href="#wallet">Connect a Sepolia wallet</a> to deposit.</p>
      <form id="lp-deposit" class="wallet-form" hidden>
        <fieldset class="lp-assets"><legend class="sr">Assets</legend><span class="seg">
          <label class="seg-check"><input type="checkbox" name="use-funded" checked> pUSD</label>
          <label class="seg-check"><input type="checkbox" name="use-counter"> pETH</label></span></fieldset>
        <div class="field lp-asset-field" data-asset="funded"><div class="field-row"><label class="label" for="lp-funded">pUSD amount</label><span class="label" data-wallet-balance="funded"></span></div>
          <div class="field-row"><input id="lp-funded" class="amount" name="funded" inputmode="decimal" autocomplete="off" maxlength="40" value="0">${tokenPill('pUSD')}</div></div>
        <div class="field lp-asset-field" data-asset="counter" hidden><div class="field-row"><label class="label" for="lp-counter">pETH amount</label><span class="label" data-wallet-balance="counter"></span></div>
          <div class="field-row"><input id="lp-counter" class="amount" name="counter" inputmode="decimal" autocomplete="off" maxlength="40" value="0">${tokenPill('pETH')}</div></div>
        <div id="lp-source"></div>
        <div id="lp-claims-hint"></div>
        <p class="note lp-hint">At least 1,000 pUSD in total, valued at the fixed admission reference (1 pETH = 3,000 pUSD; not a market
          price). The app works out which steps your wallet still needs and asks for each one separately.</p>
        <ol class="lp-steps guide-list" id="lp-steps"></ol>
        <div id="lp-deposit-receipt"></div>
        <div id="lp-deposit-tx" class="guide-transaction"></div>
        <p class="lp-disclosure">${icon.clock}<span>Each deposit is held for 24 hours of block time before it can be withdrawn. Capital that funds open
          trades returns only when they settle.</span></p>
        <div class="wallet-actions"><button class="btn btn-primary" type="submit" id="lp-deposit-next">Continue</button>
          <button class="btn btn-secondary" type="button" id="lp-deposit-cancel" hidden>Forget this deposit plan</button></div>
        <details class="disclosure"><summary>Steps and contracts</summary><div id="lp-deposit-advanced"></div></details>
      </form>
    </dialog>
    <dialog class="flow-dialog lp-action" id="withdraw-panel" aria-labelledby="withdraw-title">${dialogHead('withdraw-title', 'Withdraw liquidity')}
      <p class="lp-connect"><a href="#wallet">Connect a Sepolia wallet</a> to withdraw.</p>
      <form id="lp-withdraw" class="wallet-form" hidden>
        <div id="lp-withdrawable"></div>
        <p class="note" id="lp-withdraw-why"></p>
        <div class="share-presets" role="group" aria-label="Share of the eligible amount">
          ${[25, 50, 75, 100].map(n => `<button class="btn btn-secondary btn-sm" type="button" data-lp-share="${n}" aria-pressed="${n === 100}">${n}%</button>`).join('')}
          <label><span class="sr">Share of what you can withdraw now (%)</span><input name="percent" inputmode="decimal" maxlength="9" value="100" aria-describedby="lp-share-hint" placeholder="Custom %"></label></div>
        <p class="note" id="lp-share-hint" style="margin:-6px 0 0">Share of what you can withdraw now, from 0.0001 to 100%.</p>
        <div class="field"><div class="label">You receive (as claims)</div><p class="note" id="lp-withdraw-preview" role="status" style="font-size:14px;color:var(--text)"></p></div>
        <div id="lp-withdraw-receipt"></div>
        <div id="lp-withdraw-summary"></div>
        <div id="lp-withdraw-tx" class="guide-transaction"></div>
        <button class="btn btn-primary btn-wide" type="submit" id="lp-withdraw-review">Review withdrawal</button>
      </form>
    </dialog>
    <dialog class="flow-dialog lp-action" id="claims-panel" aria-labelledby="claims-title">${dialogHead('claims-title', 'Convert claims to tokens')}
      <p class="lp-connect"><a href="#wallet">Connect a Sepolia wallet</a> to convert claims.</p>
      <p class="note" style="margin:0 0 12px">Withdrawals pay ERC-6909 claims held in the Uniswap PoolManager. Converting them returns the ERC-20 tokens to your
        wallet. You can convert claims at any time, without withdrawing again.</p>
      <div id="lp-claims"></div><div id="lp-claims-tx" class="guide-transaction"></div>
    </dialog>`;
  const dialogs = Object.fromEntries(['deposit', 'withdraw', 'claims'].map(k => [k, bindDialog(root.querySelector(`#${k}-panel`))]));
  const lastStatus = {};
  const $ = id => root.querySelector(`#${id}`);
  const deposit = $('lp-deposit');
  const withdraw = $('lp-withdraw');
  let message = '';
  let rendered = {};
  let draft = null;
  let draftAccount = null;
  let withdrawPreview = null;
  let previewFlight = 0;
  let lastResult = {};

  const set = (id, html) => {
    if (rendered[id] === html) return;
    const open = [...$(id).querySelectorAll('details[open]')].map(d => d.id).filter(Boolean);
    $(id).innerHTML = rendered[id] = html;
    for (const d of open) $(id).querySelector(`#${d}`)?.setAttribute('open', '');
  };
  const connectedNow = () => {
    const { session } = wallet();
    return !!session.account && session.chainId === BigInt(deployment.chainId);
  };

  function amounts() {
    const value = (key) => {
      if (!deposit.elements[`use-${key}`].checked) return 0n;
      const input = deposit.elements[key].value.trim();
      return input === '' || /^0*(\.0*)?$/.test(input) ? 0n : parseAmount(input, TOKENS[key].decimals);
    };
    return [value('funded'), value('counter')];
  }

  // An unfinished deposit belongs to one account on one chain. Switching accounts restores only that account's plan.
  function syncDraft() {
    const { session } = wallet();
    const account = connectedNow() ? session.account.toLowerCase() : null;
    if (account === draftAccount) return;
    draftAccount = account;
    draft = account ? loadDraft(storage, deployment.chainId, account) : null;
    withdrawPreview = null;
    lastResult = {};
    // Another account's amounts are never carried over: restore this account's plan or start from an empty form.
    deposit.elements['use-funded'].checked = !draft || draft.funded !== '0';
    deposit.elements['use-counter'].checked = !!draft && draft.counter !== '0';
    deposit.elements.funded.value = draft?.funded ?? '0';
    deposit.elements.counter.value = draft?.counter ?? '0';
  }
  function persist() {
    if (draftAccount) saveDraft(storage, deployment.chainId, draftAccount, draft);
  }

  function depositState() {
    const d = data();
    const { session } = wallet();
    if (!connectedNow() || !d.wallet) return { plan: null };
    const [a0, a1] = amounts();
    const plan = planLive02Deposit(session.account, d.wallet, a0, a1, MIN_VALUE);
    const deposited = draft?.deposit ?? null;
    const verified = !!deposited && !!d.portfolio?.lots && d.portfolio.lots.verified &&
      d.portfolio.lots.lots.some(lot => lot.transactionHash.toLowerCase() === deposited.hash.toLowerCase());
    return { plan, deposited, verified, progress: depositProgress(plan, draft?.done ?? {}, deposited, verified) };
  }

  function renderDeposit(busy, tx) {
    for (const key of ['funded', 'counter']) deposit.querySelector(`[data-asset="${key}"]`).hidden = !deposit.elements[`use-${key}`].checked;
    const d = data();
    let steps = '';
    let button = 'Continue';
    let disabled = busy;
    let advanced = '';
    let hint = '';
    let source = '';
    let receipt = '';
    // Deposit stage for the step bar: 0 amount, 1 approvals, 2 review (the deposit itself is next), 4 confirmed.
    let stage = 0;
    if (d.wallet) for (const key of ['funded', 'counter']) {
      const t = TOKENS[key];
      deposit.querySelector(`[data-wallet-balance="${key}"]`).innerHTML = `Wallet ${units(d.wallet[key].balance, t.decimals)} ${t.symbol}${d.wallet[key].claims > 0n
        ? ` · claims ${units(d.wallet[key].claims, t.decimals)}` : ''} · <button type="button" class="field-max" data-lp-max="${key}">Max</button>`;
    }
    if (d.wallet) {
      const claims = ['funded', 'counter'].filter(k => d.wallet[k].claims > 0n);
      if (claims.length && !draft?.deposit) {
        hint = `<p class="note">You already hold ${claims.map(k => amount(d.wallet[k].claims, TOKENS[k])).join(' and ')} as claims. A deposit uses
          them first, so fewer steps are needed. <button class="btn btn-secondary" type="button" data-lp-use-claims>Deposit my claims</button></p>`;
      }
    }
    try {
      const s = depositState();
      if (!s.plan) {
        steps = connectedNow() ? '<li>Reading your balances…</li>' : '';
        disabled = true;
      } else if (s.deposited) {
        steps = s.progress.map(stepRow).join('');
        const lot = d.portfolio?.lots?.lots.find(l => l.transactionHash.toLowerCase() === s.deposited.hash.toLowerCase());
        steps += `<li class="lp-result">${s.verified && lot
          ? `Verified at block ${int(d.portfolio.block.number)}: your deposit of ${pair(lot.funded, lot.counter)} is in the reserve. It is held until
            <strong>${utc(lot.maturesAt)}</strong> (block ${int(lot.blockNumber)} time + 86,400 s). ${txLink(s.deposited.hash, 'Receipt')}`
          : `Deposit confirmed in block ${int(BigInt(s.deposited.block))}. Checking the new position… ${txLink(s.deposited.hash, 'Receipt')}`}</li>`;
        button = 'Done';
        disabled = busy || !s.verified;
        stage = s.verified ? 4 : 3;
        if (s.verified && lot) receipt = `<div class="rose tx-receipt"><div class="tx-check">${icon.check}</div><h3>Deposit confirmed</h3>
          <p class="display num" style="font-size:28px;line-height:34px">${pair(lot.funded, lot.counter)}</p><p class="muted" style="margin:4px 0 0">added to the shared reserve · matures ${dayClock(lot.maturesAt)}</p></div>`;
      } else if (s.plan.status === 'empty') {
        steps = '<li>Enter an amount to see the steps your wallet needs.</li>';
        disabled = true;
      } else {
        steps = s.progress.map(stepRow).join('');
        if (s.plan.status === 'below-minimum') {
          steps += `<li class="lp-error">${renderMessage('Deposits must be worth at least 1,000 pUSD at the reference price (1 pETH = 3,000 pUSD).')}</li>`;
          disabled = true;
        } else if (s.plan.status === 'insufficient-balance') {
          const { token, need, balance } = s.plan.shortfall;
          steps += `<li class="lp-error">Your wallet holds ${amount(balance, TOKENS[token])}, but this deposit needs ${amount(need, TOKENS[token])} more than your
            claims cover. Lower the amount or get test tokens in the <a href="#start">setup guide</a>.</li>`;
          disabled = true;
        } else {
          const next = s.progress.find(p => p.status === 'next');
          button = next ? `Continue: ${next.label}` : 'Continue';
          stage = next?.action === 'deposit' ? 2 : 1;
          // Where the deposit comes from, per token: claims already held are used first, then wallet tokens.
          source = ['funded', 'counter'].map(key => {
            const [a0, a1] = amounts();
            const want = key === 'funded' ? a0 : a1;
            if (want === 0n) return '';
            const t = TOKENS[key];
            const claims = d.wallet[key].claims < want ? d.wallet[key].claims : want;
            const wallet = want - claims;
            return `<div class="well" style="padding:14px 16px;margin-top:12px"><div class="label" style="margin-bottom:8px">Where the ${t.symbol} comes from</div>
              <div class="cap-bar" role="img" aria-label="${esc(`${amount(claims, t)} from claims you hold, ${amount(wallet, t)} from your wallet`)}">
                ${claims > 0n ? `<span class="cap-seg" style="width:${share(claims, want)}%;background:#8473E0"></span>` : ''}${wallet > 0n ? `<span class="cap-seg" style="width:${share(wallet, want)}%;background:#DD5E93"></span>` : ''}</div>
              <ul class="cap-legend"><li><i class="swatch" style="background:#8473E0"></i>Claims you already hold <b>${amount(claims, t)}</b></li>
                <li><i class="swatch" style="background:#DD5E93"></i>From wallet <b>${amount(wallet, t)}</b></li></ul></div>`;
          }).join('');
        }
        advanced = `<dl class="kv">${s.progress.filter(p => p.key !== 'verify:').map(p => row(esc(p.label), esc(p.detail))).join('')}
          ${row('Claim converter (ClaimGateway)', `<span class="mono">${deployment.contracts.gateway.address}</span>`)}
          ${row('Reserve (shard)', `<span class="mono">${deployment.contracts.shard.address}</span>`)}
          ${row('Claims ledger (PoolManager)', `<span class="mono">${deployment.poolManager.address}</span>`)}
          ${row('Wallet snapshot', `block ${int(d.wallet.blockNumber)}`)}</dl>
          <p class="note">Every approval is for the exact amount shown, never unlimited.</p>`;
      }
      if (draft && !s.deposited && (Object.keys(draft.done).length)) {
        steps = `<li class="lp-resume">Resuming your deposit: steps already confirmed are read back from the chain${d.wallet ? ` at block ${int(d.wallet.blockNumber)}` : ''}.
          Nothing was lost: unspent tokens and claims stay in your wallet.</li>${steps}`;
      }
    } catch (error) {
      steps = `<li class="lp-error">${renderMessage(error.message)}</li>`;
      disabled = true;
    }
    set('lp-claims-hint', hint);
    set('lp-deposit-progress', depositBar(stage));
    set('lp-source', source);
    set('lp-deposit-receipt', receipt);
    set('lp-steps', steps);
    set('lp-deposit-advanced', advanced);
    set('lp-deposit-tx', tx('deposit'));
    $('lp-deposit-next').textContent = button;
    $('lp-deposit-next').disabled = disabled;
    $('lp-deposit-cancel').hidden = !draft || busy;
  }

  function stepRow(step) {
    return `<li data-step="${step.action}" data-token="${step.token ?? ''}" data-status="${step.status}">
      <span class="guide-no" aria-hidden="true">${step.status === 'done' || step.status === 'ready' ? '✓' : ''}</span>
      <span>${esc(step.label)}${progressText[step.status] ? ` <span class="tag ${step.status === 'next' ? 'tag-warn' : 'tag-ok'}">${progressText[step.status]}</span>` : ''}
      ${step.hash ? ` ${txLink(step.hash, 'Receipt')}` : ''}</span></li>`;
  }

  function renderWithdraw(busy, tx, at) {
    const p = data().portfolio;
    const ok = p && !p.error;
    set('lp-withdraw-summary', ok ? renderWithdrawSummary(p, at) : '<p class="note">Reading your position…</p>');
    set('lp-withdrawable', ok && p.withdrawal.instant ? `<div class="well" style="padding:14px 16px;margin-bottom:4px"><div class="label">Withdrawable now · block ${int(p.block.number)}</div>
      <div style="display:flex;gap:18px;flex-wrap:wrap;margin-top:6px;font-size:18px;font-weight:580" class="num">
        <span style="display:inline-flex;gap:8px;align-items:center">${tokenIcon('pUSD', true)}${compact(p.withdrawal.instant.funded, funded)}</span>
        <span style="display:inline-flex;gap:8px;align-items:center">${tokenIcon('pETH', true)}${compact(p.withdrawal.instant.counter, counter)}</span></div></div>` : '');
    for (const button of withdraw.querySelectorAll('[data-lp-share]')) button.setAttribute('aria-pressed', String(withdraw.elements.percent.value.trim() === button.dataset.lpShare));
    $('lp-withdraw-why').innerHTML = ok ? withdrawExplanation(p, at) : '';
    const eligible = ok && p.withdrawal.instant && (p.withdrawal.instant.funded > 0n || p.withdrawal.instant.counter > 0n);
    for (const button of withdraw.querySelectorAll('[data-lp-share]')) button.disabled = busy || !eligible;
    withdraw.elements.percent.disabled = busy || !eligible;
    $('lp-withdraw-review').disabled = busy || !eligible;
    const r = lastResult.withdraw;
    set('lp-withdraw-receipt', r ? `<div class="rose tx-receipt"><div class="tx-check">${icon.check}</div><h3>Withdrawal complete</h3>
        <p class="num" style="font-size:22px;font-weight:560;margin:8px 0 0">${pair(r.funded, r.counter)}</p><p class="muted" style="margin:4px 0 12px">paid as claims · ${txLink(r.hash, 'receipt')}</p>
        <button type="button" class="btn btn-plum btn-sm" data-lp-open="claims">${icon.convert}Convert claims to tokens</button></div>` : '');
    const previewHtml = r ? `Withdrew ${pair(r.funded, r.counter)} as claims. ${txLink(r.hash, 'Receipt')} Convert them to tokens next.`
      : withdrawPreview?.error ? renderMessage(withdrawPreview.error)
      : withdrawPreview?.result ? `Estimated payout: <b>${pair(withdrawPreview.result.funded, withdrawPreview.result.counter)}</b> as claims
        (simulated at block ${int(withdrawPreview.result.blockNumber)}; the review simulates again).`
      : withdrawPreview?.loading ? 'Simulating the payout…' : '';
    set('lp-withdraw-preview', previewHtml);
    set('lp-withdraw-tx', tx('withdraw'));
  }

  function renderClaims(busy, tx) {
    const d = data();
    if (!connectedNow() || !d.wallet) { set('lp-claims', ''); set('lp-claims-tx', ''); return; }
    const { session } = wallet();
    const rows = ['funded', 'counter'].map(key => {
      const token = TOKENS[key];
      const held = d.wallet[key].claims;
      if (held === 0n) return `<div class="kv-row"><dt>${token.symbol} claims</dt><dd>None</dd></div>`;
      const plan = planLive02ClaimConversion(session.account, d.wallet, key, held);
      const needsApproval = plan.steps[0].required;
      return `<div class="kv-row" data-claims-token="${key}"><dt>${token.symbol} claims</dt><dd>${amount(held, token)}
        <ol class="lp-steps claim-steps">
          <li data-status="${needsApproval ? 'next' : 'ready'}">Allow the converter to burn ${amount(held, token)} claims
            <span class="tag ${needsApproval ? 'tag-warn' : 'tag-ok'}">${needsApproval ? 'Next' : 'Already in place'}</span></li>
          <li data-status="${needsApproval ? 'pending' : 'next'}">Convert to ${amount(held, token)}${needsApproval ? '' : ' <span class="tag tag-warn">Next</span>'}</li></ol>
        <button class="btn btn-secondary" data-lp-claims="${key}" data-claims-step="${needsApproval ? 'approve' : 'convert'}" ${busy ? 'disabled' : ''}>
          ${needsApproval ? `Approve conversion to ${token.symbol}` : `Convert to ${token.symbol}`}</button></dd></div>`;
    }).join('');
    const draftNote = draft && !draft.deposit && Object.keys(draft.done).length ? '<p class="note">You have an unfinished deposit. Converting its claims back to tokens is safe; the deposit plan will then ask to convert them again.</p>' : '';
    const done = lastResult.claims ? `<p class="note">Converted ${amount(lastResult.claims.amount, TOKENS[lastResult.claims.token])} back to tokens. ${txLink(lastResult.claims.hash, 'Receipt')}</p>` : '';
    set('lp-claims', `${draftNote}${done}<dl class="kv">${rows}</dl><p class="note">Wallet snapshot block ${int(d.wallet.blockNumber)}. Each approval is for the exact claim amount.</p>`);
    set('lp-claims-tx', tx('claims'));
  }

  function render() {
    syncDraft();
    const w = wallet();
    const { session, state, snapshot } = w;
    const d = data();
    const connected = connectedNow();
    const idle = state === 'idle';
    const busy = !connected || !idle;
    $('lp-status').innerHTML = !session.account ? ''
      : !connected ? 'Switch to Ethereum Sepolia to manage liquidity.'
      : !idle && !w.guidedHere ? 'A transaction is in review or pending in Wallet. LP actions resume once it settles.'
      : d.walletError ? renderMessage('Wallet balances are unavailable because the RPC could not be reached.') : '';
    for (const hint of root.querySelectorAll('.lp-connect')) hint.hidden = connected;
    deposit.hidden = withdraw.hidden = !connected;
    $('lp-refresh').hidden = !connected;
    const portfolio = d.portfolio;
    const at = portfolio && !portfolio.error ? blockClock(portfolio, snapshot, d.wallet) : null;
    set('lp-position', connected ? renderLp(portfolio, at, { ready: !busy, stale: d.portfolioError })
      : '<div class="empty-state"><h3>View your balances</h3><p>Connect your wallet to see deposits, earnings and withdrawal eligibility.</p><a class="btn btn-primary" href="#wallet">Open wallet</a></div>');
    const tx = owner => w.guidedOwner === owner ? w.txView : '';
    renderDeposit(busy, tx);
    renderWithdraw(busy, tx, at ?? { timestamp: 0n });
    renderClaims(busy, tx);
    $('lp-message').innerHTML = renderMessage(message);
    $('lp-resume').hidden = !draft || !!draft.deposit || dialogs.deposit.isOpen;
    // A guided request brings its dialog forward when it starts or reaches a result, even after the user closed it.
    for (const owner of ['deposit', 'withdraw', 'claims']) {
      const status = w.guidedOwner === owner ? state : 'idle';
      if (status !== (lastStatus[owner] ?? 'idle') && SHOW_ON.has(status)) dialogs[owner].open();
      lastStatus[owner] = status;
      dialogs[owner].keepFocus();
    }
  }

  function run(owner, build) {
    try {
      message = '';
      const intent = build();
      if (!intent) throw Error('Nothing to do for these amounts.');
      guide.run(owner, intent);
    } catch (error) {
      message = error.message;
    }
    render();
  }

  deposit.addEventListener('input', event => {
    message = '';
    if (event.target.name === 'funded' || event.target.name === 'counter' || event.target.name?.startsWith('use-')) {
      // Changing the amounts starts a new plan; confirmed approvals and claims stay on-chain and are reused.
      if (draft && !draft.deposit) { draft = { ...draft, funded: deposit.elements.funded.value.trim() || '0', counter: deposit.elements.counter.value.trim() || '0' }; persist(); }
    }
    render();
  });
  deposit.addEventListener('submit', event => {
    event.preventDefault();
    if (draft?.deposit) {
      // Done: the deposit is verified. Forget the plan and clear the form.
      draft = null;
      persist();
      deposit.elements.funded.value = '0';
      deposit.elements.counter.value = '0';
      render();
      return;
    }
    run('deposit', () => {
      const s = depositState();
      if (!s.plan) throw Error('Wallet balances are still loading.');
      if (s.plan.status === 'below-minimum') throw Error('Deposits must be worth at least 1,000 pUSD at the reference price (1 pETH = 3,000 pUSD).');
      if (s.plan.status !== 'ready') throw Error('Insufficient balance for this deposit.');
      const next = s.progress.find(p => p.status === 'next');
      if (!draft) draft = { funded: deposit.elements['use-funded'].checked ? deposit.elements.funded.value.trim() || '0' : '0',
        counter: deposit.elements['use-counter'].checked ? deposit.elements.counter.value.trim() || '0' : '0', done: {}, deposit: null };
      persist();
      return next?.intent;
    });
  });
  $('lp-deposit-cancel').addEventListener('click', () => {
    draft = null;
    persist();
    message = 'The deposit plan was forgotten. Approvals and claims already confirmed stay in your wallet; convert claims back under Convert claims to tokens.';
    render();
  });
  root.addEventListener('click', event => {
    if (event.target.closest('#lp-refresh')) { refresh(); return; }
    if (event.target.closest('[data-lp-use-claims]')) {
      const d = data();
      for (const key of ['funded', 'counter']) {
        const held = d.wallet?.[key].claims ?? 0n;
        deposit.elements[`use-${key}`].checked = held > 0n;
        deposit.elements[key].value = held > 0n ? units(held, TOKENS[key].decimals).replaceAll(',', '') : '0';
      }
      render();
      return;
    }
    const opener = event.target.closest('[data-lp-open]');
    if (opener) {
      for (const [key, d] of Object.entries(dialogs)) if (key !== opener.dataset.lpOpen) d.close();
      dialogs[opener.dataset.lpOpen].open(opener.closest('dialog') ? null : opener);
      render();
      return;
    }
    const max = event.target.closest('[data-lp-max]');
    if (max) {
      const key = max.dataset.lpMax;
      const d = data();
      if (d.wallet) {
        deposit.elements[key].value = units(d.wallet[key].balance + d.wallet[key].claims, TOKENS[key].decimals).replaceAll(',', '');
        deposit.dispatchEvent(new Event('input', { bubbles: true }));
      }
      return;
    }
    const preset = event.target.closest('[data-lp-share]');
    if (preset && !preset.disabled) {
      withdraw.elements.percent.value = preset.dataset.lpShare;
      updatePreview();
      return;
    }
    const claims = event.target.closest('[data-lp-claims]');
    if (claims && !claims.disabled) {
      const key = claims.dataset.lpClaims;
      run('claims', () => {
        const d = data();
        const plan = planLive02ClaimConversion(wallet().session.account, d.wallet, key, d.wallet[key].claims);
        if (plan.status !== 'ready') throw Error('Insufficient claims to convert.');
        return plan.steps.find(s => s.required).intent;
      });
      return;
    }
    const recover = event.target.closest('[data-lp-settle]');
    if (recover && !recover.disabled) {
      settle({ kind: 'lp', action: recover.dataset.lpSettle, owner: wallet().session.account, release: recover.dataset.release,
        hook: recover.dataset.hook, quoteId: BigInt(recover.dataset.quote) });
    }
  });

  function fraction() {
    const p = data().portfolio;
    const ppm = percentToPpm(withdraw.elements.percent.value.trim());
    if (!p?.withdrawal?.instant) throw Error('Nothing is withdrawable now.');
    return eligibleWithdrawalFraction(ppm, p.withdrawal.unlocked, p.withdrawal.instant);
  }
  async function updatePreview() {
    const flight = ++previewFlight;
    lastResult.withdraw = null;
    try {
      const f = fraction();
      withdrawPreview = { loading: true };
      render();
      const result = await preview(f);
      if (flight === previewFlight) withdrawPreview = { result };
    } catch (error) {
      if (flight === previewFlight) withdrawPreview = { error: error.shortMessage ?? error.message };
    }
    if (flight === previewFlight) render();
  }
  withdraw.addEventListener('change', event => { if (event.target.name === 'percent') updatePreview(); });
  withdraw.addEventListener('input', () => { message = ''; withdrawPreview = null; lastResult.withdraw = null; render(); });
  withdraw.addEventListener('submit', event => {
    event.preventDefault();
    run('withdraw', () => ({ kind: 'lp', action: 'redeem', owner: wallet().session.account, fraction: fraction() }));
  });

  render();
  return {
    render,
    /** Called once a guided LP receipt is verified and balances were re-read: records progress, never signs anything. */
    confirmed(intent, result, receipt) {
      const hash = receipt.transactionHash;
      if (['approve-gateway', 'mint-claims', 'approve-claims'].includes(intent.action) && draft) {
        draft = { ...draft, done: { ...draft.done, [`${intent.action}:${intent.token}`]: { hash, amount: intent.amount.toString() } } };
        persist();
      }
      if (intent.action === 'deposit') {
        draft = { ...(draft ?? { funded: units(intent.fundedAmount, funded.decimals).replaceAll(',', ''),
          counter: units(intent.counterAmount, counter.decimals).replaceAll(',', ''), done: {} }),
        deposit: { hash, block: receipt.blockNumber.toString(), maturesAt: result?.maturesAt?.toString() ?? null } };
        persist();
      }
      if (intent.action === 'redeem' && result) {
        lastResult.withdraw = { hash, funded: result.funded, counter: result.counter };
        withdrawPreview = null;
      }
      if (intent.action === 'redeem-claims') lastResult.claims = { hash, amount: intent.amount, token: intent.token };
      render();
    },
  };
}
