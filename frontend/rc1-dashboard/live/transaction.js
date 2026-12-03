import { isAddressEqual, numberToHex } from 'viem';
import { sameWallet, walletIdentity, walletRejected } from './wallet-session.js';

const hashPattern = /^0x[0-9a-f]{64}$/i;
const directTypes = ['legacy', 'eip2930', 'eip1559'];
const maxAge = 120_000;
const confirmationDepth = 2n;

export function accountType(code) {
  if (!code || code === '0x') return 'direct';
  return /^0xef0100[0-9a-f]{40}$/i.test(code) ? 'delegated' : 'contract';
}

async function optionalTransaction(read) {
  try {
    return await read();
  } catch (error) {
    if (['TransactionNotFoundError', 'TransactionReceiptNotFoundError'].includes(error.name)) return null;
    throw error;
  }
}

function matches(tx, request) {
  return directTypes.includes(tx.type) && !tx.authorizationList?.length && !!tx.to &&
    isAddressEqual(tx.from, request.account) && isAddressEqual(tx.to, request.to) &&
    tx.input.toLowerCase() === request.data.toLowerCase() && tx.value === request.value;
}

/** Single-flight intent preview, explicit wallet submission, and independently verified receipts. */
export function makeTransactionManager({ client, chainId, encode, validate, verifyEffect, getSession, publish,
  save = () => {}, restored, now = Date.now }) {
  let state = { status: 'idle' };
  let preview;
  let journal = restored;
  let working = false;

  function update(status, fields = {}) {
    state = { status, preview, journal, canDismiss: ['ready', 'rejected', 'error', 'success', 'revert',
      'replaced', 'cancelled'].includes(status), ...fields };
    publish(state);
  }

  function record(patch) {
    journal = { ...journal, ...patch };
    save(journal);
  }

  async function verifySession(selected) {
    const stillSelected = () => {
      const current = getSession();
      return current && selected.provider === current.provider && selected.connection === current.connection &&
        sameWallet(selected, current);
    };
    if (selected.chainId !== BigInt(chainId) || !stillSelected() ||
        !sameWallet(selected, await walletIdentity(selected.provider)) || !stillSelected()) {
      throw Error('Wallet account or network changed. Review the transaction again.');
    }
  }

  async function preflight(intent, selected, approved) {
    await verifySession(selected);
    if (await client.getChainId() !== chainId) throw Error('RPC network differs from the transaction network.');
    const block = await client.getBlock({ blockTag: 'latest' });
    if (block.number == null || !block.hash || now() - Number(block.timestamp) * 1000 > maxAge) {
      throw Error('Chain data is stale. Try again after a fresh block.');
    }
    const request = { ...encode(intent), account: selected.account };
    const { to, data, value, account } = request;
    const [code, balance] = await Promise.all([
      client.getCode({ address: account, blockNumber: block.number }),
      client.getBalance({ address: account, blockNumber: block.number }),
    ]);
    if (accountType(code) !== 'direct') throw Error('Smart accounts are excluded from transaction signing.');
    const details = await validate(account, intent, block);
    update('simulating');
    const tx = { to, data, value, account };
    await client.call({ ...tx, blockNumber: block.number });
    const [estimate, fees] = await Promise.all([client.estimateGas(tx), client.estimateFeesPerGas()]);
    const gas = (estimate * 125n + 99n) / 100n;
    if (approved && (to !== approved.request.to || data !== approved.request.data || value !== approved.request.value ||
        estimate > approved.gas || (block.baseFeePerGas ?? 0n) + approved.tip > approved.maxFee ||
        now() - approved.reviewedAt > maxAge)) throw Error('The review expired or the transaction changed. Preview it again.');
    const feeCap = approved?.maxFee ?? fees.maxFeePerGas;
    const gasCap = approved?.gas ?? gas;
    if (balance < value + gasCap * feeCap) throw Error('Insufficient native ETH for the maximum estimated fee.');
    if ((await client.getBlock({ blockNumber: block.number })).hash !== block.hash) throw Error('Preflight block changed.');
    return { request, intent, selected, gas: gasCap, maxFee: feeCap,
      tip: approved?.tip ?? fees.maxPriorityFeePerGas, estimate, reviewedAt: now(), blockNumber: block.number, details };
  }

  async function prepare(intent) {
    if (working || journal || state.status === 'ready') return;
    working = true;
    preview = undefined;
    update('preparing');
    try {
      preview = await preflight(intent, getSession() ?? {});
      update('ready');
    } catch (error) {
      update('error', { message: error.shortMessage ?? error.message });
    } finally {
      working = false;
    }
  }

  async function submit() {
    if (working || journal || state.status !== 'ready') return;
    working = true;
    const { selected, intent } = preview;
    update('preparing');
    try {
      const approved = await preflight(intent, selected, preview);
      await verifySession(selected);
      const { account, to, data, value } = approved.request;
      preview = approved;
      record({ intent, account, fromBlock: approved.blockNumber, submittedAt: now() });
      update('awaiting');
      const hash = await selected.provider.request({ method: 'eth_sendTransaction', params: [{
        from: account, to, data, value: numberToHex(value), chainId: numberToHex(chainId),
        gas: numberToHex(approved.gas), maxFeePerGas: numberToHex(approved.maxFee),
        maxPriorityFeePerGas: numberToHex(approved.tip),
      }] });
      if (typeof hash !== 'string' || !hashPattern.test(hash)) throw Error('Wallet did not return a transaction hash.');
      record({ hash });
      update('submitted');
    } catch (error) {
      if (journal && walletRejected(error)) {
        journal = undefined;
        save(null);
        update('rejected', { message: 'The wallet rejected the transaction.' });
      } else if (journal) {
        update('unknown', { message: 'Wallet submission could not be verified. Review wallet activity before trying again.' });
      } else {
        update('error', { message: error.shortMessage ?? error.message });
      }
    } finally {
      working = false;
    }
  }

  async function findReplacement(tip) {
    if (journal.nonce == null ||
        await client.getTransactionCount({ address: journal.account, blockNumber: tip }) <= journal.nonce) return;
    for (let number = tip; number >= journal.fromBlock && tip - number < 12n; number--) {
      const block = await client.getBlock({ blockNumber: number, includeTransactions: true });
      const candidate = block.transactions.find(tx => typeof tx !== 'string' &&
        tx.nonce === journal.nonce && isAddressEqual(tx.from, journal.account));
      if (candidate && candidate.hash !== journal.hash) {
        const receipt = await optionalTransaction(() => client.getTransactionReceipt({ hash: candidate.hash }));
        if (!receipt || receipt.blockHash !== block.hash || receipt.transactionHash !== candidate.hash) return;
        const cancelled = candidate.to && isAddressEqual(candidate.to, journal.account) &&
          candidate.value === 0n && candidate.input === '0x';
        record({ replacement: { hash: candidate.hash, blockNumber: number, blockHash: block.hash, cancelled } });
        return receipt;
      }
    }
  }

  async function poll() {
    if (working || !journal?.hash) return;
    working = true;
    try {
      if (await client.getChainId() !== chainId) throw Error('Tracking RPC returned the wrong network.');
      const tip = await client.getBlockNumber({ cacheTime: 0 });
      const inclusion = journal.replacement ?? journal.inclusion;
      if (inclusion && (tip < inclusion.blockNumber ||
          (await client.getBlock({ blockNumber: inclusion.blockNumber })).hash !== inclusion.blockHash)) {
        record({ replacement: undefined, inclusion: undefined });
        update('reorg', { message: 'Confirmation was invalidated. Waiting for canonical inclusion.' });
        return;
      }
      if (['success', 'revert', 'replaced', 'cancelled'].includes(state.status)) return;
      if (journal.replacement) {
        const receipt = await optionalTransaction(() => client.getTransactionReceipt({ hash: journal.replacement.hash }));
        if (!receipt || receipt.transactionHash !== journal.replacement.hash ||
            receipt.blockNumber !== journal.replacement.blockNumber ||
            receipt.blockHash !== journal.replacement.blockHash) throw Error('Replacement receipt is unavailable.');
        update(tip - receipt.blockNumber + 1n < confirmationDepth ? 'pending' :
          journal.replacement.cancelled ? 'cancelled' : 'replaced', { receipt });
        return;
      }
      const [tx, receipt] = await Promise.all([
        optionalTransaction(() => client.getTransaction({ hash: journal.hash })),
        optionalTransaction(() => client.getTransactionReceipt({ hash: journal.hash })),
      ]);
      if (tx?.hash === journal.hash && isAddressEqual(tx.from, journal.account) && journal.nonce !== tx.nonce) {
        record({ nonce: tx.nonce });
      }
      if (!receipt) {
        const replacement = await findReplacement(tip);
        if (replacement) {
          update(tip - replacement.blockNumber + 1n < confirmationDepth ? 'pending' :
            journal.replacement.cancelled ? 'cancelled' : 'replaced', { receipt: replacement });
        } else if (tx && (tx.hash !== journal.hash || !matches(tx, { ...encode(journal.intent), account: journal.account }))) {
          update('unknown', { message: 'Wallet submitted an unsupported form. This transaction requires review.' });
        } else if (now() - journal.submittedAt > maxAge) {
          update('unknown', { message: 'No canonical receipt yet. Tracking continues without resubmitting.' });
        } else if (state.status !== 'reorg') update('pending');
        return;
      }
      if (receipt.blockNumber > tip) {
        update('pending');
        return;
      }
      const block = await client.getBlock({ blockNumber: receipt.blockNumber });
      if (block.hash !== receipt.blockHash) {
        update('reorg', { message: 'Receipt is outside the canonical chain. Tracking continues.' });
        return;
      }
      if (!journal.inclusion) record({ inclusion: { blockNumber: receipt.blockNumber, blockHash: receipt.blockHash } });
      const request = { ...encode(journal.intent), account: journal.account };
      const code = await client.getCode({ address: journal.account, blockNumber: receipt.blockNumber });
      if (!tx || tx.hash !== journal.hash || receipt.transactionHash !== journal.hash ||
          tx.blockHash !== receipt.blockHash || !matches(tx, request) || accountType(code) !== 'direct') {
        update('unknown', { receipt, message: 'The on-chain transaction cannot be matched to the reviewed request.' });
      } else if (tip - receipt.blockNumber + 1n < confirmationDepth) {
        update('pending', { receipt });
      } else if (receipt.status === 'reverted') {
        update('revert', { receipt });
      } else {
        const result = receipt.status === 'success' && await verifyEffect(journal.account, journal.intent, receipt);
        if (!result) {
          update('unknown', { receipt, message: 'Receipt does not verify the expected state changes.' });
        } else if ((await client.getBlock({ blockNumber: receipt.blockNumber })).hash !== receipt.blockHash) {
          record({ inclusion: undefined });
          update('reorg', { message: 'Confirmation was invalidated during verification.' });
        } else update('success', { receipt, result });
      }
    } catch {
      update('unknown', { message: 'The tracking RPC is unavailable. Tracking will retry.' });
    } finally {
      working = false;
    }
  }

  if (journal) update(journal.hash ? 'submitted' : 'unknown', {
    message: journal.hash ? '' : 'The previous wallet request returned no hash. Review wallet activity.',
  });
  return {
    prepare, submit, poll,
    dismiss() {
      if (working || !state.canDismiss) return;
      preview = journal = undefined;
      save(null);
      update('idle');
    },
  };
}
