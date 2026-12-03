import { formatEther, parseUnits } from 'viem';
import { encodeLive02Approval, getLive02Wallet, validateLive02Approval, verifyLive02Approval }
  from '../../../sdk/src/live02-approvals.ts';
import { connectLive02 } from '../../../sdk/src/live02.ts';
import { encodeLive02Trade } from '../../../sdk/src/live02-transactions.ts';
import { validateLive02Trade, verifyLive02Trade } from '../../../sdk/src/live02-trades.ts';
import { esc } from '../lib/render.js';
import { int, units, utc } from '../lib/num.js';
import { deployment, explorer } from './deployments.js';
import { accountType, makeTransactionManager } from './transaction.js';
import { discoverWallets, makeWalletSession } from './wallet-session.js';
import { mountTrades, renderTradeQuote, renderTradeResult } from './trade.js';

const statuses = {
  preparing: 'Preparing', simulating: 'Simulating', ready: 'Review approval',
  awaiting: 'Awaiting wallet confirmation', rejected: 'User rejected', submitted: 'Submitted', pending: 'Pending',
  success: 'Confirmed success', revert: 'Confirmed revert', replaced: 'Replaced', cancelled: 'Cancelled',
  reorg: 'Confirmation invalidated', unknown: 'Requires review', error: 'Preparation failed',
};
const addressLink = address => `<a class="mono live-address" href="${explorer}/address/${esc(address)}"
  target="_blank" rel="noopener noreferrer">${esc(address)}</a>`;
const row = (label, html) => `<div class="kv-row"><dt>${label}</dt><dd>${html}</dd></div>`;
const eth = wei => `${formatEther(wei)} ETH`;
const tokenUnits = (value, token) => `${units(value, token.decimals)} ${token.symbol}`;
const expiryTime = seconds => seconds > 8_640_000_000_000n ? `Unix time ${seconds}` : utc(seconds);
const savedProvider = 'porkfolio-wallet-provider';
const savedTransaction = 'porkfolio-sepolia-approval';

function stored(storage, key, value) {
  try {
    if (value === undefined) return storage.getItem(key);
    if (value === null) storage.removeItem(key);
    else storage.setItem(key, value);
  } catch {
    // The tab can still connect when browser storage is disabled.
  }
}

export function approvalAmount(value, decimals) {
  if (!/^\d+(\.\d+)?$/.test(value) || (value.split('.')[1]?.length ?? 0) > decimals) {
    throw Error(`Enter an amount with at most ${decimals} decimal places.`);
  }
  return parseUnits(value, decimals);
}

function renderBalances(snapshot) {
  return `<p class="note">Wallet snapshot
    <a href="${explorer}/block/${snapshot.blockNumber}" target="_blank" rel="noopener noreferrer">${int(snapshot.blockNumber)}</a></p>
    <dl class="kv">${row('Sepolia ETH', eth(snapshot.eth))}</dl>
    <div class="grid2">${Object.entries(deployment.tokens).map(([key, token]) => {
      const balance = snapshot[key];
      const permit = balance.permit2ToRouter;
      const expired = snapshot.timestamp > permit.expiration;
      return `<article class="panel"><h3>${token.symbol}</h3><dl class="kv">
        ${row('Balance', tokenUnits(balance.balance, token))}
        ${row('ERC-20 → Permit2', tokenUnits(balance.erc20ToPermit2, token))}
        ${row('Permit2 → Universal Router', tokenUnits(permit.amount, token))}
        ${row('Effective allowance', tokenUnits(permit.effectiveAmount, token))}
        ${row('Permit2 expiration', permit.expiration ? `${expiryTime(permit.expiration)}${expired ? ' (expired)' : ''}` : 'Unset')}
      </dl></article>`;
    }).join('')}</div>`;
}

function encodeIntent(intent) {
  return intent.kind === 'trade' ? encodeLive02Trade(deployment, intent.order) : encodeLive02Approval(deployment, intent);
}

function renderTransaction(state) {
  if (!state?.status || state.status === 'idle') return '';
  const preview = state.preview;
  const intent = preview?.intent ?? state.journal?.intent;
  const tx = intent ? encodeIntent(intent) : null;
  const trade = intent?.kind === 'trade';
  const details = trade && preview?.details;
  const account = preview?.request.account ?? state.journal?.account;
  const receipt = state.receipt;
  const hash = state.journal?.replacement?.hash ?? state.journal?.hash;
  return `<h3>${trade && state.status === 'ready' ? 'Review trade' : statuses[state.status]}</h3>
    ${state.message ? `<p class="note">${esc(state.message)}</p>` : ''}
    ${tx ? `<dl class="kv">
      ${row('Network', 'Ethereum Sepolia · 11155111')}
      ${row('Account', addressLink(account))}
      ${trade ? '' : row('Token', `${deployment.tokens[intent.token].symbol} · ${addressLink(deployment.tokens[intent.token].address)}`) +
        row('Spender', `${intent.kind === 'erc20' ? 'Permit2' : 'Universal Router'} · ${addressLink(tx.spender)}`)}
      ${row('Transaction destination', addressLink(tx.to))}
      ${trade ? '' : row('Exact allowance', tokenUnits(intent.amount, deployment.tokens[intent.token])) +
        row('Expiration', intent.kind === 'permit2' ? expiryTime(intent.expiration) : 'No on-chain ERC-20 expiry')}
      ${preview ? row('Estimated gas', int(preview.estimate)) +
        row('Maximum estimated fee', eth(preview.gas * preview.maxFee)) : ''}
      ${receipt ? row('Actual gas used', int(receipt.gasUsed)) +
        row('Actual gas fee', eth(receipt.gasUsed * receipt.effectiveGasPrice)) : ''}
    </dl>` : ''}
    ${details && state.status !== 'success' ? renderTradeQuote({ ...details, intent: { ...details.intent, order: intent.order } }) : ''}
    ${trade && state.status === 'ready' ? '<p class="note">The preflight passed at the displayed block. Execution can still fail if chain state changes before inclusion.</p>' : ''}
    ${trade && state.status === 'success' ? renderTradeResult(state.result, receipt.blockNumber) : ''}
    ${hash ? `<p><a href="${explorer}/tx/${esc(hash)}" target="_blank" rel="noopener noreferrer">View ${state.journal.replacement ? 'replacement' : 'transaction'} on Sepolia</a></p>` : ''}
    <div class="wallet-actions">
      ${state.status === 'ready' ? '<button class="btn btn-primary" data-wallet-action="sign">Request wallet confirmation</button>' : ''}
      ${state.canDismiss ? '<button class="btn btn-secondary" data-wallet-action="dismiss">Dismiss</button>' : ''}
    </div>`;
}

export function mountWallet(root, client, { tradeRoot, market, onTradeChange } = {}) {
  root.innerHTML = `<h2 id="wallet-title">Wallet</h2>
    <div id="wallet-connection" class="wallet-connection"></div>
    <p id="wallet-status" class="note" role="status"></p>
    <div id="wallet-balances"></div>
    <form id="approval-form" class="wallet-form" hidden>
      <h3>Prepare an approval</h3>
      <label>Token<select name="token"><option value="funded">pUSD</option><option value="counter">pETH</option></select></label>
      <label>Approval<select name="kind"><option value="erc20">ERC-20 to Permit2</option>
        <option value="permit2">Permit2 to Universal Router</option></select></label>
      <label>Exact amount<input name="amount" inputmode="decimal" maxlength="40" required></label>
      <label id="approval-expiry" hidden>Permit2 expiry (local time)<input name="expiry" type="datetime-local"></label>
      <button class="btn btn-secondary" type="submit">Preview approval</button>
    </form>
    <article id="wallet-transaction" class="wallet-transaction" aria-live="polite" hidden></article>`;
  const $ = id => root.querySelector(`#${id}`);
  const connection = $('wallet-connection');
  const balances = $('wallet-balances');
  const form = $('approval-form');
  const expiry = $('approval-expiry');
  const status = $('wallet-status');
  const transaction = $('wallet-transaction');
  let wallets = [];
  let active = {};
  let snapshot;
  let readError = false;
  let readFlight;
  let timer;
  let lastRefresh = 0;
  let state;
  let formError = '';
  let renderedTx = '';
  let trades;
  let verified;
  async function context() {
    if (market()?.verifiedContext) return market().verifiedContext;
    verified ??= connectLive02(client, deployment).catch(error => {
      verified = undefined;
      throw error;
    });
    return verified;
  }

  function renderConnection() {
    if (active.account) {
      connection.innerHTML = `<div><strong>${esc(active.name)}</strong> ${addressLink(active.account)}
        <span class="tag ${active.chainId === BigInt(deployment.chainId) ? 'tag-ok' : 'tag-warn'}">
          ${active.chainId === BigInt(deployment.chainId) ? 'Ethereum Sepolia' : `Wrong network · ${active.chainId}`}
        </span></div>
        <div class="wallet-actions">
          ${active.chainId !== BigInt(deployment.chainId) ? '<button class="btn btn-primary" data-wallet-action="switch">Switch to Sepolia</button>' : ''}
          <button class="btn btn-secondary" data-wallet-action="disconnect">Disconnect</button>
        </div>`;
      return;
    }
    connection.innerHTML = active.name && !active.error
      ? '<p>Checking wallet connection…</p><button class="btn btn-secondary" data-wallet-action="disconnect">Disconnect</button>'
      : wallets.length
        ? `<div class="wallet-actions">${wallets.map(wallet => `<button class="btn btn-secondary" data-connector="${esc(wallet.id)}">Connect ${esc(wallet.name)}</button>`).join('')}</div>`
        : '<p class="note">Open this page in MetaMask or a browser with an Ethereum wallet.</p>';
    if (active.name && active.error) connection.insertAdjacentHTML('beforeend',
      '<button class="btn btn-secondary" data-wallet-action="disconnect">Disconnect</button>');
  }

  function render() {
    const correctChain = active.chainId === BigInt(deployment.chainId);
    const stale = snapshot && (readError || Date.now() - Number(snapshot.timestamp) * 1000 > 120_000);
    const smart = snapshot && accountType(snapshot.code) !== 'direct';
    status.textContent = formError || active.error || (active.account && !correctChain
      ? 'Switch networks to load your Sepolia balances.'
      : smart ? 'Smart accounts can view balances. Approvals require a direct account.'
      : stale ? 'Wallet balances are stale. Refreshing when RPC is available.'
      : readError ? 'Wallet balances are unavailable. Retrying automatically.'
      : active.account && !snapshot ? 'Loading balances and allowances…' : '');
    form.hidden = !active.account || !correctChain || !snapshot || !!stale || !!smart || state?.status !== 'idle';
    const html = renderTransaction(state);
    if (renderedTx !== html) {
      transaction.innerHTML = renderedTx = html;
      transaction.hidden = !html;
    }
    trades?.render();
  }

  async function refreshWallet() {
    if (document.hidden || !active.account || active.chainId !== BigInt(deployment.chainId) || readFlight === active) return;
    const selected = readFlight = active;
    try {
      const fresh = await getLive02Wallet(client, deployment, selected.account);
      if (active !== selected) return;
      snapshot = fresh;
      readError = false;
      balances.innerHTML = renderBalances(snapshot);
    } catch {
      if (active === selected) readError = true;
    } finally {
      if (readFlight === selected) {
        readFlight = undefined;
        lastRefresh = Date.now();
      }
      render();
    }
  }

  const session = makeWalletSession({
    chainId: deployment.chainId,
    remember: key => stored(localStorage, savedProvider, key),
    onChange(next) {
      active = next;
      snapshot = undefined;
      readError = false;
      formError = '';
      balances.replaceChildren();
      renderConnection();
      render();
      refreshWallet();
    },
  });

  let restored;
  try {
    restored = JSON.parse(stored(sessionStorage, savedTransaction), (key, value) =>
      ['amount', 'expiration', 'fromBlock', 'blockNumber', 'deadline', 'counterIn', 'minFundedOut', 'fundedOut',
        'maxCounterIn', 'quoteId', 'counterOut', 'maxFundedIn', 'bps', 'quotedInput', 'quotedOutput'].includes(key) ? BigInt(value) : value);
    if (restored) encodeIntent(restored.intent);
  } catch {
    restored = undefined;
  }
  const manager = makeTransactionManager({
    client, chainId: deployment.chainId, getSession: () => active,
    encode: encodeIntent,
    validate: async (owner, intent, block) => intent.kind === 'trade'
      ? validateLive02Trade(await context(), owner, intent, block)
      : validateLive02Approval(client, deployment, owner, intent, block),
    verifyEffect: async (owner, intent, receipt) => intent.kind === 'trade'
      ? verifyLive02Trade(await context(), owner, intent, receipt)
      : verifyLive02Approval(client, deployment, owner, intent, receipt),
    save: job => stored(sessionStorage, savedTransaction, job ?
      JSON.stringify(job, (_, value) => typeof value === 'bigint' ? value.toString() : value) : null),
    restored,
    publish(next) {
      const before = state?.status;
      state = next;
      render();
      const trade = (next.preview?.intent ?? next.journal?.intent)?.kind === 'trade';
      if (before !== next.status && trade) {
        if (next.status === 'ready' || next.status === 'error') transaction.scrollIntoView({ block: 'nearest' });
        if (['success', 'reorg'].includes(next.status)) onTradeChange?.();
      }
      if (before !== next.status && ['success', 'revert', 'reorg', 'replaced', 'cancelled'].includes(next.status)) refreshWallet();
    },
  });
  state ??= { status: 'idle' };
  if (tradeRoot) {
    trades = mountTrades(tradeRoot, { context, market, parseAmount: approvalAmount,
      wallet: () => ({ session: active, state: state.status, balances: readError ? null : snapshot }),
      prepare: manager.prepare });
  }

  let reconnect = stored(localStorage, savedProvider);
  discoverWallets(window, available => {
    wallets = available;
    renderConnection();
    const remembered = wallets.filter(wallet => wallet.key === reconnect);
    if (remembered.length === 1) {
      reconnect = null;
      session.connect(remembered[0], false);
    }
  });
  renderConnection();
  render();

  form.addEventListener('change', () => {
    expiry.hidden = form.elements.kind.value !== 'permit2';
    form.elements.expiry.required = !expiry.hidden;
  });
  form.addEventListener('submit', event => {
    event.preventDefault();
    if (form.hidden) return;
    const { token, kind, amount } = form.elements;
    try {
      formError = '';
      const intent = { token: token.value, kind: kind.value,
        amount: approvalAmount(amount.value, deployment.tokens[token.value].decimals) };
      if (intent.kind === 'permit2') {
        const milliseconds = Date.parse(form.elements.expiry.value);
        if (!Number.isFinite(milliseconds)) throw Error('Enter a Permit2 expiration.');
        intent.expiration = BigInt(Math.floor(milliseconds / 1000));
      }
      manager.prepare(intent);
    } catch (error) {
      formError = error.message;
      render();
    }
  });
  root.addEventListener('click', async event => {
    const button = event.target.closest('button');
    if (!button) return;
    const wallet = wallets.find(item => item.id === button.dataset.connector);
    if (wallet) {
      reconnect = null;
      return session.connect(wallet, true);
    }
    switch (button.dataset.walletAction) {
      case 'disconnect': return session.disconnect();
      case 'switch': return session.switchNetwork();
      case 'dismiss': return manager.dismiss();
      case 'sign':
        await manager.submit();
        await manager.poll();
    }
  });

  async function tick() {
    clearTimeout(timer);
    if (document.hidden) return;
    await manager.poll();
    if (Date.now() - lastRefresh >= 60_000) await refreshWallet();
    render();
    if (!document.hidden) timer = setTimeout(tick, 12_000);
  }
  document.addEventListener('visibilitychange', tick);
  tick();
  return { render };
}
