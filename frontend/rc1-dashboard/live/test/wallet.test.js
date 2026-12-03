import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import { decodeFunctionData, getAddress } from 'viem';
import { encodeLive02Approval, validateLive02Approval } from '../../../../sdk/src/live02-approvals.ts';
import { getLive02RouterAllowances } from '../../../../sdk/src/live02-reads.ts';
import { live02Abis } from '../../../../sdk/src/generated/live02.ts';
import { permit2Abi } from '../../../../sdk/src/live02.ts';
import { deployment } from '../deployments.js';
import { accountType, makeTransactionManager } from '../transaction.js';
import { approvalAmount } from '../wallet.js';
import { makeWalletSession } from '../wallet-session.js';

const chain = 11155111;
const account = getAddress('0x0000000000000000000000000000000000000011');
const other = getAddress('0x0000000000000000000000000000000000000022');
const hash = `0x${'11'.repeat(32)}`;
const replacementHash = `0x${'22'.repeat(32)}`;
const blockHash = `0x${'aa'.repeat(32)}`;
const alternateBlock = `0x${'bb'.repeat(32)}`;
const now = 1796319420000;
const intent = { kind: 'erc20', token: 'funded', amount: 7_000_001n };

class Provider extends EventEmitter {
  account = account;
  chainId = '0xaa36a7';
  calls = [];
  send = async () => hash;

  async request({ method, params }) {
    this.calls.push(method);
    if (method === 'eth_requestAccounts' || method === 'eth_accounts') return this.account ? [this.account] : [];
    if (method === 'eth_chainId') return this.chainId;
    if (method === 'wallet_switchEthereumChain') this.chainId = params[0].chainId;
    if (method === 'eth_sendTransaction') return this.send(params[0]);
  }
}

function setup(restored) {
  const provider = new Provider();
  const expected = encodeLive02Approval(deployment, intent);
  const head = { number: 40n, timestamp: BigInt(now / 1000), hash: blockHash, baseFeePerGas: 10n, transactions: [] };
  const mined = { status: 'success', transactionHash: hash, blockNumber: 40n, blockHash, gasUsed: 41_007n };
  const chainState = { code: '0x', balance: 10_000_000n, rpcChain: chain, effect: true, rpcUp: true, tip: 40n, nonce: 0,
    tx: { type: 'eip1559', from: account, to: expected.to, input: expected.data, value: 0n, nonce: 3, hash, blockHash } };
  const missing = (name) => { throw Object.assign(Error('missing'), { name }); };
  const client = {
    getChainId: async () => chainState.rpcChain,
    getBlock: async ({ blockNumber }) => ({
      ...head, number: blockNumber ?? head.number,
      transactions: blockNumber === chainState.replacementBlock ? [chainState.replacement] : [],
    }),
    getBlockNumber: async () => {
      if (!chainState.rpcUp) throw Error('offline');
      return chainState.tip;
    },
    getBalance: async () => chainState.balance,
    getCode: async () => chainState.code,
    estimateFeesPerGas: async () => ({ maxFeePerGas: 22n, maxPriorityFeePerGas: 2n }),
    estimateGas: async () => 41_000n,
    call: async () => ({}),
    getTransaction: async () => chainState.tx ?? missing('TransactionNotFoundError'),
    getTransactionReceipt: async ({ hash: queried }) => (queried === replacementHash
      ? chainState.replacementReceipt : chainState.receipt) ?? missing('TransactionReceiptNotFoundError'),
    getTransactionCount: async () => chainState.nonce,
  };
  let timestamp = now;
  let selection = { account, provider, chainId: BigInt(chain), connection: 1 };
  const statuses = [];
  let job;
  const manager = makeTransactionManager({ client, chainId: chain, getSession: () => selection,
    encode: (input) => encodeLive02Approval(deployment, input), validate: async () => {},
    verifyEffect: async () => chainState.effect, publish: status => statuses.push(status),
    now: () => timestamp, save: value => { job = value; }, restored });
  return { manager, statuses, last: () => statuses.at(-1), provider, head, mined, chainState,
    job: () => job, travel: (ms) => { timestamp += ms; }, context: next => { selection = { ...selection, ...next }; } };
}

test('connect, explicit switch, account changes, disconnect and silent reconnect request no transaction or signature', async () => {
  const provider = new Provider();
  provider.chainId = '0x1';
  const states = [];
  let remembered;
  const session = makeWalletSession({ chainId: chain, remember: key => { remembered = key; },
    onChange: state => states.push(state) });
  const connector = { provider, key: 'io.metamask', name: 'MetaMask' };
  await session.connect(connector, true);
  assert.equal(states.at(-1).chainId, 1n);
  assert.equal(remembered, connector.key);
  await session.switchNetwork();
  assert.equal(states.at(-1).chainId, BigInt(chain));
  provider.account = other;
  provider.emit('accountsChanged', [other]);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(states.at(-1).account, other);
  session.disconnect();
  assert.equal(remembered, null);
  assert.deepEqual(states.at(-1), {});
  assert.equal(provider.listenerCount('accountsChanged'), 0);
  await session.connect(connector, false);
  assert.equal(states.at(-1).account, other);
  assert.equal(provider.calls.filter(method => method === 'eth_requestAccounts').length, 1);
  assert.ok(provider.calls.every(method => ['eth_accounts', 'eth_requestAccounts', 'eth_chainId', 'wallet_switchEthereumChain'].includes(method)));
  provider.account = null;
  provider.emit('accountsChanged', []);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(states.at(-1), {});
});

test('bounded raw amount and pinned spender and token encoded separately for both approvals', () => {
  const erc20 = encodeLive02Approval(deployment, intent);
  assert.equal(erc20.to, deployment.tokens.funded.address);
  assert.deepEqual(decodeFunctionData({ abi: live02Abis.token, data: erc20.data }).args,
    [getAddress(deployment.permit2.address), intent.amount]);
  const permit = encodeLive02Approval(deployment, { ...intent, kind: 'permit2', token: 'counter', expiration: 1_800_000_000n });
  assert.equal(permit.to, deployment.permit2.address);
  assert.deepEqual(decodeFunctionData({ abi: permit2Abi, data: permit.data }).args,
    [getAddress(deployment.tokens.counter.address), getAddress(deployment.universalRouter.address), intent.amount, 1_800_000_000]);
  assert.equal(approvalAmount('2.272942921196593689', 18), 2272942921196593689n);
  assert.throws(() => approvalAmount('0.0000001', 6), /decimal places/);
  for (const amount of [0n, -1n, 1n << 256n]) assert.throws(() => encodeLive02Approval(deployment, { ...intent, amount }), /positive amount/);
  assert.throws(() => encodeLive02Approval(deployment, { ...intent, token: other }), /Unsupported/);
});

test('Permit2 allowance is bounded by its upstream allowance and expires after the recorded second', async () => {
  const client = { async readContract(options) {
    assert.equal(options.blockNumber, 99n);
    return options.address === deployment.permit2.address ? [99n, 1000, 5] : 30n;
  } };
  const read = timestamp => getLive02RouterAllowances(client, deployment, account, deployment.tokens.counter.address, 99n, timestamp);
  assert.equal((await read(1000n)).permit2ToRouter.effectiveAmount, 30n);
  assert.equal((await read(1001n)).permit2ToRouter.effectiveAmount, 0n);
  await assert.rejects(validateLive02Approval({ getBlock: async () => ({ hash: alternateBlock }),
    getCode: async () => '0x' }, deployment, account, intent, { number: 99n }), /verify LIVE-02 approval contracts/);
});

test('preflight fails closed on wrong account, chain, stale data, insufficient ETH, and delegated accounts', async () => {
  for (const [alter, expected] of [
    [s => { s.provider.account = other; }, /account or network changed/],
    [s => { s.provider.chainId = '0x1'; }, /account or network changed/],
    [s => { s.chainState.rpcChain = 1; }, /RPC network differs/],
    [s => { s.travel(121_000); }, /Chain data is stale/],
    [s => { s.chainState.balance = 1n; }, /Insufficient native ETH/],
    [s => { s.chainState.code = `0xef0100${'11'.repeat(20)}`; }, /Smart accounts/],
  ]) {
    const s = setup();
    alter(s);
    await s.manager.prepare(intent);
    assert.equal(s.last().status, 'error');
    assert.match(s.last().message, expected);
    assert.ok(!s.provider.calls.includes('eth_sendTransaction'));
  }
  assert.equal(accountType('0x1234'), 'contract');
  assert.equal(accountType(`0xef0100${'11'.repeat(20)}`), 'delegated');
});

test('user rejection is explicit and concurrent submissions make one wallet request', async () => {
  const s = setup();
  s.provider.send = async request => {
    assert.equal(request.to, deployment.tokens.funded.address);
    assert.equal(request.chainId, '0xaa36a7');
    throw Object.assign(Error('rejected'), { code: 4001 });
  };
  await s.manager.prepare(intent);
  assert.deepEqual(s.statuses.map(state => state.status), ['preparing', 'simulating', 'ready']);
  await Promise.all([s.manager.submit(), s.manager.submit()]);
  assert.equal(s.last().status, 'rejected');
  assert.equal(s.provider.calls.filter(method => method === 'eth_sendTransaction').length, 1);
  assert.equal(s.job(), null);
  await s.manager.prepare(intent);
  s.context({ connection: 2 });
  await s.manager.submit();
  assert.match(s.last().message, /account or network changed/);
});

test('receipt needs confirmations and reconciled effect, tracks revert and invalidates a reorganization', async () => {
  const s = setup();
  await s.manager.prepare(intent);
  await s.manager.submit();
  assert.equal(s.last().status, 'submitted');
  await s.manager.poll();
  assert.equal(s.last().status, 'pending');
  s.chainState.receipt = { ...s.mined, blockNumber: 41n };
  await s.manager.poll();
  assert.equal(s.last().status, 'pending');
  s.chainState.receipt = s.mined;
  await s.manager.poll();
  assert.equal(s.last().status, 'pending');
  s.chainState.tip = 41n;
  s.chainState.effect = false;
  await s.manager.poll();
  assert.equal(s.last().status, 'unknown');
  s.chainState.effect = true;
  await s.manager.poll();
  assert.equal(s.last().status, 'success');
  assert.equal(s.last().receipt.gasUsed, 41_007n);
  s.head.hash = alternateBlock;
  await s.manager.poll();
  assert.equal(s.last().status, 'reorg');
  s.chainState.tx.blockHash = alternateBlock;
  s.chainState.receipt = { ...s.mined, blockHash: alternateBlock, status: 'reverted' };
  await s.manager.poll();
  assert.equal(s.last().status, 'revert');
});

test('changed calldata, EIP-7702 type, wrapper destination and sender code are held for review', async () => {
  for (const mutation of [{ to: other }, { input: '0x' }, { type: 'eip7702', authorizationList: [{}] }, { value: 1n }]) {
    const s = setup({ hash, account, intent, fromBlock: 40n, submittedAt: now });
    s.chainState.tip = 41n;
    s.chainState.receipt = s.mined;
    Object.assign(s.chainState.tx, mutation);
    await s.manager.poll();
    assert.equal(s.last().status, 'unknown');
    assert.match(s.last().message, /cannot be matched/);
  }
  const s = setup({ hash, account, intent, fromBlock: 40n, submittedAt: now });
  s.chainState.tip = 41n;
  s.chainState.receipt = s.mined;
  s.chainState.code = `0xef0100${'11'.repeat(20)}`;
  await s.manager.poll();
  assert.equal(s.last().status, 'unknown');
});

test('replacement or cancellation uses observed sender and nonce, and skips any success claim', async () => {
  for (const cancelled of [true, false]) {
    const s = setup({ hash, account, intent, fromBlock: 40n, nonce: 3, submittedAt: now });
    s.chainState.tip = 42n;
    s.chainState.tx = undefined;
    s.chainState.nonce = 4;
    s.chainState.replacementBlock = 41n;
    s.chainState.replacement = { hash: replacementHash, from: account, nonce: 3,
      to: cancelled ? account : other, value: 0n, input: '0x' };
    s.chainState.replacementReceipt = { ...s.mined, transactionHash: replacementHash, blockNumber: 41n };
    await s.manager.poll();
    assert.equal(s.last().status, cancelled ? 'cancelled' : 'replaced');
    assert.equal(s.last().journal.replacement.hash, replacementHash);
  }
});

test('missing and ambiguous wallet submissions stay unresolved across retries and reloads', async () => {
  const s = setup();
  s.provider.send = async () => { throw Error('transport stopped'); };
  await s.manager.prepare(intent);
  await s.manager.submit();
  assert.equal(s.last().status, 'unknown');
  assert.equal(s.job().hash, undefined);
  const restored = setup(s.job());
  await restored.manager.prepare(intent);
  await restored.manager.submit();
  assert.equal(restored.last().status, 'unknown');
  assert.equal(restored.provider.calls.length, 0);
  const pending = setup({ hash, account, intent, fromBlock: 40n, submittedAt: now });
  pending.chainState.rpcUp = false;
  await pending.manager.poll();
  assert.match(pending.last().message, /RPC is unavailable/);
  pending.chainState.rpcUp = true;
  pending.chainState.tx = undefined;
  pending.travel(121_000);
  await pending.manager.poll();
  assert.match(pending.last().message, /No canonical receipt/);
  assert.equal(pending.last().journal.hash, hash);
});
