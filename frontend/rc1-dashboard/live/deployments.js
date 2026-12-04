import { parseRouter02Manifest, releaseManifest } from '../../../sdk/src/router02.ts';

// Both releases share the LIVE-02 shard, tokens, adapter, PoolManager, Universal Router and Permit2. New trades use the
// accepted replacement router and hooks; legacy hooks stay available to settle and recover their own commitments.
export const router02 = parseRouter02Manifest();
export const defaultRelease = router02.clientDefault;
export const releases = { replacement: releaseManifest('replacement'), legacy: releaseManifest('legacy') };
export const deployment = releases[defaultRelease];
export const releaseLabel = { replacement: 'Replacement', legacy: 'Legacy' };
// Credential-free public endpoints. A keyed URL would be copied into the browser bundle.
export const publicRpc = 'https://ethereum-sepolia-rpc.publicnode.com';
// Secondary, used only after it proves the same chain and deployment (read.js). It also serves logs and state older than
// the primary keeps (on 2026-12-04 publicnode answered "pruned history unavailable" for the deployment's first blocks).
export const secondaryRpc = 'https://sepolia.gateway.tenderly.co';
export const explorer = 'https://sepolia.etherscan.io';
