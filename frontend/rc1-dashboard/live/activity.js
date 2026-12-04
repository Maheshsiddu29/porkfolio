import { LP_ACTION_LABEL } from '../../../sdk/src/live02-lp.ts';
import { esc } from '../lib/render.js';
import { int } from '../lib/num.js';
import { explorer, releaseLabel } from './deployments.js';

// Session observations only. The transaction manager owns confirmation, effect verification and reorg detection.
export function observeReceipt(entries, state) {
  const journal = state.journal;
  if (!journal?.hash) return;
  if (state.status === 'reorg') {
    entries.delete(journal.hash);
    return;
  }
  if (!['success', 'revert'].includes(state.status) || !state.receipt) return;
  const { intent, account, hash } = journal;
  const trade = intent.kind === 'trade';
  const result = state.result;
  const release = intent.release ?? 'legacy';
  const label = trade ? (intent.order.kind === 'recycle' ? 'Recycle commitment' : 'Trade') :
    intent.kind === 'lp' ? LP_ACTION_LABEL[intent.action] : 'Token approval';
  const hook = trade ? result?.hook : intent.hook;
  const id = trade ? result?.id : intent.quoteId;
  const key = hook && id != null ? `${release}/${hook}/${id}` : null;
  entries.set(hash, { account, hash, block: state.receipt.blockNumber, status: state.status, label,
    key, hook, id, release, open: result?.status === 'open', settled: result?.settled });
}

export function walletEntries(entries, account) {
  return [...entries.values()].filter(entry => entry.account.toLowerCase() === account?.toLowerCase()).reverse();
}

export function knownCommitments(entries, account) {
  const known = new Map();
  for (const e of entries.values()) {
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

export function renderActivity(entries, account) {
  const items = walletEntries(entries, account);
  if (!items.length) return `<p class="empty-state">${account ? 'No confirmed transactions in this session.' :
    '<a href="#wallet">Connect a wallet</a> to see its transactions.'}</p>`;
  return `<ul class="activity-list">${items.map(e => `<li><div><strong>${esc(e.label)}</strong>
    <small>${e.key ? `${releaseLabel[e.release]} Hook ${e.hook} · #${e.id} · ` : ''}${e.status === 'revert' ? 'Reverted' : 'Confirmed'}</small></div>
    <a href="${explorer}/tx/${esc(e.hash)}" target="_blank" rel="noopener noreferrer">Block ${int(e.block)}</a></li>`).join('')}</ul>`;
}
