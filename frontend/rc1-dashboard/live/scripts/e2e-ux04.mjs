// UX-04 indexing and analytics journey on an isolated Sepolia fork. Run: npm run test:e2e:ux04 (needs anvil, cast, Chrome).
//
// Fork-only conditions, all recorded in results.json:
// - The app's primary RPC (publicnode URL) answers "pruned history unavailable" for blocks below 12,259,733, as the real
//   publicnode did on 2026-12-04. The secondary (Tenderly gateway URL) is answered by the same fork, so it must pass the
//   app's chain/anchor/code verification before it serves anything.
// - Outages are simulated by failing requests in the browser interceptor; reorganizations with anvil_reorg.
// - Transactions are sent by the impersonated fork account, either through the app (reviewed and confirmed in the UI) or,
//   for setup, directly to anvil. Nothing is sent to a public network.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { createPublicClient, encodeFunctionData, http, parseAbi } from 'viem';
import { startHarness, root } from './harness.mjs';
import { connectRouter02, releaseManifest } from '../../../../sdk/src/router02.ts';
import { decodeLive02Logs, live02HookTotals, live02Labels } from '../../../../sdk/src/live02-history.ts';
import { getLive02LpPortfolio } from '../../../../sdk/src/live02-lp-portfolio.ts';

const primary = 'https://ethereum-sepolia-rpc.publicnode.com';
const secondary = 'https://sepolia.gateway.tenderly.co';
const trader = '0x3a0428c3eb806dbc2bb1816526c4374055013648';
const publicLp = '0xac0a549a286bb3b1037e66a026847c35fc1d6e36';
const PRUNED_BELOW = 12_259_733;
const replacement = releaseManifest('replacement');
const legacy = releaseManifest('legacy');
const labels = live02Labels(replacement, legacy);
const out = join(root, process.env.UX04_OUT ?? 'cache/ux04/journey');
const h = await startHarness({ mode: 'fork', out, account: trader, warmAccounts: [publicLp], rpcUrls: [primary, secondary],
  anvilPort: Number(process.env.UX04_ANVIL_PORT ?? 18710), webPort: Number(process.env.UX04_WEB_PORT ?? 18711),
  forkSource: process.env.UX04_FORK_URL ?? secondary, forkBlock: process.env.UX04_FORK_BLOCK });
const { cdp, evaluate, waitFor, click, text, shot, viewport, overflow, fault, setPhase, results, log, rpc, q } = h;
const fork = createPublicClient({ transport: http(h.anvilUrl, { timeout: 180_000 }) });
const timings = results.timings = {};
const host = url => new URL(url).host;
const phase = name => h.stats.phases[name];
const historyReady = `document.querySelector('#reserve-history')?.dataset.verified === 'true' &&
  document.querySelector('#hook-activity')?.dataset.period !== 'none'`;
const feedComplete = `!!document.querySelector('#session-activity .coverage[data-complete="true"]')`;
const rowsOf = sel => evaluate(`[...document.querySelectorAll(${q(sel)})].map(r => ({ hash: r.dataset.hash, type: r.dataset.type,
  status: r.dataset.status, sources: r.dataset.sources, text: r.innerText }))`);
async function refresh() {
  await cdp('Page.navigate', { url: `${h.origin}/live/#overview` });
  await waitFor(`!!document.querySelector('#refresh-live') && document.querySelector('#refresh-live').getAttribute('aria-disabled') !== 'true'`, 'refresh enabled', 120_000);
  await evaluate(`document.querySelector('#refresh-live').click()`);
}
async function forkSend(to, data, label) {
  const hash = await rpc('eth_sendTransaction', [{ from: trader, to, data }]);
  for (let i = 0; i < 60; i++) {
    const receipt = await rpc('eth_getTransactionReceipt', [hash]);
    if (receipt) {
      assert.equal(receipt.status, '0x1', `${label} reverted`);
      return { hash, block: Number(BigInt(receipt.blockNumber)) };
    }
    await h.sleep(1000);
  }
  throw Error(`${label}: no receipt`);
}

try {
  fault('prune', primary, PRUNED_BELOW);
  await viewport(1280, 900);

  // ---------------------------------------------------------------- cold load: index built through verified failover
  setPhase('cold');
  const t0 = Date.now();
  await cdp('Page.navigate', { url: `${h.origin}/live/#overview` });
  await waitFor(`document.querySelector('.live-status')?.dataset.status === 'live'`, 'live', 240_000);
  timings['overview-live-cold'] = Date.now() - t0;
  if (await evaluate(`!!document.querySelector('[data-history="loading"]')`)) await shot('desktop-overview-indexing', '#overview');
  await waitFor(historyReady, 'history indexed and reserve history verified', 300_000);
  timings['history-ready-cold'] = Date.now() - t0;
  const cold = phase('cold');
  assert.ok(cold.byEndpoint[host(secondary)] > 0, 'the pruned range was served by the secondary');
  assert.ok(cold.errorSamples.some(s => /pruned history unavailable/.test(s)), 'the primary did refuse old blocks');
  log('cold load: live snapshot, then history indexed through the verified secondary', { ms: timings['history-ready-cold'],
    calls: cold.calls, secondary: cold.byEndpoint[host(secondary)] });

  // Per-hook volume against an independent read of the same blocks straight from the fork node.
  await click('[data-period="all"]');
  await waitFor(`document.querySelector('#hook-activity')?.dataset.period === 'all'`, 'all-history period');
  const tip = await fork.getBlockNumber();
  const hookLogs = await fork.request({ method: 'eth_getLogs', params: [{ address: labels.hooks.map(x => x.address),
    fromBlock: `0x${replacement.eventStartBlock.toString(16)}`, toBlock: `0x${tip.toString(16)}` }] });
  const independent = live02HookTotals(labels, decodeLive02Logs(labels, hookLogs.map(l => ({ ...l, id: `${l.transactionHash}:${l.logIndex}`,
    blockNumber: Number(BigInt(l.blockNumber)), logIndex: Number(BigInt(l.logIndex)) }))), new Map()).hooks;
  for (const s of ['A', 'B']) {
    const list = independent.filter(x => x.hook.strategy === s);
    const sales = list.reduce((n, x) => n + x.sales.count, 0);
    const volume = list.reduce((n, x) => n + x.sales.fundedOut, 0n);
    assert.equal(await evaluate(`document.querySelector('[data-metric="sales-${s}"]').dataset.raw`), String(sales), `Hook ${s} trades`);
    assert.equal(await evaluate(`document.querySelector('[data-metric="volume-${s}"]').dataset.raw`), String(volume), `Hook ${s} pUSD volume`);
  }
  log('per-hook trades and pUSD volume equal an independent count of the same hook logs', {
    A: await evaluate(`document.querySelector('[data-metric="volume-A"]').dataset.raw`),
    B: await evaluate(`document.querySelector('[data-metric="volume-B"]').dataset.raw`) });
  await evaluate(`(() => { const el = document.querySelector('#hook-activity [data-tip]'); const r = el.getBoundingClientRect();
    el.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: r.left + 2, clientY: r.top + 2 })); })()`);
  assert.ok(await evaluate(`!document.querySelector('.chart-tip').hidden && /Hook/.test(document.querySelector('.chart-tip').textContent)`), 'hover tooltip');
  await evaluate(`document.querySelector('#overview').dispatchEvent(new PointerEvent('pointerleave'))`);
  await evaluate(`document.querySelector('.chart-tip').hidden = true`);
  await shot('desktop-overview', null);
  await shot('desktop-shared-capital', '#shared-capital');
  await shot('desktop-hook-activity', '#hook-activity');
  await shot('desktop-reserve-history', '#reserve-history');
  await overflow('desktop-overview');

  // ---------------------------------------------------------------- activity feed and commitment status
  setPhase('activity');
  await cdp('Page.navigate', { url: `${h.origin}/live/#wallet` });
  await click('[data-connector="app05-fork-wallet"]');
  await cdp('Page.navigate', { url: `${h.origin}/live/#activity` });
  await waitFor(feedComplete, 'feed coverage complete', 240_000);
  const feed = await rowsOf('#session-activity .feed-row');
  assert.ok(feed.some(r => r.type === 'swap' && /On-chain/.test(r.text)), 'the trader\'s on-chain trades are listed');
  assert.equal(new Set(feed.map(r => r.hash)).size, feed.length, 'one row per transaction');
  for (const key of [`11155111:${replacement.contracts.hookA.address.toLowerCase()}:2`, `11155111:${replacement.contracts.hookB.address.toLowerCase()}:2`]) {
    await waitFor(`!!document.querySelector('[data-commitment-status="${key}"]')`, `commitment ${key} listed separately`, 240_000);
  }
  await evaluate(`(() => { const s = document.querySelector('#activity-filters [name="hook"]'); s.value = 'B'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  const onlyB = await rowsOf('#session-activity .feed-row');
  assert.ok(onlyB.length > 0 && onlyB.every(r => /Hook B/.test(r.text)), 'hook filter');
  await shot('desktop-activity-hook-b', '#activity');
  await evaluate(`(() => { const s = document.querySelector('#activity-filters [name="hook"]'); s.value = 'all'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  await shot('desktop-activity', '#activity');
  log('activity: complete on-chain history for the wallet, one row per transaction, filters, separate commitment status',
    { rows: feed.length, hookB: onlyB.length });

  // ---------------------------------------------------------------- a browser-submitted approval appears once
  setPhase('reconcile');
  await cdp('Page.navigate', { url: `${h.origin}/live/#wallet` });
  await waitFor(`!document.querySelector('#approval-form').hidden`, 'approval form', 120_000);
  await evaluate(`(() => { const f = document.querySelector('#approval-form'); f.elements.token.value = 'funded'; f.elements.kind.value = 'erc20';
    f.elements.amount.value = '1.5'; f.requestSubmit(); })()`);
  await waitFor(`!!document.querySelector('[data-wallet-action="sign"]')`, 'approval review');
  await click('[data-wallet-action="sign"]');
  await waitFor(`/Confirmed success/.test(document.querySelector('#wallet-transaction').innerText)`, 'approval confirmed', 180_000);
  const approvalHash = await evaluate(`document.querySelector('#wallet-transaction a[href*="/tx/"]').href.split('/tx/')[1]`);
  await click('[data-wallet-action="dismiss"]');
  await refresh();
  await cdp('Page.navigate', { url: `${h.origin}/live/#activity` });
  await waitFor(`document.querySelector('[data-hash="${approvalHash}"]')?.dataset.sources === 'chain session'`, 'approval reconciled', 240_000);
  assert.equal((await rowsOf(`[data-hash="${approvalHash}"]`)).length, 1);
  assert.match(await text(`[data-hash="${approvalHash}"]`), /Approve pUSD for Permit2/);
  await shot('desktop-activity-reconciled', `[data-hash="${approvalHash}"]`);
  log('an approval confirmed in the browser and found in the logs is one row with both labels', { hash: approvalHash });

  // ---------------------------------------------------------------- reorganization of the tentative tail
  setPhase('reorg');
  const erc20 = parseAbi(['function approve(address,uint256) returns (bool)']);
  const setup = await forkSend(replacement.tokens.counter.address, encodeFunctionData({ abi: erc20, functionName: 'approve',
    args: [replacement.permit2.address, 7n] }), 'fork-only pETH approval');
  await refresh();
  await cdp('Page.navigate', { url: `${h.origin}/live/#activity` });
  await waitFor(`!!document.querySelector('[data-hash="${setup.hash}"]')`, 'fork-only approval indexed', 240_000);
  const latest = Number(await fork.getBlockNumber());
  const depth = latest - setup.block + 1;
  await rpc('anvil_reorg', [depth, []]);
  const replaced = await rpc('eth_getTransactionReceipt', [setup.hash]);
  assert.equal(replaced, null, 'the approval is no longer on the chain');
  results.reorg = { depth, block: setup.block, hash: setup.hash };
  await refresh();
  await cdp('Page.navigate', { url: `${h.origin}/live/#activity` });
  await waitFor(`!document.querySelector('[data-hash="${setup.hash}"]')`, 'reorganized row removed', 240_000);
  await waitFor(feedComplete, 'feed complete after the reorganization', 240_000);
  assert.match(await evaluate(`document.querySelector('#history-cache')?.textContent ?? ''`), /Last reorganization handled: blocks/);
  log('FORK-ONLY reorganization: the indexed approval disappears and the replaced blocks are scanned again', { depth });

  // ---------------------------------------------------------------- warm reload: persistent cache
  setPhase('warm');
  const t1 = Date.now();
  await cdp('Page.reload');
  await waitFor(`document.querySelector('.live-status')?.dataset.status === 'live'`, 'live after reload', 240_000);
  await cdp('Page.navigate', { url: `${h.origin}/live/#overview` });
  await waitFor(historyReady, 'history after reload', 240_000);
  timings['history-ready-warm'] = Date.now() - t1;
  const warm = phase('warm');
  assert.ok((warm.byMethod.eth_getLogs ?? 0) < (cold.byMethod.eth_getLogs ?? 0), 'the reload reads only new blocks');
  assert.ok(await evaluate(`indexedDB.databases().then(d => d.some(x => x.name === 'porkfolio-index'))`), 'IndexedDB cache');
  log('reload: history from the browser cache plus new blocks only', { ms: timings['history-ready-warm'],
    getLogsCold: cold.byMethod.eth_getLogs, getLogsWarm: warm.byMethod.eth_getLogs ?? 0 });

  // ---------------------------------------------------------------- LP settlement from the index equals a direct scan
  setPhase('lp');
  await evaluate(`window.__switchAccount(${q(publicLp)})`);
  await cdp('Page.navigate', { url: `${h.origin}/live/#liquidity` });
  await click('#lp-refresh');
  await waitFor(`!!document.querySelector('#lp-position [data-settlement]')`, 'LP settlement verified', 240_000);
  const shown = await text('#lp-position [data-settlement]');
  const releases = await connectRouter02(fork);
  const direct = await getLive02LpPortfolio(releases, publicLp);
  assert.equal(direct.settlement.status, 'verified');
  const fmt = (raw, dec) => { const s = (raw < 0n ? -raw : raw).toString().padStart(dec + 1, '0'); const f = s.slice(-dec).replace(/0+$/, '');
    return `${s.slice(0, -dec).replace(/\B(?=(\d{3})+(?!\d))/g, ',')}${f ? `.${f}` : ''}`; };
  assert.ok(shown.includes(fmt(direct.settlement.net.funded, 6)), `pUSD settlement ${shown} vs ${direct.settlement.net.funded}`);
  assert.ok(shown.includes(fmt(direct.settlement.net.counter, 18)), `pETH settlement ${shown} vs ${direct.settlement.net.counter}`);
  await shot('desktop-lp-settlement', '#lp-position');
  log('LP settlement from indexed logs equals a full direct scan of the fork', { shown, net: direct.settlement.net });
  await evaluate(`window.__switchAccount(${q(trader)})`);

  // ---------------------------------------------------------------- network and wallet switching
  setPhase('switching');
  await cdp('Page.navigate', { url: `${h.origin}/live/#activity` });
  await waitFor(feedComplete, 'trader feed', 240_000);
  await evaluate(`window.__switchChain('0x1')`);
  await waitFor(`/Connect a wallet/.test(document.querySelector('#session-activity').innerText)`, 'wrong network hides the feed');
  await evaluate(`window.__switchChain('0xaa36a7')`);
  await waitFor(feedComplete, 'feed back on Sepolia', 240_000);
  await evaluate(`window.__switchAccount(${q(publicLp)})`);
  await waitFor(`document.querySelector('#session-activity .feed')?.dataset.account === ${q(publicLp)}`, 'other wallet feed', 240_000);
  assert.ok(!(await evaluate(`!!document.querySelector('[data-hash="${approvalHash}"]')`)), 'another wallet never sees this wallet\'s rows');
  await evaluate(`window.__switchAccount(${q(trader)})`);
  log('network and wallet switching show only the connected wallet\'s history on Sepolia');

  // ---------------------------------------------------------------- outage: stale snapshot, never used for trading
  setPhase('outage');
  fault('down', primary, true);
  fault('down', secondary, true);
  await refresh();
  await waitFor(`document.querySelector('.live-status')?.dataset.status === 'stale'`, 'stale', 120_000);
  assert.match(await text('.status-note'), /Showing the last verified snapshot: block [\d,]+, read \d{4}-\d\d-\d\d \d\d:\d\d:\d\d UTC/);
  await shot('desktop-overview-stale', '#overview');
  await cdp('Page.navigate', { url: `${h.origin}/live/#trade` });
  await waitFor(`/Fundable: Unavailable/.test(document.querySelector('#trade').textContent)`, 'trading has no market data');
  await cdp('Page.reload');
  await waitFor(`document.querySelector('.live-status')?.dataset.restored === 'true'`, 'saved snapshot after reload', 120_000);
  assert.match(await text('.status-note'), /saved in this browser.*cannot be used for transactions/s);
  await shot('desktop-overview-restored', '#overview');
  fault('down', primary, false);
  fault('down', secondary, false);
  await waitFor(`document.querySelector('.live-status')?.dataset.status === 'live'`, 'live after outage', 300_000);
  log('outage: the last verified snapshot stays with its block and time, trading gets no market data, a reload shows the saved snapshot');

  // ---------------------------------------------------------------- missing history: reported, never filled in
  setPhase('incomplete');
  fault('down', secondary, true);
  await cdp('Page.navigate', { url: `${h.origin}/live/#overview` });
  await waitFor(`!!document.querySelector('#history-reset')`, 'cache controls', 120_000);
  await click('#history-reset');
  await click('#history-reset');
  await waitFor(`!!document.querySelector('[data-history="incomplete"]')`, 'incomplete history reported', 300_000);
  assert.match(await text('[data-history="incomplete"]'), /History incomplete\. Blocks 12,259,313–/);
  assert.ok(!(await evaluate(`!!document.querySelector('#reserve-history[data-verified="true"]')`)), 'no reserve history from a partial index');
  await shot('desktop-history-incomplete', '#overview');
  fault('down', secondary, false);
  await refresh();
  await waitFor(historyReady, 'history complete again', 300_000);
  log('with the secondary down and the primary pruned, missing blocks are named and historical charts withheld; restored afterwards');

  // ---------------------------------------------------------------- responsive
  for (const [name, width, height, mobile] of [['tablet', 820, 1180, false], ['mobile', 390, 844, true]]) {
    await viewport(width, height, mobile);
    await cdp('Page.navigate', { url: `${h.origin}/live/#overview` });
    await waitFor(historyReady, `${name} overview`, 240_000);
    await overflow(`${name}-overview`);
    await shot(`${name}-overview`, null);
    await cdp('Page.navigate', { url: `${h.origin}/live/#activity` });
    await waitFor(feedComplete, `${name} activity`, 240_000);
    await overflow(`${name}-activity`);
    await shot(`${name}-activity`, '#activity');
  }
  await viewport(1280, 900);
  log('tablet 820 px and mobile 390 px without horizontal overflow');
  results.passed = true;
} catch (error) {
  results.passed = false;
  results.error = error.message;
  await shot('failure', null).catch(() => {});
  console.error(error);
} finally {
  await h.close();
}
if (!results.passed) process.exit(1);
if (results.consoleErrors.length) { console.error('Console errors:', results.consoleErrors); process.exit(1); }
console.log(`UX-04 journey passed: ${results.steps.length} steps, ${results.screenshots.length} screenshots.`);
