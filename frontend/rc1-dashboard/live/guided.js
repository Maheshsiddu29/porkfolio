import { GUIDED_PERMIT2_WINDOW, planLive02Approvals } from '../../../sdk/src/live02-approvals.ts';
import { live02MaximumPayment } from '../../../sdk/src/live02-trades.ts';
import { esc } from '../lib/render.js';
import { units, utc } from '../lib/num.js';
import { deployment } from './deployments.js';
import { renderMessage } from './messages.js';
import { banner, dayClock, icon, tokenIcon } from './ui.js';

export const GUIDE_STEPS = [['erc20', 'Approve token'], ['permit2', 'Authorize trading'], ['review', 'Review swap'], ['confirm', 'Confirm']];
const APPROVAL_KINDS = ['erc20', 'permit2'];

/**
 * The approvals a quoted order still needs, from the last wallet snapshot. The SDK planner asks only for missing steps
 * and, by default, only for the order's maximum payment. `cap` is an explicitly chosen larger spending cap (raw units,
 * at most the balance); an invalid cap falls back to the exact plan with `capError` set, and the guide then offers no
 * approval until the cap is fixed. `validateLive02Trade` re-reads both allowances before anything is signed.
 */
export function guidePlan(quote, snapshot, cap = null) {
  const order = quote.intent.order;
  const token = order.kind === 'recycle' ? 'funded' : 'counter';
  const state = snapshot?.[token];
  if (!state) return null;
  const need = live02MaximumPayment(order);
  const plan = amount => planLive02Approvals(token, state, need, quote.block.timestamp, order.deadline, GUIDED_PERMIT2_WINDOW, amount);
  try {
    return { token, cap: cap ?? need, capError: null, ...plan(cap ?? need) };
  } catch (error) {
    return { token, cap: need, capError: error.message, ...plan(need) };
  }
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

function explain(step, token, need) {
  const symbol = deployment.tokens[token].symbol;
  const amount = `${units(step.amount, deployment.tokens[token].decimals)} ${symbol}`;
  if (step.amount !== need) {
    return step.kind === 'erc20'
      ? `<p>Allow Uniswap's Permit2 contract to move up to <strong>${amount}</strong> of ${symbol} from your wallet: your custom cap, more
        than this trade's maximum payment. <strong>This token allowance does not expire.</strong> What is left after your trades stays approved
        until you change it under <a href="#approvals">Wallet &amp; approvals</a>.</p>`
      : `<p>Let the Uniswap router use up to <strong>${amount}</strong> of ${symbol} through Permit2 until <strong>${utc(step.expiration)}</strong>
        (30 minutes). Only this authorization expires; the token allowance to Permit2 stays as it is.</p>`;
  }
  return step.kind === 'erc20'
    ? `<p>Allow Uniswap's Permit2 contract to move up to <strong>${amount}</strong> from your wallet. This exact amount covers this trade's maximum payment.</p>`
    : `<p>Let the Uniswap router use that allowance for up to <strong>${amount}</strong> until <strong>${utc(step.expiration)}</strong>. After that it expires on its own.</p>`;
}

/** The spending-cap choice. Exact is the default; a custom cap is entered explicitly and checked against the balance. */
function capControl(plan, token, cap) {
  const t = deployment.tokens[token];
  const custom = cap?.mode === 'custom';
  return `<fieldset class="cap-choice"><legend>Spending choice</legend>
    <label class="radio-card"><input type="radio" name="cap-mode" value="exact" ${custom ? '' : 'checked'}><span class="radio" aria-hidden="true"></span>
      <span><b>Exact amount <span class="chip ok" style="height:20px;margin-left:6px">Recommended</span></b><small>Exact: ${units(plan.need, t.decimals)} ${t.symbol} · only this trade</small></span></label>
    <label class="radio-card"><input type="radio" name="cap-mode" value="custom" ${custom ? 'checked' : ''}><span class="radio" aria-hidden="true"></span>
      <span><b>Spending cap</b><small>Custom cap, up to your balance, for later trades within 30 minutes</small></span></label>
    ${custom ? `<label class="cap-amount">Cap in ${t.symbol}<input name="cap" inputmode="decimal" maxlength="40" value="${esc(cap.input ?? '')}" ${plan.capError || cap.error ? 'aria-invalid="true"' : ''}></label>
      <p class="note" style="margin:0">At least the ${units(plan.need, t.decimals)} ${t.symbol} this trade can spend; at most your balance.</p>` : ''}
    ${custom && (plan.capError || cap.error) ? `<p class="note lp-error">${esc(cap.error ?? plan.capError)}</p>` : ''}</fieldset>`;
}

/** What the wallet will be asked for, in plain terms, directly above the button (Design 03, request summary). */
function requestSummary(step, token) {
  const t = deployment.tokens[token];
  return `<div class="well request-summary"><dl class="kv">
    <div class="kv-row"><dt>Token</dt><dd><span style="display:inline-flex;gap:6px;align-items:center">${tokenIcon(t.symbol, true)}${t.symbol}</span></dd></div>
    <div class="kv-row"><dt>${step.kind === 'erc20' ? 'Allowance' : 'Spending cap'}</dt><dd>${units(step.amount, t.decimals)} ${t.symbol}</dd></div>
    <div class="kv-row"><dt>${step.kind === 'erc20' ? 'Expiry' : 'Authorization expires'}</dt><dd>${step.kind === 'permit2'
      ? `${dayClock(step.expiration)} (30 min)` : 'None: an ERC-20 allowance does not expire'}</dd></div>
    <div class="kv-row"><dt>Spender</dt><dd>${step.kind === 'erc20' ? 'Permit2' : 'Universal Router <span class="faint">via Permit2</span>'}</dd></div>
  </dl></div>`;
}

/**
 * The guided panel below a quote. Every wallet request is a separate, explicit confirmation reviewed by the existing
 * transaction manager; nothing is signed automatically.
 */
export function renderGuide({ quote, plan, connected, readError, tx, guided, done, txView, now, cap = null }) {
  const progress = guideProgress(plan, guided ? tx : null, done);
  const list = `<ol class="guide-steps">${progress.map((s, i) => `<li data-step="${s.id}" data-state="${s.state}">
    <span class="guide-no" aria-hidden="true">${s.state === 'done' || s.state === 'skipped' ? '✓' : i + 1}</span>
    <span>${s.state === 'done' || s.state === 'skipped' ? '✓ ' : ''}${s.label}${stateText[s.state] ? ` <small>${stateText[s.state]}</small>` : ''}</span></li>`).join('')}</ol>`;
  let body;
  const order = quote.intent.order;
  const token = order.kind === 'recycle' ? 'funded' : 'counter';
  const symbol = deployment.tokens[token].symbol;
  if (!connected) {
    body = `<p><a href="#wallet">Connect a Sepolia wallet</a> to approve and confirm this trade.</p>
      <a class="btn btn-primary" href="#wallet">${icon.wallet}Connect wallet</a>`;
  } else if (guided && tx && tx.status !== 'idle') {
    body = `${tx.message ? `<p class="note">${renderMessage(tx.message)}</p>` : ''}<div class="guide-transaction">${txView}</div>`;
  } else if (now >= order.deadline) {
    body = banner('warn', icon.clock, 'This quote expired', 'This quote expired. Get a new quote to continue: close this dialog and choose Refresh quote.');
  } else if (readError) {
    body = `<p class="note">${renderMessage('Wallet balances are unavailable because the RPC could not be reached.')}</p>`;
  } else if (!plan) {
    body = '<p class="note">Checking your balance and approvals…</p>';
  } else if (plan.status === 'insufficient-balance') {
    body = banner('warn', icon.alert, `Not enough ${symbol}`, `Your wallet does not hold enough ${symbol}. This trade can spend up to
      ${units(plan.need, deployment.tokens[token].decimals)} ${symbol}.`);
  } else if (plan.status === 'approvals-needed') {
    const step = plan.steps[0];
    const blocked = cap?.mode === 'custom' && (plan.capError || cap.error);
    const spender = step.kind === 'erc20' ? deployment.permit2.address : deployment.universalRouter.address;
    body = `${explain(step, token, plan.need)}${capControl(plan, token, cap)}${blocked ? '' : requestSummary(step, token)}
      <button class="btn btn-primary" data-guide-step="${step.kind}"${blocked ? ' disabled' : ''}>${step.kind === 'erc20' ? `Approve ${symbol}` : 'Authorize trading'}</button>
      <p class="wallet-hint">${blocked ? 'Enter a valid cap to continue.' : 'The request is checked on-chain and shown for review first. Nothing is sent until you confirm in your wallet.'}</p>
      <details class="disclosure"><summary>Approval details</summary><dl class="kv">
        <div class="kv-row"><dt>${step.amount === plan.need ? 'Exact amount (raw)' : 'Spending cap (raw)'}</dt><dd>${step.amount}</dd></div>
        <div class="kv-row"><dt>Token</dt><dd>${symbol} · <span class="mono">${deployment.tokens[token].address}</span></dd></div>
        <div class="kv-row"><dt>Spender</dt><dd>${step.kind === 'erc20' ? 'Permit2' : 'Universal Router, through Permit2'} · <span class="mono">${spender}</span></dd></div>
        ${step.kind === 'permit2' ? `<div class="kv-row"><dt>Expires</dt><dd>${utc(step.expiration)} (Unix ${step.expiration})</dd></div>`
          : '<div class="kv-row"><dt>Expires</dt><dd>Never: an ERC-20 allowance has no expiry</dd></div>'}
        <div class="kv-row"><dt>Why</dt><dd>${esc(plan.reasons.join(', '))}</dd></div></dl>
        <p class="note">Each approval is checked on-chain after it confirms before the next step opens.</p></details>`;
  } else {
    body = `<p>Approvals are in place. The swap is quoted again before you review it.</p>
      <button class="btn btn-primary" data-trade-review>Review swap</button>`;
  }
  return `<section class="guide" aria-label="Trade steps">${list}<div class="guide-body">${body}</div></section>`;
}
