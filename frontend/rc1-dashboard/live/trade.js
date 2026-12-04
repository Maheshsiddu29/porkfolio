import { commitmentStatus, DEFAULT_TRADE_BPS, live02MaximumPayment, MAX_TRADE_BPS, proveLive02Settlement, quoteLive02Trade }
  from '../../../sdk/src/live02-trades.ts';
import { getLive02Commitment } from '../../../sdk/src/live02-reads.ts';
import { esc } from '../lib/render.js';
import { int, units, utc } from '../lib/num.js';
import { defaultRelease, deployment, explorer, releaseLabel, router02 } from './deployments.js';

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
    ${row(`Hook ${hook}`, link(`address/${address}`, address))}
    ${releaseRow(release, hook)}
    ${row('Pool ID', `<code>${pool}</code>`)}
    ${row(sellA ? 'Exact pETH input' : 'Quoted input', amount(quotedInput, from))}
    ${row(sellA ? 'Quoted output' : 'Exact output', amount(quotedOutput, to))}
    ${sellA ? row('Minimum pUSD output', amount(order.minFundedOut, funded)) :
      row('Maximum payment', amount(live02MaximumPayment(order), from))}
    ${row(hook === 'A' ? 'Fixed edge' : 'Size-dependent edge', `${int(edge)} pips`)}
    ${row('Slippage', `${units(bps, 2)}% (${bps} bps)`)}
    ${row('Fundable liquidity at quote block', amount(reserve.active, funded))}
    ${row('Oracle at quote block', `Available · ${oracle.uncertaintyPips} uncertainty pips`)}
    ${row('Quote block', link(`block/${block.number}`, int(block.number)))}
    ${row('Transaction deadline', utc(order.deadline))}
    ${leg ? row('Commitment', `Hook ${hook} · #${leg.quoteId} · ${commitmentStatus(leg.state, leg.deadline, block.timestamp)}`) : ''}
  </dl>`;
}

export function renderTradeResult(result, blockNumber) {
  const { hook, address, pool, id, status, reserve } = result;
  const recycle = status === 'recycled';
  const [from, to] = recycle ? [funded, counter] : [counter, funded];
  const allocations = recycle ? result.settled : result.funders;
  return `<dl class="kv trade-values">
    ${row('Confirmed block', link(`block/${blockNumber}`, int(blockNumber)))}
    ${row(`Hook ${hook}`, link(`address/${address}`, address))}
    ${releaseRow(result.release, hook)}
    ${row('Pool ID', `<code>${pool}</code>`)}
    ${row('Actual input', amount(result.input, from))}
    ${row('Actual output', amount(result.output, to))}
    ${row('Commitment', `Hook ${hook} · #${id} · ${recycle ? 'Recycled' : 'Open · awaiting settlement'}`)}
    ${row('Shared reserve pUSD', amount(reserve.physical[0], funded))}
    ${row('Shared reserve pETH', amount(reserve.physical[1], counter))}
    ${row('Open commitments', int(reserve.openCommitments))}
  </dl>
  <h4>${recycle ? 'Original-funder settlement' : 'Original-funder allocation'}</h4>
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

export function mountTrades(root, { context, market, wallet, parseAmount, prepare }) {
  root.innerHTML = `<h2 id="trade-title">Trade on Sepolia</h2>
    <p class="note" id="trade-market" role="status"></p>
    <form id="trade-form" class="wallet-form">
      <label>Strategy<select name="kind"><option value="sellA">Hook A · exact pETH input</option>
        <option value="sellB">Hook B · exact pUSD output</option>
        <option value="recycleA">Hook A · recycle commitment</option><option value="recycleB">Hook B · recycle commitment</option>
        <option value="legacy-recycleA">Legacy Hook A · recycle a legacy commitment</option>
        <option value="legacy-recycleB">Legacy Hook B · recycle a legacy commitment</option></select></label>
      <label id="trade-amount"><span id="trade-amount-label">Input (pETH)</span><input name="amount" inputmode="decimal" maxlength="40" required></label>
      <label id="trade-id" hidden>Quote ID<input name="quoteId" inputmode="numeric" maxlength="78"></label>
      <label id="trade-proof" hidden>Settlement transaction hash (optional)<input name="proof" maxlength="66"></label>
      <label>Slippage (basis points)<input name="bps" type="number" min="0" max="${MAX_TRADE_BPS}" step="1" value="${DEFAULT_TRADE_BPS}" required></label>
      <button class="btn btn-secondary" type="submit">Get quote</button>
    </form>
    <p class="note" id="trade-message" role="status"></p>
    <div id="trade-leg"></div>
    <div id="trade-quote"></div>`;
  const form = root.querySelector('#trade-form');
  const info = root.querySelector('#trade-market');
  const message = root.querySelector('#trade-message');
  const result = root.querySelector('#trade-quote');
  const legInfo = root.querySelector('#trade-leg');
  let quote;
  let commitment;
  let proved;
  let error = '';
  let busy = false;
  let revision = 0;
  let rendered = '';
  let renderedLeg = '';

  function fields() {
    const { kind: mode, recycle } = parseStrategy(form.elements.kind.value);
    root.querySelector('#trade-amount').hidden = recycle;
    root.querySelector('#trade-id').hidden = !recycle;
    root.querySelector('#trade-proof').hidden = !recycle;
    form.elements.amount.required = !recycle;
    form.elements.quoteId.required = recycle;
    root.querySelector('#trade-amount-label').textContent = mode === 'sellA' ? 'Input (pETH)' : 'Exact output (pUSD)';
    return recycle;
  }

  function render() {
    const snapshot = market();
    const now = BigInt(Math.floor(Date.now() / 1000));
    const current = snapshot && now - snapshot.reserve.timestamp <= 120n;
    const oracle = current && snapshot.oracle?.validAtBlock && snapshot.oracle.withinHookLimit &&
      now <= snapshot.oracle.validUntil;
    info.textContent = `Fundable: ${current ? amount(snapshot.reserve.active, funded) : 'Unavailable'} · Oracle: ${oracle ? 'Available' : 'Unavailable'}` +
      (oracle ? '' : '. Trades and recycles wait until the price reference is fresh; deposits, withdrawals and recovery do not use it. Confirmed receipts show completed trades.');
    message.textContent = busy ? 'Reading the quote…' : error;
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
      const { session, state, balances } = wallet();
      const valid = now < quote.intent.order.deadline;
      const connected = session.account && session.chainId === BigInt(deployment.chainId);
      const token = quote.intent.order.kind === 'recycle' ? 'funded' : 'counter';
      const permits = balances?.[token];
      const max = live02MaximumPayment(quote.intent.order);
      const allowance = permits && permits.permit2ToRouter.expiration >= quote.intent.order.deadline &&
        permits.permit2ToRouter.effectiveAmount >= max;
      html = `${renderTradeQuote(quote)}
        <p class="note">${!connected ? 'Connect a Sepolia wallet to review this trade.' : !valid ? 'Quote expired. Get a new quote.' :
          allowance ? 'The last wallet snapshot covers the maximum payment.' : 'Check both approval steps in Wallet.'}
          <a href="#wallet">Wallet and approvals</a></p>
        <button class="btn btn-primary" data-trade-review ${connected && valid && state === 'idle' ? '' : 'disabled'}>Review transaction</button>`;
    }
    if (rendered !== html) result.innerHTML = rendered = html;
  }

  form.addEventListener('input', () => {
    revision++;
    quote = undefined;
    commitment = proved = undefined;
    error = '';
    busy = false;
    fields();
    render();
  });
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
      if (fields()) {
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
      if (version === revision) quote = { ...next, release: strategy.release };
    } catch (err) {
      if (version === revision) error = err.shortMessage ?? err.message;
    } finally {
      if (version === revision) {
        busy = false;
        render();
      }
    }
  });
  fields();
  root.addEventListener('click', event => {
    if (event.target.closest('[data-trade-review]') && quote) prepare({ ...quote.intent, release: quote.release });
    const settle = event.target.closest('[data-trade-settle]');
    if (settle && !settle.disabled) {
      prepare({ kind: 'lp', action: settle.dataset.tradeSettle, owner: wallet().session.account, release: settle.dataset.release,
        hook: settle.dataset.hook, quoteId: BigInt(settle.dataset.quote) });
    }
  });
  render();
  return { render };
}
