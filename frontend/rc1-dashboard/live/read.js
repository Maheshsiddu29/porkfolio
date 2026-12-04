import { createPublicClient, http } from 'viem';
import { connectRouter02 } from '../../../sdk/src/router02.ts';
import { getLive02Capital, getLive02Lending, getLive02Oracle, getLive02Shard } from '../../../sdk/src/live02-reads.ts';
import { deployment, publicRpc } from './deployments.js';

export const POLL_MS = 60 * 1000;
const VERIFY_MS = 5 * POLL_MS;
const STALE_SECONDS = 120;

const sepolia = {
  id: deployment.chainId,
  name: 'Sepolia',
  nativeCurrency: { name: 'Sepolia Ether', symbol: 'ETH', decimals: 18 },
  rpcUrls: { default: { http: [publicRpc] } },
};

export function makeClient() {
  return createPublicClient({
    chain: sepolia,
    transport: http(publicRpc, { batch: { batchSize: 8, wait: 20 }, retryCount: 0, timeout: 8 * 1000 }),
  });
}

export function refreshDelay(failures) {
  return Math.min(POLL_MS * 2 ** Math.min(failures, 3), 5 * POLL_MS);
}

export function freshness({ snapshot, error }, now) {
  if (!snapshot) return error ? 'unavailable' : 'loading';
  return error || now - snapshot.refreshedAt > STALE_SECONDS * 1000 ||
    BigInt(Math.floor(now / 1000)) - snapshot.reserve.timestamp > BigInt(STALE_SECONDS)
    ? 'stale' : 'live';
}

export function isRateLimited(error) {
  return error?.walk?.(e => e.status === 429 || e.code === -32005 || e.code === -32016) != null ||
    error?.status === 429 || error?.code === -32005 || error?.code === -32016;
}

const optional = (result) => result.status === 'fulfilled' ? result.value : null;

/**
 * Keeps deployment verification separate from optional price and accounting reads. Both releases are verified at one
 * block; the reserve, capital and oracle are read through the default (replacement) context, since both releases share
 * the shard.
 */
export function makeReader(client, clock = Date.now, connect = connectRouter02) {
  let verified;
  let verifiedAt;
  return async () => {
    const blockNumber = await client.getBlockNumber({ cacheTime: 0 });
    if (!verified || clock() - verifiedAt >= VERIFY_MS) {
      try {
        verified = await connect(client, blockNumber);
        verifiedAt = clock();
      } catch (error) {
        verified = undefined;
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
    const [capital, oracle, lending] = await Promise.allSettled([
      getLive02Capital(current, reserve),
      getLive02Oracle(current, blockNumber),
      getLive02Lending(current, blockNumber),
    ]);
    const block = await client.getBlock({ blockNumber });
    if (!reserve.hash || block.hash !== reserve.hash ||
        (blockNumber === verified.verifiedAt.blockNumber && block.hash !== verified.verifiedAt.blockHash)) {
      verified = undefined;
      throw new Error('Deployment verification unavailable');
    }
    return {
      reserve, capital: optional(capital), oracle: optional(oracle), lending: optional(lending),
      rateLimited: [capital, oracle, lending].some(result => result.status === 'rejected' && isRateLimited(result.reason)),
      deploymentVerifiedAt: verified.verifiedAt, verifiedContext: verified,
      refreshedAt: clock(),
    };
  };
}
