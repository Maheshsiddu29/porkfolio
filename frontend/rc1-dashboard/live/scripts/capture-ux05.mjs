// UX-05 implementation screenshots at the reference viewports (desktop 1440 px, mobile 390 × 844), for side-by-side
// comparison with docs/ux05/design-reference/out/png. Run: npm run capture:ux05 [-- --only=overview,trade] [-- --live]
//
// Fork mode (default): anvil forks Ethereum Sepolia; the test wallet is an impersonated fork account, so the trade and
// liquidity states (quotes, approvals, reviews, receipts) are real app states against real contracts, sent only to the
// fork. --live reads public Sepolia read-only (the injected wallet refuses to sign) and captures read-only states.
// Every other external request is blocked by the harness. Output: cache/ux05/capture (or UX05_OUT).
import { join } from 'node:path';
import { mkdirSync, writeFileSync } from 'node:fs';
import { startHarness, root } from './harness.mjs';

const primary = 'https://ethereum-sepolia-rpc.publicnode.com';
const secondary = 'https://sepolia.gateway.tenderly.co';
const trader = '0x3a0428c3eb806dbc2bb1816526c4374055013648';
const publicLp = '0xac0a549a286bb3b1037e66a026847c35fc1d6e36';
const args = Object.fromEntries(process.argv.slice(2).map(a => a.replace(/^--/, '').split('=')).map(([k, v]) => [k, v ?? true]));
const only = args.only ? new Set(String(args.only).split(',')) : null;
const want = name => !only || only.has(name);
const mode = args.live ? 'live' : 'fork';
const out = join(root, process.env.UX05_OUT ?? 'cache/ux05/capture');
mkdirSync(out, { recursive: true });

const h = await startHarness({ mode, out, account: args.account ?? publicLp, warmAccounts: [trader, publicLp], rpcUrls: [primary, secondary],
  anvilPort: Number(process.env.UX05_ANVIL_PORT ?? 18730), webPort: Number(process.env.UX05_WEB_PORT ?? 18731),
  forkSource: process.env.UX05_FORK_URL ?? secondary, forkBlock: process.env.UX05_FORK_BLOCK, build: !args['no-build'] });
const { cdp, evaluate, waitFor, click, log, results, sleep, q, fault } = h;
const timings = {};

async function size(width, height, mobile = false) {
  currentWidth = width;
  await cdp('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile });
}
/** Full-page (or element) JPEG at the current viewport. */
async function shot(name, selector) {
  await sleep(400);
  let clip;
  if (selector) {
    const box = await evaluate(`(() => { const el = document.querySelector(${q(selector)}); if (!el) return null; const r = el.getBoundingClientRect();
      return { x: Math.max(0, r.x), y: r.y + scrollY, width: r.width, height: r.height }; })()`);
    if (box) clip = { ...box, scale: 1 };
  } else {
    const dims = await evaluate(`({ width: document.documentElement.clientWidth, height: Math.max(document.documentElement.scrollHeight, innerHeight) })`);
    clip = { x: 0, y: 0, width: dims.width, height: Math.min(dims.height, 6000), scale: 1 };
  }
  const { data } = await cdp('Page.captureScreenshot', { format: 'jpeg', quality: 80, captureBeyondViewport: true, ...(clip ? { clip } : {}) });
  writeFileSync(join(out, `${name}.jpg`), Buffer.from(data, 'base64'));
  results.screenshots.push(`${name}.jpg`);
  log(`shot ${name}`);
}
/** Viewport-only capture (dialogs, sheets and fixed bars as the user sees them). */
async function view(name) {
  await sleep(400);
  const { data } = await cdp('Page.captureScreenshot', { format: 'jpeg', quality: 80 });
  writeFileSync(join(out, `${name}.jpg`), Buffer.from(data, 'base64'));
  results.screenshots.push(`${name}.jpg`);
  log(`view ${name}`);
}
async function go(hash) {
  await evaluate(`location.hash = ${q(hash)}`);
  await sleep(500);
}
// Measured against the emulated width: on a mobile viewport an overflowing page widens the layout viewport (innerWidth)
// instead of scrolling, so innerWidth alone would hide the overflow.
let currentWidth = 1440;
async function overflow(label) {
  const v = await evaluate(`({ scroll: document.documentElement.scrollWidth, width: innerWidth })`);
  results.overflow[label] = { ...v, expected: currentWidth };
  if (v.scroll > currentWidth + 1 || v.width > currentWidth + 1) {
    // Name the widest offenders so the cause is in the log, not only the symptom.
    const wide = await evaluate(`[...document.querySelectorAll('body *')].filter(e => e.getBoundingClientRect().right > ${currentWidth} + 1 && e.offsetParent)
      .map(e => ({ tag: e.tagName, id: e.id, cls: String(e.className).slice(0, 40), right: Math.round(e.getBoundingClientRect().right) }))
      .sort((a, b) => b.right - a.right).slice(0, 12)`);
    throw Error(`horizontal overflow at ${label}: ${JSON.stringify(v)} at ${currentWidth}: ${JSON.stringify(wide)}`);
  }
}

const failures = [];
/** One captured state; a failure is recorded and the walk continues with the next state. */
async function section(name, fn) {
  if (!want(name)) return;
  const t = Date.now();
  try {
    await fn();
    log(`section ${name}`, { ms: Date.now() - t });
  } catch (error) {
    // Evidence of the failed state: what the page showed and whether a saved overview snapshot exists in IndexedDB.
    const probe = await evaluate(`(async () => ({ status: document.querySelector('.live-status')?.dataset.status ?? null,
      restored: document.querySelector('.live-status')?.dataset.restored ?? null, hash: location.hash,
      databases: (await indexedDB.databases?.() ?? []).map(d => d.name) }))()`).catch(e => ({ probeError: e.message }));
    await shot(`fail-${name}`).catch(() => {});
    failures.push({ name, error: error.message.split('\n')[0], probe });
    console.log('✗', name, error.message.split('\n')[0]);
    await evaluate(`document.querySelectorAll('dialog[open]').forEach(d => d.close())`).catch(() => {});
    await size(1440, 1000).catch(() => {});
  }
}
const live = `document.querySelector('.live-status')?.dataset.status === 'live'`;
async function load(hash = 'overview') {
  await cdp('Page.navigate', { url: `${h.origin}/live/#${hash}` });
  await waitFor(live, 'live snapshot', 240_000);
}
async function connect(account) {
  const route = await evaluate('location.hash');
  if (account) await evaluate(`window.__switchAccount(${q(account)})`);
  if (await evaluate(`document.querySelector('#wallet-link')?.dataset.connected !== 'true'`)) await click('[data-connector="app05-fork-wallet"]');
  await waitFor(`document.querySelector('#wallet-link')?.dataset.connected === 'true'`, 'wallet connected', 60_000);
  await waitFor(`/Wallet snapshot/.test(document.querySelector('#wallet-balances')?.textContent ?? '')`, 'wallet balances', 120_000);
  // Connecting goes through the Wallet page; come back to the page being captured.
  if (route && route !== '#wallet') await go(route.slice(1));
}
const dialogOpen = id => `document.querySelector('#${id}')?.open === true`;
async function forkTx(to, data) {
  const hash = await h.rpc('eth_sendTransaction', [{ from: trader, to, data }]);
  for (let i = 0; i < 60; i++) { if (await h.rpc('eth_getTransactionReceipt', [hash])) return; await sleep(1000); }
  throw Error('fork setup transaction not mined');
}
async function signIn(scope, label) {
  await waitFor(`!!document.querySelector('${scope} [data-wallet-action="sign"]')`, `${label} review`, 120_000);
  await click(`${scope} [data-wallet-action="sign"]`);
  await waitFor(`/Confirmed success/.test(document.querySelector('${scope}')?.textContent ?? '')`, `${label} success`, 180_000);
}

try {
  await size(1440, 1000);
  const t0 = Date.now();
  await cdp('Page.navigate', { url: `${h.origin}/live/#overview` });
  await waitFor(live, 'live snapshot', 240_000);
  timings.liveMs = Date.now() - t0;
  await waitFor(`document.querySelector('#reserve-history')?.dataset.verified === 'true' && document.querySelector('#hook-activity')?.dataset.period !== 'none'`,
    'history', 300_000).catch(() => log('history not complete within 5 min'));
  timings.historyMs = Date.now() - t0;

  await section('overview', async () => {
    await evaluate(`document.querySelector('[data-period="24h"]')?.click()`);
    await shot('01-overview');
    for (const [w, label] of [[820, 'tablet'], [390, 'mobile']]) {
      await size(w, w === 390 ? 844 : 1180, w === 390);
      await overflow(`overview-${label}`);
      await shot(`${w === 390 ? '12a-m' : 'tab'}-overview`);
      if (w === 390) await view('12a-m-overview-viewport');
    }
    await size(1440, 1000);
  });

  if (mode === 'fork') {
    // Fork-only setup, as in the guided journey: clear both approval layers so the guided approval states appear.
    const { encodeFunctionData, parseAbi } = await import('viem');
    const { releaseManifest } = await import('../../../../sdk/src/router02.ts');
    const manifest = releaseManifest('replacement');
    const permit2 = manifest.permit2.address, router = manifest.universalRouter.address;
    for (const token of [manifest.tokens.counter.address, manifest.tokens.funded.address]) {
      await forkTx(token, encodeFunctionData({ abi: parseAbi(['function approve(address,uint256) returns (bool)']), functionName: 'approve', args: [permit2, 0n] }));
      await forkTx(permit2, encodeFunctionData({ abi: parseAbi(['function approve(address,address,uint160,uint48)']), functionName: 'approve', args: [token, router, 0n, 1] }));
    }
  }

  await section('trade', async () => {
    await load('trade');
    await connect(trader);
    await shot('02-trade-empty');
    await click('#trade-form [value="sellA"]');
    await h.type('#trade-form [name="amount"]', '0.1');
    await click('#trade-form button[type="submit"]');
    await waitFor(`!document.querySelector('#trade-continue').hidden`, 'quote', 120_000);
    await shot('02-trade');
    await size(390, 844, true);
    await overflow('trade-mobile');
    await view('12b-m-trade');
    await size(1440, 1000);
    // 03 approval dialog: exact (default) and bounded cap
    await click('#trade-continue');
    await waitFor(dialogOpen('swap-dialog'), 'swap dialog');
    await waitFor(`!!document.querySelector('#swap [data-guide-step]')`, 'approval step', 60_000);
    await view('03-approval');
    await size(390, 844, true);
    await view('12e-m-approval');
    await size(1440, 1000);
    await click('#swap [name="cap-mode"][value="custom"]');
    await h.type('#swap [name="cap"]', '0.2');
    await view('03b-bounded');
    await click('#swap [name="cap-mode"][value="exact"]');
    // Approve pETH, then authorize: each previewed, then confirmed by the fork wallet.
    await click('#swap [data-guide-step="erc20"]');
    await waitFor(`!!document.querySelector('#swap [data-wallet-action="sign"]')`, 'erc20 review', 120_000);
    await view('03c-approval-review');
    // A confirmed approval is dismissed by the guide as soon as the wallet snapshot shows it: wait for the step, not the receipt.
    await click('#swap [data-wallet-action="sign"]');
    await waitFor(`!!document.querySelector('#swap [data-guide-step="permit2"]')`, 'permit2 step', 180_000);
    await view('03d-authorize');
    await click('#swap [data-guide-step="permit2"]');
    await waitFor(`!!document.querySelector('#swap [data-wallet-action="sign"]')`, 'permit2 review', 120_000);
    await click('#swap [data-wallet-action="sign"]');
    await waitFor(`!!document.querySelector('#swap [data-trade-review]')`, 'review step', 180_000);
    // 04 review, 11b-05 wallet rejection, 05 success
    await click('#swap [data-trade-review]');
    await waitFor(`!!document.querySelector('#swap [data-wallet-action="sign"]')`, 'trade review', 120_000);
    await view('04-review');
    await evaluate('window.__walletReject = true');
    await click('#swap [data-wallet-action="sign"]');
    await waitFor(`/You declined the request in your wallet/.test(document.querySelector('#swap').textContent)`, 'rejection', 60_000);
    await view('11b-wallet-rejected');
    await click('#swap [data-wallet-action="dismiss"]');
    await waitFor(`!!document.querySelector('#swap [data-trade-review]')`, 'review again', 60_000);
    await click('#swap [data-trade-review]');
    await signIn('#swap', 'sale');
    await view('05-success');
    await size(390, 844, true);
    await view('12f-m-success');
    await size(1440, 1000);
    await click('#swap [data-wallet-action="dismiss"]');
    await waitFor(`!document.querySelector('#swap-dialog').open`, 'dialog closed', 60_000);
  });

  await section('commitments', async () => {
    await waitFor(`document.querySelectorAll('#known-commitments [data-commitment]').length > 0`, 'commitment cards', 240_000);
    await shot('06-commitments', '#trade');
  });

  await section('liquidity-states', async () => {
    // 11b-04 insufficient liquidity: Hook B exact output above what the reserve can fund now.
    await load('trade');
    await connect(trader);
    await click('#trade-form [value="sellB"]');
    await h.type('#trade-form [name="amount"]', '1000000');
    await click('#trade-form button[type="submit"]');
    await waitFor(`!document.querySelector('#trade-blocked').hidden`, 'liquidity refusal', 120_000);
    await shot('11b-insufficient-liquidity', '#swap');
    // 11b-06 expired quote: the quote deadline is 120 s after its block.
    await click('#trade-form [value="sellA"]');
    await h.type('#trade-form [name="amount"]', '0.01');
    await click('#trade-form button[type="submit"]');
    await waitFor(`!document.querySelector('#trade-continue').hidden`, 'quote', 120_000);
    await waitFor(`/Refresh quote/.test(document.querySelector('#trade-submit').textContent) && !document.querySelector('#trade-submit').hidden`, 'expiry', 200_000);
    await shot('11b-expired-quote', '#swap');
  });

  await section('deposit', async () => {
    await load('liquidity');
    await connect(trader);
    await waitFor(`!!document.querySelector('#lp-position .lp-hero, #lp-position [data-lp-state]')`, 'LP view', 240_000);
    await shot('07-liquidity-trader');
    await evaluate(`document.querySelector('[data-lp-open="deposit"]').click()`);
    await waitFor(dialogOpen('deposit-panel'), 'deposit dialog');
    await h.type('#lp-deposit [name="funded"]', '1000');
    await waitFor(`!!document.querySelector('#lp-steps [data-status="next"]')`, 'deposit plan', 60_000);
    await view('08-deposit');
    await size(390, 844, true);
    await view('12g-m-deposit');
    await size(1440, 1000);
    for (let i = 0; i < 4; i++) {
      await click('#lp-deposit-next');
      await waitFor(`!!document.querySelector('#lp-deposit-tx [data-wallet-action="sign"]')`, `deposit step ${i + 1} review`, 120_000);
      if (i === 0) await view('08b-deposit-approval');
      if (i === 3) await view('08b-deposit-review');
      await click('#lp-deposit-tx [data-wallet-action="sign"]');
      await waitFor(i < 3 ? `document.querySelectorAll('#lp-steps [data-status="done"]').length >= ${i + 1} && !document.querySelector('#lp-deposit-tx [data-wallet-action]')`
        : `document.querySelector('#lp-steps [data-step="verify"]')?.dataset.status === 'done'`, `deposit step ${i + 1}`, 240_000);
      if (await evaluate(`!!document.querySelector('#lp-steps [data-step="verify"][data-status="done"]')`)) break;
    }
    await view('08b-deposit-confirmed');
  });

  await section('withdraw', async () => {
    await load('liquidity');
    await connect(publicLp);
    await waitFor(`!!document.querySelector('#lp-position [data-tile="position"]')`, 'LP portfolio', 240_000);
    // A request restored from an earlier page load may still bring its dialog forward when it settles; let it, then close it.
    await sleep(3000);
    await evaluate(`document.querySelectorAll('dialog[open]').forEach(d => d.close())`);
    await shot('07-liquidity');
    for (const route of ['liquidity', 'overview', 'trade', 'activity']) {
      await go(route);
      await size(820, 1180);
      await overflow(`${route}-tablet-connected`);
    }
    await go('liquidity');
    await size(390, 844, true);
    await overflow('liquidity-mobile');
    await shot('12c-m-liquidity');
    await view('12c-m-liquidity-viewport');
    await size(1440, 1000);
    await evaluate(`document.querySelector('[data-lp-open="withdraw"]').click()`);
    await waitFor(dialogOpen('withdraw-panel'), 'withdraw dialog');
    await click('[data-lp-share="50"]');
    await waitFor(`/Estimated payout/.test(document.querySelector('#lp-withdraw-preview').textContent)`, 'preview', 120_000);
    await view('09-withdraw');
    await size(390, 844, true);
    await view('12h-m-withdraw');
    await size(1440, 1000);
    await click('#lp-withdraw-review');
    await waitFor(`!!document.querySelector('#lp-withdraw-tx [data-wallet-action="sign"]')`, 'withdraw review', 120_000);
    await view('09b-withdraw-review');
    await click('#lp-withdraw-tx [data-wallet-action="sign"]');
    await waitFor(`/Withdrew /.test(document.querySelector('#lp-withdraw-preview').textContent)`, 'withdrawal verified', 240_000);
    await view('09b-withdraw-complete');
    await click('#withdraw-panel [data-lp-open="claims"]');
    await waitFor(dialogOpen('claims-panel'), 'claims dialog');
    await waitFor(`!!document.querySelector('[data-lp-claims]')`, 'claims rows', 120_000);
    await view('09b-convert-claims');
    await evaluate(`document.querySelectorAll('dialog[open]').forEach(d => d.close())`);
  });

  await section('activity', async () => {
    await load('activity');
    await connect(trader);
    await waitFor(`!!document.querySelector('#session-activity .feed-row')`, 'activity rows', 240_000);
    await evaluate(`document.querySelector('#session-activity .feed-row details')?.setAttribute('open', '')`);
    await shot('10-activity');
    await size(390, 844, true);
    await overflow('activity-mobile');
    await shot('12d-m-activity');
    await view('12d-m-activity-viewport');
    await size(1440, 1000);
    await click('[data-activity-tab="evidence"]');
    await shot('10b-activity-evidence', '#activity');
    await click('[data-activity-tab="wallet"]');
  });

  await section('empty', async () => {
    await load('liquidity');
    await connect('0x000000000000000000000000000000000000b0b5');
    await waitFor(`!!document.querySelector('#lp-position [data-lp-state="new"]')`, 'no position', 240_000);
    await shot('11c-no-position', '#lp');
  });

  await section('history-incomplete', async () => {
    await load('overview');
    await click('#history-reset');
    await click('#history-reset');
    fault('prune', primary, 12_265_000);
    fault('prune', secondary, 12_265_000);
    await load('overview');
    await waitFor(`!!document.querySelector('[data-history="incomplete"], [data-history="error"]')`, 'incomplete history', 240_000);
    await shot('11c-history-incomplete');
    fault('prune', primary, null);
    fault('prune', secondary, null);
  });

  await section('network-states', async () => {
    await load('overview');
    // The snapshot is saved after each verified read; after a cache rebuild the write can queue behind the rebuild's own
    // writes, so wait until it is stored before going offline.
    const keys = `new Promise(ok => { const r = indexedDB.open('porkfolio-index'); r.onsuccess = () => {
      const q = r.result.transaction('snapshots').objectStore('snapshots').getAllKeys(); q.onsuccess = () => { ok(q.result.map(String)); r.result.close(); }; }; })`;
    const t = Date.now();
    await waitFor(`${keys}.then(k => k.some(key => key.endsWith(':overview')))`, 'saved snapshot stored', 180_000);
    results.snapshotStoredMs = Date.now() - t;
    fault('down', primary, true);
    fault('down', secondary, true);
    // 02 last verified snapshot: a refresh fails, the snapshot stays with its block and read time.
    await evaluate(`document.querySelector('#refresh-live').click()`);
    await waitFor(`document.querySelector('.live-status')?.dataset.status === 'stale'`, 'stale snapshot', 120_000);
    await shot('11a-saved-snapshot');
    // After a reload the snapshot saved in this browser is shown, labelled as such; loading skeletons come first.
    await cdp('Page.reload');
    await shot('11c-loading');
    await waitFor(`document.querySelector('.live-status')?.dataset.restored === 'true'`, 'saved snapshot after reload', 120_000);
    await shot('11a-restored-snapshot');
    await evaluate(`indexedDB.databases().then(dbs => Promise.all(dbs.map(d => new Promise(r => { const q = indexedDB.deleteDatabase(d.name); q.onsuccess = q.onerror = q.onblocked = r; }))))`).catch(() => {});
    await cdp('Page.reload');
    await waitFor(`document.querySelector('.live-status')?.dataset.status === 'unavailable'`, 'unavailable', 180_000);
    await shot('11a-rpc-unavailable');
    await size(390, 844, true);
    await view('12-m-rpc-unavailable');
    await size(1440, 1000);
    fault('down', primary, false);
    fault('down', secondary, false);
  });

  await section('oracle-stale', async () => {
    // Fork only: move block time an hour ahead so the price adapter's sources are stale at the new blocks.
    await h.rpc('evm_increaseTime', [3600]);
    await h.rpc('evm_mine', []);
    await load('overview').catch(() => {});
    await waitFor(`!!document.querySelector('[data-oracle]') || document.querySelector('.live-status')?.dataset.status !== 'loading'`, 'oracle state', 120_000);
    await shot('11a-oracle-stale');
  });
  results.timings = timings;
  results.failures = failures;
} finally {
  await h.close();
}
