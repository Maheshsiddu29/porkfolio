import assert from 'node:assert/strict';
import test from 'node:test';
import { planLive02Deposit } from '../../../../sdk/src/live02-lp-portfolio.ts';
import { blockClock, depositProgress, draftKey, duration, loadDraft, renderCapital, renderLp, renderWithdrawSummary, saveDraft,
  withdrawExplanation } from '../lp.js';

const USD = 1_000_000n;
const ETH = 10n ** 18n;
const t0 = 1_796_274_720n;
const owner = '0x0000000000000000000000000000000000000011';
const tx = n => `0x${String(n).repeat(64).slice(0, 64)}`;

/** A portfolio in the shape getLive02LpPortfolio returns; every field the view reads is present. */
function portfolio(over = {}) {
  const lots = over.lots ?? [{ blockNumber: 12261152n, transactionHash: tx(8), depositedAt: t0, funded: 10_000n * USD, counter: 0n,
    maturesAt: t0 + 86_400n, mature: false, remaining: 0n }];
  const instant = 'instant' in over ? over.instant : { funded: 239n * USD, counter: 4n * ETH / 1000n };
  const unlocked = over.unlocked ?? { funded: 9_727n * USD, counter: 174n * ETH / 1000n };
  const committed = over.committed ?? 0n;
  const base = {
    lp: owner, block: { number: 100n, hash: tx(1), timestamp: t0 + 77_000n },
    position: { index: 1n, freeFunded: unlocked.funded, freeCounter: unlocked.counter, lockedFunded: 0n, lockedCounter: 0n,
      exposedFunded: committed, lotFloor: 5n * 10n ** 27n, owed: [0n, 0n], ...over.position },
    wallet: { eth: ETH / 10n },
    capital: { funded: { unlocked: unlocked.funded, queuedExit: 0n, committed, owed: 0n, total: unlocked.funded + committed },
      counter: { unlocked: unlocked.counter, queuedExit: 0n, owed: 0n, total: unlocked.counter } },
    withdrawal: { status: 'partially-withdrawable', reasons: ['unexpired-lots'], instant, unlocked, simulationError: null,
      maturityRestricted: instant ? { funded: unlocked.funded - instant.funded, counter: unlocked.counter - instant.counter } : { funded: 0n, counter: 0n },
      ...over.withdrawal },
    lots: { lots, verified: true, floor: 5n * 10n ** 27n, nextMaturityAt: t0 + 86_400n },
    exposures: { items: [], verified: true, complete: true, committed, ...over.exposures },
    history: { fromBlock: 12259313n, toBlock: 100n, complete: true, gaps: [], requests: 4, deposits: [], payouts: [],
      deposited: { funded: 0n, counter: 0n }, paid: { funded: 0n, counter: 0n }, ...over.history },
    settlement: over.settlement ?? { status: 'verified', net: { funded: 0n, counter: 0n } },
    valuation: over.valuation ?? { status: 'reference-invalid', oracle: null, position: null, free: null, withdrawable: null, committedInKind: null },
  };
  return base;
}

test('countdown follows the latest block timestamp, not the device clock', () => {
  const lp = portfolio();
  const at = renderLp(lp, { blockNumber: 101n, timestamp: t0 + 86_399n });
  assert.match(at, /Countdowns as of block 101/);
  assert.match(at, /<td data-label="Remaining">1 s<\/td>/);
  assert.match(at, /Partially withdrawable now/);
  assert.match(at, /deposits younger than 24 hours of block time hold a value floor/);
  assert.match(at, /Instant redeem at block 100/);
  const mature = renderLp(lp, { blockNumber: 102n, timestamp: t0 + 86_400n });
  assert.match(mature, /tag-ok">Mature/);
  assert.match(mature, /All lots mature<\/dt><dd>Now/);
  // An older wallet block never rewinds the snapshot's block time.
  assert.match(renderLp(lp, { blockNumber: 1n, timestamp: t0 }), /Countdowns as of block 100/);
  assert.deepEqual(blockClock(lp, { blockNumber: 1n, timestamp: t0 }, null), { blockNumber: 100n, timestamp: t0 + 77_000n });
});

test('no position, loading and read errors stay distinct', () => {
  assert.match(renderLp(undefined), /Reading LP maturity/);
  assert.match(renderLp({ error: true }), /unavailable/);
  const fresh = portfolio({ position: { index: 0n }, unlocked: { funded: 0n, counter: 0n }, lots: [], instant: null,
    withdrawal: { status: 'no-position', reasons: [] } });
  assert.match(renderLp(fresh), /no LP position/);
  assert.match(renderLp(fresh), /data-lp-state="new"/);
  assert.equal(duration(0n), '0 s');
  assert.equal(duration(90_061n), '1 d 1 h 1 min 1 s');
  // A failed refresh keeps the last verified snapshot, says which block it is, and keeps the reason under Details.
  const stale = renderLp(portfolio(), null, { stale: 'HTTP request failed. Status: 503' });
  assert.match(stale, /Showing the last verified snapshot, block 100/);
  assert.match(stale, /Sepolia could not be reached/);
  assert.match(stale, /<code>HTTP request failed\. Status: 503<\/code>/);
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

const wallet = (over = {}) => ({
  funded: { balance: 5_000n * USD, gatewayAllowance: 0n, claims: 0n, claimAllowance: 0n, claimGatewayAllowance: 0n, ...over.funded },
  counter: { balance: ETH, gatewayAllowance: 0n, claims: 0n, claimAllowance: 0n, claimGatewayAllowance: 0n, ...over.counter },
});
const states = rows => rows.map(r => `${r.action}:${r.status}`);

// The guide is rebuilt from wallet state after every receipt, reload or reconnection. Steps confirmed in this flow stay
// visible as done even when the chain no longer needs them (a mint spends the ERC-20 allowance it used).
test('the guided deposit marks finished, next and pending steps after an interruption at each step', () => {
  const amount = 1_500n * USD;
  const plan = w => planLive02Deposit(owner, w, amount, 0n, 10n ** 27n);
  assert.deepEqual(states(depositProgress(plan(wallet()))),
    ['approve-gateway:next', 'mint-claims:pending', 'approve-claims:pending', 'deposit:pending', 'verify:pending']);
  const approved = { 'approve-gateway:funded': { hash: tx(2), amount: amount.toString() } };
  assert.deepEqual(states(depositProgress(plan(wallet({ funded: { gatewayAllowance: amount } })), approved)),
    ['approve-gateway:done', 'mint-claims:next', 'approve-claims:pending', 'deposit:pending', 'verify:pending']);
  const minted = { ...approved, 'mint-claims:funded': { hash: tx(3), amount: amount.toString() } };
  assert.deepEqual(states(depositProgress(plan(wallet({ funded: { claims: amount } })), minted)),
    ['approve-gateway:done', 'mint-claims:done', 'approve-claims:next', 'deposit:pending', 'verify:pending']);
  // Without this browser's record (another device), the chain alone still gives the correct next step.
  assert.deepEqual(states(depositProgress(plan(wallet({ funded: { claims: amount, claimAllowance: amount } })))),
    ['approve-claims:ready', 'deposit:next', 'verify:pending']);
  const deposited = { hash: tx(4), block: '120' };
  assert.deepEqual(states(depositProgress(plan(wallet()), minted, deposited, false)),
    ['approve-gateway:done', 'mint-claims:done', 'deposit:done', 'verify:next']);
  assert.equal(depositProgress(plan(wallet()), minted, deposited, true).at(-1).status, 'done');
  // Existing claims mean no mint; an existing allowance is "already in place", not a request.
  const reuse = depositProgress(planLive02Deposit(owner, wallet({ funded: { claims: amount, claimAllowance: amount } }), amount, 0n, 10n ** 27n));
  assert.equal(reuse.some(r => r.action === 'mint-claims'), false);
  assert.equal(depositProgress(planLive02Deposit(owner, wallet(), 0n, 0n, 10n ** 27n)).length, 0);
});

test('LP reviews show the exact action, simulated payout and confirmed lot maturity', async () => {
  const { renderLpRows, encodeIntent } = await import('../wallet.js');
  const { releases } = await import('../deployments.js');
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

// ------------------------------------------------------------------ portfolio figures

test('capital parts add up to the position and the maturity hold is drawn separately, never added', () => {
  const p = portfolio({ committed: 400n * USD, unlocked: { funded: 1_100n * USD, counter: 0n },
    instant: { funded: 600n * USD, counter: 0n } });
  const html = renderCapital(p);
  assert.match(html, /pUSD <b>1,500 pUSD<\/b>/, 'unlocked + committed');
  assert.match(html, /Unlocked\s*<b>1,100 pUSD<\/b> <small>73\.33%<\/small>/);
  assert.match(html, /Committed to open trades\s*<b>400 pUSD<\/b> <small>26\.66%<\/small>/);
  assert.match(html, /Held by maturity <b>500 pUSD<\/b> <small>part of Unlocked, not added<\/small>/);
  assert.match(html, /aria-label="Of the unlocked pUSD: 600 withdrawable now, 500 held by maturity"/);
  assert.doesNotMatch(html.split('data-token="counter"')[1], /Committed/, 'commitments are pUSD only');
  assert.match(html, /No pETH in the reserve/);
});

test('pUSD and pETH are combined only at a valid oracle reference, never at the admission reference', () => {
  const stale = renderLp(portfolio());
  assert.match(stale, /Combined value unavailable/);
  assert.match(stale, /price reference at this block is out of date or too uncertain/);
  assert.match(stale, /not a market price/);
  const priced = renderLp(portfolio({ valuation: { status: 'priced', position: 10_000n * USD,
    oracle: { uncertaintyPips: 12n, validUntil: t0 + 80_000n }, free: null, withdrawable: null, committedInKind: null } }));
  assert.match(priced, /Worth <span title="10,000 pUSD">10,000 pUSD<\/span> at the oracle reference/);
  assert.match(priced, /oracle reference mid of block 100 \(uncertainty 12 pips/);
  const unread = renderLp(portfolio({ valuation: { status: 'reference-unavailable', position: null } }));
  assert.match(unread, /price reference could not be read/);
});

test('earnings separate the verified settlement result, valuation changes, lending and research', () => {
  const negative = renderLp(portfolio({ settlement: { status: 'verified', net: { funded: -510n * USD, counter: 6n * ETH / 100n } } }));
  assert.match(negative, /data-settlement>−510 pUSD · \+0\.06 pETH/);
  assert.match(negative, /recovered in kind: pUSD exchanged for pETH, not necessarily a loss/);
  assert.match(negative, /Net over blocks 12,259,313–100/);
  assert.match(negative, /Change in market value<\/dt><dd>Not computed/);
  assert.match(negative, /Lending income<\/dt><dd>None <small>Lending is inactive/);
  assert.match(negative, /Research results<\/dt><dd>Not realized/);
  const partial = renderLp(portfolio({ settlement: { status: 'incomplete', net: null },
    history: { complete: false, gaps: [{ fromBlock: 12_260_000n, toBlock: 12_260_124n }] } }));
  assert.match(partial, /Trading settlement result<\/dt><dd>Not shown/);
  assert.match(partial, /blocks 12,260,000–12,260,124/);
  assert.doesNotMatch(partial, /data-settlement/);
});

test('multiple deposits show their own maturities and progress; exposures add up or say what is missing', () => {
  const lots = [
    { blockNumber: 10n, transactionHash: tx(5), depositedAt: t0 - 90_000n, funded: 1_500n * USD, counter: 0n, maturesAt: t0 - 3_600n },
    { blockNumber: 90n, transactionHash: tx(6), depositedAt: t0 + 7_200n, funded: 0n, counter: ETH / 2n, maturesAt: t0 + 93_600n },
  ];
  const deadline = t0 + 77_100n;
  const exposure = { hookAddress: '0x2bA6917A877C01081023003f1fFB64443D364888', release: 'replacement', hook: 'A', quoteId: 9n,
    state: 'filled', deadline, part: 300n * USD, inKind: { funded: 0n, counter: ETH / 10n } };
  const p = portfolio({ lots, committed: 300n * USD, exposures: { items: [exposure], verified: true, committed: 300n * USD } });
  const html = renderLp(p, null, { ready: true });
  assert.match(html, /data-lot="0x6{64}" data-mature="false"/);
  assert.match(html, /data-lot="0x5{64}" data-mature="true"/);
  assert.match(html, /<td data-label="Remaining">4 h 36 min 40 s<\/td>/, '93,600 s lot at block time 77,000 s after t0');
  assert.match(html, /Next maturity<\/span><span class="stat-value">4 h 36 min 40 s/);
  assert.match(html, /These parts add up to your committed 300 pUSD/);
  assert.match(html, /In kind now: 0\.1 pETH/);
  assert.doesNotMatch(html, /data-lp-settle/, 'not recoverable before its deadline');
  const late = renderLp(p, { blockNumber: 101n, timestamp: deadline + 1n }, { ready: true });
  assert.match(late, /data-lp-settle="recover" data-release="replacement" data-hook="A"/);
  const short = renderLp(portfolio({ committed: 400n * USD, exposures: { items: [exposure], verified: false, committed: 400n * USD } }));
  assert.match(short, /Only 300 pUSD of the committed 400 pUSD could be matched/);
});

test('the withdraw panel separates eligible, maturity-held and committed capital and explains each limit', () => {
  const at = { timestamp: t0 + 77_000n };
  const p = portfolio({ committed: 400n * USD, unlocked: { funded: 1_100n * USD, counter: 0n }, instant: { funded: 0n, counter: 0n },
    withdrawal: { status: 'not-withdrawable', reasons: ['unexpired-lots', 'open-commitments'] } });
  const summary = renderWithdrawSummary(p, at);
  assert.match(summary, /Free balance<\/dt><dd>1,100 pUSD · 0 pETH/);
  assert.match(summary, /Eligible to withdraw now<\/dt><dd><b>0 pUSD · 0 pETH<\/b>/);
  assert.match(summary, /Held by maturity<\/dt><dd>1,100 pUSD · 0 pETH<small>part of the free balance/);
  assert.match(summary, /Unavailable: funds open trades<\/dt><dd>400 pUSD/);
  assert.match(summary, /your balance is 0\.1 ETH/);
  const why = withdrawExplanation(p, at);
  assert.match(why, /^Nothing can be withdrawn yet\./);
  assert.match(why, /hold a value floor until/);
  assert.match(why, /400 pUSD funds open trades/);
  assert.equal(withdrawExplanation(portfolio({ withdrawal: { status: 'withdrawable', reasons: [] } }), at), '');
  const failed = withdrawExplanation(portfolio({ instant: null, withdrawal: { status: 'no-position', simulationError: 'execution reverted: Unbacked' } }), at);
  assert.match(failed, /could not simulate a withdrawal/);
  assert.match(failed, /<code>Withdrawal simulation failed: execution reverted: Unbacked<\/code>/);
});

test('an unfinished deposit is stored per chain and account, and malformed records are ignored', () => {
  const store = new Map();
  const storage = { getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, v), removeItem: k => store.delete(k) };
  const draft = { funded: '1500', counter: '0', done: { 'approve-gateway:funded': { hash: tx(2), amount: 1_500n * USD } }, deposit: null };
  saveDraft(storage, 11155111, owner.toUpperCase().replace('0X', '0x'), draft);
  assert.equal(draftKey(11155111, owner), `porkfolio-lp-deposit-v1:11155111:${owner}`);
  assert.deepEqual(loadDraft(storage, 11155111, owner).done['approve-gateway:funded'].amount, '1500000000');
  assert.equal(loadDraft(storage, 11155111, '0x0000000000000000000000000000000000000022'), null, 'another wallet sees nothing');
  assert.equal(loadDraft(storage, 1, owner), null, 'another chain sees nothing');
  store.set(draftKey(11155111, owner), '{"funded":15}');
  assert.equal(loadDraft(storage, 11155111, owner), null);
  saveDraft(storage, 11155111, owner, null);
  assert.equal(store.size, 0);
  const broken = { getItem: () => { throw Error('denied'); }, setItem: () => { throw Error('denied'); }, removeItem() {} };
  assert.equal(loadDraft(broken, 11155111, owner), null);
  assert.doesNotThrow(() => saveDraft(broken, 11155111, owner, draft));
});

// A transaction restored after a reload must rejoin the panel that started it; recovery and lapse stay on the Wallet page.
test('restored LP transactions map to their guided panel', async () => {
  const { LP_FLOW } = await import('../wallet.js');
  const { LP_ACTION_LABEL } = await import('../../../../sdk/src/live02-lp.ts');
  assert.deepEqual(Object.keys(LP_ACTION_LABEL).filter(a => !LP_FLOW[a]).sort(), ['lapse', 'recover']);
  assert.deepEqual(['approve-gateway', 'mint-claims', 'approve-claims', 'deposit'].map(a => LP_FLOW[a]), ['deposit', 'deposit', 'deposit', 'deposit']);
  assert.equal(LP_FLOW.redeem, 'withdraw');
  assert.deepEqual([LP_FLOW['approve-claims-gateway'], LP_FLOW['redeem-claims']], ['claims', 'claims']);
});
