import { formatEther } from 'viem';
import { esc } from '../lib/render.js';
import { int, units } from '../lib/num.js';
import { deployment, explorer, releaseLabel, router02 } from './deployments.js';
import { LPS, RECEIPTS } from './evidence.js';
import { accountType } from './transaction.js';
import { tokenRequestShort } from './demo-tokens.js';

const { funded, counter } = deployment.tokens;
/** Per-judge test-token allocation sent by the owner on request (script/demo01/fund_judge.py ALLOCATION). */
export const JUDGE_ALLOCATION = { funded: 3_000_000_000n, counter: 1_000_000_000_000_000_000n };
/** Readiness thresholds of the guided demo, raw units: the 1,000 pUSD minimum deposit and the 0.5 pETH Hook A sale. */
export const READY = { lpFunded: 1_000_000_000n, traderCounter: 500_000_000_000_000_000n };
/** Sepolia ETH below which the full journey (an estimated 6.3 M gas on Sepolia) may not fit; above it, the guide is quiet. */
export const GAS = { low: 10_000_000_000_000_000n, recommended: 50_000_000_000_000_000n };

const tokenAmount = (raw, token) => `${units(raw, token.decimals)} ${token.symbol}`;
const tx = hash => `${explorer}/tx/${hash}`;
const link = (url, label, css = '') => `<a class="${css}" href="${esc(url)}" target="_blank" rel="noopener noreferrer">${esc(label)}</a>`;
const step = (n, state, title, body) => `<li class="start-step" data-start-step="${n}" data-state="${state}">
    <span class="start-mark" aria-hidden="true">${state === 'done' ? '✓' : n}</span>
    <div><h3>${title} <span class="tag ${state === 'done' ? 'tag-ok' : state === 'warn' ? 'tag-warn' : 'tag'}">${
      state === 'done' ? 'Done' : state === 'warn' ? 'Check' : 'To do'}</span></h3>${body}</div></li>`;

/**
 * The six onboarding steps, each judged from the wallet session and the last wallet snapshot only. Nothing here sends
 * or requests a transaction; the actions link to the Wallet, Liquidity provider and Trade sections.
 */
export function renderStart({ wallets = 0, session = {}, snapshot, readError = false } = {}) {
  const connected = !!session.account;
  const onSepolia = connected && session.chainId === BigInt(deployment.chainId);
  const fresh = onSepolia && snapshot && !readError;
  const smart = fresh && accountType(snapshot.code) !== 'direct';
  const eth = fresh ? snapshot.eth : null;
  const u = fresh ? snapshot.funded.balance : null;
  const w = fresh ? snapshot.counter.balance : null;
  const lpReady = u !== null && u >= READY.lpFunded;
  const traderReady = w !== null && w >= READY.traderCounter;

  const walletStep = connected
    ? step(2, 'done', 'Connect a wallet', `<p>Connected ${link(`${explorer}/address/${session.account}`, session.account, 'mono live-address')}.</p>
      ${smart ? '<p class="note">This is a smart or delegated account: it can view balances, but transactions here need a direct account.</p>' : ''}`)
    : step(2, 'todo', 'Connect a wallet', `<p>${wallets ? 'Use <a href="#wallet">Wallet</a> to connect.' :
      'No browser wallet was found. Open this page in a browser with MetaMask or another Ethereum wallet, or explore read-only below.'}</p>`);
  const networkStep = !connected ? step(3, 'todo', 'Switch to Ethereum Sepolia', '<p>Chain ID 11155111. Connect first.</p>')
    : onSepolia ? step(3, 'done', 'Switch to Ethereum Sepolia', '<p>Your wallet is on Ethereum Sepolia (11155111).</p>')
    : step(3, 'warn', 'Switch to Ethereum Sepolia', `<p>Your wallet is on chain ${esc(String(session.chainId ?? 'unknown'))}. Use
      “Switch to Sepolia” in <a href="#wallet">Wallet</a>. Porkfolio never sends a transaction on another network.</p>`);
  const gasState = eth === null ? 'todo' : eth >= GAS.low ? 'done' : 'warn';
  const gasStep = step(4, gasState, 'Get Sepolia ETH for gas', `<p>${eth === null ? 'Your balance appears after connecting on Sepolia.'
    : `You hold ${esc(formatEther(eth))} Sepolia ETH.`} The full journey needs an estimated 6.3 million gas on Sepolia; ${
    esc(formatEther(GAS.recommended))} ETH leaves ample room. Get it from a public Sepolia faucet; faucets set their own conditions.</p>
    ${gasState === 'warn' ? '<p class="note">This balance may not cover every step. A transaction that cannot pay its maximum fee is refused before your wallet opens.</p>' : ''}`);
  const tokensState = u === null ? 'todo' : lpReady && traderReady ? 'done' : (u > 0n || w > 0n) ? 'warn' : 'todo';
  const tokensStep = step(5, tokensState, 'Get Porkfolio test tokens', `<p>${u === null ? 'Your pUSD and pETH balances appear after connecting.'
    : `You hold ${tokenAmount(u, funded)} and ${tokenAmount(w, counter)}.`}
    Request them with a public GitHub issue. After review, the team transfers
    ${tokenAmount(JUDGE_ALLOCATION.funded, funded)} and ${tokenAmount(JUDGE_ALLOCATION.counter, counter)} to your address with ordinary ERC-20 transfers. There is no faucet.</p>
    ${tokensState === 'done' ? '' : tokenRequestShort(onSepolia ? session.account : null)}
    <p class="note start-disclaimer"><strong>pUSD and pETH are test tokens.</strong> They have a fixed supply, no value, and cannot be
      redeemed for USDC, ETH or anything else.</p>
    <dl class="kv start-tokens"><div class="kv-row"><dt>pUSD</dt><dd>${link(`${explorer}/token/${funded.address}`, funded.address, 'mono live-address')}</dd></div>
      <div class="kv-row"><dt>pETH</dt><dd>${link(`${explorer}/token/${counter.address}`, counter.address, 'mono live-address')}</dd></div></dl>`);
  const choose = step(6, lpReady || traderReady ? 'done' : 'todo', 'Choose an experience', `<div class="start-paths">
      <a class="start-path" href="#lp" data-path="lp"><strong>Liquidity provider</strong>
        <span>Deposit at least 1,000 pUSD into the shared reserve, follow its 24-hour maturity and withdraw after it.</span>
        <span class="tag ${lpReady ? 'tag-ok' : 'tag'}">${lpReady ? 'Enough pUSD' : 'Needs 1,000 pUSD'}</span></a>
      <a class="start-path" href="#trade" data-path="trade"><strong>Trader</strong>
        <span>Sell pETH through Hook A (exact input) and Hook B (exact output), then recycle each commitment.</span>
        <span class="tag ${traderReady ? 'tag-ok' : 'tag'}">${traderReady ? 'Enough pETH' : 'Needs 0.5 pETH'}</span></a>
      <a class="start-path" href="#receipts" data-path="read"><strong>No wallet</strong>
        <span>Read the live reserve, quote both hooks, and open confirmed receipts and the recorded research replay.</span>
        <span class="tag tag-ok">Always available</span></a></div>`);
  return `<h2 id="start-title">Start here</h2>
    <p class="note">Six steps to try Porkfolio on Ethereum Sepolia. Each status comes from your wallet and the chain; nothing is sent until you review it.</p>
    <ol class="start-steps">${step(1, 'done', 'Open Porkfolio', '<p>You are on the live Sepolia dashboard.</p>')}
      ${walletStep}${networkStep}${gasStep}${tokensStep}${choose}</ol>`;
}

const lpRows = (parts, verb) => Object.entries(parts).map(([k, raw]) =>
  `<div class="kv-row"><dt>${link(`${explorer}/address/${LPS[k]}`, `${k.toUpperCase()} ${LPS[k].slice(0, 8)}…`, 'mono')}</dt><dd>${verb} ${tokenAmount(BigInt(raw), funded)}</dd></div>`).join('');

/** What the demo shows that a single-pool AMM does not, each pointing at where it is visible live. */
export function renderWhy() {
  const items = [
    ['Two hooks, one reserve', `Hook A and Hook B are separate pools with separate pricing. Both cards in <a href="#hooks">Hooks &amp; Curators</a>
      name the same shared shard, and every receipt below was funded from it.`],
    ['No double commitment', `Capital that funds an open commitment leaves “Fundable now” until the commitment is recycled or recovered.
      A quote larger than the fundable amount is refused before your wallet opens.`],
    ['Original-funder settlement', `Each commitment remembers which LPs funded it and in what proportion (Rule X). A recycle pays those LPs;
      an expired commitment returns its pETH to the same LPs in kind. Trade results list them.`],
    ['Liquidity and withdrawal eligibility', `<a href="#lp">Liquidity provider</a> shows each deposit's 24-hour maturity, what is withdrawable now,
      and why the rest is not. Maturity limits early exits; it does not guarantee that a later withdrawal can be paid in full in pUSD.`],
    ['Idle-capital lending (research only)', `The architecture includes an optional lending sleeve. It is not enabled on Sepolia, so live
      lending income stays zero. Its results come from recorded fork research with simulated income: see the
      <a href="../index.html#/lending">RC1 Replay</a>, kept separate from live activity.`],
  ];
  return `<h2 id="why-title">What this demo shows</h2>
    <div class="why-grid">${items.map(([title, body]) => `<article class="why-item"><h3>${title}</h3><p>${body}</p></article>`).join('')}</div>`;
}

/** Confirmed receipts (no wallet needed): the accepted replacement trades, their settlement, and legacy recovery. */
export function renderReceipts() {
  return `<h2 id="receipts-title">Historical acceptance receipts</h2>
    <p class="note">Public Ethereum Sepolia transactions from the LIVE-02 execution and the ROUTER-02 acceptance. They stay readable
      when pricing or the public RPC is unavailable.</p>
    <ol class="receipt-list">${RECEIPTS.map(r => `<li class="panel receipt" data-receipt="${r.key}">
      <div class="live-section-heading"><h3>${esc(r.label)}</h3><span class="tag">${r.release === 'shared' ? 'Shared shard'
        : `${releaseLabel[r.release]} · Hook ${r.hook} · ID ${router02[r.release].hookIds[r.hook]}`}</span></div>
      <p>${esc(r.detail)}</p>
      <dl class="kv">
        <div class="kv-row"><dt>Transaction</dt><dd>${link(tx(r.hash), `${r.hash.slice(0, 18)}…`, 'mono')}</dd></div>
        <div class="kv-row"><dt>Block · gas used</dt><dd>${int(BigInt(r.block))} · ${int(BigInt(r.gasUsed))}</dd></div>
        ${r.funding ? lpRows(r.funding, 'funded') : ''}${r.credited ? lpRows(r.credited, 'credited') : ''}
      </dl></li>`).join('')}</ol>`;
}

export function mountStart(root, { wallet }) {
  let last = '';
  function render() {
    const html = renderStart(wallet());
    if (html !== last) root.innerHTML = last = html;
  }
  render();
  return { render };
}
