import { commitmentStatus, DEFAULT_TRADE_BPS, live02MaximumPayment, MAX_TRADE_BPS, proveLive02Settlement, quoteLive02Trade }
  from '../../../sdk/src/live02-trades.ts';
import { getLive02Commitment } from '../../../sdk/src/live02-reads.ts';
import { esc } from '../lib/render.js';
import { int, units, utc } from '../lib/num.js';
import { defaultRelease, deployment, explorer, releaseLabel, router02 } from './deployments.js';
import { renderCommitmentCards } from './commitments.js';
import { guidePlan, renderGuide } from './guided.js';
import { renderMessage } from './messages.js';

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

export function mountTrades(root, options) {
  const slippage = `<label class="slippage"><span>Slippage <output></output></span><span class="bps-input"><input name="bps" type="number" min="0" max="${MAX_TRADE_BPS}" step="1" value="${DEFAULT_TRADE_BPS}" aria-label="Slippage in basis points" required> bps</span></label>`;
  root.innerHTML = `<h1 id="trade-title">Trade</h1><section class="swap-panel" id="swap">
    <form id="trade-form" class="swap-form"><fieldset class="strategy"><legend>Strategy</legend>
      <label><input type="radio" name="kind" value="sellA" checked><span>Hook A <small>Exact input</small></span></label>
      <label><input type="radio" name="kind" value="sellB"><span>Hook B <small>Exact output</small></span></label></fieldset>
      <label class="token-field"><span id="trade-amount-label">You pay</span><span class="token-entry"><input name="amount" aria-labelledby="trade-amount-label trade-asset" placeholder="0.00" inputmode="decimal" maxlength="40" required>
      <b id="trade-asset">pETH</b></span></label>
      <div class="token-field estimate"><span id="estimate-label">Estimated output</span><div class="token-entry"><output id="trade-estimate">—</output><b id="estimate-asset">pUSD</b></div></div>
      ${slippage}
      <button type="submit" class="btn btn-primary">Get quote</button>
    </form>
    <p class="note" id="trade-message" role="status"></p><div id="trade-quote"></div>
    <details class="disclosure"><summary>Market conditions</summary><p class="note" id="trade-market"></p></details>
    <details class="disclosure"><summary>Manual approvals</summary><p class="note">The steps above ask only for missing approvals.
      To set an approval yourself, use <a href="#approvals">Wallet &amp; approvals</a>.</p></details></section>
    <section class="commitments"><h2>Your commitments</h2>
    <div id="known-commitments"></div><div id="session-commitments"></div>
    <details id="commitment-lookup" class="disclosure"><summary>Find a commitment</summary>
      <p class="note">Use the hook, release and quote ID from the original trade receipt.</p>
      <form id="settlement-form" class="wallet-form">
        <label>Hook &amp; release<select name="kind"><option value="recycleA">Hook A · Replacement</option><option value="recycleB">Hook B · Replacement</option>
        <option value="legacy-recycleA">Hook A · Legacy</option><option value="legacy-recycleB">Hook B · Legacy</option></select></label>
        <label>Quote ID<input name="quoteId" inputmode="numeric" maxlength="78" required></label>
        <label>Settlement transaction hash (optional)<input name="proof" maxlength="66"></label>${slippage}
        <button type="submit" class="btn btn-secondary">Check settlement</button></form>
      <p id="settlement-message" class="note" role="status"></p><div id="trade-leg"></div><div id="settlement-quote"></div></details></section>`;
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
      '<p class="note"><a href="#wallet">Connect a wallet</a> to see the commitments your trades opened.</p>';
    if (html !== last) known.innerHTML = last = html;
    // Commitments confirmed in this session that the last scan has not reached yet.
    const found = new Set(discovery?.result?.items.map(i => `${i.release}/${i.hook}/${i.quoteId}`) ?? []);
    const pending = options.commitments().filter(e => !found.has(e.key));
    const sessionHtml = pending.length ? `<p class="note">Opened in this session, not yet in the on-chain search:</p><ul class="activity-list">${pending.map(e =>
      `<li><div><strong>${releaseLabel[e.release]} · Hook ${e.hook} · #${e.id}</strong><small>Opened at block ${int(e.block)}</small></div>
      <button class="btn btn-secondary" data-lookup="${e.key}">Review settlement</button></li>`).join('')}</ul>` : '';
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
  for (const list of [known, sessionKnown]) list.addEventListener('click', event => {
    const key = event.target.closest('[data-lookup]')?.dataset.lookup;
    if (!key || event.target.closest('[data-lookup]').disabled) return;
    const [release, hook, id] = key.split('/');
    lookup.open = true;
    const form = lookup.querySelector('form');
    form.elements.kind.value = (release === 'legacy' ? 'legacy-' : '') + 'recycle' + hook;
    form.elements.quoteId.value = id;
    form.elements.proof.value = '';
    form.dispatchEvent(new Event('input', { bubbles: true }));
    form.requestSubmit();
    form.elements.quoteId.focus();
  });
  render();
  return { render, clearQuotes() { swap.clear(); settlement.clear(); } };
}

function mountQuote(root, { context, market, wallet: walletOf, parseAmount, prepare, guide }, recycle, panel) {
  const wallet = () => walletOf(panel);
  const form = root.querySelector('form');
  const info = root.querySelector('#trade-market');
  const message = root.querySelector('[role="status"]');
  const result = root.querySelector(recycle ? '#settlement-quote' : '#trade-quote');
  const legInfo = root.querySelector('#trade-leg');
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

  function render() {
    const snapshot = market();
    const now = BigInt(Math.floor(Date.now() / 1000));
    const current = snapshot && now - snapshot.reserve.timestamp <= 120n;
    const oracle = current && snapshot.oracle?.validAtBlock && snapshot.oracle.withinHookLimit &&
      now <= snapshot.oracle.validUntil;
    if (!recycle) {
      const exactInput = form.elements.kind.value === 'sellA';
      root.querySelector('#trade-amount-label').textContent = exactInput ? 'You pay' : 'You receive';
      root.querySelector('#trade-asset').textContent = exactInput ? 'pETH' : 'pUSD';
      root.querySelector('#estimate-label').textContent = exactInput ? 'Estimated output' : 'Estimated payment';
      root.querySelector('#estimate-asset').textContent = exactInput ? 'pUSD' : 'pETH';
      root.querySelector('#trade-estimate').textContent = quote ? units(exactInput ? quote.intent.quotedOutput : quote.intent.quotedInput,
        exactInput ? funded.decimals : counter.decimals) : '—';
    }
    const bps = form.elements.bps;
    const percent = bps.value !== '' && bps.validity.valid ? `${Number(bps.value) / 100}%` : '—';
    form.querySelector('.slippage output').textContent = percent;
    if (info) info.textContent = `Fundable: ${current ? amount(snapshot.reserve.active, funded) : 'Unavailable'} · Oracle: ${oracle ? 'Available' : 'Unavailable'}` +
      (oracle ? '' : '. Trades and recycles wait until the price reference is fresh; deposits, withdrawals and recovery do not use it. Confirmed receipts show completed trades.');
    message.innerHTML = busy ? 'Reading the quote…' : renderMessage(error);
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
    if (quote) {
      const w = wallet();
      const connected = !!w.session.account && w.session.chainId === BigInt(deployment.chainId);
      let plan = null;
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
      html = `${renderTradeQuote(quote)}${renderGuide({ quote, plan, connected, readError: w.readError, tx: w.tx,
        guided: w.guided, done: w.done, txView: w.txView, now, cap: capChoice })}`;
    }
    if (rendered !== html) result.innerHTML = rendered = html;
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
      if (version === revision) error = err.shortMessage ?? err.message;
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
  render();
  return { render, clear };
}
