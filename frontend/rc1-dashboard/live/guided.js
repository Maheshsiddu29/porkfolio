import { planLive02Approvals } from '../../../sdk/src/live02-approvals.ts';
import { live02MaximumPayment } from '../../../sdk/src/live02-trades.ts';
import { esc } from '../lib/render.js';
import { units, utc } from '../lib/num.js';
import { deployment } from './deployments.js';
import { renderMessage } from './messages.js';

export const GUIDE_STEPS = [['erc20', 'Approve token'], ['permit2', 'Authorize trading'], ['review', 'Review swap'], ['confirm', 'Confirm']];
const APPROVAL_KINDS = ['erc20', 'permit2'];

/**
 * The approvals a quoted order still needs, from the last wallet snapshot. The SDK planner asks only for missing steps
 * and only for the order's maximum payment. `validateLive02Trade` re-reads both allowances before anything is signed.
 */
export function guidePlan(quote, snapshot) {
  const order = quote.intent.order;
  const token = order.kind === 'recycle' ? 'funded' : 'counter';
  const state = snapshot?.[token];
  if (!state) return null;
  return { token, ...planLive02Approvals(token, state, live02MaximumPayment(order), quote.block.timestamp, order.deadline) };
}

/** Step states for the progress list: done, current, next, or skipped (already in place before this flow started). */
export function guideProgress(plan, tx, done) {
  const missing = new Set(plan?.steps.map(s => s.kind) ?? []);
  const intent = tx?.preview?.intent ?? tx?.journal?.intent;
  const trading = tx && tx.status !== 'idle' && intent?.kind === 'trade';
  const confirmed = trading && tx.status === 'success';
  const current = trading ? (['ready', 'awaiting', 'submitted', 'pending', 'rejected', 'unknown', 'reorg'].includes(tx.status) ? 'confirm' : confirmed ? null : 'review')
    : tx && tx.status !== 'idle' && APPROVAL_KINDS.includes(intent?.kind) ? intent.kind
    : GUIDE_STEPS.map(([id]) => id).find(id => missing.has(id)) ?? (plan?.status === 'ready' ? 'review' : null);
  const order = GUIDE_STEPS.map(([id]) => id);
  return GUIDE_STEPS.map(([id, label]) => {
    let state;
    if (id === current) state = 'current';
    else if (done.has(id) || (id === 'confirm' && confirmed) || (id === 'review' && (trading && current === 'confirm' || confirmed))) state = 'done';
    else if (APPROVAL_KINDS.includes(id) && !missing.has(id) && plan) state = order.indexOf(id) < order.indexOf(current ?? 'confirm') ? 'skipped' : 'next';
    else state = 'next';
    return { id, label, state };
  });
}

const stateText = { done: 'Done', current: 'Now', skipped: 'Already approved', next: '' };

function explain(step, token) {
  const symbol = deployment.tokens[token].symbol;
  const amount = `${units(step.amount, deployment.tokens[token].decimals)} ${symbol}`;
  return step.kind === 'erc20'
    ? `<p>Allow Uniswap's Permit2 contract to move up to <strong>${amount}</strong> from your wallet. This exact amount covers this trade's maximum payment.</p>`
    : `<p>Let the Uniswap router use that allowance for up to <strong>${amount}</strong> until <strong>${utc(step.expiration)}</strong>. After that it expires on its own.</p>`;
}

/**
 * The guided panel below a quote. Every wallet request is a separate, explicit confirmation reviewed by the existing
 * transaction manager; nothing is signed automatically.
 */
export function renderGuide({ quote, plan, connected, readError, tx, guided, done, txView, now }) {
  const progress = guideProgress(plan, guided ? tx : null, done);
  const list = `<ol class="guide-steps">${progress.map((s, i) => `<li data-step="${s.id}" data-state="${s.state}">
    <span class="guide-no" aria-hidden="true">${s.state === 'done' || s.state === 'skipped' ? '✓' : i + 1}</span>
    <span>${s.label}${stateText[s.state] ? ` <small>${stateText[s.state]}</small>` : ''}</span></li>`).join('')}</ol>`;
  let body;
  const order = quote.intent.order;
  const token = order.kind === 'recycle' ? 'funded' : 'counter';
  const symbol = deployment.tokens[token].symbol;
  if (!connected) {
    body = '<p><a href="#wallet">Connect a Sepolia wallet</a> to approve and confirm this trade.</p>';
  } else if (guided && tx && tx.status !== 'idle') {
    body = `${tx.message ? `<p class="note">${renderMessage(tx.message)}</p>` : ''}<div class="guide-transaction">${txView}</div>`;
  } else if (now >= order.deadline) {
    body = '<p class="note">This quote expired. Get a new quote to continue.</p>';
  } else if (readError) {
    body = `<p class="note">${renderMessage('Wallet balances are unavailable because the RPC could not be reached.')}</p>`;
  } else if (!plan) {
    body = '<p class="note">Checking your balance and approvals…</p>';
  } else if (plan.status === 'insufficient-balance') {
    body = `<p class="note">Your wallet does not hold enough ${symbol}. This trade can spend up to
      ${units(plan.need, deployment.tokens[token].decimals)} ${symbol}.</p>`;
  } else if (plan.status === 'approvals-needed') {
    const step = plan.steps[0];
    body = `${explain(step, token)}
      <button class="btn btn-primary" data-guide-step="${step.kind}">${step.kind === 'erc20' ? `Approve ${symbol}` : 'Authorize trading'}</button>
      <details class="disclosure"><summary>Approval details</summary><dl class="kv">
        <div class="kv-row"><dt>Exact amount (raw)</dt><dd>${step.amount}</dd></div>
        <div class="kv-row"><dt>Spender</dt><dd>${step.kind === 'erc20' ? 'Permit2' : 'Universal Router, through Permit2'}</dd></div>
        ${step.kind === 'permit2' ? `<div class="kv-row"><dt>Expires</dt><dd>${utc(step.expiration)} (Unix ${step.expiration})</dd></div>` : ''}
        <div class="kv-row"><dt>Why</dt><dd>${esc(plan.reasons.join(', '))}</dd></div></dl>
        <p class="note">Each approval is checked on-chain after it confirms before the next step opens.</p></details>`;
  } else {
    body = `<p>Approvals are in place. The swap is quoted again before you review it.</p>
      <button class="btn btn-primary" data-trade-review>Review swap</button>`;
  }
  return `<section class="guide" aria-label="Trade steps">${list}<div class="guide-body">${body}</div></section>`;
}
