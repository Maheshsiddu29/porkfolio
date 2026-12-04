import { freshness, isRateLimited, makeClient, makeReader, refreshDelay, savedSnapshot, tradableSnapshot } from './read.js';
import { currentOracle, liveFooterLinks, liveHeader, renderLive } from './view.js';
import { renderReceipts, renderWhy } from './guide.js';
import { mountWallet } from './wallet.js';
import { openHistoryStore } from './index-store.js';
import { makeHistory, scope } from './history.js';
import { bindAnalytics } from './analytics.js';

document.getElementById('live-header').innerHTML = liveHeader();
document.getElementById('site-links').innerHTML = liveFooterLinks();
document.getElementById('why').innerHTML = renderWhy();
document.getElementById('receipts').innerHTML = renderReceipts();
const content = document.getElementById('live-content');
const nav = document.getElementById('site-nav');

const client = makeClient();
const read = makeReader(client);
const state = { snapshot: null, error: null, busy: false, history: null, period: null };
const store = openHistoryStore();
const history = makeHistory({ client, store, onChange(next) {
  state.history = next;
  render();
  wallet?.historyChanged(next);
} });
state.history = history.state;
// The last verified snapshot from an earlier visit is shown, labelled as saved, until a live read replaces it. It never
// reaches trading or LP actions: `market()` below returns nothing for it.
store.then(s => s.getSnapshot(scope, 'overview')).then(saved => {
  if (saved?.reserve && !state.snapshot) {
    state.snapshot = { ...saved, restored: true };
    render();
  }
}).catch(() => {
  // A missing or unreadable saved snapshot only means there is nothing to show before the first read.
});
let timer;
let failures = 0;
let lastStatus;
let lastOracle;
let nextRefresh = 0;
let wallet;

function render(now = Date.now()) {
  const open = [...content.querySelectorAll('details[open]')].map(el => el.id);
  const focus = document.activeElement;
  const focusId = content.contains(focus) && (focus.id || focus.closest('details')?.id);
  content.innerHTML = renderLive(state, now);
  for (const id of open) document.getElementById(id).open = true;
  if (focusId) {
    const el = document.getElementById(focusId);
    (focus.tagName === 'SUMMARY' ? el?.querySelector('summary') : el)?.focus({ preventScroll: true });
  }
  lastStatus = freshness(state, now);
  lastOracle = currentOracle(state.snapshot, lastStatus, now);
  wallet?.render();
}

const pages = Array.from(document.querySelectorAll('[data-page]'));
const aliases = { approvals: 'wallet', lp: 'liquidity', deposit: 'liquidity', start: 'research', why: 'research',
  receipts: 'activity', network: 'overview', lending: 'overview', hooks: 'overview', legacy: 'overview' };

function selectSection() {
  const key = location.hash.slice(1);
  const selected = Object.hasOwn(aliases, key) ? aliases[key] :
    pages.some(el => el.dataset.page === key) ? key : 'overview';
  for (const el of pages) el.hidden = el.dataset.page !== selected;
  for (const link of nav.querySelectorAll('a')) {
    if (link.hash === `#${selected}`) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
  const title = pages.find(el => !el.hidden)?.querySelector('h1')?.textContent ?? 'Overview';
  document.title = `${title} · Porkfolio`;
  const disclosures = { approvals: 'wallet-allowances', start: 'setup-guide', why: 'demo-notes', receipts: 'recorded-evidence',
    hooks: 'deployment-details', network: 'deployment-details', lending: 'deployment-details', legacy: 'deployment-details',
    deposit: 'deposit-panel' };
  const target = Object.hasOwn(disclosures, key) && disclosures[key];
  if (target) document.getElementById(target).open = true;
  document.getElementById('main').focus({ preventScroll: true });
  window.scrollTo(0, 0);
  if (target) document.getElementById(target).scrollIntoView({ block: 'nearest' });
}
window.addEventListener('hashchange', selectSection);
document.querySelector('.skip').addEventListener('click', event => {
  event.preventDefault();
  document.getElementById('main').focus();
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
    store.then(s => s.putSnapshot(scope, 'overview', savedSnapshot(state.snapshot))).catch(() => {});
    history.sync(wallet?.account());
  } catch (error) {
    failures++;
    // Only a deployment that answers differently from the manifest discards what is on screen. An unreachable RPC keeps
    // the last verified snapshot, marked stale with its block and time.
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

render();
wallet = mountWallet(document.getElementById('wallet'), client, {
  tradeRoot: document.getElementById('trade'), lpRoot: document.getElementById('lp'), startRoot: document.getElementById('start'),
  market: () => tradableSnapshot(state), onTradeChange: refresh, history, verifiedContext: () => read.context(),
});
bindAnalytics(content, {
  period: value => { state.period = value; render(); },
  reset: () => history.reset(wallet.account()),
  rerender: () => render(),
});
refresh();
selectSection();
