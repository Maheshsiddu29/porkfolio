import assert from 'node:assert/strict';
import test from 'node:test';
import { getLive02Capital, valueLive02Reserve } from '../../../../sdk/src/live02-reads.ts';
import { deployment } from '../deployments.js';
import { freshness, isRateLimited, POLL_MS, refreshDelay } from '../read.js';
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
  assert.equal(html.match(/Funding path available/g).length, 2);
  assert.match(liveHeader(), /RC1 Replay/);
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

test('public RPC rate limiting applies a bounded backoff', () => {
  assert.equal(isRateLimited({ status: 429 }), true);
  assert.equal(isRateLimited({ code: -32005 }), true);
  assert.equal(isRateLimited(Error('offline')), false);
  assert.deepEqual([0, 1, 2, 3, 9].map(refreshDelay),
    [POLL_MS, 2 * POLL_MS, 4 * POLL_MS, 5 * POLL_MS, 5 * POLL_MS]);
});
