import assert from 'node:assert/strict';
import test from 'node:test';
import { getLive02Capital, valueLive02Reserve } from '../../../../sdk/src/live02-reads.ts';
import { readFileSync } from 'node:fs';
import { defaultRelease, deployment, publicRpc, releases, router02, secondaryRpc } from '../deployments.js';
import { freshness, isRateLimited, makeClient, POLL_MS, refreshDelay } from '../read.js';
import { liveHeader, renderLive } from '../view.js';

const second = 1_796_317_800n;
const now = Number(second) * 1000;
const q96 = 1n << 96n;
const snapshot = {
  reserve: {
    blockNumber: 40n, timestamp: second, physical: [126450089411n, 2272942921196593689n],
    active: 113805080469n, openCommitments: 2n, lpCount: 3n, paused: false,
    router: { active: true, weight: 113805080469n },
  },
  oracle: { priceX96: 127561687222274931268n, validUntil: second + 1000n, validAtBlock: true,
    withinHookLimit: true, uncertaintyPips: 2205n },
  lending: { enabled: false, lentCapital: 0n, realizedLendingIncome: 0n },
  capital: { committedFunded: 2787144049n, lockedFunded: 8000000n, lockedCounter: 9n },
  deploymentVerifiedAt: { blockNumber: 40n },
  refreshedAt: now,
};

test('live values retain the exact 6 and 18 decimal amounts and render the shared reserve once', () => {
  const html = renderLive({ snapshot }, now);
  assert.equal(html.match(/data-metric="physical-pusd"/g).length, 1);
  assert.match(html, /126,450\.089411/);
  assert.match(html, /2\.272942921196593689/);
  assert.match(html, /data-metric="fundable" data-raw="113805080469"/);
  assert.match(html, /data-metric="committed" data-raw="2787144049"/);
  assert.match(html, /data-metric="locked-pusd" data-raw="8000000"/);
  assert.match(html, /data-metric="locked-peth" data-raw="9"/);
  assert.match(html, /data-metric="lending-income" data-raw="0"/);
  assert.match(html, /Testnet-equivalent value/);
  assert.match(html, new RegExp(deployment.pools.poolIdA));
  assert.match(html, new RegExp(deployment.pools.poolIdB));
  // Once per hook card and once in the network snapshot.
  assert.equal(html.match(/Funding path available/g).length, 3);
  assert.deepEqual([...liveHeader().matchAll(/<a href="#(\w+)">/g)].map(m => m[1]),
    ['overview', 'trade', 'liquidity', 'activity']);
});

test('oracle mid uses raw sorted v4 currency units, with flooring in either direction', () => {
  const physical = [10_000_000n, 3n];
  const oracle = { priceX96: 2n * q96, validAtBlock: true, withinHookLimit: true };
  assert.equal(valueLive02Reserve(deployment, physical, oracle), 10_000_006n);
  const reversed = { ...deployment, tokens: { funded: deployment.tokens.counter, counter: deployment.tokens.funded } };
  assert.equal(valueLive02Reserve(reversed, physical, oracle), 10_000_001n);
  assert.equal(valueLive02Reserve(deployment, physical, { ...oracle, withinHookLimit: false }), null);
});

test('capital enumerates occupied slots including vacancies and sums only exposure and queue locks', async () => {
  const occupants = ['0x0000000000000000000000000000000000000001', '0x0000000000000000000000000000000000000002'];
  const blockNumber = 40n;
  const pf = { manifest: deployment, client: { async readContract(p) {
    assert.equal(p.blockNumber, blockNumber);
    if (p.functionName === 'lpOf') {
      return p.args[0] === 2n ? '0x0000000000000000000000000000000000000000' : occupants[p.args[0] === 1n ? 0 : 1];
    }
    assert.equal(p.functionName, 'lpState');
    return p.args[0] === occupants[0] ? [20n, 9n, 1n, 2n, 7n, false] : [400n, 90n, 4n, 8n, 21n, true];
  } } };
  assert.deepEqual(await getLive02Capital(pf, { blockNumber, slots: { limit: 3n, used: 2n } }),
    { committedFunded: 28n, lockedFunded: 5n, lockedCounter: 10n, blockNumber });
  await assert.rejects(getLive02Capital(pf, { blockNumber, slots: { limit: 3n, used: 1n } }), /do not reconcile/);
});

test('oracle failure or expiry leaves backing, capital and lending visible', () => {
  for (const oracle of [null, { ...snapshot.oracle, validUntil: second - 1n }]) {
    const html = renderLive({ snapshot: { ...snapshot, oracle } }, now);
    assert.match(html, /data-status="live"/);
    assert.match(html, /data-metric="physical-peth"/);
    assert.match(html, /data-metric="lent" data-raw="0"/);
    assert.match(html, /Pricing unavailable/);
    assert.doesNotMatch(html, /data-metric="reserve-value"/);
  }
});

test('loading, verification unavailable and stale snapshots remain distinct without recorded fallbacks', () => {
  assert.match(renderLive({}, now), /data-status="loading"/);
  const failed = renderLive({ error: 'RPC unavailable' }, now);
  assert.match(failed, /data-status="unavailable"/);
  assert.doesNotMatch(failed, /data-metric="physical-pusd"|data-metric="lending-income"/);
  const previous = renderLive({ snapshot, error: 'RPC unavailable' }, now);
  assert.match(previous, /data-status="stale"/);
  assert.match(previous, /data-metric="physical-pusd"/);
  assert.doesNotMatch(previous, /Funding path available|data-metric="reserve-value"/);
  assert.equal(freshness({ snapshot }, now + 121 * 1000), 'stale');
  const oldHead = { ...snapshot, refreshedAt: now + 121 * 1000 };
  assert.equal(freshness({ snapshot: oldHead }, oldHead.refreshedAt), 'stale');
  const updatedHead = renderLive({ snapshot: { ...snapshot, capital: null, lending: null } }, now);
  assert.doesNotMatch(updatedHead, /data-metric="committed"|data-metric="lent"/);
});

test('hosted reads stay on public Sepolia; new trades use the accepted replacement and legacy stays pinned', () => {
  assert.equal(deployment.chainId, 11155111);
  assert.equal(deployment.network, 'ethereum-sepolia-demo');
  assert.equal(defaultRelease, 'replacement');
  assert.equal(router02.acceptance.status, 'passed');
  assert.equal(deployment.contracts.router.address, '0x2E6B4F69Ee5b02d0E49F0b6baC9d8f4f7d7891Ab');
  assert.equal(deployment.contracts.hookA.address, '0x2bA6917A877C01081023003f1fFB64443D364888');
  assert.equal(deployment.contracts.hookB.address, '0x1a898E6626E6123BA48d97c0567a1984A773C888');
  assert.equal(releases.legacy.contracts.router.address, '0x27E50cFb75CF66eA57623814efeA0a824123fD1c');
  assert.equal(releases.legacy.contracts.hookA.address, '0xcac2f07af4687660513483ef4dF6AD38611f4888');
  assert.equal(releases.legacy.contracts.hookB.address, '0x586768A703150915cf8065f0fCb21f9978750888');
  assert.equal(deployment.contracts.shard.address, releases.legacy.contracts.shard.address);
  const rpc = new URL(publicRpc);
  assert.equal(rpc.href, 'https://ethereum-sepolia-rpc.publicnode.com/');
  const client = makeClient();
  assert.equal(client.chain.id, 11155111);
  assert.equal(client.rpcActive(), 'ethereum-sepolia-rpc.publicnode.com', 'reads start on the public primary');
  assert.deepEqual(client.chain.rpcUrls.default.http, [publicRpc]);
  for (const url of [publicRpc, secondaryRpc]) {
    const u = new URL(url);
    assert.deepEqual([u.protocol, u.username, u.password, u.search], ['https:', '', '', ''], 'credential-free public endpoints');
  }
  assert.equal(rpc.username, '');
  assert.equal(rpc.password, '');
  assert.equal(rpc.search, '');
  const source = readFileSync(new URL('../deployments.js', import.meta.url), 'utf8');
  assert.match(source, /ethereum-sepolia-rpc\.publicnode\.com/);
  assert.doesNotMatch(source, /import\.meta\.env|process\.env|VITE_|infura|alchemy|quiknode/i);
});

test('the overview shows replacement hooks for new trades and a separate legacy settlement panel', () => {
  const html = renderLive({ snapshot, error: null }, now);
  assert.match(html, /Replacement release/);
  assert.match(html, /registry ID 3/);
  assert.match(html, /registry ID 4/);
  assert.match(html, new RegExp(router02.replacement.pools.poolIdA));
  assert.match(html, /id="legacy"/);
  assert.match(html, new RegExp(`data-legacy-pool="A">${router02.legacy.pools.poolIdA}`));
  assert.match(html, /Legacy Hook B · registry ID 2/);
});

test('public RPC rate limiting applies a bounded backoff', () => {
  assert.equal(isRateLimited({ status: 429 }), true);
  assert.equal(isRateLimited({ code: -32005 }), true);
  assert.equal(isRateLimited(Error('offline')), false);
  assert.deepEqual([0, 1, 2, 3, 9].map(refreshDelay),
    [POLL_MS, 2 * POLL_MS, 4 * POLL_MS, 5 * POLL_MS, 5 * POLL_MS]);
});

test('the app links to the website and docs only when the build knows the website origin', async () => {
  const { resolveWebsiteUrl, siteLinks } = await import('../site-links.js');
  const { liveHeader, liveFooterLinks } = await import('../view.js');
  assert.equal(resolveWebsiteUrl(undefined, false), 'http://127.0.0.1:4175/');
  assert.equal(resolveWebsiteUrl('', true), null);
  assert.equal(resolveWebsiteUrl('https://porkfolio.example/app?x=1#y', true), 'https://porkfolio.example/app/');
  for (const bad of ['javascript:alert(1)', 'https://user:pass@example.com/', 'not a url']) assert.throws(() => resolveWebsiteUrl(bad, true));
  assert.deepEqual(siteLinks(null), []);
  assert.match(liveHeader('https://porkfolio.example/'), /<a class="docs-link" href="https:\/\/porkfolio\.example\/docs\/">Docs<\/a>/);
  assert.doesNotMatch(liveHeader(null), /docs-link/);
  assert.equal(liveFooterLinks(null), '');
  assert.match(liveFooterLinks('https://porkfolio.example/'), /docs\/sdk\/">Developers<\/a>.*>Website<\/a>/);
});
