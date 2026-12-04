import { LP_ACTION_LABEL } from '../../../sdk/src/live02-lp.ts';
import { esc } from '../lib/render.js';
import { int, units } from '../lib/num.js';
import { deployment, explorer, releaseLabel } from './deployments.js';

const MAX_SAVED = 200;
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
  const entry = { chainId: deployment.chainId, account, hash, block: state.receipt.blockNumber,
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

// ------------------------------------------------------------------ rendering
const strategy = hook => hook === 'A' ? 'Hook A · fixed edge' : 'Hook B · size-based edge';

export function renderActivity(entries, account, { discovery, unverified = [] } = {}) {
  if (!account) return '<p class="empty-state"><a href="#wallet">Connect a wallet</a> to see its transactions.</p>';
  const items = walletEntries(entries, account);
  const own = items.length ? `<ul class="activity-list">${items.map(e => `<li><div><strong>${esc(e.label)}</strong>
    <small>${e.key ? `${releaseLabel[e.release]} · Hook ${e.hook} · #${e.id} · ` : ''}${e.status === 'revert' ? 'Reverted' : 'Confirmed'}
      · <span class="source-tag">${e.source === 'saved' ? 'Saved in this browser · re-verified' : 'This session'}</span></small></div>
    ${txLink(e.hash, `Block ${int(e.block)}`)}</li>`).join('')}</ul>`
    : '';
  const skipped = unverified.filter(r => r.verification !== 'verified');
  const notice = skipped.length ? `<p class="note">${skipped.length} saved transaction${skipped.length > 1 ? 's' : ''} could not be re-verified
    ${skipped.some(r => r.verification === 'unavailable') ? '(the network could not be reached; retrying later)' : '(not found on the current chain)'} and
    ${skipped.length > 1 ? 'are' : 'is'} not shown.</p>` : '';
  const empty = !items.length && !skipped.length ? '<p class="empty-state">No transactions from this browser for this wallet yet.</p>' : '';
  return `<h2>From this browser</h2>
    <p class="note">Transactions you confirmed here, kept for this wallet on this device and re-checked against Sepolia each time the page loads.</p>
    ${own}${empty}${notice}
    <h2>Found on-chain</h2>${renderDiscoveredActivity(discovery)}`;
}

/** Trades this wallet sent directly, and their recycles, from the commitment scan. Never presented as exhaustive. */
export function renderDiscoveredActivity(discovery) {
  if (!discovery || discovery.loading && !discovery.result) return '<p class="note">Searching Sepolia for trades sent from this wallet…</p>';
  if (!discovery.result) return `<p class="note">The on-chain search is unavailable right now (${esc(discovery.error ?? 'network error')}). It will retry.</p>`;
  const d = discovery.result;
  const rows = d.items.flatMap(item => {
    const opened = `<li><div><strong>Trade opened commitment #${item.quoteId}</strong><small>${releaseLabel[item.release]} ${strategy(item.hook)} ·
      ${units(item.opened.fundedOut, deployment.tokens.funded.decimals)} pUSD</small></div>${txLink(item.opened.transactionHash, `Block ${int(item.opened.blockNumber)}`)}</li>`;
    const settled = item.settlement?.kind === 'recycled' ? `<li><div><strong>Commitment #${item.quoteId} recycled</strong>
      <small>${releaseLabel[item.release]} ${strategy(item.hook)} · settled to its original funders</small></div>${txLink(item.settlement.transactionHash,
      `Block ${int(item.settlement.blockNumber)}`)}</li>` : '';
    return [opened, settled];
  }).join('');
  return `${coverage(d)}${rows ? `<ul class="activity-list">${rows}</ul>` : '<p class="empty-state">No trades from this wallet were found in the scanned blocks.</p>'}`;
}

/** Scope and completeness of a discovery result, in plain language. */
export function coverage(d) {
  const warning = d.complete ? '' : ` <strong>The search is incomplete:</strong> ${[
    d.gaps.length && `${d.gaps.length} block range${d.gaps.length > 1 ? 's' : ''} could not be read`,
    d.reorged && 'some blocks changed during the search', d.unreadSenders && 'some transactions could not be read',
    d.unreadBlocks && 'some blocks could not be read'].filter(Boolean).join('; ')}. Results may be missing.`;
  return `<p class="note coverage" data-complete="${d.complete}">Trades sent directly from this wallet, found in blocks ${int(d.fromBlock)}–${int(d.toBlock)}.
    Trades sent through another account or relayer are not included.${warning}</p>`;
}
