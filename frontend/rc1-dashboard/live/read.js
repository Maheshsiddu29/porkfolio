import { createPublicClient, keccak256, toHex } from 'viem';
import { connectRouter02 } from '../../../sdk/src/router02.ts';
import { getLive02Capital, getLive02Lending, getLive02Oracle, getLive02Shard } from '../../../sdk/src/live02-reads.ts';
import { classifyRpcError, httpEndpoint, makeLive02Transport } from '../../../sdk/src/live02-transport.ts';
import { deployment, publicRpc, releases, router02, secondaryRpc } from './deployments.js';

export const POLL_MS = 60 * 1000;
const VERIFY_MS = 5 * POLL_MS;
const STALE_SECONDS = 120;

const sepolia = {
  id: deployment.chainId,
  name: 'Sepolia',
  nativeCurrency: { name: 'Sepolia Ether', symbol: 'ETH', decimals: 18 },
  rpcUrls: { default: { http: [publicRpc] } },
};

/**
 * Proves an endpoint serves this chain and this deployment before it may answer for the primary: Sepolia's chain ID,
 * the manifest's anchor block hash, and the exact runtime code of the shared shard and the replacement router.
 */
export async function verifyEndpoint(endpoint) {
  const shard = deployment.contracts.shard;
  const router = releases.replacement.contracts.router;
  const [chainId, anchor, shardCode, routerCode] = await Promise.all([
    endpoint.request({ method: 'eth_chainId' }),
    endpoint.request({ method: 'eth_getBlockByNumber', params: [toHex(router02.verifiedAt.blockNumber), false] }),
    endpoint.request({ method: 'eth_getCode', params: [shard.address, 'latest'] }),
    endpoint.request({ method: 'eth_getCode', params: [router.address, 'latest'] }),
  ]);
  return Number(chainId) === deployment.chainId && anchor?.hash?.toLowerCase() === router02.verifiedAt.blockHash.toLowerCase() &&
    keccak256(shardCode) === shard.codeHash.toLowerCase() && keccak256(routerCode) === router.codeHash.toLowerCase();
}

/** Counters of what the RPC layer did this session (shown under the Overview's network details). */
export const rpcStats = { request: 0, retry: 0, failover: 0, switch: 0, dedupe: 0, error: 0, verified: [], rejected: [] };

/**
 * One read client for the whole app: the public primary, then the verified secondary. See sdk/src/live02-transport.ts
 * for the retry, deduplication and failover rules. No endpoint carries credentials.
 */
export function makeClient({ endpoints = [httpEndpoint(publicRpc), httpEndpoint(secondaryRpc)], verify = verifyEndpoint } = {}) {
  const rpc = makeLive02Transport({ endpoints, verify, onEvent(event) {
    if (event.type === 'verified' || event.type === 'rejected') rpcStats[event.type].push(event.endpoint);
    else rpcStats[event.type] = (rpcStats[event.type] ?? 0) + 1;
  } });
  const client = createPublicClient({ chain: sepolia, transport: rpc.transport });
  client.rpcActive = rpc.active;
  return client;
}

/** A failure to reach the chain (as opposed to the chain answering something unexpected). */
export function isConnectivityError(error) {
  for (let e = error; e; e = e.cause) {
    if (['unavailable', 'rate-limit', 'history'].includes(classifyRpcError(e))) return true;
    if (e.cause === e) break;
  }
  return false;
}

export function refreshDelay(failures) {
  return Math.min(POLL_MS * 2 ** Math.min(failures, 3), 5 * POLL_MS);
}

export function freshness({ snapshot, error }, now) {
  if (!snapshot) return error ? 'unavailable' : 'loading';
  return error || snapshot.restored || now - snapshot.refreshedAt > STALE_SECONDS * 1000 ||
    BigInt(Math.floor(now / 1000)) - snapshot.reserve.timestamp > BigInt(STALE_SECONDS)
    ? 'stale' : 'live';
}

export function isRateLimited(error) {
  return error?.walk?.(e => e.status === 429 || e.code === -32005 || e.code === -32016) != null ||
    error?.status === 429 || error?.code === -32005 || error?.code === -32016;
}

const optional = (result) => result.status === 'fulfilled' ? result.value : null;

/**
 * The oracle's state at the snapshot block, kept apart from chain connectivity: `refused` means the adapter answered
 * with a revert (it fails closed when its sources are stale), `unreadable` means the request itself failed.
 */
export function oracleStatus(result, timestamp) {
  if (result.status === 'rejected') return isConnectivityError(result.reason) ? 'unreadable' : 'refused';
  const o = result.value;
  if (!o.validAtBlock || o.validUntil < timestamp) return 'expired';
  if (!o.withinHookLimit) return 'uncertain';
  return 'valid';
}

/**
 * The snapshot trading and LP panels may use for context, or null. A snapshot shown after a failed refresh, or one saved
 * in the browser from an earlier visit, is for display only. (Reviews read the chain again in any case.)
 */
export function tradableSnapshot(state) {
  return state.error || !state.snapshot || state.snapshot.restored ? null : state.snapshot;
}

/** The display fields of a snapshot, saved so a reload during an outage can still show the last verified values. */
export function savedSnapshot(snapshot) {
  const { verifiedContext, ...shown } = snapshot;
  return shown;
}

/**
 * Keeps deployment verification separate from optional price and accounting reads. Both releases are verified at one
 * block; the reserve, capital and oracle are read through the default (replacement) context, since both releases share
 * the shard.
 */
export function makeReader(client, clock = Date.now, connect = connectRouter02) {
  let verified;
  let verifiedAt;
  let connecting;
  // One verification in flight at a time, shared by the snapshot reader and the wallet (`read.context`).
  const ensure = blockNumber => {
    if (verified && clock() - verifiedAt < VERIFY_MS) return Promise.resolve(verified);
    connecting ??= connect(client, blockNumber).then(v => {
      verified = v;
      verifiedAt = clock();
      return v;
    }).finally(() => { connecting = undefined; });
    return connecting;
  };
  const read = async () => {
    const blockNumber = await client.getBlockNumber({ cacheTime: 0 });
    if (!verified || clock() - verifiedAt >= VERIFY_MS) {
      try {
        await ensure(blockNumber);
      } catch (error) {
        verified = undefined;
        if (isConnectivityError(error)) throw new Error('RPC unavailable', { cause: error });
        throw new Error('Deployment verification unavailable', { cause: error });
      }
    }
    const current = verified[verified.default];
    let reserve;
    try {
      reserve = await getLive02Shard(current, blockNumber);
    } catch (error) {
      if (error.message !== 'Shard is not a clone of this deployment') throw error;
      verified = undefined;
      throw new Error('Deployment verification unavailable', { cause: error });
    }
    const [capital, oracleResult, lending] = await Promise.allSettled([
      getLive02Capital(current, reserve),
      getLive02Oracle(current, blockNumber),
      getLive02Lending(current, blockNumber),
    ]);
    const block = await client.getBlock({ blockNumber });
    if (!reserve.hash || block.hash !== reserve.hash ||
        (blockNumber === verified.verifiedAt.blockNumber && block.hash !== verified.verifiedAt.blockHash)) {
      // The block changed while it was being read (a reorganization, or an answer from another provider). Nothing from
      // this attempt is used; the last verified snapshot stays on screen and the next attempt verifies again.
      verified = undefined;
      throw new Error('Snapshot changed during read');
    }
    return {
      reserve, capital: optional(capital), oracle: optional(oracleResult), lending: optional(lending),
      oracleStatus: oracleStatus(oracleResult, reserve.timestamp),
      rateLimited: [capital, oracleResult, lending].some(result => result.status === 'rejected' && isRateLimited(result.reason)),
      deploymentVerifiedAt: verified.verifiedAt, verifiedContext: verified,
      refreshedAt: clock(),
    };
  };
  /** The verified releases, verifying first if needed; failures are not cached. */
  read.context = () => ensure(undefined).catch(error => {
    verified = undefined;
    throw error;
  });
  return read;
}
