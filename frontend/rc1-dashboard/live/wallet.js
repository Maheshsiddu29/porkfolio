import { formatEther, parseUnits } from 'viem';
import { encodeLive02Approval, getLive02Wallet, validateLive02Approval, verifyLive02Approval }
  from '../../../sdk/src/live02-approvals.ts';
import { getLive02LpPortfolio, previewLive02Withdrawal } from '../../../sdk/src/live02-lp-portfolio.ts';
import { LP_ACTION_LABEL, encodeLive02LpAction, getLive02LpWallet, validateLive02LpAction, verifyLive02LpAction }
  from '../../../sdk/src/live02-lp.ts';
import { connectRouter02, releaseContext } from '../../../sdk/src/router02.ts';
import { encodeLive02Trade } from '../../../sdk/src/live02-transactions.ts';
import { live02MaximumPayment, validateLive02Trade, verifyLive02Trade } from '../../../sdk/src/live02-trades.ts';
import { esc } from '../lib/render.js';
import { int, units, utc } from '../lib/num.js';
import { defaultRelease, deployment, explorer, releases } from './deployments.js';
import { knownCommitments, loadActivity, observeReceipt, reconcileActivity, renderActivity, saveActivity } from './activity.js';
import { discoverLive02Commitments } from '../../../sdk/src/live02-discovery.ts';
import { mountStart } from './guide.js';
import { mountLp } from './lp.js';
import { accountType, makeTransactionManager } from './transaction.js';
import { discoverWallets, makeWalletSession } from './wallet-session.js';
import { mountTrades, renderTradeQuote, renderTradeResult } from './trade.js';
import { renderMessage } from './messages.js';
import { approx, banner, hookTag, icon, tokenIcon } from './ui.js';
import { bindDialog, dialogHead, SHOW_ON } from './dialogs.js';
import { bindTokenRequest, renderTokenRequest } from './demo-tokens.js';

const statuses = {
  preparing: 'Preparing', simulating: 'Simulating', ready: 'Ready to confirm',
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
// Liquidity panels that run their wallet requests inline, like the trade guide.
const LP_OWNERS = ['deposit', 'withdraw', 'claims'];
/** The Liquidity panel that owns each guided LP action; recovery and lapse are not guided. */
export const LP_FLOW = { 'approve-gateway': 'deposit', 'mint-claims': 'deposit', 'approve-claims': 'deposit', deposit: 'deposit',
  redeem: 'withdraw', 'approve-claims-gateway': 'claims', 'redeem-claims': 'claims' };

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

/** Trade intents carry their release; a journal saved before releases existed is a legacy trade. */
export function intentRelease(intent) {
  const release = intent.release ?? 'legacy';
  if (!releases[release]) throw Error('Unknown release');
  return release;
}

export function encodeIntent(intent) {
  if (intent.kind === 'lp') return encodeLive02LpAction(releases[intentRelease(intent)], intent);
  return intent.kind === 'trade' ? encodeLive02Trade(releases[intentRelease(intent)], intent.order)
    : encodeLive02Approval(deployment, intent);
}

/** Review and result rows for an LP lifecycle transaction. */
export function renderLpRows(intent, details, result) {
  const token = intent.token ? deployment.tokens[intent.token] : null;
  const rows = [row('Action', esc(LP_ACTION_LABEL[intent.action]))];
  if (token) rows.push(row('Exact amount', tokenUnits(intent.amount, token)));
  if (intent.action === 'deposit') {
    rows.push(row('Deposit', `${tokenUnits(intent.fundedAmount, deployment.tokens.funded)} · ${tokenUnits(intent.counterAmount, deployment.tokens.counter)}`));
    if (details?.maturesAt && !result) rows.push(row('Lot maturity if mined now', `${utc(details.maturesAt)} (block time + 86,400 s)`));
  }
  if (intent.action === 'redeem') {
    rows.push(row('Share of unlocked balance', `${units(intent.fraction, 4)}%`));
    if (details?.preview) rows.push(row('Simulated payout at the review block',
      `${tokenUnits(details.preview.funded, deployment.tokens.funded)} · ${tokenUnits(details.preview.counter, deployment.tokens.counter)} as claims`));
  }
  if (intent.action === 'recover' || intent.action === 'lapse') {
    rows.push(row('Commitment', `${intent.release === 'legacy' ? 'Legacy' : 'Replacement'} Hook ${intent.hook} · #${intent.quoteId}`));
    if (details?.leg) rows.push(row('Deadline passed', `${utc(details.leg.deadline)} · funders receive the pool in kind`));
  }
  if (result?.maturesAt) rows.push(row('New lot matures', `${utc(result.maturesAt)} (deposit block ${utc(result.depositedAt)} + 86,400 s)`));
  if (result?.action === 'redeem') rows.push(row('Paid as claims', `${tokenUnits(result.funded, deployment.tokens.funded)} · ${tokenUnits(result.counter, deployment.tokens.counter)}`));
  if (result?.action === 'recover' || result?.action === 'lapse') rows.push(row('Settled in kind', `${int(result.funders)} original funder(s)`));
  return rows.join('');
}

/** Wallet dialog title from the request kind. */
function walletTitle(state) {
  const intent = state?.preview?.intent ?? state?.journal?.intent;
  if (!intent) return 'Transaction';
  if (intent.kind === 'lp') return LP_ACTION_LABEL[intent.action] ?? 'Liquidity action';
  if (intent.kind === 'trade') return intent.order.kind === 'recycle' ? 'Recycle commitment' : 'Swap';
  return intent.kind === 'erc20' ? 'Token approval' : 'Trading authorization';
}

const TONE = { success: 'ok', pending: 'info', submitted: 'info', awaiting: 'info', preparing: 'neutral', simulating: 'neutral', ready: 'neutral',
  rejected: 'neutral', revert: 'bad', error: 'bad', unknown: 'warn', reorg: 'warn', replaced: 'warn', cancelled: 'warn' };
const SIGN_LABEL = { erc20: 'Approve in wallet', permit2: 'Authorize in wallet', lp: 'Confirm in wallet' };
const feeEth = wei => approx(wei, { decimals: 18, symbol: 'Sepolia ETH' }, 6);

/** Pay and receive amounts of a reviewed trade, from the intent the wallet will sign (estimates are labelled). */
function tradeWell(intent, details) {
  const order = intent.order;
  const recycle = order.kind === 'recycle';
  const [from, to] = recycle ? [deployment.tokens.funded, deployment.tokens.counter] : [deployment.tokens.counter, deployment.tokens.funded];
  const q = details?.intent ?? intent;
  const pay = order.kind === 'sellA' ? order.counterIn : q.quotedInput;
  const get = order.kind === 'sellB' ? order.fundedOut : q.quotedOutput;
  const line = (label, raw, token) => `<div class="field-row"><span class="muted">${label}</span>
    <span class="num" style="display:inline-flex;gap:8px;align-items:center;font-size:20px;font-weight:560">${units(raw, token.decimals)} ${tokenIcon(token.symbol, true)}<span class="sr">${token.symbol}</span></span></div>`;
  return `<div class="well" style="padding:16px 18px;display:grid;gap:12px">
    ${line(order.kind === 'sellB' ? 'You pay (estimate)' : 'You pay', pay, from)}${line(order.kind === 'sellB' ? 'You receive' : 'You receive (estimate)', get, to)}</div>`;
}

/**
 * The review, progress and result of the current wallet request. A trade review shows the amounts and its protection
 * first and keeps contracts and gas under "Technical details"; a confirmed trade shows the amounts read from its
 * verified receipt on pink glass. `guided` adds the next actions that only make sense inside the swap dialog.
 */
function renderTransaction(state, { guided = false } = {}) {
  if (!state?.status || state.status === 'idle') return '';
  const preview = state.preview;
  const intent = preview?.intent ?? state.journal?.intent;
  const tx = intent ? encodeIntent(intent) : null;
  const trade = intent?.kind === 'trade';
  const lp = intent?.kind === 'lp';
  const details = trade && preview?.details;
  const account = preview?.request.account ?? state.journal?.account;
  const receipt = state.receipt;
  const hash = state.journal?.replacement?.hash ?? state.journal?.hash;
  const success = state.status === 'success';
  const recycle = trade && intent.order.kind === 'recycle';
  const result = trade && success ? { ...state.result, release: intentRelease(intent) } : null;
  const heading = state.status === 'ready' && (trade || lp) ? (trade ? 'Review trade' : 'Review liquidity action') : statuses[state.status];
  const hook = trade ? (intent.order.kind === 'sellB' || (recycle && intent.order.hook === 'B') ? 'B' : intent.order.hook ?? 'A') : null;
  const strategyRow = trade ? row('Strategy', `${hookTag(details?.hook ?? result?.hook ?? hook)} <span class="faint">· ${recycle ? 'recycle' : intent.order.kind === 'sellA' ? 'exact input' : 'exact output'}</span>`) : '';
  const bound = trade && !recycle && intent.order.kind === 'sellA'
    ? row('Minimum received', `${tokenUnits(intent.order.minFundedOut, deployment.tokens.funded)}${details ? ` <span class="faint">(${units(details.intent.bps, 2)}% slippage)</span>` : ''}`)
    : trade ? row('Maximum paid', tokenUnits(live02MaximumPayment(intent.order), recycle ? deployment.tokens.funded : deployment.tokens.counter)) : '';
  const receiptHero = result ? (() => {
    const [from, to] = recycle ? [deployment.tokens.funded, deployment.tokens.counter] : [deployment.tokens.counter, deployment.tokens.funded];
    return `<div class="rose tx-receipt"><div class="tx-check">${icon.check}</div><h3>${recycle ? 'Recycle confirmed' : 'Swap confirmed'}</h3>
      <p class="display num">${units(result.output, to.decimals)} <small>${to.symbol}</small></p>
      <p class="muted" style="margin:4px 0 0">received for ${units(result.input, from.decimals)} ${from.symbol} · from the verified receipt</p></div>`;
  })() : state.status === 'revert' ? `<div class="tx-receipt failed"><div class="tx-check">${icon.alert}</div><h3>The transaction reverted</h3>
      <p class="muted" style="margin:4px 0 0">It was included but changed nothing except the network fee.</p></div>` : '';
  // Guided panels explain a rejection themselves (with the original wording under Details); the wallet dialog does it here.
  const rejected = state.status === 'rejected' && !guided ? banner('info', icon.info, 'You declined in your wallet', 'Nothing was sent. Your amounts and approvals are unchanged.') : '';
  const fee = preview ? row(success ? 'Maximum fee reviewed' : 'Network fee', `Up to ${feeEth(preview.gas * preview.maxFee)} Sepolia ETH`) : '';
  const deadlineRow = trade && !success && state.status === 'ready'
    ? row('Quote valid for', `<span class="countdown" data-countdown="${intent.order.deadline}" data-tone="ok">${utc(intent.order.deadline).slice(11, 19)} UTC deadline</span>`) : '';
  const summary = trade ? `${success ? '' : tradeWell(intent, details)}<dl class="kv plain" style="margin:16px 4px;font-size:13px">${strategyRow}
      ${success ? row('Commitment', `Hook ${result.hook} · #${result.id} · ${result.status === 'recycled' ? 'Recycled' : 'Open · awaiting settlement'}`) : bound}
      ${success ? row('Confirmed', `Block ${int(receipt.blockNumber)}`) : fee}${deadlineRow}
      ${hash ? row('Transaction', `<a class="link" href="${explorer}/tx/${esc(hash)}" target="_blank" rel="noopener noreferrer">View on Etherscan ${icon.ext}</a>`) : ''}</dl>`
    : tx ? `<dl class="kv" style="font-size:13px">
      ${lp ? renderLpRows(intent, preview?.details, success ? state.result : null) : ''}
      ${trade || lp ? '' : row('Token', `${tokenIcon(deployment.tokens[intent.token].symbol, true)} ${deployment.tokens[intent.token].symbol}`) +
        row('Exact allowance', tokenUnits(intent.amount, deployment.tokens[intent.token])) +
        row('Expiration', intent.kind === 'permit2' ? expiryTime(intent.expiration) : 'No on-chain ERC-20 expiry') +
        row('Allowance for', intent.kind === 'erc20' ? 'Permit2' : 'Universal Router')}
      ${fee}
      ${hash ? row('Transaction', `<a class="link" href="${explorer}/tx/${esc(hash)}" target="_blank" rel="noopener noreferrer">View on Etherscan ${icon.ext}</a>`) : ''}
    </dl>` : '';
  const technical = tx ? `<details class="disclosure" style="margin-top:14px"><summary>${success ? 'Full receipt' : 'Technical details'}</summary><dl class="kv" style="font-size:13px">
      ${row('Network', 'Ethereum Sepolia · 11155111')}
      ${row('Wallet account', esc(`${account.slice(0, 6)}…${account.slice(-4)}`))}
      ${preview ? row('Estimated gas', int(preview.estimate)) + row('Maximum estimated fee', eth(preview.gas * preview.maxFee)) + row('Checked at block', int(preview.blockNumber)) : ''}
      ${receipt ? row('Actual gas used', int(receipt.gasUsed)) + row('Actual gas fee', eth(receipt.gasUsed * receipt.effectiveGasPrice)) : ''}
      ${row('Account', addressLink(account))}
      ${trade || lp ? '' : row('Token', `${deployment.tokens[intent.token].symbol} · ${addressLink(deployment.tokens[intent.token].address)}`) +
        row('Spender', `${intent.kind === 'erc20' ? 'Permit2' : 'Universal Router'} · ${addressLink(tx.spender)}`)}
      ${lp && tx.spender ? row('Spender', addressLink(tx.spender)) : ''}
      ${row('Transaction destination', addressLink(tx.to))}
    </dl>
    ${details && !success ? renderTradeQuote({ ...details, release: intentRelease(intent), intent: { ...details.intent, order: intent.order } }) : ''}
    ${result ? renderTradeResult(result, receipt.blockNumber) : ''}</details>` : '';
  const recycleNext = guided && result && !recycle && result.status !== 'recycled'
    ? `<button class="btn btn-secondary" data-recycle-after="${esc(`${result.release}/${result.hook}/${result.id}`)}">${icon.recycle}Recycle commitment</button>` : '';
  const dismissLabel = success ? 'Done' : 'Back';
  return `<p class="tx-status"><span class="chip ${TONE[state.status] ?? 'neutral'}">${esc(statuses[state.status])}</span></p>
    <h3 class="sr">${heading}</h3>
    ${receiptHero}${rejected}
    ${state.message && state.status !== 'rejected' ? `<p class="note">${esc(state.message)}</p>` : ''}
    ${summary}
    ${trade && state.status === 'ready' ? '<p class="note">The preflight passed at the displayed block. Execution can still fail if chain state changes before inclusion.</p>' : ''}
    ${technical}
    <div class="wallet-actions">
      ${state.status === 'ready' ? `<button class="btn btn-primary" data-wallet-action="sign">${icon.wallet}${trade ? (recycle ? 'Confirm recycle' : 'Confirm swap') : SIGN_LABEL[lp ? 'lp' : intent?.kind] ?? 'Confirm in wallet'}</button>` : ''}
      ${success && state.canDismiss ? `<button class="btn btn-primary" data-wallet-action="dismiss">Done</button>${recycleNext}` : state.canDismiss ? `<button class="btn btn-secondary" data-wallet-action="dismiss">${dismissLabel}</button>` : ''}
    </div>
    ${state.status === 'ready' ? '<p class="wallet-hint">The quote and contracts are checked again before your wallet opens. Nothing is sent until you confirm there.</p>' : ''}
    ${result && recycleNext ? '<p class="wallet-hint">Anyone can recycle an open commitment; it settles to the LPs who funded it. The trader does not own it.</p>' : ''}`;
}

export function mountWallet(root, client, { tradeRoot, lpRoot, startRoot, market, onTradeChange, history, verifiedContext } = {}) {
  const entries = new Map();
  // Guided trading: which quote panel started the current wallet request, and which approval steps it completed.
  const guide = { owner: null, active: false, done: new Set(), clearOnIdle: false };
  let discovery;
  let unverified = [];
  let activityFilters = { type: 'all', hook: 'all', status: 'all', period: 'all' };
  let activityLimit = 25;
  // The indexed history (history.js) is used when it is current; otherwise the SDK scans as before.
  const indexed = () => history?.state.view && history.state.status !== 'error' ? history : null;
  /**
   * Brings the index up to the chain tip for this account (or reuses a sync under 30 s old unless `fresh`); false if it
   * could not, and callers then scan directly.
   */
  async function synced(selected, fresh = false) {
    if (!history) return false;
    await history.sync(selected.account, { maxAge: fresh ? 0 : 30_000 });
    return !!indexed() && history.state.view.account?.toLowerCase() === selected.account.toLowerCase();
  }
  root.innerHTML = `<h1 id="wallet-title">Wallet</h1>
    <div id="wallet-connection" class="wallet-connection"></div>
    <p id="wallet-status" class="note" role="status"></p>
    <div id="token-request-slot"></div>
    <details id="wallet-allowances" class="disclosure"><summary>Balances &amp; token approvals</summary>
    <div id="wallet-balances"></div>
    <form id="approval-form" class="wallet-form" hidden>
      <h3>Prepare an approval</h3>
      <label>Token<select name="token"><option value="funded">pUSD</option><option value="counter">pETH</option></select></label>
      <label>Approval<select name="kind"><option value="erc20">ERC-20 to Permit2</option>
        <option value="permit2">Permit2 to Universal Router</option></select></label>
      <label>Exact amount<input name="amount" inputmode="decimal" maxlength="40" required></label>
      <label id="approval-expiry" hidden>Permit2 expiry (local time)<input name="expiry" type="datetime-local"></label>
      <button class="btn btn-secondary" type="submit">Preview approval</button>
    </form></details>
    <a class="text-link" href="#start">Sepolia setup guide</a>`;
  const $ = id => root.querySelector(`#${id}`);
  const connection = $('wallet-connection');
  const balances = $('wallet-balances');
  const form = $('approval-form');
  const expiry = $('approval-expiry');
  const status = $('wallet-status');
  // Demo-token request panel: re-rendered only when the account or network changes, so focus and the copy label survive.
  const tokenSlot = $('token-request-slot');
  let tokenHtml = '';
  bindTokenRequest(tokenSlot);
  // Requests that are not part of a guided panel (in-kind recovery and lapse, manual approvals, a request restored after a
  // reload) are reviewed in one dialog attached to the page body, so they open over whichever page started them.
  const walletDialog = document.createElement('dialog');
  walletDialog.className = 'flow-dialog';
  walletDialog.id = 'wallet-dialog';
  walletDialog.setAttribute('aria-labelledby', 'wallet-dialog-title');
  walletDialog.innerHTML = `${dialogHead('wallet-dialog-title', 'Review transaction')}
    <article id="wallet-transaction" class="wallet-transaction" aria-live="polite" tabindex="-1" hidden></article>`;
  document.body.append(walletDialog);
  const walletModal = bindDialog(walletDialog);
  const transaction = walletDialog.querySelector('#wallet-transaction');
  let lastWalletStatus = 'idle';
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
  let lp;
  let lpError = null;
  let lpWallet;
  let lpWalletError = false;
  let lpAccount;
  let lpReadAt = 0;
  let lpPanel;
  let start;
  async function verifiedReleases() {
    if (market()?.verifiedContext) return market().verifiedContext;
    // Shares the Overview reader's verification (one connect for the whole app) when it is available.
    if (verifiedContext) return verifiedContext();
    verified ??= connectRouter02(client).catch(error => {
      verified = undefined;
      throw error;
    });
    return verified;
  }
  async function context(release = defaultRelease) {
    return releaseContext(await verifiedReleases(), release);
  }

  // The LP portfolio replays the account's deposit and payout logs and simulates redeem at one block; it is read at most
  // every five minutes, after every LP receipt, when a lot reaches maturity in block time and on request. A failed read
  // keeps the last verified snapshot on screen, labelled with its block, rather than showing unverified numbers.
  // One LP read at a time. A caller that accepts recent data joins the read in flight for the same account. One that needs
  // data from after now (`force`, for example after a confirmed deposit) gets a read that starts when the current one ends;
  // such callers share it. Before this, connecting a wallet read the whole portfolio twice at the same block (once from the
  // wallet read, once when the history sync finished).
  let lpRun = null;
  let lpNext = null;
  function refreshLp(selected, force = false) {
    if (!lpRun) return startLp(selected, force);
    if (!force && lpRun.selected === selected) return lpRun.p;
    if (lpNext?.selected === selected) return lpNext.p;
    const p = lpRun.p.catch(() => {}).then(() => {
      if (lpNext?.p === p) lpNext = null;
      return startLp(selected, true);
    });
    lpNext = { selected, p };
    return p;
  }
  function startLp(selected, force) {
    const p = readLp(selected, force).finally(() => { if (lpRun?.p === p) lpRun = null; });
    lpRun = { selected, p };
    return p;
  }
  async function readLp(selected, force = false) {
    try {
      const fresh = await getLive02LpWallet(await context(), selected.account);
      if (active !== selected) return;
      lpWallet = fresh;
      lpWalletError = false;
    } catch {
      if (active === selected) {
        lpWallet = undefined;
        lpWalletError = true;
      }
    }
    if (!force && lpAccount === selected.account && Date.now() - lpReadAt < 300_000) return;
    let lpFailed = false;
    try {
      // From the index when it reached the tip for this account (so a just-confirmed deposit is included); the portfolio
      // is then read at the index's block. Otherwise the SDK's own full scan.
      const useIndex = await synced(selected, force).catch(() => false);
      const releases = await verifiedReleases();
      const fresh = await getLive02LpPortfolio(releases, selected.account,
        useIndex ? { history: history.portfolio(selected.account) } : {});
      if (active !== selected) return;
      lp = fresh;
      lpError = null;
    } catch (error) {
      if (active !== selected) return;
      const text = error.shortMessage ?? error.message?.split('\n')[0] ?? 'network error';
      if (lpAccount !== selected.account || !lp || lp.error) lp = { error: text };
      else lpError = text;
      // A failed read is retried at the next minute's wallet refresh, as the message says, not after five minutes.
      if (active === selected) lpFailed = true;
    } finally {
      if (active === selected) {
        lpAccount = selected.account;
        lpReadAt = lpFailed ? Date.now() - 240_000 : Date.now();
      }
    }
  }

  // Commitments opened by transactions this wallet sent, re-scanned every two minutes and after each confirmed change.
  async function refreshDiscovery(selected = active, fresh = false) {
    if (!selected.account || selected.chainId !== BigInt(deployment.chainId) || discovery?.flight) return;
    discovery = { ...(discovery?.account === selected.account ? discovery : {}), account: selected.account, loading: true, flight: true };
    render();
    try {
      const useIndex = await synced(selected, fresh).catch(() => false);
      const result = await discoverLive02Commitments(await verifiedReleases(), selected.account,
        useIndex ? { history: history.discovery() } : {});
      if (active !== selected) return;
      discovery = { account: selected.account, result, at: Date.now() };
    } catch (error) {
      if (active !== selected) return;
      discovery = { account: selected.account, result: discovery?.result, at: discovery?.at,
        error: error.shortMessage ?? error.message?.split('\n')[0] ?? 'network error' };
    }
    render();
  }

  // Saved transactions for this wallet are shown only after each is re-verified against the chain.
  let restoredAt = 0;
  async function restoreActivity(selected) {
    restoredAt = Date.now();
    const saved = loadActivity(localStorage, deployment.chainId, selected.account);
    if (!saved.length) return;
    const checked = await reconcileActivity(client, saved, selected.account);
    if (active !== selected) return;
    for (const record of checked) if (record.verification === 'verified' && !entries.has(record.hash)) entries.set(record.hash, record);
    unverified = checked.filter(record => record.verification !== 'verified');
    render();
  }

  function renderConnection() {
    const link = document.getElementById('wallet-link');
    link.textContent = active.account ? `${active.account.slice(0, 6)}…${active.account.slice(-4)}` : 'Connect wallet';
    link.dataset.connected = String(!!active.account);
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

  let activityHtml;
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
    const tokens = renderTokenRequest(active);
    if (tokens !== tokenHtml) tokenSlot.innerHTML = tokenHtml = tokens;
    const html = renderTransaction(state);
    if (renderedTx !== html) {
      transaction.innerHTML = renderedTx = html;
      transaction.hidden = !html;
    }
    // Guided requests are shown in their own panel's dialog; only the others use the wallet dialog.
    const unguided = !guide.active ? state?.status ?? 'idle' : 'idle';
    walletDialog.querySelector('h2').textContent = walletTitle(state);
    if (unguided !== lastWalletStatus && SHOW_ON.has(unguided)) walletModal.open();
    lastWalletStatus = unguided;
    if ((!html || guide.active) && walletModal.isOpen) walletModal.close();
    walletModal.keepFocus();
    const pendingJob = ['submitted', 'pending'].includes(state?.status) && state.journal?.hash ? { hash: state.journal.hash,
      label: (state.journal.intent?.kind === 'trade' ? 'Trade' : 'Transaction'), type: state.journal.intent?.kind === 'trade' ? 'swap' : 'other' } : null;
    const activity = renderActivity(entries, correctChain ? active.account : null,
      { discovery: discovery?.account === active.account ? discovery : undefined, unverified,
        chain: correctChain && active.account ? history?.activity(active.account) : null, history: history?.state,
        filters: activityFilters, pending: pendingJob, limit: activityLimit });
    if (activity !== activityHtml) {
      // Rows the user expanded stay expanded across refreshes.
      const feed = document.getElementById('session-activity');
      const expanded = new Set([...feed.querySelectorAll('.feed-row details[open]')].map(d => d.closest('.feed-row').dataset.hash));
      feed.innerHTML = activityHtml = activity;
      for (const hash of expanded) feed.querySelector(`.feed-row[data-hash="${CSS.escape(hash)}"] details`)?.setAttribute('open', '');
    }
    trades?.render();
    lpPanel?.render();
    start?.render();
  }

  let walletFlight;
  async function refreshWallet(fresh = false) {
    if (fresh && walletFlight) await walletFlight.catch(() => {});
    if (document.hidden || !active.account || active.chainId !== BigInt(deployment.chainId) || readFlight === active) return;
    walletFlight = readWallet();
    return walletFlight;
  }
  async function readWallet() {
    const selected = readFlight = active;
    try {
      const fresh = await getLive02Wallet(client, deployment, selected.account);
      if (active !== selected) return;
      snapshot = fresh;
      readError = false;
      balances.innerHTML = renderBalances(snapshot);
      await refreshLp(selected);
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
      lp = lpWallet = lpAccount = undefined;
      lpError = null;
      lpWalletError = false;
      lpReadAt = 0;
      discovery = undefined;
      unverified = [];
      guide.done = new Set();
      balances.replaceChildren();
      renderConnection();
      render();
      refreshWallet();
      if (next.account && next.chainId === BigInt(deployment.chainId)) {
        restoreActivity(next);
        refreshDiscovery(next);
      }
    },
  });

  let restored;
  try {
    restored = JSON.parse(stored(sessionStorage, savedTransaction), (key, value) =>
      ['amount', 'expiration', 'fromBlock', 'blockNumber', 'deadline', 'counterIn', 'minFundedOut', 'fundedOut',
        'maxCounterIn', 'quoteId', 'counterOut', 'maxFundedIn', 'bps', 'quotedInput', 'quotedOutput', 'fundedAmount', 'counterAmount',
        'fraction'].includes(key) ? BigInt(value) : value);
    if (restored) encodeIntent(restored.intent);
  } catch {
    restored = undefined;
  }
  const manager = makeTransactionManager({
    client, chainId: deployment.chainId, getSession: () => active,
    encode: encodeIntent,
    validate: async (owner, intent, block) => intent.kind === 'lp'
      ? validateLive02LpAction(await context(intentRelease(intent)), owner, intent, block)
      : intent.kind === 'trade'
      ? validateLive02Trade(await context(intentRelease(intent)), owner, intent, block)
      : validateLive02Approval(client, deployment, owner, intent, block),
    verifyEffect: async (owner, intent, receipt) => intent.kind === 'lp'
      ? verifyLive02LpAction(await context(intentRelease(intent)), owner, intent, receipt)
      : intent.kind === 'trade'
      ? verifyLive02Trade(await context(intentRelease(intent)), owner, intent, receipt)
      : verifyLive02Approval(client, deployment, owner, intent, receipt),
    save: job => stored(sessionStorage, savedTransaction, job ?
      JSON.stringify(job, (_, value) => typeof value === 'bigint' ? value.toString() : value) : null),
    restored,
    publish(next) {
      const before = state?.status;
      state = next;
      const observed = before !== next.status ? observeReceipt(entries, next) : null;
      if (observed) saveActivity(localStorage, deployment.chainId, observed.account, entries);
      const intent = next.preview?.intent ?? next.journal?.intent;
      if (before !== next.status && ['success', 'reorg'].includes(next.status)) {
        if (guide.active) guide.clearOnIdle = intent?.kind === 'trade' || (intent?.kind === 'lp' && !LP_OWNERS.includes(guide.owner));
        else trades?.clearQuotes();
      }
      if (next.status === 'idle') {
        guide.active = false;
        if (guide.clearOnIdle) {
          guide.clearOnIdle = false;
          trades?.clearQuotes();
        }
      }
      // A guided approval advances only after the manager verified it and the wallet snapshot shows the new allowance.
      if (guide.active && before !== next.status && next.status === 'success' && ['erc20', 'permit2'].includes(intent?.kind)) {
        guide.done.add(intent.kind);
        refreshWallet(true).finally(() => manager.dismiss());
      }
      if (before !== next.status && ['success', 'revert'].includes(next.status) && ['trade', 'lp'].includes(intent?.kind)) {
        refreshDiscovery(active, true);
      }
      // A guided LP step advances only after the manager verified its receipt and the LP balances were read again.
      const guidedLp = guide.active && LP_OWNERS.includes(guide.owner) && intent?.kind === 'lp';
      if (guidedLp && before !== next.status && next.status === 'success') {
        const { result, receipt } = next;
        (active.account ? refreshLp(active, true) : Promise.resolve())
          .then(() => lpPanel?.confirmed(intent, result, receipt)).finally(() => manager.dismiss());
      }
      render();
      const kind = (next.preview?.intent ?? next.journal?.intent)?.kind;
      if (before !== next.status && (kind === 'trade' || kind === 'lp') && ['success', 'reorg'].includes(next.status)) onTradeChange?.();
      if (before !== next.status && kind === 'lp' && !(guidedLp && next.status === 'success') &&
          ['success', 'revert', 'reorg'].includes(next.status) && active.account) {
        refreshLp(active, true).then(render);
      }
      if (before !== next.status && ['success', 'revert', 'reorg', 'replaced', 'cancelled'].includes(next.status)) refreshWallet();
    },
  });
  state ??= { status: 'idle' };
  // A guided LP transaction restored after a reload rejoins its panel, so its verified receipt advances the flow there
  // (re-read balances, record the step, dismiss) instead of waiting on the Wallet page.
  if (restored?.intent?.kind === 'lp' && LP_FLOW[restored.intent.action]) {
    guide.owner = LP_FLOW[restored.intent.action];
    guide.active = true;
  }
  // LP and recovery intents carry the release whose contracts they touch; deposits and withdrawals use the shared shard.
  const prepareLp = intent => manager.prepare({ ...intent, release: intent.release ?? defaultRelease });
  if (lpRoot) {
    lpPanel = mountLp(lpRoot, { parseAmount: approvalAmount, settle: prepareLp,
      guide: { run(owner, intent) {
        if (state.status !== 'idle') return;
        guide.owner = owner;
        guide.active = true;
        guide.done = new Set();
        prepareLp(intent);
      } },
      preview: async fraction => previewLive02Withdrawal(await context(), active.account, fraction),
      refresh: () => active.account && refreshLp(active, true).then(render),
      data: () => ({ wallet: lpWallet, portfolio: lp, portfolioError: lpError, walletError: lpWalletError }),
      wallet: () => {
        const owner = guide.active && LP_OWNERS.includes(guide.owner) ? guide.owner : null;
        return { session: active, state: state.status, snapshot: readError ? null : snapshot, guidedOwner: owner, guidedHere: !!owner,
          txView: owner ? `${state.status === 'rejected' ? '<p class="note">Nothing was sent. Steps already confirmed stay done, and your tokens and claims stay in your wallet. Continue when you are ready.</p>' : ''}${
            state.message ? `<p class="note">${renderMessage(state.message)}</p>` : ''}${renderTransaction(state)}` : '' };
      } });
    lpRoot.addEventListener('click', async event => {
      const action = event.target.closest('[data-wallet-action]')?.dataset.walletAction;
      if (action === 'sign') {
        await manager.submit();
        await manager.poll();
      }
      if (action === 'dismiss') manager.dismiss();
    });
  }
  if (startRoot) {
    start = mountStart(startRoot, { wallet: () => ({ wallets: wallets.length, session: active,
      snapshot: active.chainId === BigInt(deployment.chainId) ? snapshot : undefined, readError }) });
  }
  const guided = {
    reset(owner) {
      if (guide.owner === owner && !guide.active) guide.done = new Set();
    },
    approve(owner, intent) {
      if (state.status !== 'idle') return;
      if (guide.owner !== owner) guide.done = new Set();
      guide.owner = owner;
      guide.active = true;
      manager.prepare(intent);
    },
    trade(owner, intent) {
      if (state.status !== 'idle') return;
      guide.owner = owner;
      guide.active = true;
      manager.prepare(intent);
    },
    async sign() {
      await manager.submit();
      await manager.poll();
    },
    dismiss: () => manager.dismiss(),
  };
  if (tradeRoot) {
    trades = mountTrades(tradeRoot, { context, market, commitments: () => knownCommitments(entries, active.chainId === BigInt(deployment.chainId) ? active.account : null), parseAmount: approvalAmount,
      discovery: () => discovery?.account === active.account ? discovery : undefined,
      guide: guided,
      wallet: panel => ({ session: active, state: state.status, balances: readError ? null : snapshot, readError,
        tx: state, guided: guide.active && guide.owner === panel, done: guide.owner === panel ? guide.done : new Set(),
        txView: guide.active && guide.owner === panel ? renderTransaction(state, { guided: true }) : '' }),
      prepare: intent => intent.kind === 'lp' ? prepareLp(intent) : manager.prepare(intent) });
  }

  let reconnect = stored(localStorage, savedProvider);
  discoverWallets(window, available => {
    wallets = available;
    renderConnection();
    start?.render();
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
  walletDialog.addEventListener('click', async event => {
    const action = event.target.closest('[data-wallet-action]')?.dataset.walletAction;
    if (action === 'dismiss') manager.dismiss();
    if (action === 'sign') {
      await manager.submit();
      await manager.poll();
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
    // With the index, discovery follows each history sync (historyChanged); without it, it rescans every two minutes.
    if (active.account && !indexed() && (!discovery || Date.now() - (discovery.at ?? 0) >= 120_000)) refreshDiscovery();
    // A lot reaching maturity in block time changes what is withdrawable: read the portfolio again at that point.
    const due = lp?.lots?.nextMaturityAt;
    if (due && snapshot && snapshot.timestamp >= due && lp.block.timestamp < due && active.account) await refreshLp(active, true);
    // Saved records the RPC could not check are tried again; they stay hidden until verified.
    if (active.account && unverified.some(r => r.verification === 'unavailable') && Date.now() - restoredAt >= 120_000) restoreActivity(active);
    render();
    if (!document.hidden) timer = setTimeout(tick, 12_000);
  }
  document.addEventListener('visibilitychange', tick);
  tick();
  document.getElementById('session-activity').addEventListener('change', event => {
    const form = event.target.closest('#activity-filters');
    if (!form) return;
    activityFilters = Object.fromEntries(['type', 'hook', 'status', 'period'].map(name => [name, form.elements[name].value]));
    activityLimit = 25;
    render();
  });
  document.getElementById('session-activity').addEventListener('click', event => {
    if (!event.target.closest('[data-feed-more]')) return;
    activityLimit += 25;
    render();
  });
  let lastSync = 0;
  return {
    render,
    account: () => active.chainId === BigInt(deployment.chainId) ? active.account ?? undefined : undefined,
    /** A completed history sync for the current account refreshes discovery (cheap: no log scan) and, when due, the LP view. */
    historyChanged(h) {
      if (h.status !== 'ready' || !h.syncedAt || h.syncedAt === lastSync) return render();
      lastSync = h.syncedAt;
      const selected = active;
      if (selected.account && selected.chainId === BigInt(deployment.chainId) &&
          h.view?.account?.toLowerCase() === selected.account.toLowerCase()) {
        if (!discovery?.flight) refreshDiscovery(selected);
        if (lpAccount !== selected.account || Date.now() - lpReadAt >= 300_000) refreshLp(selected).then(render);
      }
      render();
    },
  };
}
