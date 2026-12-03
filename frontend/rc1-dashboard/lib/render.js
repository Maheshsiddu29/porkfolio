// Pure HTML-string renderers. No DOM access here, so `check.mjs` can render every page and every stage in Node.
// Every amount shown comes from the recorded run through lib/model.js; this file holds no amounts of its own.

import { units, int, pct, ppm, utc, duration, big } from './num.js';
import { DEC, SYM, recLabel } from './model.js';

export const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

const amt = (raw, dec, sym, opts) =>
  raw === null || raw === undefined
    ? '<span class="na">Unavailable</span>'
    : `<span class="amt">${units(raw, dec, opts)}</span>&nbsp;<span class="sym">${sym}</span>`;
const U = (raw, opts) => amt(raw, DEC.usdc, SYM.usdc, opts);
const W = (raw, opts) => amt(raw, DEC.weth, SYM.weth, opts);
const SH = (raw) => amt(raw, DEC.shares, SYM.shares);
const SIM = (text = 'Simulated') => `<span class="tag tag-sim">${esc(text)}</span>`;
const code = (s) => `<code class="mono">${esc(s)}</code>`;
const short = (h) => (h && h.length > 14 ? `${h.slice(0, 8)}…${h.slice(-6)}` : h || '—');

export const NAV = [
  ['overview', 'Overview'],
  ['monitor', 'Liquidity'],
  ['hooks', 'Hooks & Curators'],
  ['lending', 'Lending & Earnings'],
  ['position', 'LP Positions'],
  ['activity', 'Activity'],
  ['walkthrough', 'Walkthrough'],
  ['security', 'Network'],
];

export const CHAPTERS = [
  'Connect a demo wallet and deposit',
  'Your position and vault balances',
  'Swaps through two hooks on shared capital',
  'Trading allocations and capital utilization',
  'Idle capital to the ERC-4626 lending sleeve',
  'Lending income and trading results',
  'An eligible LP withdrawal',
  'Updated portfolio and history',
];

// Walkthrough frames refer to recorded stages by name and occurrence; amounts always come from the stage itself.
const FRAME_SPEC = [
  { ch: 1, title: 'Choose a demo wallet', stage: ['deploy', 1], view: 'connect' },
  { ch: 1, title: 'Deposit TEST USDC', stage: ['deposits', 1], view: 'deposit' },
  { ch: 2, title: 'Your position and the vault balances', stage: ['clock', 1], view: 'position' },
  { ch: 3, title: 'Two hooks fill swaps from the same shard', stage: ['trades', 1], view: 'swaps' },
  { ch: 4, title: 'Where the capital is now', stage: ['trades', 1], view: 'utilization' },
  { ch: 5, title: 'Idle USDC lent to the ERC-4626 sleeve', stage: ['lend', 1], view: 'lend' },
  { ch: 6, title: 'Time passes', stage: ['clock', 2], view: 'clock' },
  { ch: 6, title: 'Vault income (simulated)', stage: ['accrue', 1], view: 'accrue' },
  { ch: 6, title: 'Price input changes (scripted)', stage: ['reprice', 1], view: 'reprice' },
  { ch: 6, title: 'Buy-backs settle both quotes', stage: ['settle', 1], view: 'settle' },
  { ch: 6, title: 'Lent USDC returns with its income', stage: ['recall', 1], view: 'recall' },
  { ch: 7, title: 'An LP withdraws its whole position', stage: ['exitC', 1], view: 'exit' },
  { ch: 8, title: 'Updated portfolio and history', stage: ['finalize', 1], view: 'final' },
];

/** Frames for the walkthrough. Any recorded stage the spec does not name gets a generic frame, so none is skipped. */
export function frames(m) {
  const out = FRAME_SPEC.map((f) => {
    const s = m.find(f.stage[0], f.stage[1]);
    return { ...f, stageIndex: s ? s.index : -1 };
  });
  for (const s of m.stages) {
    if (!out.some((f) => f.stageIndex === s.index)) {
      const after = out.findLastIndex((f) => f.stageIndex >= 0 && f.stageIndex < s.index);
      const ch = after >= 0 ? out[after].ch : 1;
      out.splice(after + 1, 0, { ch, title: s.label, stageIndex: s.index, view: 'generic' });
    }
  }
  return out;
}

// ---------------------------------------------------------------- links

export function href(ui, route, extra = {}) {
  const p = { rec: ui.rec && ui.rec !== 'local' ? ui.rec : undefined, lp: ui.lp, stage: ui.stage, ...extra };
  const q = Object.entries(p)
    .filter(([, v]) => v !== undefined && v !== null && v !== '')
    .map(([k, v]) => `${k}=${encodeURIComponent(v)}`)
    .join('&');
  return `#/${route}${q ? '?' + q : ''}`;
}

const frameHref = (ui, n) => `#/walkthrough/${n}?${ui.rec && ui.rec !== 'local' ? `rec=${encodeURIComponent(ui.rec)}&` : ''}lp=${encodeURIComponent(ui.lp)}`;

/** Recording selector, shown only when the fork recording is available. */
function recordingSelect(ui) {
  const recs = ui.recordings || [];
  if (recs.length < 2) return '';
  const opts = recs
    .map((r) => `<option value="${esc(r.key)}" ${ui.rec === r.key ? 'selected' : ''}>${esc(r.label)}</option>`)
    .join('');
  return `<div class="ctl">
  <label for="rec-select">Recording</label>
  <select id="rec-select" data-action="rec">${opts}</select>
</div>`;
}

// ---------------------------------------------------------------- shell

export function banner(m) {
  const e = m.env;
  const items = [e.description, e.tokens, e.lendingVault, e.pricing, e.signers].filter(Boolean);
  const audit =
    e.notAudited === true ? 'Not audited.' : e.notAudited === false ? 'Audit status: see release notes.' : 'Audit status not recorded.';
  return `<details class="env-banner"><summary>Recorded demo · ${e.mode === 'fork' ? 'Private Unichain fork' : 'Private Anvil chain'}</summary>
  <div class="env-info"><strong>Read-only replay · test assets have no value</strong>
  <ul class="env-list">${items.map((t) => `<li>${esc(t)}</li>`).join('')}<li>${esc(audit)}</li></ul></div></details>`;
}

export const pig = `<svg viewBox="0 0 32 32" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
  <path d="M5.5 15C6 10 11 7.5 17 8l5-3 .1 5.3c2 .9 3.2 2.5 3.9 4.7h2v5l-3.8 1.3-2.4 4.2h-3l-.5-2.2c-2 .5-4.3.5-6.5 0l-1 2.2H8L7 21c-1.3-1.3-1.8-3.3-1.5-6Z"/><path d="M5.5 16c-2 1-3.7-.3-3.3-2M11.5 11.5c1.6-.6 3.2-.8 5-.6"/><circle cx="22" cy="14.4" r="1" fill="currentColor" stroke="none"/></svg>`;

export function renderHeader({ overview, primary, utility }) {
  const link = ([url, label, current]) => `<li><a href="${esc(url)}"${current ? ' aria-current="page"' : ''}>${esc(label)}</a></li>`;
  return `<header class="site-header"><div class="header-inner">
    <a class="wordmark" href="${esc(overview)}" aria-label="Porkfolio overview"><span class="wm-pig">${pig}</span>Porkfolio</a>
    <button class="menu-btn" type="button" data-action="menu" aria-expanded="false" aria-controls="site-nav">Menu</button>
    <nav id="site-nav" class="site-nav" aria-label="Main"><ul class="primary-nav">${primary.map(link).join('')}</ul>
    <ul class="utility-nav">${utility.map(link).join('')}</ul></nav>
  </div></header>`;
}

function header(ui) {
  const link = ([route, label]) => [
    route === 'walkthrough' ? frameHref(ui, ui.frame || 0) : href(ui, route),
    label, ui.route === route,
  ];
  const utility = (route) => ['walkthrough', 'security'].includes(route);
  return renderHeader({
    overview: href(ui, 'overview'),
    primary: NAV.filter(([route]) => !utility(route)).map(link),
    utility: [...NAV.filter(([route]) => utility(route)).map(link), ['live/index.html', 'Live Sepolia']],
  });
}

function walletSelect(m, ui) {
  const opts = m.lpNames
    .map((n) => `<option value="${esc(n)}" ${ui.lp === n ? 'selected' : ''}>LP ${esc(n)} — ${esc(short(m.lpAddress(n)))}</option>`)
    .join('');
  return `<div class="ctl">
  <label for="wallet-select">Demo wallet</label>
  <select id="wallet-select" data-action="lp">${opts}</select>
</div>`;
}

function stageSelect(m, ui) {
  const opts = m.stages
    .map((s) => `<option value="${s.index}" ${ui.stage === s.index ? 'selected' : ''}>${esc(s.key)} · block ${int(s.block)}</option>`)
    .join('');
  return `<div class="ctl">
  <label for="stage-select">Recorded stage</label>
  <select id="stage-select" data-action="stage">${opts}</select>
</div>`;
}

function contextBar(m, ui) {
  const showStage = ui.route !== 'walkthrough' && ui.route !== 'activity' && ui.route !== 'security';
  return `<div class="context-bar">${recordingSelect(ui)}${walletSelect(m, ui)}${showStage ? stageSelect(m, ui) : ''}</div>`;
}

export function provenance(m, i) {
  const s = m.stages[i];
  if (!s) return '';
  return `<div class="prov">Stage ${s.index + 1} of ${m.stages.length} (${code(s.key)}) · block ${int(s.block)} · anvil clock ${esc(utc(s.timestamp))} · chain id ${esc(String(m.env.chainId ?? '—'))} · source ${code(m.sourceFile || 'data/demo_run.json')}
  <details class="inline"><summary>Block hash</summary>${code(s.blockHash)}</details></div>`;
}

export function renderApp(m, ui) {
  let main;
  switch (ui.route) {
    case 'overview': main = pageOverview(m, ui); break;
    case 'lending': main = pageLending(m, ui); break;
    case 'position': main = pagePosition(m, ui); break;
    case 'hooks': main = pageHooks(m, ui); break;
    case 'monitor': main = pageMonitor(m, ui); break;
    case 'activity': main = pageActivity(m, ui); break;
    case 'security': main = pageSecurity(m, ui); break;
    default: main = pageWalkthrough(m, ui);
  }
  return `<a class="skip" href="#main">Skip to content</a>${header(ui)}
<main id="main" tabindex="-1"><div class="page"><div class="toolbar">${banner(m)}${contextBar(m, ui)}</div>${main}</div></main>
<footer class="site-footer"><div class="page">Porkfolio · Recorded demo <span>Read-only · Test assets</span></div></footer>`;
}

// ---------------------------------------------------------------- shared components

function tag(ok, yes = 'Pass', no = 'Fail') {
  return ok ? `<span class="tag tag-ok">✓ ${esc(yes)}</span>` : `<span class="tag tag-bad">✕ ${esc(no)}</span>`;
}

function rows(list) {
  return `<dl class="kv">${list
    .filter(Boolean)
    .map(([k, v, note]) => `<div class="kv-row"><dt>${k}</dt><dd><span class="kv-v">${v}</span>${note ? `<span class="kv-note">${note}</span>` : ''}</dd></div>`)
    .join('')}</dl>`;
}

function how(body, summary = 'How this is computed') {
  return `<details class="how"><summary>${esc(summary)}</summary><div class="how-body">${body}</div></details>`;
}

function table(headers, body, { cls = '', caption = '' } = {}) {
  return `<div class="tbl-wrap"><table class="rtable ${cls}">${caption ? `<caption>${caption}</caption>` : ''}
<thead><tr>${headers.map((h) => `<th scope="col">${h}</th>`).join('')}</tr></thead>
<tbody>${body
    .map(
      (r) =>
        `<tr${r.cls ? ` class="${r.cls}"` : ''}>${(r.cells || r)
          .map((c, j) => `<td data-label="${esc(String(headers[j]).replace(/<[^>]+>/g, ''))}"><span class="cell">${c}</span></td>`)
          .join('')}</tr>`,
    )
    .join('')}</tbody></table></div>`;
}

const TX_TEXT = [
  [/^CREATE/, (t) => `Deploy ${t.contractName || 'contract (name not recorded)'}`],
  [/^approve\(address,uint256\)$/, () => 'ERC-20 approval'],
  [/^deposit\(address,address,uint256\)$/, () => 'Convert TEST USDC to PoolManager ERC-6909 claims'],
  [/^approve\(address,uint256,uint256\)$/, () => 'ERC-6909 approval of the shard for the deposit amount'],
  [/^deposit\(uint256,uint256\)$/, () => 'Deposit claims into the Rule-X shard'],
  [/^join\(address\)$/, () => 'Add the shard to the CapitalRouter'],
  [/^swap\(/, () => 'Swap through the PoolManager'],
  [/^lend\(/, () => 'Lend idle USDC to the ERC-4626 vault'],
  [/^sync\(/, () => 'Update the shard weight in the CapitalRouter'],
  [/^accrue\(/, () => 'SIMULATED income: mint TEST USDC into the mock vault'],
  [/^setPrice\(/, () => 'Set the admin hook price (scripted input)'],
  [/^recall\(/, () => 'Recall lent USDC from the vault'],
  [/^redeem\(/, () => 'Exit: redeem the LP position from the shard'],
  [/^approveVault\(/, () => 'Approve the vault and its exposure cap'],
  [/^createShardWithLending\(/, () => 'Create the shard and its lending sleeve'],
  [/^registerHook\(/, () => 'Register a hook with the factory'],
  [/^initialize\(/, () => 'Initialize a v4 pool'],
  [/^mint\(address,uint256\)$/, () => 'Mint TEST tokens to a participant'],
];

export function describeTx(t, m) {
  const f = t.function || '';
  const hook = m ? m.swapHook(t) : null;
  if (hook) return `Swap through ${m.role(m.addresses[hook])}'s pool`;
  for (const [re, fn] of TX_TEXT) if (re.test(f)) return fn(t);
  return f || 'Transaction';
}

function txTable(m, txs, ui, { compact = false } = {}) {
  if (!txs.length) return '<p class="empty">No transactions in this stage (state read only).</p>';
  const mine = (m.lpAddress(ui.lp) || '').toLowerCase();
  const headers = compact
    ? ['Block', 'Action', 'From', 'Gas used', 'Status', 'Tx hash']
    : ['Block', 'Action', 'Function', 'From', 'To', 'Gas used', 'Status', 'Tx hash'];
  const body = txs.map((t) => {
    const from = m.role(t.from) || short(t.from);
    const to = m.role(t.to, t.contractName) || short(t.to);
    const status = big(t.status) === 1n ? '<span class="tag tag-ok">✓ Success</span>' : '<span class="tag tag-bad">✕ Reverted</span>';
    const hash = `<code class="mono hash" title="${esc(t.hash)}">${esc(t.hash)}</code>`;
    const args = Array.isArray(t.arguments) && t.arguments.length
      ? `<details class="args"><summary>Arguments</summary><ol>${t.arguments.map((a) => `<li>${code(a)}</li>`).join('')}</ol></details>`
      : '';
    const action = esc(describeTx(t, m)) + args;
    const cells = compact
      ? [int(t.block), action, esc(from), int(t.gasUsed), status, hash]
      : [int(t.block), action, code(t.function), esc(from), esc(to), int(t.gasUsed), status, hash];
    return { cells, cls: (t.from || '').toLowerCase() === mine ? 'mine' : '' };
  });
  return table(headers, body, { cls: 'tx-table' }) + '<p class="note">Local anvil transactions. Rows from your demo wallet are highlighted. Gas is <em>gas used</em> from the receipt; no fee in any currency is recorded. Arguments are the decoded Foundry broadcast arguments, in raw units.</p>';
}

function stageTxSection(m, i, ui) {
  const s = m.stages[i];
  const txs = s.transactions || [];
  const gas = txs.reduce((a, t) => a + big(t.gasUsed), 0n);
  return `<section class="panel"><h3>Transactions in this stage</h3>
  <p class="muted">${txs.length} transaction${txs.length === 1 ? '' : 's'}${txs.length ? ` · ${int(gas)} gas used in total` : ''}</p>
  ${txTable(m, txs, ui, { compact: true })}</section>`;
}

/** The selected LP's and the shard's recorded values that differ between stage i−1 and stage i. */
function diffSection(m, i, ui) {
  if (i <= 0) return '';
  const a = m.lp(i - 1, ui.lp);
  const b = m.lp(i, ui.lp);
  const sa = m.shard(i - 1);
  const sb = m.shard(i);
  const out = [];
  const add = (label, x, y, fmt) => {
    if (x === null || y === null || x === undefined || y === undefined) return;
    if (typeof x === 'bigint' ? x !== y : x !== y) {
      const delta = typeof x === 'bigint' ? fmt(y - x, { signed: true }) : '';
      out.push([label, fmt(x), fmt(y), delta]);
    }
  };
  const boolFmt = (v) => (v ? 'Yes' : 'No');
  if (a && b) {
    const p = `LP ${esc(ui.lp)}:`;
    add(`${p} wallet TEST USDC`, a.walletUsdc, b.walletUsdc, U);
    add(`${p} free USDC in shard`, a.free, b.free, U);
    add(`${p} USDC committed to open quotes`, a.committed, b.committed, U);
    add(`${p} lending shares`, a.shares, b.shares, SH);
    add(`${p} lending principal`, a.lentPrincipal, b.lentPrincipal, U);
    add(`${p} lending value (conservative)`, a.lentValue, b.lentValue, U);
    add(`${p} lending realized`, a.realized, b.realized, U);
    add(`${p} PoolManager USDC claims in wallet`, a.claimsUsdc, b.claimsUsdc, U);
    add(`${p} leaving`, a.leaving, b.leaving, boolFmt);
  }
  add('Shard: PoolManager USDC claims', sa.physical.usdc, sb.physical.usdc, U);
  add('Shard: PoolManager WETH claims', sa.physical.weth, sb.physical.weth, W);
  add('Shard: USDC backing', sa.backing.usdc, sb.backing.usdc, U);
  add('Shard: WETH in quote pools', sa.pools.weth, sb.pools.weth, W);
  add('Shard: open commitments', sa.openCommitments, sb.openCommitments, (v, o) => (o?.signed && v > 0n ? '+' : '') + int(v));
  add('Shard: capacity now (fundable)', sa.fundableNow, sb.fundableNow, U);
  add('Sleeve: principal lent', sa.lentPrincipal, sb.lentPrincipal, U);
  add('Vault: total assets', sa.vault.totalAssets, sb.vault.totalAssets, U);
  add('Router: total weight', sa.routerTotal, sb.routerTotal, U);
  for (const h of Object.keys(m.addresses).filter((k) => /^hook[A-Z]$/.test(k))) {
    add(`${esc(m.role(m.addresses[h]))}: price (tUSDC per tWETH)`, m.hookPrice(i - 1, h), m.hookPrice(i, h), (v, o) => units(v, DEC.usdc, o));
  }
  const body = out.length
    ? table(['Recorded value', 'Before', 'After', 'Change'], out)
    : '<p class="empty">No tracked value changed between these stages.</p>';
  return `<section class="panel"><h3>What changed since the previous stage</h3>
  <p class="muted">Compared with stage ${i} (${code(m.stages[i - 1].key)}), block ${int(m.stages[i - 1].block)}.</p>${body}</section>`;
}

function custodyTable(m, i) {
  const s = m.shard(i);
  const diff = (p, b, o) => p - b - o;
  const r = (name, sym, f, p, b, pools, o) => [
    `<strong>${name}</strong>`,
    f(p),
    f(b),
    f(pools),
    f(o),
    f(diff(p, b, o), { signed: true }),
  ];
  return (
    table(
      ['Asset', 'Held in custody', 'Accounted backing', 'of which in quote pools', 'Owed to leavers', 'Custody − backing − owed'],
      [
        r('TEST USDC', 'usdc', U, s.physical.usdc, s.backing.usdc, s.pools.usdc, s.owed.usdc),
        r('TEST WETH', 'weth', W, s.physical.weth, s.backing.weth, s.pools.weth, s.owed.weth),
      ],
    ) +
    how(`<p><strong>Held in custody</strong> = the shard's PoolManager ERC-6909 balance per asset (${code('PoolManager.balanceOf(shard, id)')}, field ${code('shard.physicalClaims')}).
    <strong>Accounted backing</strong> = the shard ledger's ${code('backing')} (${code('shard.backing')}). <strong>In quote pools</strong> = ${code('shard.pools')}, part of backing.
    The difference column is plain subtraction; a positive value is unaccounted surplus, a negative value a shortfall. Assets of different units are never added together.
    Lent USDC is not in custody: it sits in the ERC-4626 vault and is shown under the lending sleeve.</p>`, 'Definitions')
  );
}

// ---------------------------------------------------------------- charts (inline SVG)

const SERIES = [
  { key: 'free', label: 'Free USDC in shard', cls: 's1' },
  { key: 'committed', label: 'USDC committed to open quotes (at cost)', cls: 's2' },
  { key: 'lent', label: 'USDC lent to the sleeve (principal)', cls: 's3' },
];

function legend(list) {
  return `<ul class="legend">${list.map((s) => `<li><span class="sw ${s.cls}" aria-hidden="true"></span>${esc(s.label)}</li>`).join('')}</ul>`;
}

/** Stacked USDC partitions per recorded stage, with the active capacity as a separate tick (not a partition). */
export function partitionChart(m, selected) {
  const data = m.stages.map((s) => {
    const x = m.shard(s.index);
    return { s, free: x.freeSum, committed: x.committedSum, lent: x.lentPrincipal, cap: x.fundableNow };
  });
  const max = data.reduce((a, d) => {
    const t = d.free + d.committed + d.lent;
    return t > a ? t : a;
  }, 0n);
  const W0 = 720, H0 = 260, L = 8, R = 8, T = 24, B = 34;
  const n = data.length;
  const slot = (W0 - L - R) / n;
  const bw = Math.max(8, Math.min(36, slot * 0.6));
  const y = (v) => (max === 0n ? 0 : (Number(v) / Number(max)) * (H0 - T - B));
  let bars = '';
  data.forEach((d, k) => {
    const cx = L + slot * k + slot / 2;
    let base = H0 - B;
    const parts = [
      ['free', d.free, 's1'],
      ['committed', d.committed, 's2'],
      ['lent', d.lent, 's3'],
    ];
    const tip = `Stage ${k + 1} (${d.s.key}), block ${d.s.block}: free ${units(d.free, DEC.usdc)}; committed ${units(d.committed, DEC.usdc)}; lent ${units(d.lent, DEC.usdc)}; capacity now ${units(d.cap, DEC.usdc)} tUSDC`;
    const segs = parts.filter((p) => p[1] > 0n);
    segs.forEach(([, v, cls], j) => {
      const h = y(v);
      const gap = j < segs.length - 1 ? 2 : 0;
      const top = base - h;
      const last = j === segs.length - 1;
      bars += last
        ? `<path class="${cls}" d="M${cx - bw / 2},${base} V${top + 4} Q${cx - bw / 2},${top} ${cx - bw / 2 + 4},${top} H${cx + bw / 2 - 4} Q${cx + bw / 2},${top} ${cx + bw / 2},${top + 4} V${base} Z"/>`
        : `<rect class="${cls}" x="${cx - bw / 2}" y="${top + gap}" width="${bw}" height="${Math.max(0, h - gap)}"/>`;
      base = top;
    });
    if (d.cap > 0n) {
      const cy = H0 - B - y(d.cap);
      bars += `<line class="cap" x1="${cx - bw / 2 - 4}" x2="${cx + bw / 2 + 4}" y1="${cy}" y2="${cy}"/>`;
    }
    const sel = k === selected;
    bars += `<text class="xl${sel ? ' sel' : ''}" x="${cx}" y="${H0 - B + 16}" text-anchor="middle">${k + 1}</text>`;
    if (sel) bars += `<rect class="selbox" x="${cx - slot / 2 + 1}" y="${T - 14}" width="${slot - 2}" height="${H0 - T - B + 14 + 22}" rx="6"/>`;
    bars += `<rect class="hit" x="${cx - slot / 2}" y="0" width="${slot}" height="${H0}"><title>${esc(tip)}</title></rect>`;
  });
  const axis = `<line class="axis" x1="${L}" x2="${W0 - R}" y1="${H0 - B}" y2="${H0 - B}"/>
  <text class="yl" x="${L}" y="${T - 10}">Max ${esc(units(max, DEC.usdc))} tUSDC</text>
  <line class="grid" x1="${L}" x2="${W0 - R}" y1="${T}" y2="${T}"/>`;
  const capLegend = { label: 'Capacity now (fundable) — a limit, not a partition', cls: 'capsw' };
  const svg = `<svg class="chart" viewBox="0 0 ${W0} ${H0}" role="img" aria-label="USDC partitions per recorded stage; the table below lists the same values">${axis}${bars}</svg>`;
  const tbl = table(
    ['Stage', 'Free in shard', 'Committed (at cost)', 'Lent (principal)', 'Capacity now'],
    data.map((d, k) => ({
      cells: [`${k + 1}. ${esc(d.s.key)}`, U(d.free), U(d.committed), U(d.lent), U(d.cap)],
      cls: k === selected ? 'sel' : '',
    })),
  );
  return `${legend([...SERIES, capLegend])}<div class="chart-wrap">${svg}</div>
  <p class="note">X axis: recorded stage number. Bars are LP USDC by where it is (disjoint, so they add up); TEST WETH in quote pools is not converted and not included. Hover a bar for exact values.</p>
  <details class="how"><summary>Table view of the chart</summary><div class="how-body">${tbl}</div></details>`;
}

/** Horizontal stacked bars of trading result and lending income per LP at stage i (only when both are ≥ 0). */
function earningsChart(m, i) {
  const items = m.lpNames.map((n) => {
    const x = m.lp(i, n);
    return { n, trading: x?.trading, lending: x ? x.realized + x.unrealized : null };
  });
  if (items.some((d) => d.trading === null || d.trading < 0n || d.lending === null || d.lending < 0n)) {
    return '<p class="note">Chart omitted: a value is negative or unavailable at this stage; see the table.</p>';
  }
  const max = items.reduce((a, d) => (d.trading + d.lending > a ? d.trading + d.lending : a), 0n);
  if (max === 0n) return '<p class="note">No trading result or lending income yet at this stage (verified zero).</p>';
  const W0 = 640, rowH = 34, L = 56, R = 16;
  const H0 = items.length * rowH + 8;
  const x = (v) => (Number(v) / Number(max)) * (W0 - L - R);
  let g = '';
  items.forEach((d, k) => {
    const yy = 6 + k * rowH;
    g += `<text class="yl" x="0" y="${yy + 17}">LP ${esc(d.n)}</text>`;
    const w1 = x(d.trading);
    const w2 = x(d.lending);
    if (w1 > 0) g += `<rect class="s2" x="${L}" y="${yy}" width="${Math.max(0, w1 - (w2 > 0 ? 2 : 0))}" height="22" rx="3"/>`;
    if (w2 > 0) g += `<rect class="s3" x="${L + w1}" y="${yy}" width="${w2}" height="22" rx="3"/>`;
    g += `<rect class="hit" x="0" y="${yy - 4}" width="${W0}" height="${rowH}"><title>LP ${esc(d.n)}: trading ${esc(units(d.trading, DEC.usdc, { signed: true }))} tUSDC; lending (simulated) ${esc(units(d.lending, DEC.usdc, { signed: true }))} tUSDC</title></rect>`;
  });
  return `${legend([
    { label: 'Trading result (scripted price input)', cls: 's2' },
    { label: 'Lending income (simulated vault mint)', cls: 's3' },
  ])}<div class="chart-wrap"><svg class="chart" viewBox="0 0 ${W0} ${H0}" role="img" aria-label="Trading result and lending income per LP in TEST USDC; exact values are in the table">${g}</svg></div>`;
}

function diagram() {
  return `<svg class="diagram" viewBox="0 0 420 230" role="img" aria-label="Conceptual diagram: one shared shard funds two independent hooks and can lend idle USDC to an ERC-4626 vault">
  <rect class="d-box d-main" x="130" y="88" width="160" height="56" rx="14"/><text x="210" y="112" text-anchor="middle" class="d-t">Shared shard</text><text x="210" y="130" text-anchor="middle" class="d-s">LP capital, one ledger</text>
  <rect class="d-box" x="10" y="10" width="130" height="48" rx="12"/><text x="75" y="31" text-anchor="middle" class="d-t">Hook A pool</text><text x="75" y="47" text-anchor="middle" class="d-s">own quotes</text>
  <rect class="d-box" x="280" y="10" width="130" height="48" rx="12"/><text x="345" y="31" text-anchor="middle" class="d-t">Hook B pool</text><text x="345" y="47" text-anchor="middle" class="d-s">own quotes</text>
  <rect class="d-box" x="130" y="176" width="160" height="46" rx="12"/><text x="210" y="196" text-anchor="middle" class="d-t">Lending sleeve</text><text x="210" y="212" text-anchor="middle" class="d-s">ERC-4626 vault</text>
  <path class="d-line" d="M160 88 L95 58"/><path class="d-line" d="M260 88 L325 58"/><path class="d-line" d="M210 144 L210 176"/>
</svg><p class="note">Conceptual: shows structure only, not amounts or deployment status.</p>`;
}

// ---------------------------------------------------------------- walkthrough

function pageWalkthrough(m, ui) {
  const fr = frames(m);
  const n = Math.min(Math.max(0, ui.frame || 0), fr.length - 1);
  const f = fr[n];
  const chapters = CHAPTERS.map((c, k) => {
    const first = fr.findIndex((x) => x.ch === k + 1);
    const state = f.ch === k + 1 ? 'aria-current="step"' : '';
    const done = f.ch > k + 1 ? ' done' : '';
    return `<li class="chap${done}" ${state}>${first >= 0 ? `<a href="${frameHref(ui, first)}">` : '<span>'}<span class="chap-n">${k + 1}</span><span class="chap-t">${esc(c)}</span>${first >= 0 ? '</a>' : '</span>'}</li>`;
  }).join('');
  const prev = n > 0 ? `<a class="btn btn-secondary" href="${frameHref(ui, n - 1)}" data-key="prev">← Back</a>` : '<span class="btn btn-secondary" aria-disabled="true">← Back</span>';
  const next = n < fr.length - 1 ? `<a class="btn btn-primary" href="${frameHref(ui, n + 1)}" data-key="next">Next →</a>` : `<a class="btn btn-primary" href="${href(ui, 'overview', { stage: f.stageIndex })}">Explore the dashboard</a>`;
  let body;
  if (f.stageIndex < 0) {
    body = `<section class="panel"><p class="empty">Stage ${code(f.stage.join(' #'))} is not in this recording. Re-run ${code('script/rc/demo.sh')} and ${code('sync-data.sh')}.</p></section>`;
  } else {
    const i = f.stageIndex;
    const v = VIEWS[f.view] || VIEWS.generic;
    const shard = m.shard(i);
    const lp = m.lp(i, ui.lp);
    let snapshot;
    if (['lend', 'accrue', 'recall', 'clock'].includes(f.view)) {
      snapshot = [tile('Lent principal', U(shard.lentPrincipal)), tile('Sleeve value', U(shard.lentValue)), tile('Vault assets · simulated', U(shard.vault.totalAssets))];
    } else if (['deposit', 'position', 'exit', 'final'].includes(f.view)) {
      snapshot = [tile(`LP ${ui.lp} · in shard`, U(lp?.inShardUsdc)), tile('Wallet balance', U(lp?.walletUsdc)), tile('PoolManager claims', U(lp?.claimsUsdc))];
    } else {
      snapshot = [tile('Free USDC', U(shard.freeSum)), tile('In quotes', U(shard.committedSum)), tile('Fundable capacity', U(shard.fundableNow))];
    }
    body = `<p class="stage-label">${esc(m.stages[i].label)}</p>
    <progress class="frame-progress" value="${n + 1}" max="${fr.length}" aria-label="Walkthrough progress"></progress>
    ${f.view === 'connect' ? v(m, i, ui) : `<section class="panel"><h2>Stage balances</h2>
      <div class="metric-strip">${snapshot.join('')}</div></section>
      ${sheet('Stage details', v(m, i, ui))}`}
    ${sheet('Balance changes', diffSection(m, i, ui))}
    ${sheet('Transactions', stageTxSection(m, i, ui))}
    ${recordingDetails(m, i)}`;
  }
  return `<div class="wt">
  <nav class="chapters" aria-label="Walkthrough chapters"><ol>${chapters}</ol></nav>
  <div class="wt-main">
    <p class="eyebrow">Step ${f.ch} of ${CHAPTERS.length} · frame ${n + 1} of ${fr.length}</p>
    <h1 class="page-title">${esc(f.title)}</h1>
    <div class="wt-nav">${prev}${next}</div>
    ${body}
    <div class="wt-nav wt-nav-bottom">${prev}${next}</div>
  </div>
</div>`;
}

function lpCards(m, i, ui) {
  return `<div class="cards">${m.lpNames
    .map((n) => {
      const x = m.lp(i, n);
      const sel = n === ui.lp;
      return `<button type="button" class="card wallet-card${sel ? ' selected' : ''}" data-action="pick-lp" data-lp="${esc(n)}" aria-pressed="${sel}">
        <span class="card-title">LP ${esc(n)}</span>
        <span class="mono small" title="${esc(x?.address || '')}">${esc(short(x?.address))}</span>
        <span class="small muted">Wallet balance</span>
        <span class="fig">${U(x?.walletUsdc)}</span>
      </button>`;
    })
    .join('')}</div>`;
}

const VIEWS = {
  connect(m, i, ui) {
    return `<section class="panel"><h2>Demo wallets</h2>${lpCards(m, i, ui)}</section>
    ${sheet('Deployment details', buildSection(m))}`;
  },

  deposit(m, i, ui) {
    const a = m.lp(i - 1, ui.lp);
    const b = m.lp(i, ui.lp);
    const s = m.shard(i);
    const pending = s.capacityHint - s.fundableNow;
    return `<section class="panel lead"><h3>LP ${esc(ui.lp)} deposits</h3>
    <div class="flow">
      <div class="flow-step"><span class="small muted">Wallet before</span><span class="fig">${U(a?.walletUsdc)}</span></div>
      <span class="flow-arrow" aria-hidden="true">→</span>
      <div class="flow-step"><span class="small muted">Free USDC in the shard after</span><span class="fig">${U(b?.free)}</span></div>
    </div>
    <p>The deposit takes four transactions from the LP: approve TEST USDC, turn it into PoolManager ERC-6909 claims, approve the shard for exactly that claim amount, then deposit the claims into the shard. The shard holds claims on the PoolManager, not ERC-20 balances.</p>
    ${rows([
      ['Your share of the shard\'s free USDC', esc(pct(b?.free, s.freeSum) ?? '—'), `${units(b?.free, DEC.usdc)} of ${units(s.freeSum, DEC.usdc)} tUSDC`],
      ['Shard USDC in custody (PoolManager claims)', U(s.physical.usdc)],
      ['Shard USDC backing (ledger)', U(s.backing.usdc)],
      ['Capacity now (fundable)', U(s.fundableNow)],
      ['Capacity once pending deposits activate', U(s.capacityHint), pending > 0n ? `${units(pending, DEC.usdc)} tUSDC still pending activation at this block` : ''],
    ])}
    ${how(`<p>Share = your ${code('free.usdc')} ÷ the sum of all LPs' ${code('free.usdc')}. Capacity values are the shard's ${code('fundable()')} ("active capacity now") and ${code('capacityHint()')} ("capacity once every pending tranche has activated"). A new deposit is a pending tranche for ${m.parameters ? esc(duration(m.parameters.activationDelaySeconds)) + ' (recorded activation delay)' : 'a short activation delay'}, which is why capacity now can be lower than the hint right after deposits.</p>`)}
  </section>`;
  },

  position(m, i, ui) {
    const b = m.lp(i, ui.lp);
    const s = m.shard(i);
    const dt = big(m.stages[i].timestamp) - big(m.stages[i - 1]?.timestamp ?? m.stages[i].timestamp);
    return `<section class="panel"><p>${SIM('Simulated clock')} The anvil clock was advanced by ${esc(duration(dt))} with ${code('evm_increaseTime')}, so the pending deposits activate. This is a local simulation of elapsed time.</p></section>
    <div class="grid2">
    <section class="panel lead"><h3>Your position — LP ${esc(ui.lp)}</h3>
    ${rows([
      ['Free USDC in the shard', U(b.free)],
      ['Share of the shard\'s free USDC', esc(pct(b.free, s.freeSum) ?? '—')],
      ['Committed to open quotes', U(b.committed)],
      ['Lent to the sleeve', U(b.lentPrincipal)],
      ['Deposit lot', b.lotFloorValue > 0n ? 'Unexpired (counts toward the lot floor)' : 'Expired or none'],
    ])}
    ${how(`<p>Rule X keeps a per-LP ledger instead of pool shares: each LP owns its free USDC, its part of every quote it funded, and its lending shares. "Share of free USDC" is your ${code('free.usdc')} ÷ the sum over LPs. The deposit-lot line reads ${code('lotFloor(lp)')}, recorded as ${code(String(b.lotFloorValue))} in contract value units; above zero means a deposit lot has not yet reached its tenure${m.parameters ? ` of ${esc(duration(m.parameters.lotTenureSeconds))}` : ''}.</p>`)}
    </section>
    <section class="panel"><h3>Vault balances</h3>
    ${rows([
      ['LP accounts', esc(int(s.lpAccounts))],
      ['Capacity now (fundable)', U(s.fundableNow)],
      ['Capacity hint', U(s.capacityHint)],
      ['Router weight of this shard', U(s.routerWeight)],
    ])}
    </section></div>
    <section class="panel"><h3>Custody and accounting</h3>${custodyTable(m, i)}</section>`;
  },

  swaps(m, i, ui) {
    const s = m.shard(i);
    const prevCap = m.shard(i - 1)?.fundableNow;
    const totalW = s.open.reduce((a, c) => a + big(c.poolWeth), 0n);
    return `<section class="panel lead">
    <p>A trader (the seller account) swapped TEST WETH for TEST USDC in two different v4 pools. Each pool has its own hook, and each hook filled its swap from the same shard: the USDC came from the LPs' shared capital, and the WETH received is held for those LPs in a quote pool.</p>
    ${rows([
      ['TEST WETH received by the two pools', W(totalW)],
      ['Capacity before the swaps (previous stage)', U(prevCap)],
      ['Capacity after the swaps', U(s.fundableNow)],
    ])}
    </section>
    ${commitmentCards(m, i, ui)}`;
  },

  utilization(m, i, ui) {
    const s = m.shard(i);
    return `<section class="panel lead"><h3>Allocation of LP USDC at this stage</h3>
    ${partitionBar(m, i)}
    ${table(
      ['Hook', 'USDC paid out (quote size)', 'Share of LP USDC'],
      s.open.map((c) => [esc(m.role(m.addresses[c.hook]) || c.hook), U(c.q), esc(pct(c.q, s.basisTotal) ?? '—')]),
    )}
    <p>Capacity is a limit on the next quote, not a slice of the pie: it is the shard's ${code('fundable()')} reading, ${U(s.fundableNow)} here. Hooks share it — one hook's quote lowers what is left for the other.</p>
    ${how(`<p>Partitions: free = Σ LP ${code('free.usdc')}; committed = Σ LP ${code('committedUsdc')} (USDC paid out for WETH that sits in quote pools, shown at cost); lent = sleeve ${code('principal')}. They are disjoint and add up to the LPs' USDC basis, ${units(s.basisTotal, DEC.usdc)} tUSDC. Share of LP USDC = quote size ÷ that basis. Per ${code('RuleXLedger')} NatSpec, an LP's capacity is ${code('max(0, floor((u·un − (1−u)·E) / 1e6))')} with ${code('un')} its unlocked free USDC and ${code('E')} its committed USDC; the shard sums these.${m.parameters ? ` Recorded ${code('u')} = ${esc(int(m.parameters.exposureLimitPpm_u))} ppm (${esc(ppm(m.parameters.exposureLimitPpm_u))}).` : ''}</p>`)}
    </section>
    <section class="panel"><h3>Custody and accounting</h3>${custodyTable(m, i)}</section>`;
  },

  lend(m, i, ui) {
    const s = m.shard(i);
    const p = m.shard(i - 1);
    const lent = s.lentPrincipal - p.lentPrincipal;
    return `<section class="panel lead">
    <p>The lending controller moved idle USDC into the shard's ERC-4626 sleeve. Committed USDC is never lent. The shard decides each LP's part, in proportion to its unlocked free USDC, and the sleeve records each LP's vault shares and principal.</p>
    ${rows([
      ['Lent in this stage', U(lent)],
      ['Lend limit', `${esc(ppm(s.maxLendPpm))} of uncommitted USDC`],
      ['Headroom before this stage', U(p.lendHeadroom)],
      ['Headroom after', U(s.lendHeadroom), s.lendHeadroom === 0n ? 'limit reached' : ''],
      ['Vault shares received by the sleeve', SH(big(s.sleeve.accountedShares))],
      ['Capacity now (lent USDC is not trading capacity)', U(s.fundableNow)],
    ])}
    ${how(`<p>Limit (lending spec §4): ${code('(P + x)·1e6 ≤ maxLendPpm·(U + P)')}, with ${code('U')} = Σ (free − locked) USDC and ${code('P')} = sleeve principal. Headroom = ${code('maxLendPpm·(U + P)/1e6 − P')}, floored at zero. Recorded ${code('maxLendPpm')} = ${esc(int(s.maxLendPpm))}.</p>`)}
    </section>
    <section class="panel"><h3>Lending positions</h3>${lendingTable(m, i, ui)}</section>`;
  },

  clock(m, i, ui) {
    const dt = big(m.stages[i].timestamp) - big(m.stages[i - 1].timestamp);
    const a = m.lp(i - 1, ui.lp);
    const b = m.lp(i, ui.lp);
    const lotExpired = a.lotFloorValue > 0n && b.lotFloorValue === 0n;
    return `<section class="panel lead">
    <p>${SIM('Simulated clock')} The anvil clock was advanced by ${esc(duration(dt))}. Nothing else happened in this stage.</p>
    ${rows([
      ['Your deposit lot', lotExpired ? 'Now expired (lot floor went to zero)' : b.lotFloorValue > 0n ? 'Still unexpired' : 'Expired or none'],
      ['Your lending value', U(b.lentValue), a.lentValue === b.lentValue ? 'unchanged: the mock vault earns nothing from time alone' : ''],
    ])}
    </section>`;
  },

  accrue(m, i, ui) {
    const inc = m.vaultIncomeAt(i);
    const s = m.shard(i);
    const totalUnreal = m.lpNames.reduce((a, n) => a + m.lp(i, n).unrealized, 0n);
    return `<section class="panel lead sim">
    <p>${SIM('Simulated income')} The admin minted TEST USDC directly into the mock vault (${code('MockLendingVault.accrue')}). This stands in for lending interest; it is not a market rate, and the dashboard does not annualize it.</p>
    ${rows([
      ['Simulated income added to the vault', U(inc)],
      ['Vault total assets', U(s.vault.totalAssets)],
      ['Sleeve value (conservative)', U(s.lentValue)],
      ['Unrealized across LPs', U(totalUnreal)],
    ])}
    ${how(`<p>Income = vault ${code('totalAssets')} now − at the previous stage, with sleeve principal unchanged. Each LP's unrealized income = its ${code('conservativeValue')} − ${code('principal')}, where conservative value is ${code('min(previewRedeem, convertToAssets)')} of its shares (rounded down), so the per-LP sum can be a few raw units below the minted amount.</p>`)}
    </section>
    <section class="panel"><h3>Lending positions</h3>${lendingTable(m, i, ui)}</section>`;
  },

  reprice(m, i) {
    const hooks = Object.keys(m.addresses).filter((k) => /^hook[A-Z]$/.test(k));
    const next = m.stages.slice(i + 1).map((x) => m.settlementAt(x.index)).find(Boolean);
    const priceRows = hooks.map((h) => [
      `${esc(m.role(m.addresses[h]))} price`,
      m.hookPrice(i, h) === null ? '<span class="na">Not recorded</span>' : `${esc(units(m.hookPrice(i - 1, h), DEC.usdc))} → ${esc(units(m.hookPrice(i, h), DEC.usdc))} tUSDC per tWETH`,
      'recorded hookPrices, previous stage → this stage',
    ]);
    return `<section class="panel lead">
    <p>${SIM('Scripted input')} The admin changed both hooks' price with ${code('setPrice')}. The hooks have no oracle; this move is a scripted input to the demo, not market data. LP balances do not change here.</p>
    ${rows([
      ...priceRows,
      ['Price paid at the next stage\'s buy-back', next ? `${esc(units(next.price, DEC.usdc))} tUSDC per tWETH` : '<span class="na">Unavailable</span>', 'derived from the settlement, as a cross-check'],
    ])}
    ${how(`<p>Hook prices are the recorded ${code('hookPrices')} field: ${code('usdcRawPerWethWei_num · 1e18 / den')} raw USDC per whole WETH. The buy-back price is derived independently: rise in shard USDC backing × 1e18 ÷ WETH that left the pools at the settlement stage.</p>`)}
    </section>`;
  },

  settle(m, i, ui) {
    const st = m.settlementAt(i);
    return `<section class="panel lead">
    <p>A second trader (the buyer account) bought the WETH back through both hooks at the new price. Each quote is settled to the LPs that funded it, in proportion to their parts, and both commitments close.</p>
    ${st ? rows([
      ['TEST WETH bought back from the pools', W(st.wethOut)],
      ['TEST USDC paid in by the buyer', U(st.usdcIn)],
      ['Implied buy-back price', `${esc(units(st.price, DEC.usdc))} tUSDC per tWETH`, 'derived; the recorded hook prices are on the previous frame'],
      ['USDC originally committed to these quotes', U(st.committedClosed)],
      ['Trading result across LPs', U(st.surplus, { signed: true }), 'before fees; this build charges none'],
    ]) : '<p class="empty">No settlement detected in this stage.</p>'}
    ${how(`<p>From recorded state at this and the previous stage: USDC paid in = Δ shard ${code('backing.usdc')}; WETH bought back = Δ ${code('pools.weth')}; trading result = USDC paid in − USDC committed to the closed quotes. The result comes from the scripted price move.</p>`)}
    </section>
    <section class="panel"><h3>Trading result per LP</h3>${resultsTable(m, i, ui)}</section>`;
  },

  recall(m, i, ui) {
    const s = m.shard(i);
    const inc = m.incomeStage() >= 0 ? m.vaultIncomeAt(m.incomeStage()) : null;
    const realized = m.lpNames.reduce((a, n) => a + m.lp(i, n).realized, 0n);
    return `<section class="panel lead">
    <p>The controller recalled every vault share. The USDC came back to the shard and was credited to each lender, principal plus its part of the vault income. Recalled USDC is trading capacity again.</p>
    ${rows([
      ['Lending income realized across LPs', U(realized), SIM()],
      ['Simulated income minted earlier', U(inc)],
      ['Left in the vault', U(s.vault.totalAssets), 'rounding remainder, owned by no LP'],
      ['Capacity now (fundable)', U(s.fundableNow)],
    ])}
    ${how(`<p>Realized = each LP's ${code('lending.realized')}: the USDC it received minus the principal released. ERC-4626 rounds down on redeem, so the realized total can sit a few raw units below the minted income; the rest stays in the vault, matching ${code('vault.totalAssets')}.</p>`)}
    </section>
    <section class="panel"><h3>Lending positions</h3>${lendingTable(m, i, ui)}</section>`;
  },

  exit(m, i, ui) {
    const addrOf = Object.fromEntries(m.lpNames.map((n) => [String(m.lpAddress(n)).toLowerCase(), n]));
    const tx = (m.stages[i].transactions || []).find((t) => /^redeem\(/.test(t.function || '') && addrOf[(t.from || '').toLowerCase()]);
    const who = tx ? addrOf[tx.from.toLowerCase()] : m.lpNames.find((n) => m.lp(i, n).leaving && !m.lp(i - 1, n).leaving);
    if (!who) return '<section class="panel"><p class="empty">No exiting LP detected in this stage.</p></section>';
    const a = m.lp(i - 1, who);
    const b = m.lp(i, who);
    const paid = b.claimsUsdc - a.claimsUsdc;
    return `<section class="panel lead">
    <p>LP ${esc(who)} redeemed its whole position in one transaction${tx ? ` (status ${big(tx.status) === 1n ? 'success' : 'reverted'}, ${int(tx.gasUsed)} gas)` : ''}. The payout arrives as PoolManager ERC-6909 claims on TEST USDC, the same form it was deposited in.</p>
    <div class="flow">
      <div class="flow-step"><span class="small muted">In the shard before</span><span class="fig">${U(a.inShardUsdc)}</span></div>
      <span class="flow-arrow" aria-hidden="true">→</span>
      <div class="flow-step"><span class="small muted">Paid to LP ${esc(who)} as claims</span><span class="fig">${U(paid)}</span></div>
    </div>
    <h4>Observed before the exit (previous stage)</h4>
    ${rows([
      ['USDC committed to open quotes', U(a.committed)],
      ['Lending shares still held', SH(a.shares)],
      ['Deposit lot', a.lotFloorValue > 0n ? 'Unexpired' : 'Expired'],
    ])}
    <h4>Where the payout came from</h4>
    ${rows([
      ['Deposited', U(b.deposited)],
      ['Trading result', b.trading === null ? '<span class="na">Unavailable</span>' : U(b.trading, { signed: true })],
      ['Lending income (realized)', U(b.realized, { signed: true }), SIM()],
      ['Paid out', U(paid)],
    ])}
    ${how(`<p>Payout = increase in the LP's PoolManager USDC claims (${code('claims.usdc')}). Deposited + trading result + lending realized = payout, using the formulas on My Position. Converting the claims back to ERC-20 is a separate PoolManager step that this recording does not include, so the LP's ERC-20 wallet balance stays at zero.</p>`)}
    </section>
    ${who !== ui.lp ? `<section class="panel"><p>Your selected wallet, LP ${esc(ui.lp)}, is unaffected by this exit: see "What changed" below.</p></section>` : ''}`;
  },

  final(m, i, ui) {
    const txs = m.stages.flatMap((s) => s.transactions || []);
    const gas = txs.reduce((a, t) => a + big(t.gasUsed), 0n);
    const ok = txs.filter((t) => big(t.status) === 1n).length;
    const allRec = m.stages.every((s) => Object.values(s.state?.reconciliation || {}).every(Boolean));
    return `<section class="panel lead"><h3>Portfolio and earnings, all LPs</h3>${portfolioTable(m, i, ui)}
    ${earningsChart(m, i)}
    <p class="note">Earnings are before fees: this build charges no protocol, performance or hook fee. Trading results come from a scripted price move and lending income from a simulated vault mint; neither is a return forecast.</p></section>
    <section class="panel"><h3>Run summary</h3>
    ${rows([
      ['Recorded stages', esc(String(m.stages.length))],
      ['Transactions', `${txs.length} (${ok} successful)`],
      ['Gas used in total', esc(int(gas))],
      ['Reconciliation checks', tag(allRec, 'All passed at every stage', 'A check failed')],
      ['Recorded build', m.build ? `${code(String(m.build.gitCommit).slice(0, 12))}${m.build.srcOrScriptModified ? ' <span class="tag tag-warn">modified</span>' : ''}` : '<span class="na">Not recorded</span>'],
    ])}
    <p><a href="${href(ui, 'activity')}">Full transaction history</a> · <a href="${href(ui, 'security')}">Security &amp; Verification</a></p></section>`;
  },

  generic(m, i, ui) {
    return `<section class="panel"><p>This recorded stage has no dedicated walkthrough view. Its recorded changes and transactions are listed below.</p></section>`;
  },
};

function partitionBar(m, i) {
  const s = m.shard(i);
  const total = s.basisTotal;
  if (total === 0n) return '<p class="empty">No LP USDC at this stage.</p>';
  const parts = [
    [SERIES[0], s.freeSum],
    [SERIES[1], s.committedSum],
    [SERIES[2], s.lentPrincipal],
  ];
  const segs = parts
    .filter(([, v]) => v > 0n)
    .map(([ser, v]) => `<div class="pbar-seg ${ser.cls}" style="flex-grow:${Number((v * 10n ** 4n) / total)}" title="${esc(ser.label)}: ${esc(units(v, DEC.usdc))} tUSDC"></div>`)
    .join('');
  const capW = Number((s.fundableNow * 10n ** 4n) / total) / 100;
  return `<div class="pbar" role="img" aria-label="Partition of LP USDC; values listed below">${segs}</div>
  <div class="capbar" aria-hidden="true"><div class="capbar-fill" style="width:${capW}%"></div></div>
  <ul class="legend legend-values">${parts
    .map(([ser, v]) => `<li><span class="sw ${ser.cls}" aria-hidden="true"></span>${esc(ser.label)}: ${U(v)} (${esc(pct(v, total) ?? '—')})</li>`)
    .join('')}
  <li><span class="sw capsw" aria-hidden="true"></span>Capacity now (fundable, a limit on new quotes): ${U(s.fundableNow)}</li></ul>`;
}

function commitmentCards(m, i, ui) {
  const s = m.shard(i);
  if (!s.commitments.length) return '<section class="panel"><p class="empty">No commitments recorded at this stage.</p></section>';
  return `<div class="grid2">${s.commitments
    .map((c) => {
      const hookName = m.role(m.addresses[c.hook]) || c.hook;
      const state = m.stateLabel(c.state);
      const price = m.quotePrice(c);
      const hp = m.hookPrice(i, c.hook);
      const q = big(c.q);
      const partRows = m.lpNames.map((n) => ({
        cells: [`LP&nbsp;${esc(n)}`, U(c.partsUsdc?.[n]), esc(pct(c.partsUsdc?.[n], q) ?? '—')],
        cls: n === ui.lp ? 'mine' : '',
      }));
      const partSum = m.lpNames.reduce((a, n) => a + (big(c.partsUsdc?.[n]) ?? 0n), 0n);
      const ttl = big(c.deadline) > 0n ? big(c.deadline) - big(m.stages[i].timestamp) : null;
      return `<section class="panel"><h3>${esc(hookName)} · quote #${esc(String(c.k))}</h3>
      ${rows([
        ['State', esc(state)],
        ['Pays from shared shard', U(q)],
        ['Receives', W(big(c.poolWeth))],
        ['Fill price', price ? `${esc(units(price, DEC.usdc))} tUSDC per tWETH` : '<span class="na">Not applicable</span>', price ? 'derived: quote ÷ WETH received' : ''],
        ['Hook price now', hp === null ? '<span class="na">Not recorded</span>' : `${esc(units(hp, DEC.usdc))} tUSDC per tWETH`, 'recorded hookPrices'],
        ['Funders', esc(int(c.funders))],
        ['Deadline', big(c.deadline) > 0n ? `${esc(utc(c.deadline))}` : '—', ttl !== null && ttl > 0n ? `${esc(duration(ttl))} after this block` : ''],
      ])}
      ${big(c.state) !== 0n ? table(['Funder', 'Part of quote', 'Share'], partRows) + `<p class="note">Parts sum to ${units(partSum, DEC.usdc)} tUSDC ${tag(partSum === q, 'equals quote size', 'differs from quote size')}</p>` : '<p class="muted">Closed: the shard clears a commitment after settlement.</p>'}
      </section>`;
    })
    .join('')}</div>
  ${how(`<p>Each LP's part is ${code('partOf(hook, k, lp)')}, read from the shard. Rule X splits a quote over LPs in proportion to their remaining risk capacity, with exact largest-remainder rounding, so parts always sum to the quote. Fill price = quote USDC × 1e18 ÷ pool WETH, in tUSDC per tWETH. State labels come from the recording's ${code('parameters.commitmentStateCodes')} (codes of ${code('RuleXLedger')}).</p>`)}`;
}

function lendingTable(m, i, ui) {
  const s = m.shard(i);
  const body = m.lpNames.map((n) => {
    const x = m.lp(i, n);
    return {
      cells: [`LP&nbsp;${esc(n)}`, SH(x.shares), U(x.lentPrincipal), U(x.lentValue), U(x.unrealized, { signed: true }), U(x.realized, { signed: true })],
      cls: n === ui.lp ? 'mine' : '',
    };
  });
  body.push({
    cells: ['<strong>Sleeve total</strong>', SH(big(s.sleeve.accountedShares)), U(s.lentPrincipal), U(s.lentValue), '', ''],
    cls: 'total',
  });
  return `${table(['LP', 'Vault shares', 'Principal', 'Value (conservative)', 'Unrealized', 'Realized'], body)}
  ${how(`<p>Fields come from ${code('LendingSleeve.positionOf(lp)')}: shares, principal (cost basis), conservative value = ${code('min(previewRedeem, convertToAssets)')}, and realized result. Unrealized = value − principal while shares are held. Vault shares have 12 decimals (the OpenZeppelin vault's decimals offset). All lending income in this run comes from the simulated vault mint.</p>
  ${rows([
    ['Vault total assets', U(s.vault.totalAssets)],
    ['Vault share supply', SH(s.vault.totalSupply)],
    ['Shares physically held by the sleeve', SH(big(s.sleeve.physicalShares))],
    ['Unattributed shares / assets', `${SH(big(s.sleeve.unattributedShares))} / ${U(big(s.sleeve.unattributedAssets))}`],
    ['Factory exposure to this vault (principal)', U(s.factoryExposure)],
    ['Sleeve disabled', s.sleeve.disabled ? 'Yes' : 'No'],
  ])}`, 'Definitions and sleeve totals')}`;
}

function resultsTable(m, i, ui) {
  const body = m.lpNames.map((n) => {
    const x = m.lp(i, n);
    return {
      cells: [
        `LP&nbsp;${esc(n)}`,
        U(x.deposited),
        x.trading === null ? `<span class="na">Unavailable</span>` : U(x.trading, { signed: true }),
      ],
      cls: n === ui.lp ? 'mine' : '',
    };
  });
  return `${table(['LP', 'Deposited', 'Trading result'], body)}
  ${how(tradingFormula())}`;
}

function tradingFormula() {
  return `<p><strong>Trading result</strong> = (in-shard USDC + lent principal + USDC paid out to the LP) − deposited − realized lending income.</p>
  <ul>
    <li>in-shard USDC = ${code('free.usdc + locked.usdc + committedUsdc + owed[0]')} (open quotes at the USDC they cost; WETH is not marked to a price)</li>
    <li>lent principal = ${code('lending.principal')}</li>
    <li>paid out = ${code('claims.usdc')} − its value at the deposit stage (PoolManager ERC-6909 claims)</li>
    <li>deposited = in-shard USDC + lent principal at the ${code('deposits')} stage</li>
  </ul>
  <p>All terms are recorded raw TEST USDC (6 decimals); the arithmetic is exact. The formula assumes a single deposit, which holds for this run. The dashboard reports it as unavailable if an LP deposits again or holds TEST WETH.</p>`;
}

function portfolioTable(m, i, ui) {
  const body = m.lpNames.map((n) => {
    const x = m.lp(i, n);
    const lending = x.realized + x.unrealized;
    const status = x.leaving ? 'Exited (leaving)' : x.deposited ? 'Active' : 'No position';
    return {
      cells: [
        `LP&nbsp;${esc(n)}`,
        esc(status),
        x.deposited === null ? '—' : U(x.deposited),
        x.trading === null ? '<span class="na">Unavailable</span>' : U(x.trading, { signed: true }),
        U(lending, { signed: true }) + (x.unrealized !== 0n ? ` <span class="small muted">(incl. ${units(x.unrealized, DEC.usdc)} unrealized)</span>` : ''),
        U(x.inShardUsdc + (x.shares > 0n ? x.lentValue : 0n)),
        x.withdrawn === null ? '—' : U(x.withdrawn),
      ],
      cls: n === ui.lp ? 'mine' : '',
    };
  });
  return `${table(['LP', 'Status', 'Deposited', 'Trading result', 'Lending income (simulated)', 'In vault now', 'Withdrawn (claims)'], body)}
  ${how(`${tradingFormula()}<p><strong>Lending income</strong> = ${code('lending.realized')} + unrealized (value − principal). <strong>In vault now</strong> = in-shard USDC + conservative value of lending shares. <strong>Withdrawn</strong> = PoolManager USDC claims paid back to the LP.</p>`)}`;
}

// ---------------------------------------------------------------- destinations

function pageOverview(m, ui) {
  const i = ui.stage;
  const s = m.shard(i);
  const st = m.stages[i];
  const transactions = m.stages.slice(0, i + 1).flatMap((stage) => stage.transactions || []).slice(-3).reverse();
  return `<div class="overview-title"><h1 class="page-title">Portfolio overview</h1>
    <a class="text-link" href="${frameHref(ui, 0)}">Start walkthrough</a></div>
  <div class="overview-grid">
    <section class="balance-card">
      <div class="coin-art"><span class="coin-face">${pig}<i class="mascot-coin" aria-hidden="true"></i>
        <button type="button" id="mascot-replay" class="mascot-replay" data-action="play-mascot" aria-label="Replay piggy bank animation" title="Replay piggy bank animation"></button></span></div>
      <div class="balance-copy"><h2>Liquidity balance</h2>
      <p class="balance-amount">${U(s.backing.usdc)}</p>
      <p class="balance-caption">Accounted USDC backing in the shared shard</p></div>
      <div class="balance-foot"><span>Recorded block <b>${int(st.block)}</b></span><a href="${href(ui, 'monitor')}">View liquidity</a></div>
    </section>
    <section class="panel snapshot"><h2>Reserve snapshot</h2>
      <div class="snapshot-grid">
      ${tile('LP accounts', int(s.lpAccounts))}
      ${tile('Open quotes', int(s.openCommitments))}
      ${tile('Fundable capacity', U(s.fundableNow))}
      ${tile('Lent principal', U(s.lentPrincipal))}
      </div></section>
    <section class="panel allocation"><h2>Capital allocation</h2>
      <p class="subline">LP capital by recorded stage · TEST USDC</p>
      ${partitionChart(m, i)}</section>
    <section class="panel recent"><h2>Recent activity</h2>
      <p class="subline">Through stage ${i + 1} · ${esc(st.key)}</p>
      <ul class="recent-list">${transactions.map((t) => `<li><span class="receipt-icon" aria-hidden="true"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M6 3h12v18l-3-2-3 2-3-2-3 2zM9 8h6M9 12h4"/></svg></span>
        <div><strong>${esc(describeTx(t, m))}</strong><small>${esc(m.role(t.from) || short(t.from))} · Block ${int(t.block)} · ${big(t.status) === 1n ? 'Success' : 'Reverted'}</small></div></li>`).join('')}</ul>
      ${transactions.length ? '' : '<p class="empty">No recorded transactions yet.</p>'}
      <a class="text-link" href="${href(ui, 'activity')}">View all activity</a></section>
  </div>
  <section class="panel"><h2>Reserve assets</h2>${provenance(m, i)}${custodyTable(m, i)}</section>
  <section class="panel reserve-guide"><div><h2>How the reserve works</h2>
    <p>Independent Uniswap v4 hooks draw on one shard. Each quote records its LP funders. The lending sleeve can lend idle USDC to an ERC-4626 vault.</p>
    <a class="text-link" href="${href(ui, 'hooks')}">Explore hooks</a></div><figure>${diagram()}</figure></section>`;
}

function sheet(label, content, id = '') {
  return `<details class="sheet"${id ? ` id="${esc(id)}"` : ''}><summary>${esc(label)}</summary><div class="sheet-body">${content}</div></details>`;
}

function recordingDetails(m, i) {
  return sheet('Recording details', provenance(m, i));
}

// Bar geometry uses bounded integer ratios. The labels retain the original token precision.
function historyBars(m, ui, label, read) {
  const values = m.stages.map((stage) => read(stage.index));
  const peak = values.reduce((highest, value) => value > highest ? value : highest, 0n);
  return `<section class="panel history-card"><h2>${esc(label)}</h2>
    <div class="chart-value">${U(values[ui.stage])}</div>
    <div class="history-bars" role="group" aria-label="${esc(label)} by stage">${m.stages.map((stage, i) => {
      const value = values[i];
      const height = peak > 0n && value != null ? Number(value * 1000n / peak) / 10 : 0;
      const tip = `Stage ${i + 1} · ${stage.stage} · ${units(value, DEC.usdc)} tUSDC`;
      return `<a class="history-bar" id="history-stage-${i}" href="${href(ui, ui.route, { stage: i })}" aria-label="${esc(tip)}" title="${esc(tip)}" ${i === ui.stage ? 'aria-current="step"' : ''}>
        <span class="bar-track"><i style="height:${height}%;"></i></span><small>${i + 1}</small></a>`;
    }).join('')}</div><p class="chart-caption">Select a stage · Peak ${U(peak)}</p></section>`;
}

function pageLending(m, ui) {
  const i = ui.stage;
  const shard = m.shard(i);
  return `<h1 class="page-title">Lending &amp; earnings</h1>
    <div class="visual-grid">${historyBars(m, ui, 'Lent principal', (j) => m.shard(j).lentPrincipal)}
    <section class="panel"><h2>Lending sleeve</h2><div class="metric-stack">
    ${tile('Conservative value', U(shard.lentValue))}${tile('Lending headroom', U(shard.lendHeadroom))}
    ${tile('LPs holding shares', int(shard.sleeve.holders))}</div></section></div>
    <section class="panel results-card"><h2>LP earnings</h2><p class="subline">Scripted trading results and simulated lending income</p>${earningsChart(m, i)}</section>
    ${sheet('Lending balances by LP', lendingTable(m, i, ui))}
    ${sheet('Earnings breakdown', portfolioTable(m, i, ui))}
    ${recordingDetails(m, i)}`;
}

function tile(label, value) {
  return `<div class="tile"><span class="tile-label">${esc(label)}</span><span class="tile-value">${value}</span></div>`;
}

function pagePosition(m, ui) {
  const i = ui.stage;
  const x = m.lp(i, ui.lp);
  const s = m.shard(i);
  if (!x) return `<h1 class="page-title">LP positions</h1><p class="empty">No data for LP ${esc(ui.lp)} at this stage.</p>`;
  const parts = s.open.map((c) => ({
    cells: [esc(m.role(m.addresses[c.hook]) || c.hook), `#${esc(String(c.k))}`, U(c.partsUsdc?.[ui.lp]), esc(pct(c.partsUsdc?.[ui.lp], c.q) ?? '—'), U(c.q)],
  }));
  const hist = m.stages.map((st) => {
    const y = m.lp(st.index, ui.lp);
    return {
      cells: [
        `${st.index + 1}. ${esc(st.key)}`,
        U(y.walletUsdc),
        U(y.inShardUsdc),
        U(y.lentPrincipal),
        y.trading === null ? '<span class="na">—</span>' : U(y.trading, { signed: true }),
        U(y.realized + y.unrealized, { signed: true }),
        U(y.claimsUsdc),
      ],
      cls: st.index === i ? 'sel' : '',
    };
  });
  return `<h1 class="page-title">LP positions</h1>
  <div class="visual-grid">${historyBars(m, ui, `LP ${ui.lp} · USDC in the shard`, (j) => m.lp(j, ui.lp)?.inShardUsdc)}
  <section class="panel"><h2>LP ${esc(ui.lp)} <span class="tag">${x.leaving ? 'Exited' : x.deposited ? 'Funded' : 'No deposit'}</span></h2>
  <div class="metric-stack">${tile('Deposited', U(x.deposited))}
  ${tile('Withdrawn in claims', U(x.withdrawn))}${tile('Lent principal', U(x.lentPrincipal))}</div></section></div>
  <section class="panel"><h2>Earnings</h2><div class="metric-strip">
  ${tile('Trading · scripted price', U(x.trading, { signed: true }))}
  ${tile('Realized lending · simulated', U(x.realized, { signed: true }))}
  ${tile('Unrealized lending · simulated', U(x.unrealized, { signed: true }))}</div></section>
  ${sheet('Wallet and position details', `${code(x.address)}
  ${rows([
    ['Free USDC in the shard', U(x.free)],
    ['Locked for a queued exit', U(x.locked)],
    ['Committed to open quotes (at cost)', U(x.committed)],
    ['Owed to you after leaving', `${U(x.owed0)} · ${W(x.owed1)}`],
    ['Free WETH in the shard', W(x.freeWeth)],
    ['Lent to the sleeve (principal)', U(x.lentPrincipal)],
    ['Lending value (conservative)', U(x.lentValue)],
    ['Wallet: TEST USDC (ERC-20)', U(x.walletUsdc)],
    ['Wallet: PoolManager USDC claims', U(x.claimsUsdc)],
  ])}
  ${how(tradingFormula())}`)}
  ${sheet('Open quote allocations', parts.length ? table(['Hook', 'Quote', 'Your part', 'Share of quote', 'Quote size'], parts) : '<p class="empty">No open quotes.</p>')}
  ${sheet('Results across LPs', earningsChart(m, i) + portfolioTable(m, i, ui))}
  ${sheet('Position history', table(['Stage', 'Wallet tUSDC', 'In shard', 'Lent principal', 'Trading result', 'Simulated lending income', 'PoolManager claims'], hist))}
  ${recordingDetails(m, i)}`;
}

function pageHooks(m, ui) {
  const i = ui.stage;
  const s = m.shard(i);
  const hooks = Object.keys(m.addresses).filter((k) => /^hook[A-Z]$/.test(k));
  const swaps = m.stages.flatMap((stage) => stage.transactions || []).filter((tx) => /^swap\(/.test(tx.function || ''));
  const poolCards = hooks.map((key, index) => {
    const hook = m.role(m.addresses[key]) || key;
    const open = s.open.filter((c) => c.hook === key);
    const receipts = swaps.filter((t) => m.swapHook(t) === key);
    const price = m.hookPrice(i, key);
    return `<article class="panel pool-card"><div class="pool-heading"><span class="pool-glyph" aria-hidden="true">${index % 2 ? '◇' : '◉'}</span>
      <h2>${esc(hook)}</h2><span class="pool-status">${open.length ? `${open.length} open` : 'No open quotes'}</span></div>
      <span class="metric-label">Scripted price</span><div class="pool-price">${U(price)} <small>/ tWETH</small></div>
      <div class="pool-foot"><span>Swaps in recording</span><strong>${int(receipts.length)}</strong></div>
      ${sheet('Pool details and swaps', rows([
        ['Hook contract', code(m.addresses[key])], ['Pool ID', code(m.addresses['poolId' + key.slice(-1)])],
        ['Funded asset', 'TEST USDC'], ['Quote asset', 'TEST WETH'],
      ]) + txTable(m, receipts, ui))}</article>`;
  }).join('');
  const unassigned = swaps.filter((tx) => !m.swapHook(tx));
  return `<h1 class="page-title">Hooks &amp; curators</h1>
    <section class="panel pool-map"><div class="map-heading"><h2>Shared liquidity</h2><span>Uniswap v4</span></div>
    <div class="network-map"><div class="network-source"><span class="reserve-orb" aria-hidden="true">${pig}</span><strong>Shared shard</strong><small>${U(s.backing.usdc)} backing</small></div>
      <div class="map-branches">${hooks.map((key) => `<div class="map-branch"><span class="branch-wire" aria-hidden="true"></span><span class="map-port" aria-hidden="true"></span><strong>${esc(m.role(m.addresses[key]) || key)}</strong></div>`).join('')}</div></div></section>
    <div class="grid2">${poolCards}</div>
    ${sheet('Quote allocations', commitmentCards(m, i, ui))}
    ${sheet('Roles and addresses', rolesPanel(m))}
    ${unassigned.length ? sheet('Unattributed swaps', txTable(m, unassigned, ui)) : ''}
    ${recordingDetails(m, i)}`;
}

function rolesPanel(m) {
  return `<section class="panel" id="mon-roles" tabindex="-1"><h2>Recorded roles</h2>
  ${table(['Role', 'Address', 'Source'], Object.entries(m.addresses)
    .filter(([, v]) => typeof v === 'string' && /^0x[0-9a-fA-F]{40}$/.test(v))
    .map(([k, v]) => [esc(m.role(v)), code(v), code('addresses.' + k)]))}
  <p class="note">All signer accounts are public anvil development keys. The admin deploys the contracts and sets the scripted price. The controller lends and recalls. The recording has no separate curator role.</p></section>`;
}

function pageMonitor(m, ui) {
  const i = ui.stage;
  const s = m.shard(i);
  const routerStale = s.routerTotal !== s.routerWeight;
  const parts = [['Free', s.freeSum], ['In quotes', s.committedSum], ['Lent', s.lentPrincipal], ['Owed', s.owed.usdc]];
  const colors = ['var(--s1)', 'var(--s2)', 'var(--s3)', '#aaa'];
  let cumulative = 0n;
  const stops = parts.map(([, value], index) => {
    const start = pct(cumulative, s.basisTotal) || '0%';
    cumulative += value;
    return `${colors[index]} ${start} ${pct(cumulative, s.basisTotal) || '0%'}`;
  });
  return `<h1 class="page-title">Liquidity</h1>
  <div class="visual-grid"><section class="panel" id="mon-exposure"><h2>Capital allocation</h2>
  <div class="allocation-mix"><div class="allocation-ring" aria-hidden="true" style="--mix:${s.basisTotal > 0n ? `conic-gradient(${stops.join(',')})` : 'var(--divider)'}"><span>USDC</span></div>
  <dl class="mix-legend">${parts.map(([label, value], j) => `<div><dt><i style="background:${colors[j]}"></i>${label}</dt><dd>${U(value)}</dd></div>`).join('')}</dl></div></section>
  ${historyBars(m, ui, 'Fundable capacity', (j) => m.shard(j).fundableNow)}</div>
  <section class="panel" id="mon-backing"><h2>Reserve backing</h2><div class="metric-strip">${tile('USDC backing', U(s.backing.usdc))}${tile('WETH backing', W(s.backing.weth))}</div>
  ${sheet('Custody by asset', custodyTable(m, i))}</section>
  ${sheet('Exposure and quote details', `${partitionBar(m, i)}
  ${rows([
    ['Capacity now (fundable)', U(s.fundableNow)],
    ['Capacity hint (after pending activations)', U(s.capacityHint)],
    ['Lendable (sleeve view of unlocked USDC)', U(s.lendable)],
    ['Router weight of this shard', U(s.routerWeight)],
    ['CapitalRouter total', U(s.routerTotal), routerStale ? `differs from the shard's router weight; the router last updated at stage ${m.lastChanged(i, (j) => String(m.shard(j).routerTotal)) + 1} (it changes only on join or ${code('sync')})` : ''],
    ['Router members', esc(int(s.routerMembers))],
  ])}
  <h3>Over the run</h3>
  ${partitionChart(m, i)}
  <h3>Open quotes</h3>
  ${s.open.length ? table(['Hook', 'Quote', 'Pays', 'Receives', 'Deadline'], s.open.map((c) => [esc(m.role(m.addresses[c.hook]) || c.hook), `#${esc(String(c.k))}`, U(c.q), W(c.poolWeth), esc(utc(c.deadline))])) : '<p class="empty">No open quotes at this stage.</p>'}
  `)}
  ${sheet('Lending sleeve', `
  ${rows([
    ['Lend limit', `${esc(ppm(s.maxLendPpm))} of uncommitted USDC`],
    ['Lend headroom now', U(s.lendHeadroom)],
    ['Holders', esc(int(s.sleeve.holders))],
  ])}
  ${lendingTable(m, i, ui)}`, 'mon-lending')}
  ${sheet('Roles and addresses', rolesPanel(m))}
  ${recordingDetails(m, i)}`;
}

const STAGE_TITLES = {
  deploy: 'Deployment', deposits: 'Deposits', clock: 'Time advance', trades: 'Swaps',
  lend: 'Lending', accrue: 'Simulated accrual', reprice: 'Scripted price update', settle: 'Settlement',
  recall: 'Lending recall', exitC: 'LP C withdrawal', finalize: 'Reconciliation',
};

function pageActivity(m, ui) {
  const mine = (m.lpAddress(ui.lp) || '').toLowerCase();
  const sel = ui.activityStage ?? 'all';
  const stages = m.stages.filter((s) => sel === 'all' || String(s.index) === String(sel));
  const opts = `<option value="all" ${sel === 'all' ? 'selected' : ''}>All stages</option>` +
    m.stages.map((s) => `<option value="${s.index}" ${String(sel) === String(s.index) ? 'selected' : ''}>${s.index + 1}. ${esc(STAGE_TITLES[s.stage] || s.stage)}</option>`).join('');
  const receipts = (stage) => (stage.transactions || []).filter((tx) => !ui.mine || (tx.from || '').toLowerCase() === mine);
  const totals = m.stages.map((stage) => receipts(stage).length);
  const peak = Math.max(1, ...totals);
  const count = stages.reduce((sum, stage) => sum + totals[stage.index], 0);
  const groups = stages.filter((stage) => totals[stage.index]).reverse();
  const timeline = groups.map((stage, index) => {
    const txs = receipts(stage).reverse();
    return `<details class="sheet stage-group" ${index === 0 ? 'open' : ''}>
      <summary>${esc(STAGE_TITLES[stage.stage] || stage.stage)} <small>Stage ${stage.index + 1} · ${txs.length} receipts</small></summary>
      <div class="sheet-body">${txs.map((tx) => `<details class="receipt-row"><summary>
        <span>${esc(describeTx(tx, m))}<small>${esc(m.role(tx.from) || short(tx.from))} · Block ${int(tx.block)}</small></span>
        <span class="receipt-state">${big(tx.status) === 1n ? 'Success' : 'Reverted'}</span></summary>
        ${txTable(m, [tx], ui)}</details>`).join('')}</div></details>`;
  }).join('');
  return `<h1 class="page-title">Activity</h1>
    <section class="panel activity-panel"><h2>Transactions by stage</h2>
    <div class="history-bars" role="group" aria-label="Filter receipts by stage">${m.stages.map((stage, i) => {
      const tip = `Stage ${i + 1} · ${stage.stage} · ${totals[i]} transactions`;
      return `<button class="history-bar" id="activity-bar-${i}" type="button" data-action="filter-stage" data-stage="${i}" aria-pressed="${String(sel) === String(i)}" aria-label="${esc(tip)}" title="${esc(tip)}">
      <span class="bar-track"><i style="height:${totals[i] * 100 / peak}%"></i></span><small>${i + 1}</small></button>`;
    }).join('')}</div></section>
    <div class="filters"><div class="ctl"><label for="act-stage">Stage</label><select id="act-stage" data-action="act-stage">${opts}</select></div>
    <div class="ctl ctl-check"><input type="checkbox" id="act-mine" data-action="act-mine" ${ui.mine ? 'checked' : ''}><label for="act-mine">LP ${esc(ui.lp)} only</label></div></div>
    <h2 class="section-title">Receipts <span class="count">${count}</span></h2>${timeline || '<p class="empty">No transactions for this selection.</p>'}`;
}


function pageSecurity(m, ui) {
  const checks = m.verification;
  const cards = checks
    .map(({ v, afterStage, storedOn }) => {
      const atBlock = big(v.block);
      const blockStage = afterStage || m.stages.filter((x) => big(x.block) <= atBlock).pop();
      const parts = [];
      if ('competingQuoteAccepted' in v) {
        const excess = big(v.competingQuoteUsdc) - big(v.remainingCapacityUsdc);
        parts.push(`<div class="check"><h3>Competing quote above remaining capacity</h3>
        <p>${v.competingQuoteAccepted ? tag(false, '', 'Accepted — unexpected') : tag(true, 'Refused as expected')}</p>
        ${rows([
          ['Quote requested', U(v.competingQuoteUsdc)],
          ['Remaining capacity', U(v.remainingCapacityUsdc)],
          ['Above capacity by', U(excess)],
          ['Decoded errors', (v.competingQuoteErrors || []).map((e) => code(e)).join('<br>') || '—'],
        ])}
        <details class="how"><summary>Raw revert data</summary><div class="how-body"><code class="mono hash">${esc(v.competingQuoteRevertData)}</code></div></details></div>`);
      }
      if ('illiquidRecallAccepted' in v) {
        parts.push(`<div class="check"><h3>Recall from an illiquid vault</h3>
        <p>${v.illiquidRecallAccepted ? tag(false, '', 'Accepted — unexpected') : tag(true, 'Refused as expected')}</p>
        ${rows([
          ['Setup', 'Vault liquidity set to zero on a state copy inside the simulation'],
          ['Decoded errors', (v.illiquidRecallErrors || []).map((e) => code(e)).join('<br>') || '—'],
        ])}
        <details class="how"><summary>Raw revert data</summary><div class="how-body"><code class="mono hash">${esc(v.illiquidRecallRevertData)}</code></div></details></div>`);
      }
      return `<section class="panel"><h2>Block ${int(v.block)}</h2>
      <p class="prov">State after stage ${code(blockStage?.key || '?')}${storedOn ? `; stored in the JSON with stage ${code(storedOn.key)}` : ''}. Method: ${esc(v.method || 'not recorded')}</p>
      <div class="grid2">${parts.join('')}</div></section>`;
    })
    .join('');

  const keys = [...new Set(m.stages.flatMap((s) => Object.keys(s.state?.reconciliation || {})))];
  const recRows = keys.map((k) => [esc(recLabel(k)), ...m.stages.map((s) => {
    const v = s.state?.reconciliation?.[k];
    return v === undefined ? '<span class="na">—</span>' : v ? '<span class="ok" title="Pass">✓<span class="sr"> pass</span></span>' : '<span class="bad" title="Fail">✕<span class="sr"> fail</span></span>';
  })]);
  return `<h1 class="page-title">Security &amp; network</h1>
    <section class="panel"><h2>Recording</h2><div class="metric-strip">
    ${tile('Environment', m.env.mode === 'fork' ? 'Private Unichain fork' : 'Private Anvil chain')}
    ${tile('Chain ID', esc(String(m.env.chainId ?? 'Unavailable')))}
    ${tile('Access', 'Read only')}</div></section>
    ${sheet('Contract addresses and parameters', buildSection(m))}
    ${sheet('Simulated safeguards', cards || '<p>No safeguards recorded.</p>')}
    ${sheet('Balance reconciliation', table(['Identity', ...m.stages.map((st) => String(st.index + 1))], recRows, { cls: 'matrix' }))}
    ${sheet('Recording sources', manifestSection(ui.manifest))}`;
}

/** Cross-checks of the arithmetic this dashboard displays. */
export function derivedChecks(m) {
  const out = [];
  for (const s of m.stages) {
    for (const c of s.state.commitments || []) {
      if (big(c.state) === 0n) continue;
      const total = m.lpNames.reduce((a, n) => a + (big(c.partsUsdc?.[n]) ?? 0n), 0n);
      out.push({ name: `Stage ${s.index + 1} ${s.key}: ${c.hook} quote #${c.k} parts sum to the quote`, ok: total === big(c.q), detail: `${U(total)} vs ${U(c.q)}` });
    }
    for (const c of s.state.commitments || []) {
      const fill = m.quotePrice(c);
      const prev = s.index > 0 ? m.shard(s.index - 1).open.some((d) => d.hook === c.hook && big(d.k) === big(c.k)) : false;
      const rec = m.hookPrice(s.index, c.hook);
      if (big(c.state) !== 0n && fill !== null && rec !== null && !prev) {
        out.push({ name: `Stage ${s.index + 1} ${s.key}: ${c.hook} fill price = recorded hook price`, ok: fill === rec, detail: `${units(fill, DEC.usdc)} vs ${units(rec, DEC.usdc)} tUSDC per tWETH` });
      }
    }
    const x = m.shard(s.index);
    out.push({
      name: `Stage ${s.index + 1} ${s.key}: Σ LP committed USDC = Σ open quote sizes`,
      ok: x.committedSum === x.open.reduce((a, c) => a + big(c.q), 0n),
      detail: `${U(x.committedSum)}`,
    });
    const st = m.settlementAt(s.index);
    if (st) {
      const tr = m.lpNames.reduce((a, n) => a + (m.lp(s.index, n).trading ?? 0n), 0n);
      const prevTr = m.lpNames.reduce((a, n) => a + (m.lp(s.index - 1, n).trading ?? 0n), 0n);
      out.push({ name: `Stage ${s.index + 1} ${s.key}: Σ LP trading results changed by the settlement surplus`, ok: tr - prevTr === st.surplus, detail: `${U(tr - prevTr, { signed: true })} vs ${U(st.surplus, { signed: true })}` });
      for (const c of st.closed) {
        const rec = m.hookPrice(s.index, c.hook);
        if (rec !== null) out.push({ name: `Stage ${s.index + 1} ${s.key}: implied buy-back price = recorded ${c.hook} price`, ok: st.price === rec, detail: `${units(st.price, DEC.usdc)} vs ${units(rec, DEC.usdc)} tUSDC per tWETH` });
      }
    }
  }
  const k = m.incomeStage();
  if (k >= 0) {
    const inc = m.vaultIncomeAt(k);
    const last = m.stages.length - 1;
    const realized = m.lpNames.reduce((a, n) => a + m.lp(last, n).realized + m.lp(last, n).unrealized, 0n);
    const resid = m.shard(last).vault.totalAssets;
    out.push({ name: 'Lending income to LPs + amount left in the vault = simulated income', ok: realized + resid === inc, detail: `${U(realized)} + ${U(resid)} vs ${U(inc)}` });
  }
  const last = m.stages.length - 1;
  for (const n of m.lpNames) {
    const x = m.lp(last, n);
    if (x.trading === null) continue;
    const lhs = x.deposited + x.trading + x.realized + x.unrealized;
    const rhs = x.inShardUsdc + (x.shares > 0n ? x.lentValue : 0n) + x.withdrawn;
    out.push({ name: `LP ${n}: deposited + trading + lending = in vault + withdrawn (final stage)`, ok: lhs === rhs, detail: `${U(lhs)} vs ${U(rhs)}` });
  }
  return out;
}

function buildSection(m) {
  const b = m.build;
  const p = m.parameters;
  if (!b && !p) return '<p class="empty">This recording has no build or parameter record.</p>';
  let out = '';
  if (b) {
    out += `<h3>Build</h3>${rows([
      ['Git commit', code(b.gitCommit)],
      ['Source or script modified at recording time', b.srcOrScriptModified ? '<span class="tag tag-warn">Yes</span>' : 'No'],
    ])}
    ${table(['Contract', 'Address', 'Runtime code keccak256'], Object.entries(b.runtimeCodeKeccak || {}).map(([k, h]) => [esc(m.role(m.addresses[k]) || k), code(m.addresses[k] || '—'), `<code class="mono hash">${esc(h)}</code>`]))}
    ${b.note ? `<p class="note">${esc(b.note)}</p>` : ''}`;
  }
  if (p) {
    const sec = (v) => (v === undefined ? '<span class="na">Not recorded</span>' : esc(duration(v)));
    out += `<h3>Parameters</h3>${rows([
      ['Exposure limit u', p.exposureLimitPpm_u === undefined ? '<span class="na">Not recorded</span>' : `${esc(int(p.exposureLimitPpm_u))} ppm (${esc(ppm(p.exposureLimitPpm_u))})`],
      ['Deposit activation delay', sec(p.activationDelaySeconds)],
      ['Deposit lot tenure', sec(p.lotTenureSeconds)],
      ['Queued exit maturity', sec(p.queuedExitMaturitySeconds)],
      ['Pending tranche cap', p.pendingTrancheCap === undefined ? '—' : esc(int(p.pendingTrancheCap))],
      ['Minimum deposit value', p.minDepositValueUsd === undefined ? '—' : `${esc(int(p.minDepositValueUsd))} (contract reference value, USD units)`],
      ['Lend limit (maxLendPpm)', p.maxLendPpm === undefined ? '—' : `${esc(int(p.maxLendPpm))} ppm (${esc(ppm(p.maxLendPpm))})`],
      ['Router depth', p.routerDepth === undefined ? '—' : esc(int(p.routerDepth))],
      ['Router minimum weight', p.routerMinWeightUsdcRaw === undefined ? '—' : U(p.routerMinWeightUsdcRaw)],
      ['Commitment state codes', Object.entries(p.commitmentStateCodes || {}).map(([k, v]) => `${esc(k)}: ${esc(v)}`).join('<br>') || '—'],
    ])}
    <p class="note">Source: ${esc(p.source || 'not stated')}.</p>`;
  }
  return out;
}

function manifestSection(man) {
  if (!man || man.status === 'loading') return '<p>Loading release manifest…</p>';
  if (man.status === 'missing') return '<p>Release manifest not yet generated.</p>';
  if (man.status === 'error') return '<p>Release manifest unavailable.</p>';
  const revision = man.data?.git?.gatesRunAtCommit;
  return `${revision ? rows([['Release gate revision', code(revision)]]) : ''}
    <a href="data/RC1_RELEASE_MANIFEST.json">Open release manifest</a>`;
}
