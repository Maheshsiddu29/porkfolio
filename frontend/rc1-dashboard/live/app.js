import { freshness, isRateLimited, makeClient, makeReader, refreshDelay } from './read.js';
import { currentOracle, liveHeader, renderLive } from './view.js';
import { renderReceipts, renderWhy } from './guide.js';
import { mountWallet } from './wallet.js';

document.getElementById('live-header').innerHTML = liveHeader();
document.getElementById('why').innerHTML = renderWhy();
document.getElementById('receipts').innerHTML = renderReceipts();
const content = document.getElementById('live-content');
const nav = document.getElementById('site-nav');
const menu = document.querySelector('[data-action="menu"]');
const client = makeClient();
const read = makeReader(client);
const state = { snapshot: null, error: null, busy: false };
let timer;
let failures = 0;
let lastStatus;
let lastOracle;
let nextRefresh = 0;
let wallet;

function render(now = Date.now()) {
  const restoreFocus = document.activeElement?.id === 'refresh-live';
  content.innerHTML = renderLive(state, now);
  if (restoreFocus) document.getElementById('refresh-live').focus({ preventScroll: true });
  lastStatus = freshness(state, now);
  lastOracle = currentOracle(state.snapshot, lastStatus, now);
  wallet?.render();
}

function selectSection() {
  const active = location.hash || '#overview';
  for (const link of nav.querySelectorAll('a[href^="#"]')) {
    if (link.hash === active) link.setAttribute('aria-current', 'location');
    else link.removeAttribute('aria-current');
  }
}
window.addEventListener('hashchange', selectSection);
menu.addEventListener('click', () => {
  const open = nav.classList.toggle('open');
  menu.setAttribute('aria-expanded', String(open));
});
nav.addEventListener('click', (event) => {
  if (event.target.closest('a[href^="#"]') && nav.classList.contains('open')) {
    nav.classList.remove('open');
    menu.setAttribute('aria-expanded', 'false');
  }
});

function schedule() {
  clearTimeout(timer);
  if (!document.hidden) timer = setTimeout(refresh, Math.max(0, nextRefresh - Date.now()));
}

async function refresh() {
  if (state.busy || document.hidden) return;
  clearTimeout(timer);
  state.busy = true;
  render();
  try {
    state.snapshot = await read();
    state.error = null;
    failures = state.snapshot.rateLimited ? failures + 1 : 0;
  } catch (error) {
    failures++;
    const verificationFailed = error.message === 'Deployment verification unavailable';
    if (verificationFailed) state.snapshot = null;
    state.error = isRateLimited(error.cause ?? error)
      ? 'The public RPC is rate limiting requests. Retrying automatically.'
      : verificationFailed ? 'The Sepolia deployment could not be verified. Retrying automatically.'
      : 'The Sepolia RPC could not return a verified snapshot. Retrying automatically.';
  } finally {
    state.busy = false;
    nextRefresh = Date.now() + refreshDelay(failures);
    render();
    schedule();
  }
}

content.addEventListener('click', (event) => {
  if (event.target.closest('#refresh-live') && !state.busy && (!failures || Date.now() >= nextRefresh)) refresh();
});
document.addEventListener('visibilitychange', () => {
  render();
  if (document.hidden) clearTimeout(timer);
  else if (!state.busy) schedule();
});
setInterval(() => {
  if (document.hidden) return;
  const now = Date.now();
  const status = freshness(state, now);
  if (lastStatus !== status || lastOracle !== currentOracle(state.snapshot, status, now)) render(now);
}, 5 * 1000);

selectSection();
render();
wallet = mountWallet(document.getElementById('wallet'), client, {
  tradeRoot: document.getElementById('trade'), lpRoot: document.getElementById('lp'), startRoot: document.getElementById('start'),
  market: () => state.error ? null : state.snapshot, onTradeChange: refresh,
});
refresh();
