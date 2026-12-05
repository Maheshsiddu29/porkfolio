import { isAddressEqual, parseAbi } from 'viem';
import {
  canonicalHeaders, live02IndexScope, live02StreamSpecs, readChainHead, syncLive02Index, transactionInfo,
} from '../../../sdk/src/live02-index.ts';
import {
  decodeLive02Logs, live02Activity, live02Labels, live02PortfolioLogs, live02ReserveSeries,
} from '../../../sdk/src/live02-history.ts';
import { live02Abis as abi } from '../../../sdk/src/generated/live02.ts';
import { releases, router02 } from './deployments.js';

/*
 * The app's history: an incremental index of the deployment's logs (persisted in IndexedDB when available) and what the
 * dashboard derives from it. Everything here is a historical observation for display. Trade and LP reviews never read
 * from it; they read the chain at a fresh block before any wallet request.
 */

export const scope = live02IndexScope(router02);
export const labels = live02Labels(releases.replacement, releases.legacy);
const claimsBalance = parseAbi(['function balanceOf(address owner, uint256 id) view returns (uint256)']);
const commitmentOf = abi.shard.find(e => e.type === 'function' && e.name === 'commitmentOf');
/** Per sync, at most this many log requests per stream; the rest resumes on the next sync. */
const MAX_REQUESTS = 40;

export function makeHistory({ client, store: storeOrPromise, onChange = () => {}, now = Date.now }) {
  const rpc = { request: args => client.request(args) };
  const settled = new Set();
  let store;
  const ready = Promise.resolve(storeOrPromise).then(s => {
    store = s;
    set({ storage: s.kind });
    return s;
  });
  let state = { status: 'idle', storage: null, account: null, error: null, progress: null };
  let flight = null;
  let queued = null;
  let generation = 0;
  let lastReorg = null;

  function set(patch) {
    state = { ...state, ...patch };
    onChange(state);
  }

  let settledLoaded = false;
  async function run(account) {
    await ready;
    const mine = generation;
    if (!settledLoaded) {
      settledLoaded = true;
      const saved = store.getSnapshot ? await store.getSnapshot(scope, 'settled-commitments').catch(() => null) : null;
      for (const key of saved ?? []) settled.add(key);
    }
    const settledBefore = settled.size;
    const specs = live02StreamSpecs(router02, releases.replacement, releases.legacy, account ?? undefined);
    set({ status: state.view ? 'refreshing' : 'syncing', error: null, account: account ?? null });
    const head = await readChainHead(rpc);
    const nameOf = id => specs.find(x => x.id === id)?.name;
    const { coverage } = await syncLive02Index(rpc, store, specs, {
      head, chunk: 2_000, minChunk: 125, maxChunk: 50_000, maxRequests: MAX_REQUESTS,
      onProgress: p => set({ progress: { stream: nameOf(p.stream), covered: p.covered, toBlock: p.toBlock, startBlock: specs[0].startBlock } }),
    });
    if (mine !== generation) return;
    const reorg = coverage.find(c => c.reorg)?.reorg;
    if (reorg) lastReorg = { ...reorg, at: now() };
    const byName = Object.fromEntries(coverage.map(c => [c.name.startsWith('account-') ? 'account' : c.name, c]));
    const logs = (await Promise.all(specs.map(s => store.getLogs(s.id)))).flat().filter(l => l.blockNumber <= head.tip.number);
    const events = decodeLive02Logs(labels, logs);

    // Timestamps for every block with an event, and for the first indexed block (the start of the available history).
    const start = specs[0].startBlock;
    const headers = await canonicalHeaders(rpc, store, scope, [start, ...events.map(e => e.blockNumber)], head.finalized.number);
    // Senders: every sale and recycle (to find this wallet's trades), and payouts to the account (to name the call).
    const needTx = events.filter(e => e.kind === 'sale' || e.kind === 'recycle' ||
      (account && e.kind === 'claims-transfer' && isAddressEqual(e.from, labels.shard) && isAddressEqual(e.to, account)));
    const { txs, unread } = await transactionInfo(rpc, store, scope, needTx, head.finalized.number);

    // Physical balances: the reconstruction is checked against balanceOf at the sync block.
    const at = BigInt(head.tip.number);
    const read = id => client.readContract({ address: labels.poolManager, abi: claimsBalance, functionName: 'balanceOf',
      args: [labels.shard, id], blockNumber: at });
    let reserve = null;
    try {
      const [funded, counter] = await Promise.all([read(labels.claimIds.funded), read(labels.claimIds.counter)]);
      reserve = live02ReserveSeries(labels, events, headers, { atBlock: head.tip.number, onchain: { funded, counter }, coverage });
    } catch (error) {
      reserve = { verified: false, error: error.shortMessage ?? error.message?.split('\n')[0] };
    }

    // Open commitments per hook at the sync block. A commitment found settled at a final block stays settled: quote IDs are
    // never reused by a hook.
    const opened = new Map();
    for (const e of events) {
      if (e.kind === 'reserved' || e.kind === 'funded') {
        opened.set(`${e.hook.toLowerCase()}:${e.quoteId}`, { hook: e.hook, quoteId: e.quoteId, lastEvent: e.blockNumber });
      }
    }
    const open = { known: true, byHook: {} };
    const stateAt = (c, blockNumber) => client.readContract({ address: labels.shard, abi: [commitmentOf], functionName: 'commitmentOf',
      args: [c.hook, c.quoteId], blockNumber }).then(r => r[0]);
    await Promise.all([...opened].filter(([key]) => !settled.has(key)).map(async ([key, c]) => {
      try {
        if (await stateAt(c, at) === 0) {
          // Cache only what was already settled at the finalized block, for a commitment opened before it.
          if (c.lastEvent <= head.finalized.number && await stateAt(c, BigInt(head.finalized.number)) === 0) settled.add(key);
          return;
        }
        const k = c.hook.toLowerCase();
        open.byHook[k] = (open.byHook[k] ?? 0) + 1;
      } catch {
        open.known = false;
      }
    }));

    if (mine !== generation) return;
    if (settled.size !== settledBefore && store.putSnapshot) store.putSnapshot(scope, 'settled-commitments', [...settled]).catch(() => {});
    const complete = ['core', 'claims-out', 'claims-in'].every(n => byName[n]?.complete);
    set({
      status: 'ready', error: null, progress: null, syncedAt: now(), lastReorg,
      view: { head, coverage: byName, complete, accountComplete: account ? !!byName.account?.complete : null, account: account ?? null,
        events, headers, txs, unreadTxs: unread.length, reserve, open, startBlock: start,
        startTime: headers.get(start)?.timestamp ?? null, logs },
    });
  }

  return {
    get state() { return state; },
    /**
     * Syncs the deployment streams and, with an account, that account's approval stream. Single flight. With `maxAge`
     * (ms), a completed sync for the same account that recent is reused instead.
     */
    sync(account, { maxAge = 0 } = {}) {
      const who = account ?? null;
      const same = (state.view?.account ?? null)?.toLowerCase() === who?.toLowerCase();
      if (maxAge && same && state.status === 'ready' && now() - state.syncedAt < maxAge) return Promise.resolve();
      const start = () => {
        const p = run(account).catch(error => {
          set({ status: 'error', error: error.shortMessage ?? error.message?.split('\n')[0] ?? 'network error', progress: null });
        }).finally(() => { if (flight === p) flight = null; });
        flight = p;
        return p;
      };
      if (!flight) return start();
      // A caller that accepts recent data may join the sync in flight. One that needs data from after now (for example
      // after a confirmed receipt) gets a sync that starts after the one in flight; such callers share it.
      if (maxAge && state.account === who) return flight;
      if (!queued || queued.account !== who) {
        const p = flight.catch(() => {}).then(() => { if (queued?.p === p) queued = null; return start(); });
        queued = { account: who, p };
      }
      return queued.p;
    },
    /**
     * Deletes this deployment's cached history in this browser, then rebuilds it from the chain. `afterClear` runs once the
     * store is empty and before the rebuild starts (the app saves its current verified snapshot again there).
     */
    async reset(account, { afterClear } = {}) {
      generation++;
      await flight?.catch(() => {});
      await (await ready).clear(scope);
      await afterClear?.(store);
      settled.clear();
      settledLoaded = true;
      lastReorg = null;
      state = { status: 'idle', storage: store.kind, account: null, error: null, progress: null };
      onChange(state);
      return this.sync(account);
    },
    /** The account's transactions found in the index, newest first. */
    activity(account) {
      const v = state.view;
      if (!v || !account) return null;
      return { ...live02Activity(labels, v.events, account, { txs: v.txs, headers: v.headers, finalized: v.head.finalized.number }),
        coverage: v.coverage, complete: v.complete && v.accountComplete === true && v.account?.toLowerCase() === account.toLowerCase(),
        head: v.head, startBlock: v.startBlock };
    },
    /**
     * Logs for `getLive02LpPortfolio`, read at the index's sync block. Complete only if the shard and payout streams
     * cover every block up to it.
     */
    portfolio(lp) {
      const v = state.view;
      if (!v) return null;
      const { shardLogs, payoutLogs } = live02PortfolioLogs(labels, v.logs);
      const gaps = ['core', 'claims-out'].flatMap(n => v.coverage[n]?.missing ?? [[v.startBlock, v.head.tip.number]])
        .map(([a, b]) => ({ fromBlock: BigInt(a), toBlock: BigInt(b), reason: 'not indexed' }));
      return { toBlock: BigInt(v.head.tip.number), shardLogs,
        payoutLogs: payoutLogs.filter(l => isAddressEqual(l.args.to, lp)), gaps, requests: 0 };
    },
    /** Hook events (viem-shaped) and the senders already known, for commitment discovery. */
    discovery() {
      const v = state.view;
      if (!v) return null;
      const hooks = labels.hooks.map(h => h.address);
      const gaps = (v.coverage.core?.missing ?? []).map(([a, b]) => ({ fromBlock: BigInt(a), toBlock: BigInt(b), reason: 'not indexed' }));
      // Headers of finalized blocks were checked by this sync and cannot change; discovery reads newer ones itself.
      const headers = new Map([...v.headers].filter(([n]) => n <= v.head.finalized.number)
        .map(([n, h]) => [BigInt(n), { hash: h.hash, timestamp: BigInt(h.timestamp) }]));
      return { toBlock: BigInt(v.head.tip.number), gaps, logs: v.logs.filter(l => hooks.some(h => isAddressEqual(h, l.address))),
        senders: new Map([...v.txs].map(([hash, tx]) => [hash, tx.from])), headers };
    },
  };
}
