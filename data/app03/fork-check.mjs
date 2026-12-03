// All writes are local to chain 31339. The disposable signer is generated in memory.
import assert from 'node:assert/strict';
import { createPublicClient, createWalletClient, defineChain, encodeAbiParameters, http, keccak256, toHex,
  numberToHex } from '../../sdk/node_modules/viem/_esm/index.js';
import { generatePrivateKey, privateKeyToAccount } from '../../sdk/node_modules/viem/_esm/accounts/index.js';
import { connectLive02, parseLive02Manifest } from '../../sdk/src/live02.ts';
import { encodeLive02Approval } from '../../sdk/src/live02-approvals.ts';
import { encodeLive02Trade } from '../../sdk/src/live02-transactions.ts';
import { live02Abis as abi } from '../../sdk/src/generated/live02.ts';
import { getLive02Commitment, getLive02Shard } from '../../sdk/src/live02-reads.ts';
import { commitmentStatus, proveLive02Settlement, quoteLive02Trade, validateLive02Trade, verifyLive02Trade }
  from '../../sdk/src/live02-trades.ts';
import { makeTransactionManager } from '../../frontend/rc1-dashboard/live/transaction.js';

const url = 'http://127.0.0.1:8739';
const chain = defineChain({ id: 31339, name: 'APP-03 Sepolia fork',
  nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 }, rpcUrls: { default: { http: [url] } } });
const client = createPublicClient({ chain, transport: http(url, { retryCount: 0 }), cacheTime: 0 });
assert.equal(await client.getChainId(), chain.id);
const forkBlock = 12264404n;
const anchor = await client.getBlock({ blockNumber: forkBlock });
assert.equal(anchor.hash, '0x2caa51e26d68ead4b15125d8aab6d23c072779a05f92aeb46fad10946c4df842');
const m = parseLive02Manifest();
// Reuse the public deployment verifier for pinned fork state. The wallet and transaction manager check the real local ID.
const verifier = client.extend(() => ({ getChainId: async () => m.chainId }));
const pf = { ...await connectLive02(verifier, m, forkBlock), client };
const checkpoint = await client.request({ method: 'evm_snapshot' });
const mine = () => client.request({ method: 'anvil_mine', params: ['0x1'] });
const head = () => client.getBlock({ blockTag: 'latest' });
const actor = privateKeyToAccount(generatePrivateKey());
const holder = '0xa5b709025224ba08b8efff1b0d1d28e970a34cf3';
const owner = actor.address;
const wallet = createWalletClient({ chain, account: actor, transport: http(url) });
const balances = async at => Promise.all([m.tokens.funded, m.tokens.counter].map(token =>
  client.readContract({ address: token.address, abi: abi.token, functionName: 'balanceOf',
    args: [owner], blockNumber: at })));
const balanceSlot = address => keccak256(encodeAbiParameters([{ type: 'address' }, { type: 'uint256' }], [address, 3n]));
const proof = { chainId: chain.id, forkBlock, forkBlockHash: anchor.hash, owner, trades: [], refusals: [] };
let state;
let reject = false;
let forceRevert = false;
let sent = 0;
const provider = {
  async request({ method, params }) {
    if (method === 'eth_accounts') return [owner];
    if (method === 'eth_chainId') return numberToHex(chain.id);
    assert.equal(method, 'eth_sendTransaction');
    assert.equal(await client.getChainId(), chain.id);
    const tx = params[0];
    assert.equal(tx.to, m.universalRouter.address);
    assert.equal(tx.from, owner);
    assert.equal(Number(tx.chainId), chain.id);
    if (reject) throw Object.assign(Error('Rejected in fork wallet adapter'), { code: 4001 });
    sent++;
    return wallet.sendTransaction({ to: tx.to, data: tx.data, value: BigInt(tx.value),
      gas: forceRevert ? 100_000n : BigInt(tx.gas), maxFeePerGas: BigInt(tx.maxFeePerGas),
      maxPriorityFeePerGas: BigInt(tx.maxPriorityFeePerGas) });
  },
};
const manager = makeTransactionManager({
  client, chainId: chain.id, getSession: () => ({ provider, account: owner, chainId: BigInt(chain.id), connection: 1 }),
  encode: intent => encodeLive02Trade(m, intent.order),
  validate: (account, intent, block) => validateLive02Trade(pf, account, intent, block),
  verifyEffect: (account, intent, receipt) => verifyLive02Trade(pf, account, intent, receipt),
  now: () => Number(anchor.timestamp) * 1000,
  publish(next) { state = next; },
});

async function fixtureBalance(token, amount) {
  const args = { address: token.address, abi: abi.token, functionName: 'balanceOf' };
  const start = await client.readContract({ ...args, args: [holder] });
  assert.equal(await client.readContract({ ...args, args: [owner] }), 0n);
  assert.ok(start >= amount);
  const set = (walletAddress, value) => client.request({ method: 'anvil_setStorageAt',
    params: [token.address, balanceSlot(walletAddress), toHex(value, { size: 32 })] });
  await set(holder, start - amount);
  await set(owner, amount);
  assert.equal(await client.readContract({ ...args, args: [holder] }), start - amount);
  assert.equal(await client.readContract({ ...args, args: [owner] }), amount);
}

async function approve(intent) {
  assert.equal(await client.getChainId(), chain.id);
  const { to, data } = encodeLive02Approval(m, intent);
  const hash = await wallet.sendTransaction({ to, data });
  assert.equal((await client.waitForTransactionReceipt({ hash, timeout: 20_000, pollingInterval: 100 })).status, 'success');
  return hash;
}

async function refused(name, promise, message) {
  await assert.rejects(promise, message);
  proof.refusals.push(name);
}

async function execute(selection, expect = 'success') {
  const quote = await quoteLive02Trade(pf, selection);
  const before = await balances(quote.block.number);
  await manager.prepare(quote.intent);
  assert.equal(state.status, 'ready', state.message);
  const gas = state.preview.estimate;
  await manager.submit();
  if (expect === 'rejected') {
    assert.equal(state.status, 'rejected', state.message);
    manager.dismiss();
    return;
  }
  assert.equal(state.status, 'submitted', state.message);
  await client.waitForTransactionReceipt({ hash: state.journal.hash, timeout: 20_000, pollingInterval: 100 });
  await manager.poll();
  assert.equal(state.status, 'pending', state.message);
  await mine();
  await manager.poll();
  const receipt = state.receipt;
  if (state.status !== expect && receipt) {
    console.error(JSON.stringify({ receiptStatus: receipt.status, logs: receipt.logs.map(log => [log.address, log.topics[0]]) }));
  }
  assert.equal(state.status, expect, state.message);
  const after = await balances(receipt.blockNumber);
  const reserve = await getLive02Shard(pf, receipt.blockNumber);
  const result = state.result;
  if (expect === 'success') {
    const [input, output] = selection.kind === 'recycle' ? [0, 1] : [1, 0];
    assert.equal(before[input] - after[input], result.input);
    assert.equal(after[output] - before[output], result.output);
    assert.equal(quote.reserve.physical[input] + result.input, reserve.physical[input]);
    assert.equal(quote.reserve.physical[output] - result.output, reserve.physical[output]);
    assert.deepEqual(reserve.physical, reserve.backing);
    if (selection.kind === 'recycle') {
      assert.equal(reserve.openCommitments, quote.reserve.openCommitments - 1n);
      assert.ok(result.settled?.length);
      assert.equal(result.settled.reduce((sum, lp) => sum + lp.received, 0n), result.input);
    } else {
      assert.equal(reserve.openCommitments, quote.reserve.openCommitments + 1n);
      assert.ok(result.funders?.length);
    }
  } else {
    assert.deepEqual(before, after);
    assert.deepEqual(reserve.physical, quote.reserve.physical);
    assert.equal(reserve.openCommitments, quote.reserve.openCommitments);
  }
  const transaction = await client.getTransaction({ hash: receipt.transactionHash });
  assert.equal(transaction.input, encodeLive02Trade(m, quote.intent.order).data);
  proof.trades.push({ selection, order: quote.intent.order, edge: quote.edge, estimate: gas, before, after,
    calldata: transaction.input, receipt,
    result, physicalBefore: quote.reserve.physical, physicalAfter: reserve.physical,
    openBefore: quote.reserve.openCommitments, openAfter: reserve.openCommitments });
  manager.dismiss();
  return result;
}

try {
  await client.request({ method: 'evm_setNextBlockTimestamp', params: [Number(anchor.timestamp) + 1] });
  await mine();
  await client.request({ method: 'anvil_setBalance', params: [owner, '0x8ac7230489e80000'] });
  await fixtureBalance(m.tokens.counter, 20n * 10n ** 18n);
  await fixtureBalance(m.tokens.funded, 20_000n * 10n ** 6n);
  await mine();
  proof.initial = await getLive02Shard(pf);
  assert.equal(proof.initial.openCommitments, 0n);
  const sellA = { kind: 'sellA', amount: 5n * 10n ** 17n };
  const sellB = { kind: 'sellB', amount: 2000n * 10n ** 6n };
  await refused('fundable liquidity', quoteLive02Trade(pf, { kind: 'sellB', amount: proof.initial.active + 1n }), /fundable/);
  await refused('Hook B edge cap', quoteLive02Trade(pf, { kind: 'sellB', amount: 50_000n * 10n ** 6n }), /reverted|limit/i);
  let quote = await quoteLive02Trade(pf, sellA);
  await refused('missing ERC-20 allowance', validateLive02Trade(pf, owner, quote.intent, await head()), /Approve/);
  const counterAmount = 10n * 10n ** 18n;
  const fundedAmount = 10_000n * 10n ** 6n;
  const expiry = (await head()).timestamp + 3000n;
  proof.approvalHashes = [
    await approve({ kind: 'erc20', token: 'counter', amount: counterAmount }),
    await approve({ kind: 'permit2', token: 'counter', amount: counterAmount, expiration: (await head()).timestamp }),
  ];
  await refused('expired Permit2 allowance', validateLive02Trade(pf, owner, quote.intent, await head()), /Permit2 allowance/);
  proof.approvalHashes.push(await approve({ kind: 'permit2', token: 'counter', amount: 1n, expiration: expiry }));
  await refused('insufficient Permit2 allowance', validateLive02Trade(pf, owner, quote.intent, await head()), /Permit2 allowance/);
  proof.approvalHashes.push(
    await approve({ kind: 'permit2', token: 'counter', amount: counterAmount, expiration: expiry }),
    await approve({ kind: 'erc20', token: 'funded', amount: fundedAmount }),
    await approve({ kind: 'permit2', token: 'funded', amount: fundedAmount, expiration: expiry }),
  );
  quote = await quoteLive02Trade(pf, sellA);
  await refused('changed quote', validateLive02Trade(pf, owner, { ...quote.intent, quotedOutput: quote.intent.quotedOutput * 2n },
    await head()), /Quote changed/);
  await refused('expired deadline', validateLive02Trade(pf, owner, { ...quote.intent,
    order: { ...quote.intent.order, deadline: (await head()).timestamp - 1n } }, await head()), /deadline/);
  await refused('insufficient token balance', validateLive02Trade(pf, owner,
    (await quoteLive02Trade(pf, { kind: 'sellA', amount: 21n * 10n ** 18n })).intent, await head()), /balance/);
  reject = true;
  await execute(sellA, 'rejected');
  proof.refusals.push('wallet rejected');
  reject = false;
  assert.equal(sent, 0);
  const a = await execute(sellA);
  const b = await execute(sellB);
  proof.concurrent = { a: await getLive02Commitment(pf, 'A', a.id), b: await getLive02Commitment(pf, 'B', b.id),
    reserve: await getLive02Shard(pf) };
  assert.equal(proof.concurrent.reserve.openCommitments, 2n);
  assert.equal(proof.concurrent.a.state, 2);
  assert.equal(proof.concurrent.b.state, 2);
  assert.notEqual(proof.concurrent.a.hook, proof.concurrent.b.hook);
  if (!process.argv.includes('--sales-only')) {
    await execute({ kind: 'recycle', hook: 'A', quoteId: a.id });
    assert.equal((await getLive02Commitment(pf, 'B', b.id)).state, 2);
    await execute({ kind: 'recycle', hook: 'B', quoteId: b.id });
    for (const trade of proof.trades.slice(2, 4)) {
      assert.equal(await proveLive02Settlement(pf, trade.selection.hook, trade.selection.quoteId,
        trade.receipt.transactionHash), 'Recycled');
    }
    forceRevert = true;
    await execute(sellA, 'revert');
    forceRevert = false;
    await refused('repeated recycle', quoteLive02Trade(pf, { kind: 'recycle', hook: 'A', quoteId: a.id }), /unsettled/);
    const extra = await execute(sellA);
    const open = await getLive02Commitment(pf, 'A', extra.id);
    await client.request({ method: 'evm_setNextBlockTimestamp', params: [Number(open.deadline) + 1] });
    await mine();
    const expired = await getLive02Commitment(pf, 'A', extra.id);
    assert.equal(commitmentStatus(expired.state, expired.deadline, (await head()).timestamp), 'Expired · still unsettled');
    const hash = await wallet.writeContract({ address: m.contracts.shard.address, abi: abi.shard, functionName: 'recover',
      args: [open.hook, extra.id] });
    await client.waitForTransactionReceipt({ hash, timeout: 20_000, pollingInterval: 100 });
    await mine();
    const label = await proveLive02Settlement(pf, 'A', extra.id, hash);
    assert.equal(label, 'Recovered in kind');
    proof.recovery = { hash, hook: open.hook, id: extra.id, deadline: open.deadline, label };
    await client.request({ method: 'evm_setNextBlockTimestamp', params: [Number(anchor.timestamp) + 172800] });
    await mine();
    await refused('oracle unavailable', quoteLive02Trade(pf, sellA), /Oracle/);
  }
  proof.sent = sent;
  console.log(JSON.stringify(proof, (_, value) => typeof value === 'bigint' ? value.toString() : value, 2));
} finally {
  assert.equal(await client.request({ method: 'evm_revert', params: [checkpoint] }), true);
}
