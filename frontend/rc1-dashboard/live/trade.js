import { commitmentStatus, DEFAULT_TRADE_BPS, live02MaximumPayment, MAX_TRADE_BPS, proveLive02Settlement, quoteLive02Trade }
  from '../../../sdk/src/live02-trades.ts';
import { getLive02Commitment } from '../../../sdk/src/live02-reads.ts';
import { esc } from '../lib/render.js';
import { int, units, utc } from '../lib/num.js';
import { defaultRelease, deployment, explorer, releaseLabel, router02 } from './deployments.js';
import { renderCommitmentCards } from './commitments.js';
import { guidePlan, renderGuide } from './guided.js';
import { renderMessage } from './messages.js';
import { bindDialog, dialogHead, SHOW_ON } from './dialogs.js';
import { approx, banner, cutUnits, icon, tokenIcon } from './ui.js';

const { funded, counter } = deployment.tokens;
const amount = (value, token) => `${units(value, token.decimals)} ${token.symbol}`;
const link = (path, text) => `<a href="${explorer}/${path}" target="_blank" rel="noopener noreferrer">${esc(text)}</a>`;
const row = (label, value) => `<div class="kv-row"><dt>${label}</dt><dd>${value}</dd></div>`;
/** Release, registry ID and router of the hook a quote or commitment uses. */
export function releaseRow(release, hook) {
  if (!release) return '';
  const entry = router02[release];
  return row('Release', `${releaseLabel[release]} · registry ID ${entry.hookIds[hook]} · router ${link(`address/${entry.router.address}`,
    entry.router.address)}`);
}
/** Strategy value -> release and LIVE-02 selection kind. Only the default release accepts new trades. */
export function parseStrategy(value) {
  const legacy = value.startsWith('legacy-');
  const kind = legacy ? value.slice(7) : value;
  if (legacy && !kind.startsWith('recycle')) throw Error('Legacy hooks only settle existing commitments.');
  return { release: legacy ? 'legacy' : defaultRelease, kind, recycle: kind.startsWith('recycle') };
}

export function renderTradeQuote(quote) {
  const { intent, leg, block, oracle, reserve, edge, hook, address, pool } = quote;
  const { order, quotedInput, quotedOutput, bps } = intent;
  const release = quote.release ?? intent.release;
  const sellA = order.kind === 'sellA';
  const recycle = order.kind === 'recycle';
  const [from, to] = recycle ? [funded, counter] : [counter, funded];
  return `<dl class="kv trade-values">
    ${row(sellA ? 'Exact pETH input' : 'Quoted input', amount(quotedInput, from))}
    ${row(sellA ? 'Quoted output' : 'Exact output', amount(quotedOutput, to))}
    ${sellA ? row('Minimum pUSD output', amount(order.minFundedOut, funded)) :
      row('Maximum payment', amount(live02MaximumPayment(order), from))}
    ${row('Slippage', `${units(bps, 2)}% (${bps} bps)`)}
  </dl><details class="disclosure"><summary>Execution details</summary><dl class="kv trade-values">
    ${row(`Hook ${hook}`, link(`address/${address}`, address))}
    ${releaseRow(release, hook)}
    ${row('Pool ID', `<code>${pool}</code>`)}
    ${row(hook === 'A' ? 'Fixed edge' : 'Size-dependent edge', `${int(edge)} pips`)}
    ${row('Fundable liquidity at quote block', amount(reserve.active, funded))}
    ${row('Oracle at quote block', `Available · ${oracle.uncertaintyPips} uncertainty pips`)}
    ${row('Quote block', link(`block/${block.number}`, int(block.number)))}
    ${row('Transaction deadline', utc(order.deadline))}
    ${leg ? row('Commitment', `Hook ${hook} · #${leg.quoteId} · ${commitmentStatus(leg.state, leg.deadline, block.timestamp)}`) : ''}
  </dl></details>`;
}

export function renderTradeResult(result, blockNumber) {
  const { hook, address, pool, id, status, reserve } = result;
  const recycle = status === 'recycled';
  const [from, to] = recycle ? [funded, counter] : [counter, funded];
  const allocations = recycle ? result.settled : result.funders;
  return `<dl class="kv trade-values">
    ${row('Confirmed block', link(`block/${blockNumber}`, int(blockNumber)))}
    ${row('Actual input', amount(result.input, from))}
    ${row('Actual output', amount(result.output, to))}
    ${row('Commitment', `Hook ${hook} · #${id} · ${recycle ? 'Recycled' : 'Open · awaiting settlement'}`)}
  </dl><details class="disclosure"><summary>Receipt details</summary><dl class="kv trade-values">
    ${row(`Hook ${hook}`, link(`address/${address}`, address))}
    ${releaseRow(result.release, hook)}
    ${row('Pool ID', `<code>${pool}</code>`)}
    ${row('Shared reserve pUSD', amount(reserve.physical[0], funded))}
    ${row('Shared reserve pETH', amount(reserve.physical[1], counter))}
    ${row('Open commitments', int(reserve.openCommitments))}
  </dl>
  </details><h4>${recycle ? 'Original-funder settlement' : 'Original-funder allocation'}</h4>
  ${allocations ? `<dl class="kv trade-values">${allocations.map(lp =>
    row(link(`address/${lp.lp}`, lp.lp), recycle ? `${amount(lp.received, funded)} credited` : amount(lp.funded, funded))).join('')}</dl>` :
    '<p class="note">Per-LP amounts could not be verified for this block.</p>'}`;
}

/**
 * In-kind settlement of an expired commitment, judged by the checked block's timestamp: `recover` for a filled pool,
 * `lapse` for an unfilled reservation. Anyone may send it; funders receive their parts in kind.
 */
export function recoveryAction({ leg, block, hook, release }, { session, state }) {
  const expired = block.timestamp > leg.deadline;
  if (!expired || (leg.state !== 1 && leg.state !== 2)) return '';
  const action = leg.state === 2 ? 'recover' : 'lapse';
  const ready = session?.account && session.chainId === BigInt(deployment.chainId) && state === 'idle';
  return `<p class="note">${action === 'recover' ? 'Recovery is eligible: the pool settles in kind to its original funders. Recycling can still execute while the commitment stays open.'
    : 'This unfilled reservation has expired and can lapse back to its funders.'}</p>
    <button class="btn btn-secondary" data-trade-settle="${action}" data-release="${release}" data-hook="${hook}" data-quote="${leg.quoteId}"
      ${ready ? '' : 'disabled'}>${action === 'recover' ? 'Review in-kind recovery' : 'Review lapse'}</button>`;
}

const TOKEN = { pETH: counter, pUSD: funded };
const assetPill = symbol => `${tokenIcon(symbol)}<span>${symbol}</span>`;
const plainUnits = (raw, token) => units(raw, token.decimals).replaceAll(',', '');

/** mm:ss until `deadline` (Unix seconds), or "Expired". */
function countdown(deadline, now = BigInt(Math.floor(Date.now() / 1000))) {
  const left = deadline - now;
  if (left <= 0n) return { text: 'Expired', tone: 'warn', expired: true };
  return { text: `${left / 60n}:${String(left % 60n).padStart(2, '0')}`, tone: left < 30n ? 'warn' : 'ok', expired: false };
}

/**
 * The facts shown right before the action (Design 02): rate, protective bound, fundable reserve and quote validity.
 * The rate is quoted output over quoted input, cut toward zero; the bound is the order's own minimum or maximum.
 */
export function quoteFacts(quote, now) {
  const { order, quotedInput, quotedOutput } = quote.intent;
  const recycle = order.kind === 'recycle';
  const [from, to] = recycle ? [funded, counter] : [counter, funded];
  // pUSD per 1 pETH in raw pUSD units: for a sale output/input, for a recycle input/output.
  const [usd, eth] = recycle ? [quotedInput, quotedOutput] : [quotedOutput, quotedInput];
  const rate = eth > 0n ? usd * 10n ** BigInt(counter.decimals) / eth : null;
  const timer = countdown(order.deadline, now);
  return `<dl class="kv quote-facts" data-expired="${timer.expired}">
    ${rate === null ? '' : row('Rate', `1 pETH ≈ <span class="amt" title="${esc(amount(rate, funded))} (quoted output over quoted input)">${cutUnits(rate, funded.decimals, 2).text}</span> pUSD`)}
    ${order.kind === 'sellA' ? row('Minimum received', amount(order.minFundedOut, funded))
      : row(recycle ? 'Maximum paid' : 'Maximum paid', amount(live02MaximumPayment(order), from))}
    ${recycle ? row('You receive', amount(quotedOutput, to)) : row('Shared reserve available', `${approx(quote.reserve.active, funded, 2)} pUSD fundable`)}
    ${row('Quote valid for', `<span class="countdown" data-countdown="${order.deadline}" data-tone="${timer.tone}">${timer.text}</span>`)}
  </dl>`;
}

export function mountTrades(root, options) {
  const slippage = `<label class="slippage"><span>Slippage tolerance <output></output></span><span class="bps-input"><input name="bps" type="number" min="0" max="${MAX_TRADE_BPS}" step="1" value="${DEFAULT_TRADE_BPS}" aria-label="Slippage in basis points" required> bps</span></label>`;
  root.innerHTML = `<h1 id="trade-title" class="sr">Trade</h1><div class="trade-layout"><section class="swap-panel" id="swap" aria-labelledby="swap-title">
    <form id="trade-form" class="swap-ticket swap-form">
      <div class="ticket-head"><h2 id="swap-title">Swap</h2>
        <div class="ticket-tools"><span class="chip neutral" id="slippage-chip">Slippage <output></output></span>
          <details class="slippage-pop"><summary class="icon-btn" aria-label="Slippage settings" title="Slippage settings">${icon.gear}</summary>
            <div class="slippage-panel">${slippage}<p class="note" style="margin:0">From 0 to ${MAX_TRADE_BPS} basis points. Changing it clears the quote.</p></div></details></div></div>
      <fieldset class="strategy"><legend class="sr">Strategy</legend>
        <label class="radio-card"><input type="radio" name="kind" value="sellA" checked><span class="radio" aria-hidden="true"></span><span><b>Hook A</b><small>Exact input</small></span></label>
        <label class="radio-card"><input type="radio" name="kind" value="sellB"><span class="radio" aria-hidden="true"></span><span><b>Hook B</b><small>Exact output</small></span></label></fieldset>
      <div class="field token-field"><div class="field-row"><label class="label" for="trade-amount" id="trade-amount-label">You pay</label><span class="label" id="pay-balance"></span></div>
        <div class="field-row token-entry"><input id="trade-amount" class="amount" name="amount" aria-labelledby="trade-amount-label trade-asset" placeholder="0.0" inputmode="decimal" autocomplete="off" maxlength="40" required>
          <span class="tok" id="trade-asset-pill">${tokenIcon('pETH')}<b id="trade-asset">pETH</b></span></div></div>
      <div class="swap-arrow" aria-hidden="true"><span class="icon-btn">${icon.down}</span></div>
      <div class="field token-field estimate"><div class="field-row"><span class="label" id="estimate-label">You receive (estimate)</span><span class="label" id="receive-balance"></span></div>
        <div class="field-row token-entry"><output id="trade-estimate" class="amount placeholder" aria-labelledby="estimate-label">0.0</output>
          <span class="tok" id="estimate-pill">${assetPill('pUSD')}</span><span id="estimate-asset" hidden>pUSD</span></div></div>
      <div id="trade-facts"></div>
      <div class="ticket-alert" id="ticket-alert"></div>
      <div class="ticket-status" id="trade-message" role="status"></div>
      <div class="ticket-cta"><button type="submit" class="btn btn-primary btn-wide" id="trade-submit">Get quote</button>
        <button type="button" class="btn btn-primary btn-wide" id="trade-continue" data-flow-open hidden>Review swap</button>
        <button type="button" class="btn btn-wide" id="trade-blocked" disabled hidden></button></div>
    </form>
    <dialog class="flow-dialog" id="swap-dialog" aria-labelledby="swap-dialog-title">${dialogHead('swap-dialog-title', 'Review swap')}<div id="trade-quote"></div></dialog>
    <div class="ticket-more">
      <details class="disclosure"><summary>Market conditions</summary><p class="note" id="trade-market"></p></details>
      <details class="disclosure"><summary>Manual approvals</summary><p class="note">The swap steps ask only for missing approvals.
        To set an approval yourself, use <a href="#approvals">Wallet &amp; approvals</a>.</p></details></div></section>
    <section class="commitments" aria-labelledby="commitments-title"><div class="section-title-row"><h2 id="commitments-title">Recent commitments</h2>
      <p class="note">Opened by transactions this wallet sent · relayed trades not included</p></div>
    <div id="known-commitments"></div><div id="session-commitments"></div>
    <details id="commitment-lookup" class="disclosure" style="margin-top:18px"><summary>Find a commitment by quote ID</summary>
      <p class="note">Use the hook, release and quote ID from the original trade receipt.</p>
      <form id="settlement-form" class="wallet-form" style="margin-top:12px">
        <label>Hook &amp; release<select name="kind"><option value="recycleA">Hook A · Replacement</option><option value="recycleB">Hook B · Replacement</option>
        <option value="legacy-recycleA">Hook A · Legacy</option><option value="legacy-recycleB">Hook B · Legacy</option></select></label>
        <label>Quote ID<input name="quoteId" inputmode="numeric" maxlength="78" required></label>
        <label>Settlement transaction hash (optional)<input name="proof" maxlength="66"></label>${slippage}
        <button type="submit" class="btn btn-secondary">Check settlement</button></form>
      <p id="settlement-message" class="note" role="status"></p><div id="trade-leg"></div>
      <div id="settlement-summary"></div>
      <dialog class="flow-dialog" id="settlement-dialog" aria-labelledby="settlement-dialog-title">${dialogHead('settlement-dialog-title', 'Recycle commitment')}<div id="settlement-quote"></div></dialog>
    </details></section></div>`;
  const swap = mountQuote(root.querySelector('#swap'), options, false, 'swap');
  const lookup = root.querySelector('#commitment-lookup');
  const settlement = mountQuote(lookup, options, true, 'settlement');
  const known = root.querySelector('#known-commitments');
  const sessionKnown = root.querySelector('#session-commitments');
  let last;
  let lastSession;
  function render() {
    swap.render();
    settlement.render();
    const { session, state } = options.wallet('cards');
    const ready = !!session.account && session.chainId === BigInt(deployment.chainId) && state === 'idle';
    const discovery = options.discovery();
    const html = session.account ? renderCommitmentCards(discovery, { ready }) :
      '<p class="empty-state"><a href="#wallet">Connect a wallet</a> to see the commitments your trades opened.</p>';
    if (html !== last) known.innerHTML = last = html;
    // Commitments confirmed in this session that the last scan has not reached yet.
    const found = new Set(discovery?.result?.items.map(i => `${i.release}/${i.hook}/${i.quoteId}`) ?? []);
    const pending = options.commitments().filter(e => !found.has(e.key));
    const sessionHtml = pending.length ? `<p class="note">Opened in this session, not yet in the on-chain search:</p><ul class="activity-list">${pending.map(e =>
      `<li><div><strong>${releaseLabel[e.release]} · Hook ${e.hook} · #${e.id}</strong><small>Opened at block ${int(e.block)}</small></div>
      <button class="btn btn-secondary btn-sm" data-lookup="${e.key}">Review settlement</button></li>`).join('')}</ul>` : '';
    if (sessionHtml !== lastSession) sessionKnown.innerHTML = lastSession = sessionHtml;
  }
  function settle(event) {
    const button = event.target.closest('[data-trade-settle]');
    if (button && !button.disabled) {
      options.prepare({ kind: 'lp', action: button.dataset.tradeSettle, owner: options.wallet('cards').session.account,
        release: button.dataset.release, hook: button.dataset.hook, quoteId: BigInt(button.dataset.quote) });
    }
  }
  known.addEventListener('click', settle);
  /** Opens the lookup for a commitment and quotes a recycle for it; the recycle dialog follows the quote. */
  function lookupCommitment(key) {
    const [release, hook, id] = key.split('/');
    lookup.open = true;
    const form = lookup.querySelector('form');
    form.elements.kind.value = (release === 'legacy' ? 'legacy-' : '') + 'recycle' + hook;
    form.elements.quoteId.value = id;
    form.elements.proof.value = '';
    form.dispatchEvent(new Event('input', { bubbles: true }));
    settlement.expect();
    form.requestSubmit();
    form.elements.quoteId.focus({ preventScroll: true });
  }
  for (const list of [known, sessionKnown]) list.addEventListener('click', event => {
    const key = event.target.closest('[data-lookup]')?.dataset.lookup;
    if (!key || event.target.closest('[data-lookup]').disabled) return;
    lookupCommitment(key);
  });
  // "Recycle commitment" on a swap receipt: close the receipt (the manager must be idle before a new request), then look up.
  root.addEventListener('click', event => {
    const next = event.target.closest('[data-recycle-after]');
    if (!next) return;
    options.guide.dismiss();
    swap.closeDialog();
    lookupCommitment(next.dataset.recycleAfter);
  });
  render();
  return { render, clearQuotes() { swap.clear(); settlement.clear(); } };
}

const DIALOG_TITLE = { erc20: s => `Approve ${s}`, permit2: s => `Authorize ${s} trading` };

function mountQuote(root, { context, market, wallet: walletOf, parseAmount, prepare, guide }, recycle, panel) {
  const wallet = () => walletOf(panel);
  const form = root.querySelector('form');
  const info = root.querySelector('#trade-market');
  const message = root.querySelector(recycle ? '#settlement-message' : '#trade-message');
  const result = root.querySelector(recycle ? '#settlement-quote' : '#trade-quote');
  const legInfo = root.querySelector('#trade-leg');
  const dialogEl = root.querySelector('dialog');
  const dialogTitle = dialogEl.querySelector('h2');
  const dialog = bindDialog(dialogEl);
  let quote;
  let selected;
  let currentPlan = null;
  // Spending cap for guided approvals in this panel: exact by default; a custom cap only when chosen explicitly.
  let capChoice = { mode: 'exact', input: '', error: null };
  let commitment;
  let proved;
  let error = '';
  let busy = false;
  let revision = 0;
  let rendered = '';
  let renderedLeg = '';
  let lastTx = 'idle';
  // A recycle looked up from a card or a receipt opens its dialog as soon as the quote is ready.
  let openOnQuote = false;

  function title(w, plan) {
    const tx = w.guided ? w.tx : null;
    const intent = tx?.preview?.intent ?? tx?.journal?.intent;
    const symbol = deployment.tokens[quote?.intent.order.kind === 'recycle' ? 'funded' : 'counter'].symbol;
    if (tx && tx.status !== 'idle' && intent) {
      if (intent.kind === 'trade') return tx.status === 'success' ? (recycle ? 'Recycle confirmed' : 'Swap confirmed') : recycle ? 'Review recycle' : 'Review swap';
      return DIALOG_TITLE[intent.kind]?.(symbol) ?? 'Review';
    }
    const step = plan?.status === 'approvals-needed' ? plan.steps[0]?.kind : null;
    return step ? DIALOG_TITLE[step](symbol) : recycle ? 'Recycle commitment' : 'Review swap';
  }

  function renderTicket(snapshot, current, oracle, now) {
    const exactInput = form.elements.kind.value === 'sellA';
    const [paySymbol, otherSymbol] = exactInput ? ['pETH', 'pUSD'] : ['pUSD', 'pETH'];
    root.querySelector('#trade-amount-label').textContent = exactInput ? 'You pay' : 'You receive';
    const pill = root.querySelector('#trade-asset-pill');
    if (pill.dataset.symbol !== paySymbol) {
      pill.dataset.symbol = paySymbol;
      pill.innerHTML = `${tokenIcon(paySymbol)}<b id="trade-asset">${paySymbol}</b>`;
      root.querySelector('#estimate-pill').innerHTML = assetPill(otherSymbol);
    }
    root.querySelector('#estimate-label').textContent = exactInput ? 'You receive (estimate)' : 'You pay (estimate)';
    root.querySelector('#estimate-asset').textContent = otherSymbol;
    const estimate = root.querySelector('#trade-estimate');
    estimate.textContent = quote ? units(exactInput ? quote.intent.quotedOutput : quote.intent.quotedInput, exactInput ? funded.decimals : counter.decimals) : '0.0';
    estimate.classList.toggle('placeholder', !quote);
    // Balances stay attached to the amounts. Max fills the pETH a Hook A sale pays; Hook B's editable amount is an output.
    const w = wallet();
    const balances = w.balances;
    const balance = symbol => balances ? units(balances[symbol === 'pETH' ? 'counter' : 'funded'].balance, TOKEN[symbol].decimals) : null;
    const payBalance = balance(paySymbol);
    root.querySelector('#pay-balance').innerHTML = payBalance === null ? '' : `Balance ${payBalance} ${paySymbol}${exactInput
      ? ' · <button type="button" class="field-max" data-max>Max</button>' : ''}`;
    const otherBalance = balance(otherSymbol);
    root.querySelector('#receive-balance').textContent = otherBalance === null ? '' : `Balance ${otherBalance} ${otherSymbol}`;
    const facts = quote ? quoteFacts(quote, now) : '';
    const factsEl = root.querySelector('#trade-facts');
    if (factsEl.dataset.html !== facts) { factsEl.innerHTML = facts; factsEl.dataset.html = facts; }
    // One action at a time: get a quote, review it, refresh it when it expired, or say why nothing can proceed.
    const expired = quote && now >= quote.intent.order.deadline;
    const liquidity = !quote && error && /fundable liquidity|hook amount limit/i.test(error);
    const submit = root.querySelector('#trade-submit');
    const next = root.querySelector('#trade-continue');
    const blocked = root.querySelector('#trade-blocked');
    const active = w.guided && w.tx && w.tx.status !== 'idle';
    submit.hidden = (!!quote && !expired) || liquidity;
    submit.disabled = busy;
    submit.innerHTML = busy ? 'Getting quote…' : expired ? `${icon.refresh}Refresh quote` : 'Get quote';
    next.hidden = !quote || (expired && !active);
    next.textContent = active ? 'View transaction' : recycle ? 'Review recycle' : 'Review swap';
    blocked.hidden = !liquidity;
    blocked.textContent = 'Amount too large';
    const alert = expired && !active ? banner('warn', icon.clock, 'This quote expired', 'Prices move. Get a fresh quote, then review it again before confirming.') : '';
    const alertEl = root.querySelector('#ticket-alert');
    if (alertEl.dataset.html !== alert) { alertEl.innerHTML = alert; alertEl.dataset.html = alert; }
    if (info) info.textContent = `Fundable: ${current ? amount(snapshot.reserve.active, funded) : 'Unavailable'} · Oracle: ${oracle ? 'Available' : 'Unavailable'}` +
      (oracle ? '' : '. Trades and recycles wait until the price reference is fresh; deposits, withdrawals and recovery do not use it. Confirmed receipts show completed trades.');
  }

  function render() {
    const snapshot = market();
    const now = BigInt(Math.floor(Date.now() / 1000));
    const current = snapshot && now - snapshot.reserve.timestamp <= 120n;
    const oracle = current && snapshot.oracle?.validAtBlock && snapshot.oracle.withinHookLimit &&
      now <= snapshot.oracle.validUntil;
    if (!recycle) renderTicket(snapshot, current, oracle, now);
    const bps = form.elements.bps;
    const percent = bps.value !== '' && bps.validity.valid ? `${Number(bps.value) / 100}%` : '—';
    for (const out of root.querySelectorAll('.slippage output, #slippage-chip output')) out.textContent = percent;
    const liquidityError = !recycle && !quote && error && /fundable liquidity|hook amount limit/i.test(error);
    // A size the reserve cannot fund is explained in the status line itself, with what it can fund now (Design 11, state 04).
    message.innerHTML = busy ? 'Reading the quote…' : liquidityError ? banner('warn', icon.alert, 'Not enough liquidity right now',
      `${renderMessage(error)} The reserve can fund up to <b>${snapshot && now - snapshot.reserve.timestamp <= 120n
        ? `${approx(snapshot.reserve.active, funded, 2)} pUSD` : 'an amount that could not be read'}</b> at the moment.`) : renderMessage(error);
    let legHtml = '';
    if (commitment) {
      const { leg, block, hook, release } = commitment;
      const remaining = leg.state && leg.deadline > block.timestamp ? leg.deadline - block.timestamp : 0n;
      legHtml = `<dl class="kv trade-values">
        ${row('Commitment key', `Hook ${hook} · ${link(`address/${leg.hook}`, leg.hook)} · #${leg.quoteId}`)}
        ${releaseRow(release, hook)}
        ${row('Status at checked block', proved ? `${esc(proved.label)} · ${link(`tx/${proved.hash}`, 'Receipt')}` :
          commitmentStatus(leg.state, leg.deadline, block.timestamp))}
        ${leg.state ? row('Time until recovery eligibility', `${remaining} s at block ${int(block.number)}`) : ''}
      </dl>${recoveryAction(commitment, wallet())}`;
    }
    if (renderedLeg !== legHtml) legInfo.innerHTML = renderedLeg = legHtml;
    let html = '';
    const w = wallet();
    let plan = null;
    if (quote) {
      const connected = !!w.session.account && w.session.chainId === BigInt(deployment.chainId);
      const token = quote.intent.order.kind === 'recycle' ? funded : counter;
      capChoice.error = null;
      let cap = null;
      if (capChoice.mode === 'custom') {
        try {
          cap = parseAmount(capChoice.input.trim(), token.decimals);
        } catch (err) {
          capChoice.error = capChoice.input.trim() ? err.message : `Enter a cap in ${token.symbol}.`;
        }
      }
      try {
        plan = connected && w.balances ? guidePlan(quote, w.balances, cap) : null;
      } catch {
        plan = null;
      }
      currentPlan = plan && !(capChoice.mode === 'custom' && (capChoice.error || plan.capError)) ? plan : null;
      html = `${renderGuide({ quote, plan, connected, readError: w.readError, tx: w.tx,
        guided: w.guided, done: w.done, txView: w.txView, now, cap: capChoice })}
        <details class="disclosure" style="margin-top:14px"><summary>Quote details</summary>${renderTradeQuote(quote)}</details>`;
    }
    if (rendered !== html) result.innerHTML = rendered = html;
    if (recycle) {
      const summary = quote ? `<div class="glass" style="padding:16px 18px;margin-top:12px">${quoteFacts(quote, now)}
        <button type="button" class="btn btn-primary btn-wide" data-flow-open>${w.guided && w.tx?.status !== 'idle' ? 'View transaction' : 'Review recycle'}</button></div>` : '';
      const el = root.querySelector('#settlement-summary');
      if (el.dataset.html !== summary) { el.innerHTML = summary; el.dataset.html = summary; }
    }
    dialogTitle.textContent = title(w, plan);
    // Bring the dialog forward when this panel's wallet request starts or reaches a result; close it once it is empty.
    const status = w.guided ? w.tx?.status ?? 'idle' : 'idle';
    if (status !== lastTx && SHOW_ON.has(status)) dialog.open(root.querySelector('[data-flow-open]'));
    lastTx = status;
    if (quote && openOnQuote) { openOnQuote = false; dialog.open(root.querySelector('[data-flow-open]')); }
    if (!html && dialog.isOpen) dialog.close();
    dialog.keepFocus();
  }

  function clear() {
    revision++;
    quote = selected = undefined;
    currentPlan = null;
    commitment = proved = undefined;
    error = '';
    busy = false;
    render();
  }
  form.addEventListener('input', clear);
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (busy) return;
    const version = ++revision;
    busy = true;
    quote = undefined;
    commitment = proved = undefined;
    error = '';
    render();
    try {
      const { kind, amount, bps, proof, quoteId } = form.elements;
      const strategy = parseStrategy(kind.value);
      const pf = await context(strategy.release);
      let selection;
      let block;
      if (recycle) {
        if (!/^\d+$/.test(quoteId.value)) throw Error('Enter the positive integer quote ID.');
        const id = BigInt(quoteId.value);
        if (id <= 0n || id >= 1n << 256n) throw Error('Quote ID is out of range.');
        const hook = strategy.kind.endsWith('A') ? 'A' : 'B';
        block = await pf.client.getBlock({ blockTag: 'latest' });
        const leg = await getLive02Commitment(pf, hook, id, undefined, block.number);
        if (version !== revision) return;
        commitment = { leg, block, hook, release: strategy.release };
        if (leg.state !== 2) {
          openOnQuote = false;
          if (proof.value) {
            const hash = proof.value;
            if (!/^0x[0-9a-f]{64}$/i.test(hash)) throw Error('Enter a transaction hash.');
            const label = await proveLive02Settlement(pf, hook, id, hash);
            if (version === revision) proved = { label, hash };
          }
          return;
        }
        selection = { kind: 'recycle', hook, quoteId: id };
      } else {
        selection = { kind: strategy.kind, amount: parseAmount(amount.value, strategy.kind === 'sellA' ? counter.decimals : funded.decimals) };
      }
      const next = await quoteLive02Trade(pf, selection, BigInt(bps.value), block);
      if (version === revision) {
        quote = { ...next, release: strategy.release };
        selected = { release: strategy.release, selection, bps: BigInt(bps.value) };
        guide.reset(panel);
      }
    } catch (err) {
      if (version === revision) { error = err.shortMessage ?? err.message; openOnQuote = false; }
    } finally {
      if (version === revision) {
        busy = false;
        render();
      }
    }
  });
  // The swap is quoted again at the latest block before it is prepared for review; validateLive02Trade checks it again.
  async function reviewFresh() {
    if (!quote || !selected || busy) return;
    const version = ++revision;
    busy = true;
    error = '';
    render();
    try {
      const pf = await context(selected.release);
      const fresh = await quoteLive02Trade(pf, selected.selection, selected.bps);
      if (version !== revision) return;
      quote = { ...fresh, release: selected.release };
      guide.trade(panel, { ...quote.intent, release: quote.release });
    } catch (err) {
      if (version === revision) error = err.shortMessage ?? err.message;
    } finally {
      if (version === revision) {
        busy = false;
        render();
      }
    }
  }
  root.addEventListener('change', event => {
    if (event.target.name === 'cap-mode') capChoice = { mode: event.target.value, input: capChoice.input, error: null };
    else if (event.target.name === 'cap') capChoice = { ...capChoice, input: event.target.value };
    else return;
    render();
  });
  root.addEventListener('click', event => {
    if (event.target.closest('[data-max]')) {
      const balances = wallet().balances;
      if (balances) {
        form.elements.amount.value = plainUnits(balances.counter.balance, counter);
        form.dispatchEvent(new Event('input', { bubbles: true }));
      }
      return;
    }
    const opener = event.target.closest('[data-flow-open]');
    if (opener && quote) dialog.open(opener);
    if (event.target.closest('[data-trade-review]') && quote) reviewFresh();
    const step = event.target.closest('[data-guide-step]');
    if (step && currentPlan) {
      const intent = currentPlan.steps.find(s => s.kind === step.dataset.guideStep);
      if (intent) guide.approve(panel, intent);
    }
    const action = event.target.closest('#swap [data-wallet-action], #commitment-lookup [data-wallet-action]')?.dataset.walletAction;
    if (action === 'sign') guide.sign();
    if (action === 'dismiss') guide.dismiss();
    const settle = event.target.closest('[data-trade-settle]');
    if (settle && !settle.disabled) {
      prepare({ kind: 'lp', action: settle.dataset.tradeSettle, owner: wallet().session.account, release: settle.dataset.release,
        hook: settle.dataset.hook, quoteId: BigInt(settle.dataset.quote) });
    }
  });
  // The quote countdown ticks every second without re-rendering the panel; crossing the deadline re-renders it once.
  setInterval(() => {
    if (!quote || document.hidden) return;
    const now = BigInt(Math.floor(Date.now() / 1000));
    for (const el of root.querySelectorAll('[data-countdown]')) {
      const t = countdown(BigInt(el.dataset.countdown), now);
      el.textContent = t.text;
      el.dataset.tone = t.tone;
    }
    if (now === quote.intent.order.deadline || now === quote.intent.order.deadline + 1n) render();
  }, 1000);
  render();
  return { render, clear, expect() { openOnQuote = true; }, closeDialog: () => dialog.close() };
}
