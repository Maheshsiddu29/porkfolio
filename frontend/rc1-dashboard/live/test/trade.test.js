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
