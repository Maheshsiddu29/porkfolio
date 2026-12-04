import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { GAS, JUDGE_ALLOCATION, READY, renderReceipts, renderStart, renderWhy } from '../guide.js';
import { LPS, RECEIPTS } from '../evidence.js';

const root = new URL('../../../../', import.meta.url);
const json = path => JSON.parse(readFileSync(new URL(path, root), 'utf8'));
const account = '0x5d88922647f199240874933d538b18634ec12ca3';
const wallet = (eth, u, w, code = '0x') => ({ eth, code, funded: { balance: u }, counter: { balance: w } });
const states = html => [...html.matchAll(/data-start-step="(\d)" data-state="(\w+)"/g)].map(m => `${m[1]}:${m[2]}`);

test('onboarding without a wallet keeps every wallet step open and offers the read-only path', () => {
  const html = renderStart({ wallets: 0 });
  assert.deepEqual(states(html), ['1:done', '2:todo', '3:todo', '4:todo', '5:todo', '6:todo']);
  assert.match(html, /No browser wallet was found/);
  assert.match(html, /href="#receipts" data-path="read"/);
  assert.match(html, /no value, and cannot be\s+redeemed for USDC, ETH or anything else/);
});

test('wrong network is flagged and balances are not judged', () => {
  const html = renderStart({ wallets: 1, session: { account, chainId: 1n }, snapshot: wallet(10n ** 18n, 0n, 0n) });
  assert.deepEqual(states(html), ['1:done', '2:done', '3:warn', '4:todo', '5:todo', '6:todo']);
  assert.match(html, /on chain 1/);
});

test('a funded direct account on Sepolia completes all six steps', () => {
  const html = renderStart({ wallets: 1, session: { account, chainId: 11155111n },
    snapshot: wallet(GAS.recommended, JUDGE_ALLOCATION.funded, JUDGE_ALLOCATION.counter) });
  assert.deepEqual(states(html), ['1:done', '2:done', '3:done', '4:done', '5:done', '6:done']);
  assert.match(html, /You hold 3,000 pUSD and 1 pETH/);
  assert.match(html, /Enough pUSD/);
  assert.match(html, /Enough pETH/);
});

test('low gas, missing tokens, partial tokens and smart accounts are each explained', () => {
  const sepolia = { account, chainId: 11155111n };
  const empty = renderStart({ wallets: 1, session: sepolia, snapshot: wallet(0n, 0n, 0n) });
  assert.deepEqual(states(empty).slice(3), ['4:warn', '5:todo', '6:todo']);
  assert.match(empty, /may not cover every step/);
  assert.match(empty, /Needs 1,000 pUSD/);
  const partial = renderStart({ wallets: 1, session: sepolia, snapshot: wallet(GAS.low, READY.lpFunded - 1n, READY.traderCounter) });
  assert.deepEqual(states(partial).slice(3), ['4:done', '5:warn', '6:done']);
  assert.match(partial, /Needs 1,000 pUSD/);
  const delegated = `0xef0100${'11'.repeat(20)}`;
  assert.match(renderStart({ wallets: 1, session: sepolia, snapshot: wallet(GAS.low, 0n, 0n, delegated) }), /need a direct account/);
  // A failed wallet read is not presented as a zero balance.
  assert.deepEqual(states(renderStart({ wallets: 1, session: sepolia, snapshot: wallet(0n, 0n, 0n), readError: true })).slice(3),
    ['4:todo', '5:todo', '6:todo']);
});

test('the dashboard allocation equals the funding tool allocation', () => {
  const tool = readFileSync(new URL('script/demo01/fund_judge.py', root), 'utf8');
  const m = tool.match(/ALLOCATION = \{"pUSD": ([\d_]+) \* 10\*\*6, "pETH": ([\d_]+) \* 10\*\*18\}/);
  assert.ok(m, 'allocation line');
  assert.equal(BigInt(m[1].replaceAll('_', '')) * 10n ** 6n, JUDGE_ALLOCATION.funded);
  assert.equal(BigInt(m[2].replaceAll('_', '')) * 10n ** 18n, JUDGE_ALLOCATION.counter);
});

test('every confirmed receipt matches the recorded receipt-backed evidence', () => {
  const live02 = json('data/live02/public/execution/manifest.json').receiptBacked;
  const byHash = new Map(live02.demonstrationTransactions.map(t => [t.hash, t]));
  assert.deepEqual(LPS, { lp1: live02.accounts.lp1, lp2: live02.accounts.lp2, lp3: live02.accounts.lp3 });
  const accept = json('data/router01/acceptance/router02-acceptance.json');
  for (const r of RECEIPTS) {
    if (r.release === 'replacement') {
      const rec = json(`data/router01/acceptance/receipt-${r.hash}-primary.json`);
      assert.equal(rec.status, '0x1', r.key);
      assert.equal(Number(rec.blockNumber), r.block, r.key);
      assert.equal(Number(rec.gasUsed), r.gasUsed, r.key);
      if (r.funding) {
        const swap = accept.swaps[r.hook];
        assert.equal(swap.transactionHash, r.hash);
        assert.equal(swap.commitment[1], r.fundedRaw);
        assert.deepEqual(Object.values(r.funding), swap.fundingPartsRaw);
        // Rule X: funding parts sum to the funded pUSD and follow the LPs' 1 : 2 : 10 free balances.
        assert.equal(Object.values(r.funding).reduce((a, b) => a + b, 0), r.fundedRaw);
      }
      if (r.credited) {
        const trip = json(`data/router01/acceptance/roundtrip-${r.hash}.json`);
        for (const [k, raw] of Object.entries(r.credited)) assert.equal(trip.originalFunders[k].creditedPUSDRaw, raw, `${r.key} ${k}`);
      }
    } else {
      const t = byHash.get(r.hash);
      assert.ok(t, r.key);
      assert.equal(t.status, 1, r.key);
      assert.equal(t.blockNumber, r.block, r.key);
      assert.equal(t.gasUsed, r.gasUsed, r.key);
    }
  }
  const html = renderReceipts();
  for (const r of RECEIPTS) assert.ok(html.includes(`https://sepolia.etherscan.io/tx/${r.hash}`));
  assert.match(renderWhy(), /not enabled on Sepolia/);
  assert.match(renderWhy(), /does not guarantee/);
});
