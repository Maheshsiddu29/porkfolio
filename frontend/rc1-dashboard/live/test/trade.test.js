import assert from 'node:assert/strict';
import test from 'node:test';
import { commitmentStatus, live02MaximumPayment, live02TradeBounds } from '../../../../sdk/src/live02-trades.ts';
import { live02PoolKey, poolId } from '../../../../sdk/src/live02.ts';
import { deployment } from '../deployments.js';
import { renderTradeQuote, renderTradeResult } from '../trade.js';

test('50 bps rounds bounds inward at raw token precision', () => {
  assert.deepEqual(live02TradeBounds(1n, 50n), { min: 1n, max: 1n });
  assert.deepEqual(live02TradeBounds(201n, 50n), { min: 200n, max: 202n });
  assert.deepEqual(live02TradeBounds(2_000_000_000n, 0n), { min: 2_000_000_000n, max: 2_000_000_000n });
  assert.throws(() => live02TradeBounds(1n, 501n), /basis points/);
  assert.throws(() => live02TradeBounds(0n, 50n), /zero/);
});

test('hook-specific sale and recycle limits keep the correct input asset', () => {
  assert.equal(live02MaximumPayment({ kind: 'sellA', counterIn: 500_000_000_000_000_000n }), 500_000_000_000_000_000n);
  assert.equal(live02MaximumPayment({ kind: 'sellB', maxCounterIn: 1_300_000_000_000_000_000n }), 1_300_000_000_000_000_000n);
  assert.equal(live02MaximumPayment({ kind: 'recycle', maxFundedIn: 2_000_000_001n }), 2_000_000_001n);
});

test('expiry and a cleared commitment do not assert settlement', () => {
  assert.equal(commitmentStatus(2, 100n, 100n), 'Open · filled');
  assert.equal(commitmentStatus(2, 100n, 101n), 'Expired · still unsettled');
  assert.equal(commitmentStatus(0, 0n, 101n), 'No open commitment · settlement unverified');
});

test('review and result render distinct trade units, a scoped commitment and unavailable LP parts', () => {
  const key = live02PoolKey(deployment, 'B');
  const reserve = { active: 9_000_000n, physical: [12_000_000n, 3_000_000_000_000_000_000n], openCommitments: 2n };
  const deadline = 1_796_322_500n;
  const intent = {
    order: { kind: 'sellB', fundedOut: 6_000_001n, maxCounterIn: 4_000_000_000_000_000n, deadline },
    quotedInput: 3_999_999_999_999_999n, quotedOutput: 6_000_001n, bps: 50n,
  };
  const quote = renderTradeQuote({ intent, block: { number: 10n }, oracle: { uncertaintyPips: 2205n }, reserve,
    edge: 19n, hook: 'B', address: key.hooks, pool: poolId(key) });
  assert.match(quote, /Exact output<\/dt><dd>6\.000001 pUSD/);
  assert.match(quote, /Maximum payment<\/dt><dd>0\.004 pETH/);
  assert.match(quote, /0\.5% \(50 bps\)/);
  const result = renderTradeResult({ hook: 'B', address: key.hooks, pool: poolId(key), id: 2n, status: 'open',
    reserve, input: intent.quotedInput, output: intent.quotedOutput, funders: null }, 10n);
  assert.match(result, /Hook B · #2 · Open · awaiting settlement/);
  assert.match(result, /Per-LP amounts could not be verified/);
  assert.ok(!result.includes(' credited'));
});

test('new trades use the replacement release and legacy hooks only settle existing commitments', async () => {
  const { parseStrategy, releaseRow } = await import('../trade.js');
  assert.deepEqual(parseStrategy('sellA'), { release: 'replacement', kind: 'sellA', recycle: false });
  assert.deepEqual(parseStrategy('legacy-recycleB'), { release: 'legacy', kind: 'recycleB', recycle: true });
  assert.throws(() => parseStrategy('legacy-sellA'), /only settle existing commitments/);
  assert.match(releaseRow('replacement', 'A'), /Replacement · registry ID 3/);
  assert.match(releaseRow('legacy', 'B'), /Legacy · registry ID 2/);
  assert.equal(releaseRow(undefined, 'A'), '');
});

test('journal encoding keeps each trade on its own release pool', async () => {
  const { encodeIntent, intentRelease } = await import('../wallet.js');
  const { releases } = await import('../deployments.js');
  const order = { kind: 'recycle', hook: 'A', quoteId: 3n, counterOut: 1n, maxFundedIn: 2n, deadline: 1_796_400_000n };
  // A journal saved before releases existed has no release field and was a legacy trade.
  assert.equal(intentRelease({ kind: 'trade', order }), 'legacy');
  assert.throws(() => intentRelease({ kind: 'trade', order, release: 'other' }), /Unknown release/);
  const legacyKey = live02PoolKey(releases.legacy, 'A');
  const nextKey = live02PoolKey(releases.replacement, 'A');
  const legacyData = encodeIntent({ kind: 'trade', order }).data.toLowerCase();
  const nextData = encodeIntent({ kind: 'trade', order, release: 'replacement' }).data.toLowerCase();
  assert.ok(legacyData.includes(legacyKey.hooks.slice(2).toLowerCase()));
  assert.ok(!legacyData.includes(nextKey.hooks.slice(2).toLowerCase()));
  assert.ok(nextData.includes(nextKey.hooks.slice(2).toLowerCase()));
});

test('recovery and lapse appear only after the checked block passes the deadline', async () => {
  const { recoveryAction } = await import('../trade.js');
  const session = { account: '0x0000000000000000000000000000000000000011', chainId: 11155111n };
  const base = { hook: 'B', release: 'replacement', block: { timestamp: 1_000n } };
  assert.equal(recoveryAction({ ...base, leg: { state: 2, deadline: 1_000n, quoteId: 1n } }, { session, state: 'idle' }), '');
  const recover = recoveryAction({ ...base, leg: { state: 2, deadline: 999n, quoteId: 1n } }, { session, state: 'idle' });
  assert.match(recover, /data-trade-settle="recover"/);
  assert.match(recover, /data-release="replacement" data-hook="B" data-quote="1"/);
  assert.doesNotMatch(recover, /disabled/);
  const lapse = recoveryAction({ ...base, leg: { state: 1, deadline: 999n, quoteId: 2n } }, { session: {}, state: 'idle' });
  assert.match(lapse, /data-trade-settle="lapse"/);
  assert.match(lapse, /disabled/);
  assert.equal(recoveryAction({ ...base, leg: { state: 0, deadline: 1n, quoteId: 3n } }, { session, state: 'idle' }), '');
});
