import { esc } from '../lib/render.js';
import { int, units, utc } from '../lib/num.js';
import { duration } from './lp.js';
import { deployment, explorer, releaseLabel, router02 } from './deployments.js';
import { coverage } from './activity.js';

const { funded, counter } = deployment.tokens;
const link = (path, text) => `<a href="${explorer}/${path}" target="_blank" rel="noopener noreferrer">${esc(text)}</a>`;
const row = (label, value) => `<div class="kv-row"><dt>${label}</dt><dd>${value}</dd></div>`;
const STRATEGY = { A: ['Hook A', 'Fixed edge'], B: ['Hook B', 'Size-based edge'] };

const STATUS = {
  open: ['ok', 'Open', 'Can be recycled until it expires.'],
  expired: ['warn', 'Expired', 'Anyone can recover it in kind for its funders. Recycling still works until then.'],
  reserved: ['warn', 'Reserved', 'Funding is set aside but not yet filled.'],
  'reservation-expired': ['warn', 'Reservation expired', 'It can be released back to its funders.'],
  settled: ['', 'Settled', ''],
  unverified: ['bad', 'Status unknown', 'The current state could not be read. It will be checked again.'],
};

/**
 * Seconds left before expiry, from the scan's block time plus the wall-clock time since the scan. Approximate by
 * design: the transaction itself is checked against the chain before it can be signed.
 */
export function secondsLeft(item, snapshot, elapsedSeconds) {
  if (!item.commitment || !['open', 'reserved'].includes(item.status)) return 0n;
  const left = item.commitment.deadline - snapshot.timestamp - BigInt(Math.max(0, Math.floor(elapsedSeconds)));
  return left > 0n ? left : 0n;
}

function card(item, snapshot, elapsed, ready) {
  const [tone, label, help] = STATUS[item.status];
  const [name, edge] = STRATEGY[item.hook];
  const ref = `${item.release}/${item.hook}/${item.quoteId}`;
  const left = secondsLeft(item, snapshot, elapsed);
  const settledText = item.settlement?.kind === 'recycled' ? 'Recycled' : item.settlement ? 'Recovered or released (no event records which)' : '';
  const actions = [];
  if (['open', 'expired'].includes(item.status)) {
    actions.push(`<button class="btn btn-primary" data-lookup="${ref}" ${ready ? '' : 'disabled'}>Recycle</button>`);
  }
  if (item.status === 'expired') {
    actions.push(`<button class="btn btn-secondary" data-trade-settle="recover" data-release="${item.release}" data-hook="${item.hook}"
      data-quote="${item.quoteId}" ${ready ? '' : 'disabled'}>Recover</button>`);
  }
  if (item.status === 'reservation-expired') {
    actions.push(`<button class="btn btn-secondary" data-trade-settle="lapse" data-release="${item.release}" data-hook="${item.hook}"
      data-quote="${item.quoteId}" ${ready ? '' : 'disabled'}>Release</button>`);
  }
  return `<li class="commitment-card" data-commitment="${esc(item.key)}" data-status="${item.status}">
    <div class="card-head"><strong>${name} <small>${edge}${item.release === 'legacy' ? ' · earlier release' : ''}</small></strong>
      <span class="tag ${tone ? `tag-${tone}` : ''}">${settledText || label}</span></div>
    <p class="card-amount">Paid ${units(item.opened.counterIn, counter.decimals)} pETH for ${units(item.opened.fundedOut, funded.decimals)} pUSD</p>
    ${['open', 'reserved'].includes(item.status) ? `<p class="card-time">${left > 0n ? `About ${duration(left)} left` : 'Expiring now'}</p>
      <progress max="600" value="${left > 600n ? 600 : left}" aria-label="Time left before expiry"></progress>` : ''}
    ${help && !settledText ? `<p class="note">${help}</p>` : ''}
    ${actions.length ? `<div class="card-actions">${actions.join('')}</div>` : ''}
    <details class="disclosure"><summary>Details</summary><dl class="kv">
      ${row('Commitment', `#${item.quoteId} on ${link(`address/${item.hookAddress}`, item.hookAddress)}`)}
      ${row('Release', `${releaseLabel[item.release]} · registry ID ${router02[item.release].hookIds[item.hook]}`)}
      ${row('Opened', link(`tx/${item.opened.transactionHash}`, `Block ${int(item.opened.blockNumber)}`))}
      ${item.commitment ? row('Deadline', utc(item.commitment.deadline)) + row('Original funders', int(item.commitment.funders)) : ''}
      ${item.settlement?.kind === 'recycled' ? row('Recycled', link(`tx/${item.settlement.transactionHash}`, `Block ${int(item.settlement.blockNumber)}`)) : ''}
      ${item.error ? row('Read error', esc(item.error)) : ''}
    </dl></details></li>`;
}

/** Commitment cards from discovery. Active ones first; settled ones collapsed. */
export function renderCommitmentCards(discovery, { ready, now = Date.now() } = {}) {
  if (!discovery) return '';
  if (!discovery.result) {
    return discovery.loading ? '<p class="note">Looking for trades sent from this wallet…</p>'
      : `<p class="note">Your commitments could not be loaded (${esc(discovery.error ?? 'network error')}). Retrying automatically. You can still find one by its quote ID below.</p>`;
  }
  const d = discovery.result;
  const elapsed = (now - discovery.at) / 1000;
  const active = d.items.filter(i => i.status !== 'settled');
  const settled = d.items.filter(i => i.status === 'settled');
  return `${coverage(d)}
    ${active.length ? `<ul class="commitment-cards">${active.map(i => card(i, d.snapshotBlock, elapsed, ready)).join('')}</ul>`
      : '<p class="empty-state">No open commitments from this wallet.</p>'}
    ${settled.length ? `<details class="disclosure" id="settled-commitments"><summary>Settled (${settled.length})</summary>
      <ul class="commitment-cards">${settled.map(i => card(i, d.snapshotBlock, elapsed, ready)).join('')}</ul></details>` : ''}`;
}
