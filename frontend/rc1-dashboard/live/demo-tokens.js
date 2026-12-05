import { esc } from '../lib/render.js';
import { icon } from './ui.js';
import { SEPOLIA_CHAIN_ID, TOKEN_REQUEST_AMOUNTS, TOKEN_REQUEST_TERMS, tokenRequestUrl } from './token-request.js';

/*
 * The "Request demo tokens" panel (Wallet page) and its short form (Start here, step 5). The button opens a prefilled,
 * public GitHub issue in a new tab; the requester reviews and submits it on GitHub. No transaction, signature or server
 * request is involved, and the address is only placed in the link and copied on request.
 */

const { pUSD, pETH } = TOKEN_REQUEST_AMOUNTS;

/** The request link as a primary button. `label` names it for screen readers too. */
export function requestButton(account, extra = '') {
  return `<a class="btn btn-primary ${extra}" data-token-request href="${esc(tokenRequestUrl(account))}" target="_blank" rel="noopener noreferrer">
    ${icon.gift}<span>Request demo tokens</span>${icon.ext}<span class="sr"> (opens a public GitHub issue in a new tab)</span></a>`;
}

/**
 * Wallet panel. `session` is the wallet session ({ account, chainId }); the address is filled in only for a connected
 * account, and a wallet on another network is told the request is for Ethereum Sepolia.
 */
export function renderTokenRequest(session = {}) {
  const account = session.account ?? null;
  const onSepolia = account && session.chainId === BigInt(SEPOLIA_CHAIN_ID);
  const address = account ? `<div class="field token-address">
      <label class="field-label" for="token-request-address">Your Sepolia wallet address</label>
      <div class="field-row"><input id="token-request-address" class="mono" value="${esc(account)}" readonly spellcheck="false">
        <button type="button" class="btn btn-secondary btn-sm" data-copy-address="${esc(account)}">${icon.copy}<span>Copy</span></button></div></div>`
    : '<p class="note">Connect a wallet to fill in your address. You can also open the request now and paste the address on GitHub.</p>';
  return `<section id="token-request" class="panel token-request" aria-labelledby="token-request-title">
    <div class="panel-head"><h2 id="token-request-title">Demo tokens</h2><span class="tag">${pUSD} pUSD · ${pETH} pETH</span></div>
    <p class="note">Porkfolio test tokens have no value. To trade or provide liquidity, request ${pUSD} pUSD and ${pETH} pETH for
      your Sepolia address.</p>
    ${address}
    ${account && !onSepolia ? `<p class="note token-network">Your wallet is on chain ${esc(String(session.chainId ?? 'unknown'))}. Tokens are sent
      on Ethereum Sepolia (${SEPOLIA_CHAIN_ID}) to the same address; switch to Sepolia to use them.</p>` : ''}
    ${requestButton(account, 'btn-wide')}
    <ul class="token-terms">${TOKEN_REQUEST_TERMS.map(t => `<li>${icon.info}<span>${esc(t)}</span></li>`).join('')}</ul>
    <p class="sr" role="status" aria-live="polite" data-copy-status></p>
  </section>`;
}

/** Short form for the Start here checklist: the button and the three conditions in one line. */
export function tokenRequestShort(account) {
  return `<div class="token-request-short">${requestButton(account)}
    <p class="note">A public GitHub issue${account ? ' with your address filled in' : ''}. Tokens are sent by hand after review, and
      Sepolia ETH for gas is not included. Details and a copy button are in <a href="#wallet">Wallet</a>.</p></div>`;
}

/** Copy buttons, delegated from `root`. Without clipboard access the address field is selected for a manual copy. */
export function bindTokenRequest(root) {
  root.addEventListener('click', async event => {
    const button = event.target.closest('[data-copy-address]');
    if (!button) return;
    const panel = button.closest('.token-request') ?? root;
    const status = panel.querySelector('[data-copy-status]');
    const label = button.querySelector('span');
    let copied = false;
    try {
      await navigator.clipboard.writeText(button.dataset.copyAddress);
      copied = true;
    } catch {
      panel.querySelector('#token-request-address')?.select();
    }
    if (label) label.textContent = copied ? 'Copied' : 'Select and copy';
    if (status) status.textContent = copied ? 'Address copied to the clipboard.' : 'Copying is blocked here. The address is selected; copy it manually.';
    setTimeout(() => { if (label) label.textContent = 'Copy'; }, 2_000);
  });
}
