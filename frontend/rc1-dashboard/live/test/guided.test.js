import assert from 'node:assert/strict';
import test from 'node:test';
import { activityKey, loadActivity, observeReceipt, reconcileActivity, renderActivity, saveActivity, walletEntries } from '../activity.js';
import { renderCommitmentCards, secondsLeft } from '../commitments.js';
import { guidePlan, guideProgress, renderGuide } from '../guided.js';
import { plainMessage, renderMessage } from '../messages.js';
import { deployment, releases } from '../deployments.js';

// ------------------------------------------------------------------ guided approvals
const now = 1_800_000_000n;
const quote = (deadline = now + 120n) => ({ block: { timestamp: now, number: 1n },
  intent: { order: { kind: 'sellA', counterIn: 500n, minFundedOut: 1n, deadline } } });
const wallet = (balance, erc20, amount, expiration) =>
  ({ counter: { balance, erc20ToPermit2: erc20, permit2ToRouter: { amount, expiration } }, funded: { balance: 0n, erc20ToPermit2: 0n, permit2ToRouter: { amount: 0n, expiration: 0n } } });
const guide = (q, w, extra = {}) => renderGuide({ quote: q, plan: w ? guidePlan(q, w) : null, connected: true, readError: false,
  tx: { status: 'idle' }, guided: false, done: new Set(), txView: '', now, ...extra });
const states = html => [...html.matchAll(/data-step="(\w+)" data-state="(\w+)"/g)].map(m => `${m[1]}:${m[2]}`);

test('missing allowances show the token approval first, for the exact maximum payment', () => {
  const html = guide(quote(), wallet(10_000n, 0n, 0n, 0n));
  assert.deepEqual(states(html), ['erc20:current', 'permit2:next', 'review:next', 'confirm:next']);
  assert.match(html, /data-guide-step="erc20">Approve pETH</);
  assert.match(html, /Exact amount \(raw\)<\/dt><dd>500</);
  assert.doesNotMatch(html, /data-trade-review/);
});

test('a partial allowance skips the approved step; an expired authorization is asked for again', () => {
  const partial = guide(quote(), wallet(10_000n, 500n, 0n, 0n));
  assert.deepEqual(states(partial), ['erc20:skipped', 'permit2:current', 'review:next', 'confirm:next']);
  assert.match(partial, /data-guide-step="permit2">Authorize trading</);
  const expired = guidePlan(quote(), wallet(10_000n, 500n, 10n ** 20n, now + 119n));
  assert.deepEqual(expired.reasons, ['router-allowance-expired']);
});

test('sufficient allowances go straight to Review swap; a done step is shown as done', () => {
  const html = guide(quote(), wallet(10_000n, 500n, 500n, now + 900n), { done: new Set(['erc20']) });
  assert.deepEqual(states(html), ['erc20:done', 'permit2:skipped', 'review:current', 'confirm:next']);
  assert.match(html, /data-trade-review>Review swap</);
});

test('balance, connection, stale quotes and RPC failures block the flow with a plain explanation', () => {
  assert.match(guide(quote(), wallet(499n, 0n, 0n, 0n)), /does not hold enough pETH/);
  assert.doesNotMatch(guide(quote(), wallet(499n, 0n, 0n, 0n)), /data-guide-step/);
  assert.match(guide(quote(), wallet(1n, 0n, 0n, 0n), { connected: false }), /Connect a Sepolia wallet/);
  assert.match(guide(quote(now), wallet(10_000n, 0n, 0n, 0n)), /quote expired/i);
  assert.match(guide(quote(), null, { readError: true }), /could not be reached/);
});

// The guide renders the existing transaction review inline; signing remains an explicit button press.
test('an in-flight guided request shows the transaction review and a rejection in plain words', () => {
  const tx = { status: 'rejected', message: 'The wallet rejected the transaction.', preview: { intent: { kind: 'permit2' } } };
  const html = guide(quote(), wallet(10_000n, 500n, 0n, 0n), { tx, guided: true, txView: '<h3>User rejected</h3>' });
  assert.match(html, /You declined the request in your wallet\. Nothing was sent\./);
  assert.match(html, /<h3>User rejected<\/h3>/);
  const confirming = guideProgress(guidePlan(quote(), wallet(10_000n, 500n, 500n, now + 900n)),
    { status: 'ready', preview: { intent: { kind: 'trade' } } }, new Set());
  assert.deepEqual(confirming.map(s => s.state), ['skipped', 'skipped', 'done', 'current']);
});

test('SDK and wallet errors are translated without losing the original text', () => {
  assert.match(plainMessage('Oracle reference is stale or uncertain.'), /price feed is out of date/);
  assert.match(plainMessage('Quote changed outside the reviewed bounds. Get a new quote and review it again.'), /slippage/);
  assert.match(plainMessage('The transaction deadline has expired. Get a new quote.'), /quote expired/);
  assert.match(plainMessage('Insufficient pETH balance for the reviewed maximum payment.'), /does not hold enough/);
  assert.match(plainMessage('Set the pETH Permit2 allowance through the trade deadline in Wallet first.'), /approval is missing or has expired/);
  assert.match(plainMessage('HTTP request failed. Status: 429 rate limit'), /could not be reached/);
  assert.equal(plainMessage('Something new'), 'Something new');
  assert.match(renderMessage('Oracle reference is unavailable.'), /<details class="inline-details"><summary>Details<\/summary><code>Oracle reference is unavailable\.<\/code>/);
});

// ------------------------------------------------------------------ commitment cards
const { replacement, legacy } = releases;
const snapshot = { number: 100n, hash: '0x01', timestamp: now };
function item(release, hook, quoteId, status, extra = {}) {
  const hookAddress = releases[release].contracts[hook === 'A' ? 'hookA' : 'hookB'].address;
  return { key: `11155111:${hookAddress.toLowerCase()}:${quoteId}`, chainId: 11155111, release, hook, hookAddress, quoteId, status,
    opened: { transactionHash: `0x${'ab'.repeat(32)}`, blockNumber: 90n, blockHash: '0x02', timestamp: now - 100n, confirmations: 11n,
      fundedOut: 771_232_340n, counterIn: 5n * 10n ** 17n },
    commitment: status === 'unverified' ? null : { state: status === 'settled' ? 0 : 2, funded: 1n, counterInventory: 1n, funders: 3n,
      deadline: status === 'open' ? now + 300n : now - 10n },
    settlement: null, error: status === 'unverified' ? 'execution reverted' : null, ...extra };
}
const discovered = (items, complete = true) => ({ at: 0, result: { complete, gaps: complete ? [] : [{ fromBlock: 1n, toBlock: 2n }],
  reorged: 0, unreadSenders: 0, unreadBlocks: 0, fromBlock: 1n, toBlock: 100n, snapshotBlock: snapshot, items } });

test('identical quote IDs on different hooks and releases render as separate cards with their own actions', () => {
  const items = [item('replacement', 'A', 2n, 'open'), item('replacement', 'B', 2n, 'expired'), item('legacy', 'A', 2n, 'expired')];
  const html = renderCommitmentCards(discovered(items), { ready: true, now: 0 });
  assert.equal([...html.matchAll(/data-commitment="/g)].length, 3);
  assert.match(html, /data-lookup="replacement\/A\/2"/);
  assert.match(html, /data-lookup="replacement\/B\/2"/);
  assert.match(html, /data-trade-settle="recover" data-release="legacy" data-hook="A"\s+data-quote="2"/);
  assert.match(html, /earlier release/);
  assert.match(html, /0\.5 pETH → 771\.23234 pUSD/);
  assert.match(html, /aria-label="Paid 0\.5 pETH for 771\.23234 pUSD"/);
  assert.match(html, /About 5 min left/);
});

test('settled commitments are collapsed and say how they settled; unknown state offers no action', () => {
  const items = [item('replacement', 'A', 1n, 'settled', { settlement: { kind: 'recycled', transactionHash: `0x${'cd'.repeat(32)}`, blockNumber: 95n } }),
    item('legacy', 'B', 1n, 'settled', { settlement: { kind: 'cleared' } }), item('replacement', 'B', 3n, 'unverified')];
  const html = renderCommitmentCards(discovered(items), { ready: true, now: 0 });
  assert.match(html, /<summary>Settled \(2\)<\/summary>/);
  assert.match(html, />Recycled</);
  assert.match(html, /Recovered or released \(no event records which\)/);
  assert.match(html, /Status unknown/);
  assert.doesNotMatch(html.split('id="settled-commitments"')[0], /data-lookup="replacement\/B\/3"/);
});

test('cards disable actions while the wallet is busy and report an incomplete search', () => {
  const html = renderCommitmentCards(discovered([item('replacement', 'A', 4n, 'open')], false), { ready: false, now: 0 });
  assert.match(html, /data-lookup="replacement\/A\/4" disabled/);
  assert.match(html, /The search is incomplete/);
  assert.match(renderCommitmentCards({ loading: false, error: 'rate limit' }), /could not be loaded \(rate limit\)/);
  assert.equal(secondsLeft(item('replacement', 'A', 1n, 'open'), snapshot, 400), 0n);
});

// ------------------------------------------------------------------ persistent activity
const alice = '0x00000000000000000000000000000000000000a1';
const bob = '0x00000000000000000000000000000000000000b2';
const hash = n => `0x${n.toString(16).padStart(64, '0')}`;
function storage() {
  const map = new Map();
  return { getItem: k => map.get(k) ?? null, setItem: (k, v) => map.set(k, v), map };
}
function receipt(entries, n, account, status = 'success') {
  return observeReceipt(entries, { status, journal: { hash: hash(n), account, intent: { kind: 'trade', release: 'replacement', order: { kind: 'sellA' } } },
    receipt: { blockNumber: BigInt(n), blockHash: hash(1000 + n) }, result: { id: BigInt(n), hook: 'A', status: 'open' } });
}

test('saved activity is scoped by chain and wallet and survives a reload', () => {
  const store = storage();
  const entries = new Map();
  receipt(entries, 1, alice);
  receipt(entries, 2, bob);
  saveActivity(store, deployment.chainId, alice, entries);
  saveActivity(store, deployment.chainId, bob, entries);
  assert.ok(store.map.has(activityKey(deployment.chainId, alice)));
  const reloaded = loadActivity(store, deployment.chainId, alice);
  assert.deepEqual(reloaded.map(r => r.hash), [hash(1)]);
  assert.equal(reloaded[0].block, 1n, 'bigints round-trip');
  assert.deepEqual(loadActivity(store, deployment.chainId, bob).map(r => r.hash), [hash(2)], 'switching wallets loads only that wallet');
  assert.deepEqual(loadActivity(store, 1, alice), [], 'another chain sees nothing');
  store.setItem(activityKey(deployment.chainId, alice), '{broken');
  assert.deepEqual(loadActivity(store, deployment.chainId, alice), []);
});

// A record is shown again only if the chain still has that receipt, in a canonical block, with the same status and sender.
test('reloaded records are re-verified; missing, replaced, mismatched or unreachable ones are not shown', async () => {
  const records = [1, 2, 3, 4, 5].map(n => ({ chainId: deployment.chainId, hash: hash(n), account: alice, block: BigInt(n), status: 'success', label: 'Trade' }));
  const client = {
    getTransactionReceipt: async ({ hash: h }) => {
      if (h === hash(2)) throw Object.assign(Error('no receipt'), { name: 'TransactionReceiptNotFoundError' });
      if (h === hash(5)) throw Error('fetch failed');
      return { blockNumber: 7n, blockHash: h === hash(3) ? '0xstale' : '0xgood', status: 'success' };
    },
    getBlock: async () => ({ hash: '0xgood' }),
    getTransaction: async ({ hash: h }) => ({ from: h === hash(4) ? bob : alice }),
  };
  const checked = await reconcileActivity(client, records, alice);
  assert.deepEqual(checked.map(r => r.verification), ['verified', 'not-found', 'reorged', 'mismatch', 'unavailable']);
  assert.equal(checked[0].source, 'saved');
  const entries = new Map([[checked[0].hash, checked[0]]]);
  receipt(entries, 9, alice);
  const html = renderActivity(entries, alice, { unverified: checked.slice(1),
    discovery: { result: { complete: true, gaps: [], fromBlock: 1n, toBlock: 9n, items: [] } } });
  assert.match(html, /Saved in this browser · re-verified/);
  assert.match(html, /This session/);
  assert.match(html, /4 saved transactions could not be re-verified/);
  assert.match(html, /Your commitments/, 'discovered commitment status stays a separate section');
  assert.match(html, /Trades sent through another account or relayer are not included/);
  assert.deepEqual(walletEntries(entries, alice).map(e => e.block), [9n, 7n], 're-verified records take the receipt block');
});

test('an incomplete on-chain search is never presented as complete', () => {
  const html = renderActivity(new Map(), alice, { discovery: { result: { complete: false, gaps: [{}], reorged: 0, unreadSenders: 0, unreadBlocks: 0,
    fromBlock: 1n, toBlock: 9n, items: [] } } });
  assert.match(html, /data-complete="false"/);
  assert.match(html, /1 block range could not be read/);
  assert.match(renderActivity(new Map(), alice, { discovery: { error: 'timeout' } }), /on-chain search is unavailable/);
  const outage = renderActivity(new Map(), alice, { unverified: [{ verification: 'unavailable' }, { verification: 'unavailable' }] });
  assert.match(outage, /2 saved transactions could not be re-verified\s+\(the network could not be reached/);
  assert.doesNotMatch(outage, /No transactions from this browser/, 'unchecked records are not described as no history');
});

// ------------------------------------------------------------------ optional bounded spending cap
test('exact approvals stay the default; a custom cap is explicit, bounded and says which allowance expires', () => {
  const w = wallet(10_000n, 0n, 0n, 0n);
  const exact = guide(quote(), w);
  assert.match(exact, /value="exact" checked/);
  assert.match(exact, /This exact amount covers this trade's maximum payment/);
  assert.match(exact, /Expires<\/dt><dd>Never: an ERC-20 allowance has no expiry/);
  const plan = guidePlan(quote(), w, 3_000n);
  assert.deepEqual(plan.steps.map(s => s.amount), [3_000n, 3_000n]);
  const custom = renderGuide({ quote: quote(), plan, connected: true, readError: false, tx: { status: 'idle' }, guided: false,
    done: new Set(), txView: '', now, cap: { mode: 'custom', input: '0.000000000000003' } });
  assert.match(custom, /Spending cap \(raw\)<\/dt><dd>3000/);
  assert.match(custom, /This token allowance does not expire/);
  assert.match(custom, new RegExp(`Spender</dt><dd>Permit2 · <span class="mono">${deployment.permit2.address}`));
  assert.doesNotMatch(custom, /unlimited/i);
  const authorize = renderGuide({ quote: quote(), plan: guidePlan(quote(), wallet(10_000n, 3_000n, 0n, 0n), 3_000n), connected: true,
    readError: false, tx: { status: 'idle' }, guided: false, done: new Set(), txView: '', now, cap: { mode: 'custom', input: 'x' } });
  assert.match(authorize, /Only this authorization expires; the token allowance to Permit2 stays as it is/);
  assert.match(authorize, /Expires<\/dt><dd>2027-01-15 08:30:00 UTC|Expires<\/dt><dd>\d{4}-\d\d-\d\d/);
  // Over the balance or under the payment: no approval is offered until the cap is fixed.
  const tooBig = guidePlan(quote(), w, 10_001n);
  assert.match(tooBig.capError, /cannot exceed your wallet balance/);
  assert.deepEqual(tooBig.steps.map(s => s.amount), [500n, 500n], 'falls back to the exact plan');
  const blocked = renderGuide({ quote: quote(), plan: tooBig, connected: true, readError: false, tx: { status: 'idle' }, guided: false,
    done: new Set(), txView: '', now, cap: { mode: 'custom', input: '1' } });
  assert.match(blocked, /data-guide-step="erc20" disabled/);
  assert.match(guidePlan(quote(), w, 499n).capError, /must cover/);
});
