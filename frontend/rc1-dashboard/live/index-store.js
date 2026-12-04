import { memoryIndexStore } from '../../../sdk/src/live02-index.ts';

/*
 * Browser persistence for the log index (see sdk/src/live02-index.ts for the model).
 *
 * One IndexedDB database per origin. Every key starts with the stream's scope (chain ID and pinned deployment hash), so a
 * reset or a different deployment never touches another scope's data. A stream's state and its log changes are written in
 * one readwrite transaction: after a crash or a closed tab, coverage never claims blocks whose logs were not stored.
 *
 * The cache holds historical observations only. Transaction review and signing always read the chain again.
 */

const DB = 'porkfolio-index';
const VERSION = 1;
const STORES = ['streams', 'logs', 'headers', 'txs', 'snapshots'];

const request = req => new Promise((resolve, reject) => {
  req.onsuccess = () => resolve(req.result);
  req.onerror = () => reject(req.error);
});
const done = tx => new Promise((resolve, reject) => {
  tx.oncomplete = () => resolve();
  tx.onerror = () => reject(tx.error);
  tx.onabort = () => reject(tx.error ?? Error('IndexedDB transaction aborted'));
});
const scoped = scope => IDBKeyRange.bound(`${scope}:`, `${scope}:￿`);
const encode = value => JSON.stringify(value, (_, v) => typeof v === 'bigint' ? `${v}n` : v);
const decode = text => JSON.parse(text, (_, v) => typeof v === 'string' && /^-?\d+n$/.test(v) ? BigInt(v.slice(0, -1)) : v);

export async function openIndexedDbStore(factory = globalThis.indexedDB) {
  if (!factory) throw Error('IndexedDB is unavailable');
  const open = factory.open(DB, VERSION);
  open.onupgradeneeded = () => {
    const db = open.result;
    for (const name of STORES) if (!db.objectStoreNames.contains(name)) {
      const store = db.createObjectStore(name);
      if (name === 'logs') store.createIndex('stream', 'stream');
    }
  };
  const db = await request(open);
  const tx = (names, mode = 'readonly') => db.transaction(names, mode);
  return {
    kind: 'indexeddb',
    async getStream(id) { return request(tx(['streams']).objectStore('streams').get(id)); },
    async getLogs(id) {
      const logs = await request(tx(['logs']).objectStore('logs').index('stream').getAll(IDBKeyRange.only(id)));
      return logs.sort((a, b) => a.blockNumber - b.blockNumber || a.logIndex - b.logIndex);
    },
    async commit(id, { state, put = [], dropFrom }) {
      const t = tx(['streams', 'logs'], 'readwrite');
      const logs = t.objectStore('logs');
      if (dropFrom !== undefined) {
        const cursor = logs.index('stream').openCursor(IDBKeyRange.only(id));
        await new Promise((resolve, reject) => {
          cursor.onsuccess = () => {
            const c = cursor.result;
            if (!c) return resolve();
            if (c.value.blockNumber >= dropFrom) c.delete();
            c.continue();
          };
          cursor.onerror = () => reject(cursor.error);
        });
      }
      for (const log of put) logs.put(log, `${id}|${log.id}`);
      t.objectStore('streams').put(state, id);
      await done(t);
    },
    async getHeaders(scope, numbers) {
      const store = tx(['headers']).objectStore('headers');
      const found = await Promise.all(numbers.map(n => request(store.get(`${scope}:${n}`))));
      return new Map(found.flatMap((h, i) => h ? [[numbers[i], h]] : []));
    },
    async putHeaders(scope, headers) {
      const t = tx(['headers'], 'readwrite');
      for (const h of headers) t.objectStore('headers').put(h, `${scope}:${h.number}`);
      await done(t);
    },
    async getTxs(scope, hashes) {
      const store = tx(['txs']).objectStore('txs');
      const found = await Promise.all(hashes.map(h => request(store.get(`${scope}:${h}`))));
      return new Map(found.flatMap((t, i) => t ? [[hashes[i], t]] : []));
    },
    async putTxs(scope, txs) {
      const t = tx(['txs'], 'readwrite');
      for (const info of txs) t.objectStore('txs').put(info, `${scope}:${info.hash}`);
      await done(t);
    },
    async getSnapshot(scope, key) {
      const text = await request(tx(['snapshots']).objectStore('snapshots').get(`${scope}:${key}`));
      return text ? decode(text) : undefined;
    },
    async putSnapshot(scope, key, value) {
      const t = tx(['snapshots'], 'readwrite');
      t.objectStore('snapshots').put(encode(value), `${scope}:${key}`);
      await done(t);
    },
    async clear(scope) {
      const t = tx(STORES, 'readwrite');
      for (const name of STORES) {
        const store = t.objectStore(name);
        // Log keys are `${streamId}|${logId}`, and stream IDs start with the scope, like every other key.
        if (scope) store.delete(scoped(scope));
        else store.clear();
      }
      await done(t);
    },
  };
}

/** Memory store with the same interface, for browsers that refuse IndexedDB (some private modes). Lost on reload. */
export function sessionOnlyStore() {
  const base = memoryIndexStore();
  const snapshots = new Map();
  return {
    ...base, kind: 'memory',
    async getSnapshot(scope, key) { return snapshots.get(`${scope}:${key}`); },
    async putSnapshot(scope, key, value) { snapshots.set(`${scope}:${key}`, structuredClone(value)); },
    async clear(scope) {
      await base.clear(scope);
      for (const key of [...snapshots.keys()]) if (!scope || key.startsWith(`${scope}:`)) snapshots.delete(key);
    },
  };
}

/** IndexedDB when the browser allows it, otherwise a session-only store. `kind` tells the UI which one it got. */
export async function openHistoryStore() {
  try {
    return await openIndexedDbStore();
  } catch {
    return sessionOnlyStore();
  }
}
