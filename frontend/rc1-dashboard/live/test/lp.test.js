import assert from 'node:assert/strict';
import test from 'node:test';
import { duration, renderLp } from '../lp.js';

const t0 = 1_796_274_720n;
const position = {
  index: 1n, freeFunded: 9_727_777_762n, freeCounter: 174_841_763_220_136_926n, lockedFunded: 0n, lockedCounter: 0n,
  exposedFunded: 0n, lotFloor: 5n,
  deposits: [{ blockNumber: 12261152n, transactionHash: `0x${'83'.repeat(32)}`, depositedAt: t0, funded: 10_000_000_000n, counter: 0n }],
};
const lp = { position, blockNumber: 100n, timestamp: t0 + 77_000n,
  withdrawal: { instant: { funded: 239_394_797n, counter: 4_302_751_313_128_924n } } };

test('countdown follows the latest block timestamp, not the device clock', () => {
  const at = renderLp(lp, { blockNumber: 101n, timestamp: t0 + 86_399n });
  assert.match(at, /Countdowns as of block 101/);
  assert.match(at, /<td data-label="Remaining">1 s<\/td>/);
  assert.match(at, /Partially withdrawable now/);
  assert.match(at, /unexpired deposit lots hold a value floor/);
  assert.match(at, /Instant redeem at block 100/);
  const mature = renderLp(lp, { blockNumber: 102n, timestamp: t0 + 86_400n });
  assert.match(mature, /tag-ok">Mature/);
  assert.match(mature, /All lots mature<\/dt><dd>Now/);
  // An older wallet block never rewinds the eligibility snapshot.
  assert.match(renderLp(lp, { blockNumber: 1n, timestamp: t0 }), /Countdowns as of block 100/);
});

test('no position, loading and read errors stay distinct', () => {
  assert.match(renderLp(undefined), /Reading LP maturity/);
  assert.match(renderLp({ error: true }), /unavailable/);
  assert.match(renderLp({ ...lp, position: { ...position, index: 0n } }), /no LP position/);
  assert.equal(duration(0n), '0 s');
  assert.equal(duration(90_061n), '1 d 1 h 1 min 1 s');
});

test('withdrawal percentages convert exactly to ppm and refuse out-of-range input', async () => {
  const { percentToPpm } = await import('../lp.js');
  assert.equal(percentToPpm('100'), 1_000_000n);
  assert.equal(percentToPpm('0.0001'), 1n);
  assert.equal(percentToPpm('12.5'), 125_000n);
  assert.throws(() => percentToPpm('0'), /0\.0001% to 100%/);
  assert.throws(() => percentToPpm('100.0001'), /0\.0001% to 100%/);
  assert.throws(() => percentToPpm('1.23456'), /four decimal/);
  assert.throws(() => percentToPpm('-1'), /four decimal/);
});

test('the deposit plan marks finished, next and pending steps', async () => {
  const { depositPlan } = await import('../lp.js');
  assert.deepEqual(depositPlan({ action: 'mint-claims' }).map(s => s.status), ['done', 'next', 'pending', 'pending']);
  assert.deepEqual(depositPlan({ action: 'deposit' }).map(s => s.status), ['done', 'done', 'done', 'next']);
  assert.deepEqual(depositPlan(null).map(s => s.status), ['done', 'done', 'done', 'done']);
});

test('LP reviews show the exact action, simulated payout and confirmed lot maturity', async () => {
  const { renderLpRows, encodeIntent } = await import('../wallet.js');
  const { releases } = await import('../deployments.js');
  const owner = '0x0000000000000000000000000000000000000011';
  const redeem = renderLpRows({ kind: 'lp', action: 'redeem', owner, fraction: 250_000n, release: 'replacement' },
    { preview: { funded: 1_500_000n, counter: 2n * 10n ** 15n } });
  assert.match(redeem, /Withdraw from the shared shard/);
  assert.match(redeem, /<dd>25%<\/dd>/);
  assert.match(redeem, /1\.5 pUSD · 0\.002 pETH as claims/);
  const deposit = renderLpRows({ kind: 'lp', action: 'deposit', owner, fundedAmount: 1_500_000_000n, counterAmount: 0n },
    { maturesAt: 1_796_400_000n }, { action: 'deposit', depositedAt: 1_796_313_600n, maturesAt: 1_796_400_000n });
  assert.match(deposit, /1,?500 pUSD · 0 pETH/);
  assert.match(deposit, /New lot matures/);
  const recover = renderLpRows({ kind: 'lp', action: 'recover', owner, release: 'legacy', hook: 'A', quoteId: 4n },
    { leg: { deadline: 1_796_300_000n } }, { action: 'recover', funders: 3n });
  assert.match(recover, /Legacy Hook A · #4/);
  assert.match(recover, /3 original funder/);
  const legacyRecover = encodeIntent({ kind: 'lp', action: 'recover', owner, release: 'legacy', hook: 'A', quoteId: 4n });
  assert.ok(legacyRecover.data.toLowerCase().includes(releases.legacy.contracts.hookA.address.slice(2).toLowerCase()));
  assert.equal(legacyRecover.to, releases.legacy.contracts.shard.address);
});
