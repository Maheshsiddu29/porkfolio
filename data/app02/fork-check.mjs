// Send approvals only on the pinned loopback fork, from a disposable in-memory account.
import assert from 'node:assert/strict';
import { createPublicClient, createWalletClient, defineChain, http } from '../../sdk/node_modules/viem/_esm/index.js';
import { generatePrivateKey, privateKeyToAccount } from '../../sdk/node_modules/viem/_esm/accounts/index.js';
import { deployment as manifest } from '../../frontend/rc1-dashboard/live/deployments.js';
import { makeTransactionManager } from '../../frontend/rc1-dashboard/live/transaction.js';
import { encodeLive02Approval, validateLive02Approval, verifyLive02Approval } from '../../sdk/src/live02-approvals.ts';
import { getLive02RouterAllowances } from '../../sdk/src/live02-reads.ts';

const url = 'http://127.0.0.1:8738';
const chain = defineChain({ id: 31338, name: 'APP-02 local Sepolia fork',
  nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 }, rpcUrls: { default: { http: [url] } } });
const client = createPublicClient({ chain, transport: http(url, { retryCount: 0 }), cacheTime: 0 });
assert.equal(await client.getChainId(), chain.id);
const forkBlock = 12264404n;
const source = await client.getBlock({ blockNumber: forkBlock });
assert.equal(source.hash, '0x2caa51e26d68ead4b15125d8aab6d23c072779a05f92aeb46fad10946c4df842');
const account = privateKeyToAccount(generatePrivateKey());
const wallet = createWalletClient({ chain, account, transport: http(url) });
const owner = account.address;
let sends = 0;
let forceRevert = false;
const provider = {
  async request({ method, params }) {
    if (method === 'eth_accounts') return [owner];
    if (method === 'eth_chainId') return '0x7a6a';
    assert.equal(method, 'eth_sendTransaction');
    assert.equal(await client.getChainId(), chain.id);
    const request = params[0];
    assert.equal(request.from, owner);
    assert.equal(Number(request.chainId), chain.id);
    assert.ok([manifest.permit2.address, manifest.tokens.funded.address, manifest.tokens.counter.address].includes(request.to));
    sends++;
    return wallet.sendTransaction({
      to: request.to, value: BigInt(request.value), data: request.data,
      gas: forceRevert ? 24_000n : BigInt(request.gas),
      maxFeePerGas: BigInt(request.maxFeePerGas), maxPriorityFeePerGas: BigInt(request.maxPriorityFeePerGas),
    });
  },
};
const history = [];
let state;
const manager = makeTransactionManager({
  client, chainId: chain.id, getSession: () => ({ provider, account: owner, chainId: BigInt(chain.id), connection: 1 }),
  encode: intent => encodeLive02Approval(manifest, intent),
  validate: (address, intent, block) => validateLive02Approval(client, manifest, address, intent, block),
  verifyEffect: (address, intent, receipt) => verifyLive02Approval(client, manifest, address, intent, receipt),
  now: () => Number(source.timestamp) * 1000,
  publish(next) { state = next; history.push(next.status); },
});
const mine = () => client.request({ method: 'anvil_mine', params: ['0x1'] });
const current = () => client.getBlock({ blockTag: 'latest' });
const allowances = async () => {
  const block = await current();
  return getLive02RouterAllowances(client, manifest, owner, manifest.tokens.funded.address, block.number, block.timestamp);
};
const erc20 = { kind: 'erc20', token: 'funded', amount: 7_000_001n };
await mine();
const permit2 = { kind: 'permit2', token: 'funded', amount: 5_000_001n, expiration: (await current()).timestamp + 1800n };
const before = await allowances();
assert.equal(before.erc20ToPermit2, 0n);
assert.equal(before.permit2ToRouter.amount, 0n);
await manager.prepare(erc20);
assert.equal(state.status, 'error');
assert.match(state.message, /Insufficient native ETH/);
await client.request({ method: 'anvil_setBalance', params: [owner, '0x8ac7230489e80000'] });
await mine();
await manager.prepare(permit2);
assert.equal(state.status, 'error');
assert.match(state.message, /token first/);
await manager.prepare({ ...permit2, expiration: (await current()).timestamp - 1n });
assert.equal(state.status, 'error');
assert.match(state.message, /in the future/);
assert.equal(sends, 0);

async function run(intent, expected) {
  await manager.prepare(intent);
  assert.equal(state.status, 'ready', state.message);
  const preview = { gasEstimate: state.preview.estimate, gasLimit: state.preview.gas, maxFeePerGas: state.preview.maxFee };
  await Promise.all([manager.submit(), manager.submit()]);
  assert.equal(state.status, 'submitted', state.message);
  await manager.poll();
  assert.equal(state.status, 'pending', state.message);
  await mine();
  await manager.poll();
  assert.equal(state.status, expected, state.message);
  const receipt = state.receipt;
  const result = { intent, ...preview, hash: receipt.transactionHash, block: receipt.blockNumber,
    gasUsed: receipt.gasUsed, effectiveGasPrice: receipt.effectiveGasPrice, receiptStatus: receipt.status,
    after: await allowances() };
  manager.dismiss();
  return result;
}

const erc20Result = await run(erc20, 'success');
assert.equal(erc20Result.after.erc20ToPermit2, erc20.amount);
const permit2Result = await run(permit2, 'success');
assert.equal(permit2Result.after.permit2ToRouter.amount, permit2.amount);
assert.equal(permit2Result.after.permit2ToRouter.effectiveAmount, permit2.amount);
assert.equal(permit2Result.after.permit2ToRouter.expiration, permit2.expiration);
forceRevert = true;
const reverted = await run({ ...erc20, amount: erc20.amount + 1n }, 'revert');
assert.deepEqual(reverted.after, permit2Result.after);
assert.equal(sends, 3);

console.log(JSON.stringify({ chainId: chain.id, forkBlock, forkBlockHash: source.hash, owner, before,
  erc20: erc20Result, permit2: permit2Result, reverted, walletSends: sends, lifecycle: history,
  preflightRefusals: ['insufficient native ETH', 'missing upstream ERC-20 allowance', 'expired Permit2 deadline'],
}, (_, value) => typeof value === 'bigint' ? value.toString() : value, 2));
