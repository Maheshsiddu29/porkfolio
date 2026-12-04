import { LOT_TENURE, lpMaturity, withdrawalEligibility } from '../../../sdk/src/live02-maturity.ts';
import { depositValue } from '../../../sdk/src/live02-lp.ts';
import { esc } from '../lib/render.js';
import { int, units, utc } from '../lib/num.js';
import { deployment, explorer } from './deployments.js';

const row = (label, html) => `<div class="kv-row"><dt>${label}</dt><dd>${html}</dd></div>`;
const amount = (raw, token) => `${units(raw, token.decimals)} ${token.symbol}`;
const reasonText = {
  'unexpired-lots': 'unexpired deposit lots hold a value floor',
  'open-commitments': 'part of the balance funds open commitments',
  'queued-exit-locks': 'queued exits lock part of the balance',
};
const statusText = {
  withdrawable: ['tag-ok', 'Fully withdrawable now · unlocked balance only'],
  'partially-withdrawable': ['tag-warn', 'Partially withdrawable now'],
  'not-withdrawable': ['tag-warn', 'Not withdrawable now'],
  'nothing-unlocked': ['tag', 'No unlocked balance'],
};

/** Whole seconds as d/h/min/s. */
export function duration(seconds) {
  if (seconds <= 0n) return '0 s';
  const parts = [[86_400n, 'd'], [3_600n, 'h'], [60n, 'min'], [1n, 's']];
  const out = [];
  let left = seconds;
  for (const [size, unit] of parts) {
    if (left >= size) {
      out.push(`${left / size} ${unit}`);
      left %= size;
    }
  }
  return out.join(' ');
}

/**
 * LP maturity and withdrawal eligibility. Countdowns are measured from the latest block timestamp the page has seen
 * (`clock`, the wallet snapshot block), never from the device clock. The instant amounts are the exact simulated
 * redeem at the eligibility block, labelled with that block.
 */
export function renderLp(lp, clock, trading) {
  if (!lp) return '<p class="note">Reading LP maturity…</p>';
  if (lp.error) return '<p class="note">LP maturity is unavailable. Retrying automatically.</p>';
  const { position, blockNumber } = lp;
  if (position.index === 0n) return '<p class="note">This account has no LP position in the shared shard.</p>';
  const at = clock && clock.timestamp > lp.timestamp ? clock : { timestamp: lp.timestamp, blockNumber };
  const maturity = lpMaturity(position.deposits, at.timestamp);
  const withdrawal = withdrawalEligibility(position, lp.withdrawal.instant ?? null, maturity);
  const [tag, label] = statusText[withdrawal.status] ?? ['tag', 'Unknown'];
  const { funded, counter } = deployment.tokens;
  const lots = maturity.lots.map(lot => `<tr>
      <td data-label="Deposit block"><a class="mono" href="${explorer}/tx/${esc(lot.transactionHash)}" target="_blank" rel="noopener noreferrer">${int(lot.blockNumber)}</a></td>
      <td data-label="Deposited">${utc(lot.depositedAt)}</td><td data-label="Matures">${utc(lot.maturesAt)}</td>
      <td data-label="Remaining">${lot.mature ? '<span class="tag tag-ok">Mature</span>' : esc(duration(lot.remaining))}</td>
      <td data-label="Amount">${amount(lot.funded, funded)} · ${amount(lot.counter, counter)}</td></tr>`).join('');
  const deposits = position.deposits.reduce((sum, lot) => [sum[0] + lot.funded, sum[1] + lot.counter], [0n, 0n]);
  return `<dl class="portfolio-balances kv">
      ${row('Deposited since deployment', `${amount(deposits[0], funded)} · ${amount(deposits[1], counter)}`)}
      ${row('Free balances · includes exit locks', `${amount(position.freeFunded, funded)} · ${amount(position.freeCounter, counter)}`)}
      ${row('Committed balance', amount(position.exposedFunded, funded))}
    </dl>
    <h3>LP maturity and withdrawal</h3>
    <p>${maturity.fullyMatureAt === null ? 'All deposits mature' : `Latest deposit matures in ${esc(duration(maturity.secondsUntilFullyMature))}`}</p>
    ${maturity.lots.length ? `<progress aria-label="Latest deposit maturity" max="${LOT_TENURE}" value="${LOT_TENURE - maturity.secondsUntilFullyMature}"></progress>` : ''}
    <details class="disclosure"><summary>Deposit lots &amp; block times</summary>
    <p class="note">Countdowns as of block ${int(at.blockNumber)} (${utc(at.timestamp)}). Each deposit matures 86,400 s after its block.</p>
    <table class="lp-lots"><thead><tr><th>Deposit block</th><th>Deposited</th><th>Matures</th><th>Remaining</th><th>Amount</th></tr></thead>
      <tbody>${lots || '<tr><td colspan="5">No deposits found in the deployment window.</td></tr>'}</tbody></table></details>
    <dl class="kv">
      ${row('Status', `<span class="tag ${tag}">${label}</span>`)}
      ${withdrawal.reasons.length ? row('Limited by', esc(withdrawal.reasons.map(r => reasonText[r] ?? r).join('; '))) : ''}
      ${'instant' in withdrawal ? row(`Instant redeem at block ${int(blockNumber)}`,
        `${amount(withdrawal.instant.funded, funded)} · ${amount(withdrawal.instant.counter, counter)}`) +
        row('Unlocked balance', `${amount(withdrawal.unlocked.funded, funded)} · ${amount(withdrawal.unlocked.counter, counter)}`) : ''}
      ${row('All lots mature', maturity.fullyMatureAt === null ? 'Now'
        : `${utc(maturity.fullyMatureAt)} · in ${esc(duration(maturity.secondsUntilFullyMature))}`)}
      ${'queuedExitCompletesAt' in withdrawal ? row('Queued exit started now completes', `≥ ${utc(maturity.timestamp + 3_600n)}`) : ''}
    </dl>
    <h3>Earnings</h3><dl class="kv">
    ${row('Trading proceeds · verified recycles from this browser', trading ? amount(trading.proceeds, funded) : 'Unavailable')}
    ${row('Trading earnings · proceeds less original funding', trading ? amount(trading.earnings, funded) : 'Unavailable')}
    ${row('Lending income', 'Inactive on public Sepolia')}</dl>`;
}

const stepNames = [['approve-gateway', 'Approve the claim gateway (exact amount)'], ['mint-claims', 'Mint ERC-6909 claims'],
  ['approve-claims', 'Approve the shard for those claims (exact amount)'], ['deposit', 'Deposit to the shared shard']];

/** Percentage with up to four decimals -> parts per million. */
export function percentToPpm(value) {
  if (!/^\d{1,3}(\.\d{1,4})?$/.test(value)) throw Error('Enter a percentage with at most four decimal places.');
  const [whole, fraction = ''] = value.split('.');
  const ppm = BigInt(whole) * 10_000n + BigInt(fraction.padEnd(4, '0'));
  if (ppm <= 0n || ppm > 1_000_000n) throw Error('Choose a withdrawal from 0.0001% to 100%.');
  return ppm;
}

/** Deposit plan rows for the current wallet snapshot: done, next or pending. */
export function depositPlan(next) {
  const order = stepNames.map(([action]) => action);
  const at = next ? order.indexOf(next.action) : order.length;
  return stepNames.map(([action, label], i) => ({ action, label, status: i < at ? 'done' : i === at ? 'next' : 'pending' }));
}

/**
 * LP deposit, withdrawal and claim conversion. Every action is one transaction prepared through the shared transaction
 * manager: preflight (re-verified contracts, preconditions and an exact simulation), review, wallet confirmation and a
 * verified receipt. Nothing here signs or sends by itself.
 */
export function mountLp(root, { lpData, wallet, parseAmount, prepare, nextStep, nextClaims }) {
  const { funded, counter } = deployment.tokens;
  root.innerHTML = `<h1 id="lp-title">Liquidity</h1>
    <h2>Your portfolio</h2><p>Each deposit holds a value floor for 24 hours of block time.</p>
    <details class="lp-why"><summary>How maturity affects withdrawals</summary>
      <p>Your deposit joins the shared reserve and can fund either hook's commitments at once. Without a holding period, an LP who can
        predict trades could deposit just before them, take a share of their result and leave at once, diluting the LPs who keep capital
        in the reserve all the time. The project's simulations measured this informed-timing loss and found that a 24-hour holding period
        reduced it. Each deposit therefore keeps a value floor for 86,400 s from its block; the countdown uses block time.</p>
      <p>Maturity removes that floor. It does not guarantee a full withdrawal in pUSD: capital that funds open commitments or queued
        exits stays in place until they settle, and settlement can return pETH in kind. The panel shows what is withdrawable now and why.</p>
      <p>The guided demo deposits pUSD only. A pETH deposit is valued at the fixed 3,000 pUSD reference, not the market price (a known
        testnet limitation).</p></details>
    <p class="note">Lending is inactive on public Sepolia.</p>
    <p class="note" id="lp-status" role="status"></p>
    <details class="disclosure lp-action" name="lp-operation" id="deposit-panel"><summary>Deposit</summary><p class="lp-connect"><a href="#wallet">Connect a Sepolia wallet</a> to deposit.</p>
    <form id="lp-deposit" class="wallet-form" hidden>
      <label>pUSD amount<input name="funded" inputmode="decimal" maxlength="40" value="0"></label>
      <label>pETH amount<input name="counter" inputmode="decimal" maxlength="40" value="0"></label>
      <p class="note lp-hint">Deposits must be worth at least 1,000 pUSD at the reference price (1 pETH = 3,000 pUSD). Each deposit
        creates a lot that matures 86,400 s after its block.</p>
      <ol class="lp-steps" id="lp-steps"></ol>
      <button class="btn btn-secondary" type="submit" id="lp-deposit-next">Review next deposit step</button>
    </form>
    </details><details class="disclosure lp-action" name="lp-operation" id="withdraw-panel"><summary>Withdraw</summary><p class="lp-connect"><a href="#wallet">Connect a Sepolia wallet</a> to withdraw.</p>
    <form id="lp-withdraw" class="wallet-form" hidden>
      <label>Share of unlocked balance (%)<input name="percent" inputmode="decimal" maxlength="9" value="100"></label>
      <p class="note lp-hint">The review shows the exact amounts a redeem pays at its block. Withdrawals arrive as ERC-6909 claims;
        convert them to tokens below.</p>
      <button class="btn btn-secondary" type="submit">Preview withdrawal</button>
    </form>
    </details><p class="note lp-message" id="lp-message" role="status"></p>
    <div id="lp-position"></div>
    <div id="lp-claims"></div>`;
  const $ = id => root.querySelector(`#${id}`);
  const deposit = $('lp-deposit');
  const withdraw = $('lp-withdraw');
  let message = '';
  let rendered = {};

  const set = (id, html) => {
    if (rendered[id] === html) return;
    const detailsOpen = $(id).querySelector('details')?.open;
    $(id).innerHTML = rendered[id] = html;
    if (detailsOpen && $(id).querySelector('details')) $(id).querySelector('details').open = true;
  };

  function amounts() {
    const value = (input, token) => input.value.trim() === '' || /^0*(\.0*)?$/.test(input.value.trim()) ? 0n
      : parseAmount(input.value.trim(), token.decimals);
    const result = [value(deposit.elements.funded, funded), value(deposit.elements.counter, counter)];
    // Checked before the first approval so a too-small deposit never starts the four-step sequence.
    if (result[0] + result[1] > 0n && depositValue(...result) < BigInt(deployment.params.minValue)) {
      throw Error('Deposits must be worth at least 1,000 pUSD at the reference price (1 pETH = 3,000 pUSD).');
    }
    return result;
  }

  function render() {
    const { session, state, snapshot } = wallet();
    const data = lpData();
    const connected = !!session.account && session.chainId === BigInt(deployment.chainId);
    const idle = state === 'idle';
    $('lp-status').textContent = !session.account ? ''
      : !connected ? 'Switch to Ethereum Sepolia to manage liquidity.'
      : !idle ? 'A transaction is in review or pending in Wallet. LP actions resume once it settles.' : '';
    for (const hint of root.querySelectorAll('.lp-connect')) hint.hidden = connected;
    deposit.hidden = withdraw.hidden = !connected;
    for (const button of root.querySelectorAll('button[type="submit"], [data-lp-claims]')) button.disabled = !connected || !idle;
    set('lp-position', connected ? renderLp(data.eligibility, snapshot, data.trading) :
      '<div class="empty-state"><h3>View your balances</h3><p>Connect your wallet to see deposits, earnings and withdrawal eligibility.</p><a class="btn btn-primary" href="#wallet">Open wallet</a></div>');
    let steps = '';
    if (connected && data.wallet) {
      try {
        const [a0, a1] = amounts();
        const next = nextStep(session.account, data.wallet, a0, a1);
        steps = a0 + a1 === 0n ? '<li>Enter an amount to see the deposit steps.</li>'
          : depositPlan(next).map(step => `<li data-step="${step.action}" data-status="${step.status}">${esc(step.label)}
            <span class="tag ${step.status === 'done' ? 'tag-ok' : step.status === 'next' ? 'tag-warn' : ''}">${
              step.status === 'done' ? 'Ready' : step.status === 'next' ? 'Next' : 'Pending'}</span></li>`).join('');
      } catch (error) {
        steps = `<li class="lp-error">${esc(error.message)}</li>`;
      }
    }
    set('lp-steps', steps);
    const claims = connected && data.wallet ? ['funded', 'counter'].map(key => {
      const token = deployment.tokens[key];
      const raw = data.wallet[key].claims;
      const approve = data.wallet[key].claimGatewayAllowance < raw;
      return `<div class="kv-row"><dt>${token.symbol} claims</dt><dd>${amount(raw, token)}
        ${raw > 0n ? `<button class="btn btn-secondary" data-lp-claims="${key}" data-claims-step="${approve ? 'approve' : 'convert'}"
          ${idle ? '' : 'disabled'}>${approve ? `Approve conversion to ${token.symbol}` : `Convert to ${token.symbol}`}</button>` : ''}</dd></div>`;
    }).join('') : '';
    set('lp-claims', claims ? `<h3>Claims in the PoolManager</h3><dl class="kv">${claims}</dl>
      <p class="note">Snapshot block ${int(data.wallet.blockNumber)}.</p>` : '');
    $('lp-message').textContent = message;
  }

  function run(build) {
    try {
      message = '';
      const intent = build();
      if (!intent) throw Error('Nothing to do for these amounts.');
      prepare(intent);
    } catch (error) {
      message = error.message;
    }
    render();
  }

  deposit.addEventListener('input', () => { message = ''; render(); });
  deposit.addEventListener('submit', event => {
    event.preventDefault();
    run(() => {
      const { session } = wallet();
      const data = lpData();
      if (!data.wallet) throw Error('Wallet balances are still loading.');
      const [a0, a1] = amounts();
      return nextStep(session.account, data.wallet, a0, a1);
    });
  });
  withdraw.addEventListener('submit', event => {
    event.preventDefault();
    run(() => ({ kind: 'lp', action: 'redeem', owner: wallet().session.account,
      fraction: percentToPpm(withdraw.elements.percent.value.trim()) }));
  });
  root.addEventListener('click', event => {
    const key = event.target.closest('[data-lp-claims]')?.dataset.lpClaims;
    if (!key) return;
    run(() => nextClaims(wallet().session.account, lpData().wallet, key, lpData().wallet[key].claims));
  });
  render();
  /** Clears the deposit amounts after a confirmed deposit, so the plan does not restart for the same amount. */
  function reset() {
    deposit.elements.funded.value = '0';
    deposit.elements.counter.value = '0';
    render();
  }
  return { render, reset };
}
