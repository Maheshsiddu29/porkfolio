import assert from 'node:assert/strict';
import test from 'node:test';
import { keccak256, toHex } from 'viem';
import { deployment, releases, router02 } from '../deployments.js';
import { chosenPeriod, renderCapital, renderHookActivity, renderMetrics, renderReserveHistory, reserveComposition, supportedPeriods } from '../analytics.js';
import { filterActivity, mergeActivity, renderActivity } from '../activity.js';
import { freshness, isConnectivityError, makeReader, oracleStatus, tradableSnapshot, verifyEndpoint } from '../read.js';
import { renderLive } from '../view.js';
import { labels } from '../history.js';

const second = 1_796_317_800;
const now = second * 1000;
const alice = '0x00000000000000000000000000000000000a11ce';
const reserve = {
  blockNumber: 40n, timestamp: BigInt(second), physical: [1_000_000_000n, 3n * 10n ** 17n], active: 500_000_000n,
  backing: [950_000_000n, 3n * 10n ** 17n], pools: [100_000_000n, 2n * 10n ** 17n], owed: [40_000_000n, 0n],
  openCommitments: 2n, lpCount: 3n, slots: { limit: 32n, used: 3n }, paused: false, router: { active: true, weight: 1n },
};
const capital = { committedFunded: 300_000_000n, lockedFunded: 50_000_000n, lockedCounter: 0n };
const snapshot = { reserve, capital, oracle: null, oracleStatus: 'refused', lending: { enabled: false, lentCapital: 0n, realizedLendingIncome: 0n },
  deploymentVerifiedAt: { blockNumber: 40n }, refreshedAt: now };

test('reserve composition: parts never overlap and add up to the physical balance; an impossible part withholds the bar', () => {
  const c = reserveComposition(reserve, capital);
  // pUSD: LP free = 950 - 100 = 850, of which 50 queued; pools 100; owed 40; unallocated 1,000 - 950 - 40 = 10.
  assert.deepEqual([c.funded.unlocked, c.funded.queuedExit, c.funded.commitments, c.funded.owed, c.funded.unallocated],
    [800_000_000n, 50_000_000n, 100_000_000n, 40_000_000n, 10_000_000n]);
  for (const t of [c.funded, c.counter]) assert.equal(t.unlocked + t.queuedExit + t.commitments + t.owed + t.unallocated, t.total);
  assert.equal(reserveComposition({ ...reserve, physical: [900_000_000n, 0n] }, capital), null, 'physical below backing + owed');
  assert.equal(reserveComposition(reserve, null), null, 'locks unknown: no guess');
  // The metric strip carries the raw values; the allocation panel draws them on one scale.
  const metrics = renderMetrics(snapshot);
  assert.match(metrics, /data-metric="fundable" data-raw="500000000"/);
  assert.match(metrics, /data-metric="committed" data-raw="300000000"/);
  const html = renderCapital(snapshot);
  assert.match(html, /Fundable now <b>500 pUSD<\/b> <small>part of free pUSD, not added<\/small>/);
  assert.match(html, /26\.08% committed/, '300 / (300 + 850)');
});

const block = n => ({ number: n, hash: `0x${n.toString(16).padStart(64, '0')}`, timestamp: second - (1000 - n) * 12 });
function view({ complete = true, startBlock = 1, events = [], reserve: r = null } = {}) {
  const headers = new Map([startBlock, ...events.map(e => e.blockNumber)].map(n => [n, block(n)]));
  const tip = block(1000);
  return { head: { tip, finalized: block(936) }, complete, coverage: { core: { name: 'core', complete, missing: complete ? [] : [[5, 9]], toBlock: 1000 } },
    events, headers, startBlock, startTime: headers.get(startBlock).timestamp, open: { known: true, byHook: {} }, reserve: r, txs: new Map() };
}
const hookA = releases.replacement.contracts.hookA.address;
const hookB = releases.replacement.contracts.hookB.address;
const sale = (hook, strategy, quoteId, fundedOut, n) => ({ kind: 'sale', id: `${n}`, blockNumber: n, logIndex: 0, transactionHash: `0x${n}`,
  hook: { release: 'replacement', strategy, address: hook }, quoteId, fundedOut, counterIn: 1n, legs: 1n, visits: 1n });

test('periods are offered only when the index is complete and reaches back the whole period', () => {
  assert.deepEqual(supportedPeriods(view({ complete: false })), []);
  assert.deepEqual(supportedPeriods(view({ startBlock: 1 })), ['all'], '1,000 blocks of 12 s is ~3.3 h: neither 24 h nor 7 days');
  const day = view({ startBlock: 1 });
  day.head = { ...day.head, tip: { ...day.head.tip, timestamp: day.head.tip.timestamp + 86_400 } };
  assert.deepEqual(supportedPeriods(day), ['24h', 'all'], 'a history longer than a day but shorter than a week');
  assert.equal(chosenPeriod(view({ startBlock: 990 }), '24h'), 'all', 'an unsupported request falls back');
  const incomplete = renderHookActivity({ status: 'ready', view: view({ complete: false }) }, 'all');
  assert.match(incomplete, /data-period="none"/);
  assert.match(incomplete, /History incomplete/);
  assert.match(renderHookActivity({ status: 'syncing', progress: null }, 'all'), /data-history="loading"/);
});

test('per-hook volume counts only that hook\'s sales; quote #2 on Hook A and on Hook B are both counted once', () => {
  const v = view({ startBlock: 1, events: [sale(hookA, 'A', 2n, 100n, 995), sale(hookB, 'B', 2n, 40n, 996), sale(hookA, 'A', 3n, 7n, 10)] });
  const all = renderHookActivity({ status: 'ready', view: v }, 'all');
  assert.match(all, /data-metric="sales-A" data-raw="2"/);
  assert.match(all, /data-metric="volume-A" data-raw="107"/);
  assert.match(all, /data-metric="sales-B" data-raw="1"/);
  assert.match(all, /data-metric="volume-B" data-raw="40"/);
  // Block 10 is ~3.3 h before the tip; the 24-hour window still contains it, so make the window exclude it via a later start.
  const recent = renderHookActivity({ status: 'ready', view: { ...v, head: { ...v.head, tip: { ...v.head.tip, timestamp: v.head.tip.timestamp + 86_400 - 60 } } } }, '24h');
  assert.match(recent, /data-metric="volume-A" data-raw="100"/, 'the old Hook A sale falls outside the 24-hour window');
});

test('reserve balances over time are drawn only from a verified reconstruction', () => {
  const points = [{ blockNumber: 2, timestamp: block(2).timestamp, funded: 5n, counter: 0n }, { blockNumber: 900, timestamp: block(900).timestamp, funded: 9n, counter: 1n }];
  const ok = renderReserveHistory({ view: view({ reserve: { verified: true, points, onchain: { funded: 9n, counter: 1n }, atBlock: 1000 } }) }, 'all');
  assert.match(ok, /data-verified="true"/);
  assert.equal((ok.match(/<svg class="chart"/g) ?? []).length, 2, 'one chart per token, never combined');
  const bad = renderReserveHistory({ view: view({ reserve: { verified: false, matches: false, points, reconstructed: { funded: 8n, counter: 1n },
    onchain: { funded: 9n, counter: 1n }, atBlock: 1000 } }) }, 'all');
  assert.match(bad, /data-verified="false"/);
  assert.match(bad, /does not equal the on-chain balance/);
  assert.doesNotMatch(bad, /<svg/);
});

test('a stale or browser-saved snapshot is shown with its block and time but is never handed to trading', () => {
  const live = { snapshot, error: null };
  assert.equal(tradableSnapshot(live), snapshot);
  assert.equal(tradableSnapshot({ snapshot, error: 'RPC down' }), null);
  const restored = { snapshot: { ...snapshot, restored: true }, error: null };
  assert.equal(tradableSnapshot(restored), null);
  assert.equal(freshness(restored, now), 'stale');
  const html = renderLive({ ...restored, history: null }, now + 5 * 60_000);
  assert.match(html, /data-status="stale" data-restored="true"/);
  assert.match(html, /snapshot saved in this browser: block 40, read 20\d\d-\d\d-\d\d \d\d:\d\d:\d\d UTC \(5 min ago\)\. It is not current and cannot be used for transactions/);
  const outage = renderLive({ snapshot, error: 'The Sepolia RPC could not return a verified snapshot. Retrying automatically.', history: null }, now + 30_000);
  assert.match(outage, /Showing the last verified snapshot: block 40/);
  assert.doesNotMatch(outage, /Funding path available/);
});

test('an oracle refusal is reported apart from chain connectivity', () => {
  const html = renderLive({ snapshot, error: null, history: null }, now);
  assert.match(html, /data-status="live"/);
  assert.match(html, /data-oracle="refused"/);
  assert.match(html, /Chain data is live/);
  const revert = Object.assign(Error('execution reverted: InsufficientSources()'), { name: 'ContractFunctionExecutionError' });
  assert.equal(oracleStatus({ status: 'rejected', reason: revert }, 1n), 'refused');
  assert.equal(oracleStatus({ status: 'rejected', reason: Object.assign(Error('fetch failed'), { name: 'HttpRequestError' }) }, 1n), 'unreadable');
  assert.equal(oracleStatus({ status: 'fulfilled', value: { validAtBlock: true, validUntil: 10n, withinHookLimit: false } }, 5n), 'uncertain');
  assert.equal(oracleStatus({ status: 'fulfilled', value: { validAtBlock: true, validUntil: 10n, withinHookLimit: true } }, 5n), 'valid');
});

test('the reader keeps connectivity failures apart from a deployment that answers differently', async () => {
  const client = { getBlockNumber: async () => 40n };
  const down = makeReader(client, Date.now, async () => { throw Object.assign(Error('HTTP request failed'), { name: 'HttpRequestError', status: 503 }); });
  await assert.rejects(down(), /RPC unavailable/);
  const wrong = makeReader(client, Date.now, async () => { throw Error('Incompatible ROUTER-02 runtime: 0x1'); });
  await assert.rejects(wrong(), /Deployment verification unavailable/);
  assert.equal(isConnectivityError(Error('pruned history unavailable')), true);
  assert.equal(isConnectivityError(Error('execution reverted')), false);
});

test('a secondary endpoint is used only if it serves this chain, anchor block and contract code', async () => {
  const endpoint = (patch = {}) => ({ id: 'x', async request({ method, params }) {
    if (method in patch) return patch[method];
    if (method === 'eth_chainId') return '0xaa36a7';
    if (method === 'eth_getBlockByNumber') return { hash: router02.verifiedAt.blockHash };
    if (method === 'eth_getCode') return '0x00';
    throw Error(method);
  } });
  assert.equal(await verifyEndpoint(endpoint()), false, 'code differs from the manifest');
  assert.equal(await verifyEndpoint(endpoint({ eth_chainId: '0x1' })), false);
  assert.equal(await verifyEndpoint(endpoint({ eth_getBlockByNumber: { hash: keccak256(toHex('fork')) } })), false);
});

test('activity: one row per transaction across chain and browser, with reasons for browser-only rows, and filters', () => {
  const chainRow = { hash: '0xaa', blockNumber: 50, timestamp: second - 100, type: 'swap', title: 'Sold pETH for pUSD',
    hook: { strategy: 'A', release: 'replacement' }, quoteId: 2n, amounts: [{ token: 'funded', amount: 1_000_000n, direction: 'in' }],
    details: [], final: true, role: 'sender', source: 'chain' };
  const otherHook = { ...chainRow, hash: '0xbb', hook: { strategy: 'B', release: 'replacement' }, blockNumber: 51, timestamp: second - 3 * 86_400 };
  const entries = new Map([
    ['0xaa', { chainId: deployment.chainId, account: alice, hash: '0xAA', block: 50n, status: 'success', label: 'Trade', source: 'saved' }],
    ['0xcc', { chainId: deployment.chainId, account: alice, hash: '0xcc', block: 52n, status: 'success', label: 'Recover an expired commitment in kind', source: 'session' }],
    ['0xdd', { chainId: deployment.chainId, account: alice, hash: '0xdd', block: 53n, status: 'revert', label: 'Trade', source: 'session' }],
    ['0xee', { chainId: deployment.chainId, account: alice, hash: '0xee', block: 2000n, status: 'success', label: 'Deposit to the shared shard', source: 'session' }],
  ]);
  const rows = mergeActivity([chainRow, otherHook], entries, alice, { indexedTo: 1000, pending: { hash: '0xff', label: 'Trade', type: 'swap' } });
  assert.equal(rows.filter(r => r.hash.toLowerCase() === '0xaa').length, 1, 'never shown twice');
  assert.deepEqual(rows.find(r => r.hash === '0xaa').sources, ['chain', 'saved']);
  assert.match(rows.find(r => r.hash === '0xcc').details[0], /emit no event/);
  assert.equal(rows.find(r => r.hash === '0xcc').type, 'recovery');
  assert.equal(rows.find(r => r.hash === '0xdd').status, 'reverted');
  assert.match(rows.find(r => r.hash === '0xee').details[0], /Newer than the indexed blocks/);
  assert.equal(rows[0].status, 'pending');
  const s = second;
  assert.deepEqual(filterActivity(rows, { hook: 'B' }, s).map(r => r.hash), ['0xbb']);
  assert.deepEqual(filterActivity(rows, { type: 'swap', hook: 'A', status: 'confirmed' }, s).map(r => r.hash), ['0xaa']);
  assert.deepEqual(filterActivity(rows, { period: '24h', type: 'swap' }, s).map(r => r.hash), ['0xff', '0xaa'], 'pending stays visible');
  assert.deepEqual(filterActivity(rows, { status: 'reverted' }, s).map(r => r.hash), ['0xdd']);
  const html = renderActivity(entries, alice, { chain: { rows: [chainRow, otherHook], coverage: { core: { complete: true, missing: [] } },
    complete: true, head: { tip: { number: 1000 } }, startBlock: 1, unreadSenders: 0 }, filters: { hook: 'A' }, nowSeconds: s });
  assert.match(html, /data-complete="true"/);
  assert.match(html, /On-chain<\/span>.*Saved in this browser · re-verified/s);
  assert.doesNotMatch(html, /data-hash="0xbb"/);
  assert.match(html, /relayer or smart account are not found/);
});

test('history labels come from both release manifests', () => {
  assert.equal(labels.hooks.length, 4);
  assert.equal(labels.shard, deployment.contracts.shard.address);
});

test('history: a fresh sync requested during another sync runs after it and sees the newer tip; recent syncs are reused', async () => {
  const { makeHistory } = await import('../history.js');
  const { sessionOnlyStore } = await import('../index-store.js');
  let tip = 12_300_000;
  let release;
  let gate = null;
  let logReads = 0;
  const header = n => ({ number: `0x${n.toString(16)}`, hash: `0x${n.toString(16).padStart(64, '0')}`, timestamp: `0x${(1_800_000_000 + n).toString(16)}` });
  const client = {
    async request({ method, params }) {
      if (method === 'eth_getBlockByNumber') {
        const tag = params[0];
        return header(tag === 'latest' ? tip : tag === 'finalized' ? tip - 64 : Number(BigInt(tag)));
      }
      if (method === 'eth_getLogs') {
        logReads++;
        if (gate) await gate;
        return [];
      }
      throw Error(method);
    },
    async readContract() { return 0n; },
  };
  let now = 1_000_000;
  const history = makeHistory({ client, store: sessionOnlyStore(), now: () => now });
  await history.sync(alice);
  assert.equal(history.state.view.head.tip.number, 12_300_000);
  gate = new Promise(r => { release = r; });
  const first = history.sync(alice);
  await new Promise(r => setTimeout(r, 10));
  tip = 12_300_010;
  const fresh = history.sync(alice, { maxAge: 0 });
  const joined = history.sync(alice, { maxAge: 30_000 });
  release();
  gate = null;
  await first;
  await joined;
  await fresh;
  assert.equal(history.state.view.head.tip.number, 12_300_010, 'the fresh request saw a head read after it was made');
  const before = logReads;
  now += 5_000;
  await history.sync(alice, { maxAge: 30_000 });
  assert.equal(logReads, before, 'a sync under 30 s old is reused');
});

test('history reset: the store is emptied first, afterClear writes before the rebuild, and what it writes survives', async () => {
  const { makeHistory, scope } = await import('../history.js');
  const { sessionOnlyStore } = await import('../index-store.js');
  const tip = 12_300_000;
  const order = [];
  const header = n => ({ number: `0x${n.toString(16)}`, hash: `0x${n.toString(16).padStart(64, '0')}`, timestamp: `0x${(1_800_000_000 + n).toString(16)}` });
  const client = {
    async request({ method, params }) {
      if (method === 'eth_getBlockByNumber') {
        if (params[0] === 'latest') order.push('rebuild');
        return header(params[0] === 'latest' ? tip : params[0] === 'finalized' ? tip - 64 : Number(BigInt(params[0])));
      }
      if (method === 'eth_getLogs') return [];
      throw Error(method);
    },
    async readContract() { return 0n; },
  };
  const store = sessionOnlyStore();
  const history = makeHistory({ client, store });
  await history.sync(alice);
  await store.putSnapshot(scope, 'overview', { reserve: { blockNumber: 1n } });
  await store.putSnapshot(scope, 'settled-commitments', ['a:1']);
  order.length = 0;
  await history.reset(alice, { afterClear: async s => {
    order.push('afterClear');
    assert.equal(await s.getSnapshot(scope, 'settled-commitments'), undefined, 'cleared before afterClear runs');
    assert.equal(await s.getSnapshot(scope, 'overview'), undefined);
    await s.putSnapshot(scope, 'overview', { reserve: { blockNumber: 2n } });
  } });
  assert.equal(order[0], 'afterClear', 'runs before the rebuild reads the chain');
  assert.ok(order.includes('rebuild'));
  assert.equal(history.state.status, 'ready');
  assert.deepEqual(await store.getSnapshot(scope, 'overview'), { reserve: { blockNumber: 2n } }, 'the re-saved snapshot is kept');
});
