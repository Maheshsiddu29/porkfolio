import assert from 'node:assert/strict';
import test from 'node:test';
import { knownCommitments, observeReceipt, verifiedTrading, walletEntries } from '../activity.js';

const alice = '0x1111';
const bob = '0x2222';
function trade(hash, release, status, account = alice) {
  return { status: 'success', journal: { hash, account, intent: { kind: 'trade', release,
    order: { kind: status === 'open' ? 'sellA' : 'recycle' } } },
  receipt: { blockNumber: 42n }, result: { id: 1n, hook: 'A', status } };
}

test('receipt history scopes the ID by hook and release, deduplicates polls and retracts invalidated receipts', () => {
  const entries = new Map();
  const sale = trade('tx1', 'replacement', 'open');
  observeReceipt(entries, { ...sale, status: 'pending' });
  assert.equal(entries.size, 0);
  observeReceipt(entries, sale);
  observeReceipt(entries, sale);
  observeReceipt(entries, trade('tx2', 'legacy', 'open'));
  const recycle = trade('tx3', 'replacement', 'recycled', bob);
  recycle.result.settled = [{ lp: alice, received: 103n, funded: 100n }];
  observeReceipt(entries, recycle);
  assert.equal(walletEntries(entries, alice).length, 2);
  assert.equal(walletEntries(entries, null).length, 0);
  assert.deepEqual(knownCommitments(entries, alice).map(e => e.release), ['legacy']);
  assert.deepEqual(verifiedTrading(entries, alice), { proceeds: 103n, earnings: 3n, count: 1 });
  assert.equal(verifiedTrading(entries, bob), null);
  observeReceipt(entries, { ...recycle, status: 'reorg' });
  assert.equal(knownCommitments(entries, alice).length, 2);
  assert.equal(verifiedTrading(entries, alice), null);
});

test('a reverted recovery appears in Activity and leaves its funded commitment open', () => {
  const entries = new Map();
  observeReceipt(entries, trade('tx1', 'legacy', 'open'));
  const recovery = { status: 'revert', journal: { hash: 'tx2', account: alice,
    intent: { kind: 'lp', action: 'recover', release: 'legacy', hook: 'A', quoteId: 1n } }, receipt: { blockNumber: 43n } };
  observeReceipt(entries, recovery);
  assert.equal(walletEntries(entries, alice)[0].status, 'revert');
  assert.equal(knownCommitments(entries, alice).length, 1);
  observeReceipt(entries, { ...recovery, status: 'success', result: { action: 'recover' } });
  assert.equal(knownCommitments(entries, alice).length, 0);
});
