import { freshness, isRateLimited, makeClient, makeReader, refreshDelay, savedSnapshot, tradableSnapshot } from './read.js';
import { currentOracle, liveFooterLinks, liveHeader, networkLabel, renderLive } from './view.js';
import { renderReceipts, renderWhy } from './guide.js';
import { mountWallet } from './wallet.js';
import { openHistoryStore } from './index-store.js';
import { makeHistory, scope } from './history.js';
import { bindAnalytics } from './analytics.js';
import { closeAll } from './dialogs.js';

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
/** Saves the snapshot on screen for a later visit, if it is one this session verified (never a restored one). */
function saveSnapshot(target = store) {
  const shown = state.snapshot;
  if (!shown?.reserve || shown.restored) return Promise.resolve();
  return Promise.resolve(target).then(s => s.putSnapshot(scope, 'overview', savedSnapshot(shown))).catch(() => {});
}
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
  const net = document.getElementById('net-status');
  if (net.dataset.status !== lastStatus) {
    net.dataset.status = lastStatus;
    net.setAttribute('aria-label', `Ethereum Sepolia: ${networkLabel(lastStatus).toLowerCase()}`);
    net.title = `Ethereum Sepolia · ${networkLabel(lastStatus)}`;
  }
  wallet?.render();
}

const pages = Array.from(document.querySelectorAll('[data-page]'));
const aliases = { approvals: 'wallet', lp: 'liquidity', deposit: 'liquidity', start: 'research', why: 'research',
  receipts: 'activity', network: 'overview', lending: 'overview', hooks: 'overview', legacy: 'overview' };

// On a route change focus moves to the main region (so a screen reader starts at the new page). On the first load it stays
// at the top of the document, so the first Tab reaches the skip link and the navigation.
function selectSection({ initial = false } = {}) {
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
  // A route change closes the open transaction dialogs of the page being left; a request keeps running and its
  // panel shows it again. A route to a dialog (#deposit) opens it over its page.
  closeAll(document.getElementById('main'));
  const el = target && document.getElementById(target);
  if (el?.tagName === 'DIALOG') {
    window.scrollTo(0, 0);
    if (!el.open) el.showModal();
    return;
  }
  if (key === 'receipts') activityTab('evidence');
  if (el && el.tagName === 'DETAILS') el.open = true;
  if (!initial) document.getElementById('main').focus({ preventScroll: true });
  window.scrollTo(0, 0);
  if (el) el.scrollIntoView({ block: 'nearest' });
}
window.addEventListener('hashchange', () => selectSection());

// Activity: the wallet's own transactions and the recorded deployment evidence are separate tabs, never one list.
function activityTab(which) {
  for (const tab of document.querySelectorAll('[data-activity-tab]')) {
    const on = tab.dataset.activityTab === which;
    tab.setAttribute('aria-selected', String(on));
    tab.setAttribute('aria-pressed', String(on));
    tab.tabIndex = on ? 0 : -1;
  }
  document.getElementById('session-activity').hidden = which !== 'wallet';
  document.getElementById('recorded-evidence').hidden = which !== 'evidence';
  document.getElementById('activity-sub').textContent = which === 'wallet'
    ? 'Transactions of this wallet on Ethereum Sepolia.' : 'Recorded public transactions of the deployment, read-only.';
}
document.querySelector('.activity-tabs').addEventListener('click', event => {
  const tab = event.target.closest('[data-activity-tab]');
  if (tab) activityTab(tab.dataset.activityTab);
});
document.querySelector('.activity-tabs').addEventListener('keydown', event => {
  if (!['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
  const next = document.querySelector('[data-activity-tab][aria-selected="false"]');
  activityTab(next.dataset.activityTab);
  next.focus();
});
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
    saveSnapshot();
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
  if (event.target.closest('#refresh-live, [data-refresh]') && !state.busy && (!failures || Date.now() >= nextRefresh)) refresh();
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
  // Clearing the cache also clears the saved overview snapshot; the verified snapshot on screen is saved again at once
  // instead of at the next poll (up to a minute later), so an outage right after a rebuild still shows it.
  reset: () => history.reset(wallet.account(), { afterClear: s => saveSnapshot(s) }),
  rerender: () => render(),
});
refresh();
selectSection({ initial: true });
