// Compare visible browser amounts with a separately fetched SDK snapshot and direct Cast calls at the same block.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readFile } from 'node:fs/promises';
import { createPublicClient, formatUnits, http, isAddressEqual, zeroAddress } from '../../sdk/node_modules/viem/_esm/index.js';
import { connectLive02, parseLive02Manifest } from '../../sdk/src/live02.ts';
import { getLive02Capital, getLive02Lending, getLive02Oracle, getLive02Shard, valueLive02Reserve } from '../../sdk/src/live02-reads.ts';

const endpoint = process.env.APP01_VERIFY_RPC ?? 'https://ethereum-sepolia-rpc.publicnode.com';
const cast = async (...args) => (await promisify(execFile)('cast', args)).stdout.trim();
const evidence = JSON.parse(await readFile(new URL('./browser-check.json', import.meta.url), 'utf8'));
const { desktop } = evidence;
const at = BigInt(desktop.block);
const tag = `0x${at.toString(16)}`;
const m = parseLive02Manifest();
const { shard, factory, router, adapter, hookA, hookB } = m.contracts;
const { funded, counter } = m.tokens;
const publicClient = createPublicClient({
  transport: http(endpoint, { batch: { batchSize: 8, wait: 20 }, retryCount: 1, timeout: 12000 }),
});
const pf = await connectLive02(publicClient, m, at);
const state = await getLive02Shard(pf, at);
const [capital, lending, oracle] = await Promise.all([
  getLive02Capital(pf, state), getLive02Lending(pf, at), getLive02Oracle(pf, at),
]);

const call = async (address, signature, ...args) => {
  const data = await cast('calldata', signature, ...args.map(String));
  const result = JSON.parse(await cast('rpc', '--rpc-url', endpoint, '--raw', 'eth_call',
    JSON.stringify([{ to: address, data }, tag])));
  return result.slice(2).match(/.{64}/g).map(word => BigInt(`0x${word}`));
};
const word = async (address, signature, ...args) => {
  const [result] = await call(address, signature, ...args);
  return result;
};
const direct = await Promise.all([
  word(m.poolManager.address, 'balanceOf(address,uint256)', shard.address, funded.claimId),
  word(m.poolManager.address, 'balanceOf(address,uint256)', shard.address, counter.claimId),
  word(shard.address, 'fundable()'),
  call(shard.address, 'totals()'),
  call(shard.address, 'capacityOf()'),
  word(shard.address, 'sleeve()'),
  word(factory.address, 'sleeveOf(address)', shard.address),
  word(factory.address, 'hookIdOf(address)', hookA.address),
  word(factory.address, 'hookIdOf(address)', hookB.address),
]);
const [physical0, physical1, fundable, totals, slots, sleeve, factorySleeve, idA, idB] = direct;
assert.deepEqual(totals.slice(0, 2), [physical0, physical1]);
assert.deepEqual([sleeve, factorySleeve, idA, idB], [0n, 0n, 1n, 2n]);
const [position, active, weight, paused, price, decimals0, decimals1] = await Promise.all([
  word(router.address, 'posOf(address)', shard.address),
  word(router.address, 'isActive(address)', shard.address),
  word(shard.address, 'routerWeight()'),
  word(shard.address, 'paused()'),
  call(adapter.address, 'currentReference()'),
  word(funded.address, 'decimals()'),
  word(counter.address, 'decimals()'),
]);
assert.equal(active, 1n);
assert.equal(position, pf.verifiedAt.routerPosition);
assert.equal(weight, state.router.weight);
assert.equal(paused !== 0n, state.paused);
assert.equal(totals[7], slots[1]);
assert.deepEqual([decimals0, decimals1], [BigInt(funded.decimals), BigInt(counter.decimals)]);
assert.deepEqual(price, [oracle.priceX96, oracle.uncertaintyPips, oracle.validUntil, oracle.liveSources]);
assert.ok(oracle.validAtBlock && oracle.withinHookLimit && oracle.priceX96 > 0n);
assert.ok(!paused && fundable > 0n && weight >= BigInt(m.params.minWeight));
assert.equal(desktop.text.match(/Funding path available/g)?.length, 2);
assert.equal(desktop.text.split(shard.address).length - 1, 2);

const accounts = [];
for (let slot = 1n; slot <= slots[0] && BigInt(accounts.length) < slots[1]; slot++) {
  const account = await word(shard.address, 'lpOf(uint256)', slot);
  const hex = `0x${account.toString(16).padStart(40, '0')}`;
  if (!isAddressEqual(hex, zeroAddress)) accounts.push(hex);
}
assert.equal(BigInt(accounts.length), slots[1]);
const lpStates = await Promise.all(accounts.map(account => call(shard.address, 'lpState(address)', account)));
const accountSum = i => lpStates.reduce((sum, lp) => sum + lp[i], 0n);
const [c0, c1] = [funded.address, counter.address].sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()));
const q96 = 1n << 96n;
const value = physical0 + (isAddressEqual(c0, counter.address) ? physical1 * price[0] / q96 : physical1 * q96 / price[0]);
const pairs = [
  ['A', hookA.address, desktop.poolA, m.pools.poolIdA],
  ['B', hookB.address, desktop.poolB, m.pools.poolIdB],
];
for (const [name, hook, displayed, pinned] of pairs) {
  assert.ok(desktop.text.includes(hook), name);
  const key = await cast('abi-encode', 'f(address,address,uint24,int24,address)',
    c0, c1, String(m.pools.fee), String(m.pools.tickSpacing), hook);
  assert.equal(await cast('keccak', key), pinned, name);
  assert.equal(displayed, pinned, name);
  const storageKey = await cast('abi-encode', 'f(bytes32,uint256)', pinned, '6');
  const slot0 = await word(m.poolManager.address, 'extsload(bytes32)', await cast('keccak', storageKey));
  assert.ok(slot0 & ((1n << 160n) - 1n), name);
}

const comparisons = {
  'physical-pusd': [physical0, state.physical[0], funded.decimals],
  'physical-peth': [physical1, state.physical[1], counter.decimals],
  'reserve-value': [value, valueLive02Reserve(m, state.physical, oracle), funded.decimals],
  fundable: [fundable, state.active, funded.decimals],
  committed: [accountSum(4), capital.committedFunded, funded.decimals],
  'locked-pusd': [accountSum(2), capital.lockedFunded, funded.decimals],
  'locked-peth': [accountSum(3), capital.lockedCounter, counter.decimals],
  open: [totals[6], state.openCommitments, 0],
  'lp-count': [totals[7], state.lpCount, 0],
  lent: [sleeve === 0n ? 0n : null, lending.lentCapital, funded.decimals],
  'lending-income': [sleeve === 0n ? 0n : null, lending.realizedLendingIncome, funded.decimals],
};
for (const [key, [fromCast, fromSdk, decimals]] of Object.entries(comparisons)) {
  assert.equal(fromCast, fromSdk, key);
  assert.equal(BigInt(desktop.input[key].raw), fromCast, key);
  const [whole, fraction] = formatUnits(fromCast, decimals).split('.');
  assert.equal(desktop.input[key].displayed, BigInt(whole).toLocaleString('en-US') + (fraction ? `.${fraction}` : ''), key);
}
const serialize = (_, value) => typeof value === 'bigint' ? value.toString() : value;
console.log(JSON.stringify({
  blockNumber: at, blockHash: state.hash, blockTimestamp: state.timestamp, comparisons, oracle,
  poolIds: pairs.map(([name, address, poolId]) => ({ name, address, poolId })),
  sleeve, registeredSleeve: factorySleeve, routerPosition: position, routerActive: active === 1n,
  routerWeight: weight, paused: paused !== 0n,
}, serialize, 2));
