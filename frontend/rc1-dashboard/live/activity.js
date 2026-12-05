import { LP_ACTION_LABEL } from '../../../sdk/src/live02-lp.ts';
import { esc } from '../lib/render.js';
import { int, units, utc } from '../lib/num.js';
import { deployment, explorer, releaseLabel } from './deployments.js';
import { clock, day, icon } from './ui.js';

const MAX_SAVED = 200;
const LP_TYPE = { 'approve-gateway': 'approval', 'approve-claims': 'approval', 'approve-claims-gateway': 'approval',
  'mint-claims': 'conversion', 'redeem-claims': 'conversion', deposit: 'deposit', redeem: 'withdrawal', recover: 'recovery',
  lapse: 'recovery' };
const txLink = (hash, text) => `<a href="${explorer}/tx/${esc(hash)}" target="_blank" rel="noopener noreferrer">${esc(text)}</a>`;

// Receipts enter here only after the transaction manager has confirmed and verified them (or confirmed a revert).
export function observeReceipt(entries, state) {
  const journal = state.journal;
  if (!journal?.hash) return null;
  if (state.status === 'reorg') {
    entries.delete(journal.hash);
    return null;
  }
  if (!['success', 'revert'].includes(state.status) || !state.receipt) return null;
  const { intent, account, hash } = journal;
  const trade = intent.kind === 'trade';
  const result = state.result;
  const release = intent.release ?? 'legacy';
  const symbol = deployment.tokens[intent.token]?.symbol;
  const label = trade ? (intent.order.kind === 'recycle' ? 'Recycle commitment' : 'Trade') :
    intent.kind === 'lp' ? LP_ACTION_LABEL[intent.action] :
    intent.kind === 'erc20' ? `Approve ${symbol} for Permit2` : `Authorize ${symbol} trading`;
  const hook = trade ? result?.hook : intent.hook;
  const id = trade ? result?.id : intent.quoteId;
  const key = hook && id != null ? `${release}/${hook}/${id}` : null;
  const type = trade ? (intent.order.kind === 'recycle' ? 'recycle' : 'swap')
    : intent.kind === 'lp' ? LP_TYPE[intent.action] ?? 'other' : 'approval';
  const entry = { chainId: deployment.chainId, account, hash, block: state.receipt.blockNumber, type,
    blockHash: state.receipt.blockHash, status: state.status, label, key, hook, id, release,
    open: result?.status === 'open', settled: result?.settled ?? null, source: 'session' };
  entries.set(hash, entry);
  return entry;
}

export function walletEntries(entries, account) {
  return [...entries.values()].filter(entry => entry.account.toLowerCase() === account?.toLowerCase())
    .sort((a, b) => Number(BigInt(b.block) - BigInt(a.block)));
}

export function knownCommitments(entries, account) {
  const known = new Map();
  for (const e of [...entries.values()].sort((a, b) => Number(BigInt(a.block) - BigInt(b.block)))) {
    if (!e.key || e.status !== 'success') continue;
    if (e.open) known.set(e.key, e);
    else known.delete(e.key);
  }
  return walletEntries(known, account);
}

export function verifiedTrading(entries, account) {
  let proceeds = 0n;
  let funded = 0n;
  let count = 0;
  for (const entry of entries.values()) {
    const part = entry.settled?.find(lp => lp.lp.toLowerCase() === account?.toLowerCase());
    if (part) {
      proceeds += part.received;
      funded += part.funded;
      count++;
    }
  }
  return count ? { proceeds, earnings: proceeds - funded, count } : null;
}

// ------------------------------------------------------------------ persistence across reloads
/** Records are scoped to one chain and one wallet address. */
export const activityKey = (chainId, account) => `porkfolio-activity-v1:${chainId}:${account.toLowerCase()}`;
const encode = value => JSON.stringify(value, (_, v) => typeof v === 'bigint' ? `${v}n` : v);
const decode = text => JSON.parse(text, (_, v) => typeof v === 'string' && /^\d+n$/.test(v) ? BigInt(v.slice(0, -1)) : v);

/** Saves this wallet's verified receipts (newest first, at most 200). Storage failures leave the page working. */
export function saveActivity(storage, chainId, account, entries) {
  const records = walletEntries(entries, account).filter(e => e.chainId === chainId).slice(0, MAX_SAVED)
    .map(({ source, verification, ...record }) => record);
  try {
    storage.setItem(activityKey(chainId, account), encode(records));
  } catch {
    // Private browsing or a full quota: history stays for this session only.
  }
}

/** Saved records for one wallet. They are unverified until `reconcileActivity` checks them against the chain. */
export function loadActivity(storage, chainId, account) {
  try {
    const records = decode(storage.getItem(activityKey(chainId, account)) ?? '[]');
    if (!Array.isArray(records)) return [];
    return records.filter(r => r && r.chainId === chainId && typeof r.hash === 'string' && /^0x[0-9a-f]{64}$/i.test(r.hash) &&
      typeof r.account === 'string' && r.account.toLowerCase() === account.toLowerCase() && ['success', 'revert'].includes(r.status));
  } catch {
    return [];
  }
}

/**
 * Re-checks each saved record against the chain: the receipt must exist in a canonical block, have the saved status,
 * and belong to a transaction sent by the account. Only `verified` records are shown as history. `unavailable` means
 * the RPC failed; the record is kept for the next attempt but not shown.
 */
export async function reconcileActivity(client, records, account) {
  return Promise.all(records.map(async record => {
    try {
      const receipt = await client.getTransactionReceipt({ hash: record.hash }).catch(error => {
        if (error?.name === 'TransactionReceiptNotFoundError') return null;
        throw error;
      });
      if (!receipt) return { ...record, verification: 'not-found' };
      const [block, tx] = await Promise.all([client.getBlock({ blockNumber: receipt.blockNumber }),
        client.getTransaction({ hash: record.hash })]);
      if (block.hash !== receipt.blockHash) return { ...record, verification: 'reorged' };
      const status = receipt.status === 'success' ? 'success' : 'revert';
      if (status !== record.status || tx.from.toLowerCase() !== account.toLowerCase()) return { ...record, verification: 'mismatch' };
      return { ...record, block: receipt.blockNumber, blockHash: receipt.blockHash, verification: 'verified', source: 'saved' };
    } catch {
      return { ...record, verification: 'unavailable' };
    }
  }));
}

// ------------------------------------------------------------------ unified feed

export const TYPE_LABEL = { swap: 'Trade', recycle: 'Recycle', deposit: 'Deposit', withdrawal: 'Withdrawal', payout: 'Payout',
  approval: 'Approval', conversion: 'Claim conversion', recovery: 'Recovery', other: 'Other' };
const HOOK_NAME = { A: 'Hook A', B: 'Hook B' };

/** The activity type of a receipt this browser observed, from its label (saved records predate the `type` field). */
export function typeOfEntry(entry) {
  if (entry.type) return entry.type;
  const l = entry.label ?? '';
  if (l === 'Trade') return 'swap';
  if (/^Recycle/.test(l)) return 'recycle';
  if (/^(Recover|Lapse)/.test(l)) return 'recovery';
  if (/^Deposit/.test(l)) return 'deposit';
  if (/^Withdraw/.test(l)) return 'withdrawal';
  if (/^(Convert|Mint)/.test(l)) return 'conversion';
  if (/^(Approve|Authorize)/.test(l)) return 'approval';
  return 'other';
}

/**
 * One row per transaction. Rows found in the indexed logs (`chain`) are verified on-chain wallet activity; receipts this
 * browser confirmed are merged into the same row by transaction hash, never shown twice. A browser receipt with no
 * matching log is kept as its own row and says why: a reverted transaction emits no logs, recovery and lapse emit no
 * event at all, and a transaction newer than the indexed blocks has not been indexed yet.
 */
export function mergeActivity(chainRows, entries, account, { indexedTo = null, pending = null } = {}) {
  const rows = new Map();
  for (const row of chainRows ?? []) rows.set(row.hash.toLowerCase(), { ...row, status: 'confirmed', sources: ['chain'] });
  for (const e of walletEntries(entries, account)) {
    const key = e.hash.toLowerCase();
    const browser = e.source === 'saved' ? 'saved' : 'session';
    const found = rows.get(key);
    if (found) {
      found.sources = [...found.sources, browser];
      continue;
    }
    const block = Number(e.block);
    const type = typeOfEntry(e);
    const why = e.status === 'revert' ? 'Reverted transactions emit no events.'
      : type === 'recovery' ? 'Recovery and lapse emit no event; only this browser\'s receipt shows it.'
      : indexedTo !== null && block > indexedTo ? 'Newer than the indexed blocks.'
      : 'Not found in the indexed logs.';
    rows.set(key, { hash: e.hash, blockNumber: block, timestamp: null, type, title: e.label,
      hook: e.hook ? { strategy: e.hook, release: e.release } : null, quoteId: e.id ?? null, amounts: [], details: [why],
      final: false, role: 'sender', status: e.status === 'revert' ? 'reverted' : 'confirmed', sources: [browser] });
  }
  if (pending?.hash && !rows.has(pending.hash.toLowerCase())) {
    rows.set(pending.hash.toLowerCase(), { hash: pending.hash, blockNumber: Infinity, timestamp: null, type: pending.type ?? 'other',
      title: pending.label, hook: null, quoteId: null, amounts: [], details: ['Waiting for confirmation.'], final: false,
      role: 'sender', status: 'pending', sources: ['session'] });
  }
  return [...rows.values()].sort((a, b) => b.blockNumber - a.blockNumber || (a.hash < b.hash ? -1 : 1));
}

export const PERIOD_SECONDS = { '24h': 86_400, '7d': 7 * 86_400 };

/** Filters by type, hook (A, B or none), status and period. A row with no known time is kept only by "All time". */
export function filterActivity(rows, { type = 'all', hook = 'all', status = 'all', period = 'all' } = {}, nowSeconds) {
  return rows.filter(r => (type === 'all' || r.type === type) &&
    (hook === 'all' || (hook === 'none' ? !r.hook : r.hook?.strategy === hook)) &&
    (status === 'all' || r.status === status) &&
    (period === 'all' || (r.timestamp != null && r.timestamp >= nowSeconds - PERIOD_SECONDS[period])) || (period !== 'all' &&
      r.status === 'pending' && (type === 'all' || r.type === type)));
}

const SOURCE = { chain: 'On-chain', saved: 'Saved in this browser · re-verified', session: 'This session' };
const signed = (a) => {
  const t = deployment.tokens[a.token];
  return `${a.direction === 'in' ? '+' : a.direction === 'out' ? '−' : ''}${units(a.amount, t.decimals)} ${t.symbol}`;
};

const TYPE_ICON = { swap: icon.swap, recycle: icon.recycle, deposit: icon.deposit, withdrawal: icon.withdraw, payout: icon.withdraw,
  approval: icon.key, conversion: icon.convert, recovery: icon.lock, other: icon.receipt };

function row(r) {
  const when = r.timestamp != null ? clock(BigInt(r.timestamp)) : Number.isFinite(r.blockNumber) ? `Block ${int(r.blockNumber)}` : 'Pending';
  const state = r.status === 'pending' ? ['warn', 'Pending'] : r.status === 'reverted' ? ['bad', 'Reverted']
    : r.final === false && r.sources.includes('chain') ? ['ok', 'Confirmed · recent'] : ['ok', 'Confirmed'];
  const amounts = r.amounts.filter(a => a.direction !== 'allowance').map(a => `<span class="${a.direction}">${esc(signed(a))}</span>`)
    .concat(r.amounts.filter(a => a.direction === 'allowance').map(a => `<span>Allowance ${esc(signed(a))}</span>`));
  const hook = r.hook ? `<span class="tag-hook" data-hook="${r.hook.strategy}"><i></i>${HOOK_NAME[r.hook.strategy]}</span>${r.hook.release ? ` · ${esc(releaseLabel[r.hook.release] ?? r.hook.release)}` : ''}${r.quoteId != null ? ` · #${r.quoteId}` : ''} · ` : '';
  return `<li class="feed-row" data-type="${r.type}" data-status="${r.status}" data-hash="${esc(r.hash)}" data-sources="${r.sources.join(' ')}">
    <span class="feed-ic" aria-hidden="true">${TYPE_ICON[r.type] ?? icon.receipt}</span>
    <div class="feed-main"><strong>${esc(r.title)}</strong>
      <small><span class="feed-type">${TYPE_LABEL[r.type] ?? 'Other'}</span> · ${hook}${esc(when)}
        ${r.sources.map(src => `· <span class="source-tag">${SOURCE[src]}</span>`).join(' ')}</small></div>
    <div class="feed-amounts">${amounts.join('') || '<span class="faint">—</span>'}</div>
    <div class="feed-end"><span class="tag tag-${state[0]}">${state[1]}</span></div>
    ${Number.isFinite(r.blockNumber) || r.status === 'pending' ? `<a class="link feed-link" href="${explorer}/tx/${esc(r.hash)}" target="_blank" rel="noopener noreferrer">Explorer ${icon.ext}</a>` : '<span></span>'}
    <details><summary>Details ${icon.chevd}</summary><div class="feed-detail-grid">
      <div><span>Block</span>${Number.isFinite(r.blockNumber) ? int(r.blockNumber) : 'Not yet included'}</div>
      ${r.timestamp != null ? `<div><span>Time</span>${esc(utc(BigInt(r.timestamp)))}</div>` : ''}
      ${r.quoteId != null && r.hook ? `<div><span>Commitment</span>${HOOK_NAME[r.hook.strategy]} #${r.quoteId}</div>` : ''}
      <div><span>Sources</span>${r.sources.map(src => SOURCE[src]).join(' · ')}</div>
      <div><span>Transaction</span><span class="mono">${esc(r.hash.slice(0, 10))}…${esc(r.hash.slice(-6))}</span></div>
      ${r.details.length ? `<div class="feed-detail" style="grid-column:1/-1"><span>Notes</span>${r.details.map(esc).join(' · ')}</div>` : ''}
    </div></details></li>`;
}

function filterControls(f, rows) {
  const opt = (value, label, current) => `<option value="${value}"${value === current ? ' selected' : ''}>${label}</option>`;
  const types = ['all', ...Object.keys(TYPE_LABEL).filter(t => rows.some(r => r.type === t))];
  return `<form id="activity-filters" class="feed-filters" aria-label="Filter transactions">
    <fieldset class="seg type-chips" style="margin:0"><legend class="sr">Type</legend>${types.map(t => `<label class="seg-check${t === f.type ? ' on' : ''}"><input type="radio" class="sr" name="type" value="${t}"${t === f.type ? ' checked' : ''}>${t === 'all' ? 'All' : TYPE_LABEL[t]}</label>`).join('')}</fieldset>
    <label><span class="sr">Hook</span><select name="hook" aria-label="Hook">${[['all', 'All hooks'], ['A', 'Hook A'], ['B', 'Hook B'], ['none', 'No hook']].map(([v, l]) => opt(v, l, f.hook)).join('')}</select></label>
    <label><span class="sr">Status</span><select name="status" aria-label="Status">${[['all', 'Any status'], ['confirmed', 'Confirmed'], ['pending', 'Pending'], ['reverted', 'Reverted']].map(([v, l]) => opt(v, l, f.status)).join('')}</select></label>
    <label><span class="sr">Date</span><select name="period" aria-label="Date">${[['all', 'All time'], ['24h', 'Last 24 hours'], ['7d', 'Last 7 days']].map(([v, l]) => opt(v, l, f.period)).join('')}</select></label>
  </form>`;
}

/** Day headings in UTC ("Today", "Yesterday", "02 Dec 2026"); rows without a known time are grouped as not yet timed. */
function dayLabel(timestamp, nowSeconds) {
  if (timestamp == null) return 'Pending or time unknown';
  const d = Math.floor(timestamp / 86_400), today = Math.floor(nowSeconds / 86_400);
  return d === today ? 'Today' : d === today - 1 ? 'Yesterday' : day(BigInt(timestamp));
}

/** Scope and completeness of the indexed history behind the feed, in plain language. */
export function feedCoverage(chain, historyState) {
  if (!chain) {
    if (historyState?.status === 'error') return `<p class="note coverage" data-complete="false">The on-chain history is unavailable right now (${esc(historyState.error ?? 'network error')}). It will retry. Only transactions confirmed in this browser are shown.</p>`;
    return '<p class="note coverage" data-loading="true">Reading this wallet\'s on-chain history…</p>';
  }
  const missing = Object.values(chain.coverage).filter(c => !c.complete)
    .flatMap(c => c.missing.map(([a, b]) => `${int(a)}–${int(b)}`));
  return `<p class="note coverage" data-complete="${chain.complete}">On-chain activity of this wallet in blocks ${int(chain.startBlock)}–${int(chain.head.tip.number)}${
    chain.complete ? '' : `. <strong>The history is incomplete:</strong> blocks ${[...new Set(missing)].join(', ')} could not be read yet, so transactions may be missing`}.
    ${chain.unreadSenders ? `${chain.unreadSenders} trade${chain.unreadSenders > 1 ? 's' : ''} could not be attributed because the sender was unreadable.` : ''}</p>`;
}

export function renderActivity(entries, account, { discovery, unverified = [], chain = null, history = null, filters = {}, pending = null,
  nowSeconds = Math.floor(Date.now() / 1000), limit = 25 } = {}) {
  if (!account) return '<p class="empty-state"><a href="#wallet">Connect a wallet</a> to see its transactions.</p>';
  const all = mergeActivity(chain?.rows, entries, account, { indexedTo: chain?.head.tip.number ?? null, pending });
  const shown = filterActivity(all, filters, nowSeconds);
  const skipped = unverified.filter(r => r.verification !== 'verified');
  const notice = skipped.length ? `<p class="note">${skipped.length} saved transaction${skipped.length > 1 ? 's' : ''} could not be re-verified
    ${skipped.some(r => r.verification === 'unavailable') ? '(the network could not be reached; retrying later)' : '(not found on the current chain)'} and
    ${skipped.length > 1 ? 'are' : 'is'} not shown.</p>` : '';
  // Saved records that could not be checked are not "no history": say nothing until they are verified or rejected.
  const empty = !all.length && skipped.length ? ''
    : !all.length ? `<p class="empty-state" style="box-shadow:none;border:0;background:none">${chain ? 'No transactions from this wallet were found.' : 'No transactions from this browser for this wallet yet.'}</p>`
    : !shown.length ? '<p class="empty-state" style="box-shadow:none;border:0;background:none">No transactions match these filters.</p>' : '';
  const visible = shown.slice(0, limit);
  let lastDay = null;
  const items = visible.map(r => {
    const label = dayLabel(r.timestamp, nowSeconds);
    const head = label !== lastDay ? `<li class="feed-day cap" aria-hidden="true">${esc(label)}</li>` : '';
    lastDay = label;
    return head + row(r);
  }).join('');
  return `<div class="feed-top">${filterControls(filters, all)}</div>
    <section class="glass feed-panel" aria-label="Transactions">
    <ul class="feed" data-account="${esc(account.toLowerCase())}">${items}</ul>${empty}
    ${shown.length > limit ? `<div class="load-more"><button type="button" class="btn btn-secondary btn-sm" data-feed-more>Load more (${shown.length - limit} more)</button></div>` : ''}</section>
    ${feedCoverage(chain, history)}${notice}
    <details class="disclosure" id="activity-scope"><summary>What this list can and cannot show</summary><ul class="note-list">
      <li><b>On-chain</b> rows come from the indexed logs: trades and recycles this wallet sent, its deposits, withdrawals,
        payouts, claim conversions and approvals. Logs exist only for successful transactions.</li>
      <li>Trades sent through a relayer or smart account are not found: the trader is identified only as the sender of
        the transaction.</li>
      <li>Recovering or lapsing a commitment emits no event, so those, and reverted transactions, appear only when this
        browser saw the receipt.</li>
      <li>A transaction confirmed in this browser that is also on-chain appears once, with both labels.</li>
    </ul></details>
    <section class="panel" style="margin-top:20px"><h2>Your commitments <small class="note">status read from the shard</small></h2>${renderDiscoveredActivity(discovery)}</section>`;
}

const STATUS_TEXT = { open: 'Open', expired: 'Expired, recoverable', reserved: 'Reserved', 'reservation-expired': 'Reservation expired',
  unverified: 'Status unknown' };

/**
 * Status of the commitments this wallet opened, read from the shard at the discovery block. This is inferred state, not
 * a transaction list: the transactions themselves are in the feed above. "Recovered or released" is all the chain can
 * say about a commitment that was settled without a `Recycled` event.
 */
export function renderDiscoveredActivity(discovery) {
  if (!discovery || discovery.loading && !discovery.result) return '<p class="note">Reading the commitments this wallet opened…</p>';
  if (!discovery.result) return `<p class="note">The on-chain search is unavailable right now (${esc(discovery.error ?? 'network error')}); commitment status will retry.</p>`;
  const d = discovery.result;
  const rows = d.items.map(item => {
    const status = item.status === 'settled'
      ? item.settlement?.kind === 'recycled' ? 'Recycled' : 'Recovered or released (no event records which)'
      : STATUS_TEXT[item.status] ?? item.status;
    return `<li data-commitment-status="${esc(item.key)}"><div><strong>Commitment #${item.quoteId}</strong>
      <small>${releaseLabel[item.release]} ${strategy(item.hook)} · ${units(item.opened.fundedOut, deployment.tokens.funded.decimals)} pUSD funded ·
        opened in block ${int(item.opened.blockNumber)}</small></div><span class="tag ${item.status === 'settled' ? '' : 'tag-warn'}">${esc(status)}</span></li>`;
  }).join('');
  return `${coverage(d)}${rows ? `<ul class="activity-list">${rows}</ul>` : '<p class="empty-state">No commitments opened by this wallet were found.</p>'}`;
}

const strategy = hook => hook === 'A' ? 'Hook A · fixed edge' : 'Hook B · size-based edge';

/** Scope and completeness of a discovery result, in plain language. */
export function coverage(d) {
  const warning = d.complete ? '' : ` <strong>The search is incomplete:</strong> ${[
    d.gaps.length && `${d.gaps.length} block range${d.gaps.length > 1 ? 's' : ''} could not be read`,
    d.reorged && 'some blocks changed during the search', d.unreadSenders && 'some transactions could not be read',
    d.unreadBlocks && 'some blocks could not be read'].filter(Boolean).join('; ')}. Results may be missing.`;
  return `<p class="note coverage" data-complete="${d.complete}">Trades sent directly from this wallet, found in blocks ${int(d.fromBlock)}–${int(d.toBlock)}.
    Trades sent through another account or relayer are not included.${warning}</p>`;
}
