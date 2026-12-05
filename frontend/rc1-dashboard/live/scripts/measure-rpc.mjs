// RPC request counts and load times for the live dashboard, measured the same way before and after a change.
// Run: node scripts/measure-rpc.mjs <label> [fork|live]   (needs Chrome; fork mode also needs anvil and cast)
//
// Phases, each counted separately (HTTP posts, JSON-RPC calls per method and endpoint, identical repeated calls):
//   overview-cold   fresh browser profile: open Overview, wait for a live verified snapshot
//   overview-idle   stay on Overview for MEASURE_IDLE_S seconds (default 130: two 60 s polls)
//   overview-steady the same again (added after the baseline run; the baseline's idle phase had no one-time work)
//   account-cold    connect the read-only account, open Liquidity until the settlement row resolves, then Activity until
//                   the on-chain search reports its coverage
//   reload-warm     reload the same profile (browser caches kept) and repeat Overview, Liquidity and Activity
// fork mode answers the app's public RPC URLs from an anvil fork. MEASURE_PRUNE_BELOW=<block> makes the primary endpoint
// answer "pruned history unavailable" below that block, as publicnode did on 2026-12-04 for the deployment's first
// blocks. live mode reads the real public endpoints; the measurement wallet refuses to sign anything.
// MEASURE_DIST=<dir> serves that build output instead of building (to measure a baseline build and the current one at the
// same time, on the same fork block, with MEASURE_ANVIL_PORT / MEASURE_WEB_PORT set apart).
import { join } from 'node:path';
import { startHarness, root } from './harness.mjs';

const label = process.argv[2] ?? 'run';
const mode = process.argv[3] ?? 'fork';
const account = (process.env.MEASURE_ACCOUNT ?? '0xac0a549a286bb3b1037e66a026847c35fc1d6e36').toLowerCase();
const idle = Number(process.env.MEASURE_IDLE_S ?? 130);
const primary = 'https://ethereum-sepolia-rpc.publicnode.com';
const secondary = 'https://sepolia.gateway.tenderly.co';
const out = join(root, process.env.MEASURE_OUT ?? `cache/ux04/measure/${label}-${mode}`);
const h = await startHarness({ mode, out, account, rpcUrls: [primary, secondary],
  anvilPort: Number(process.env.MEASURE_ANVIL_PORT ?? 18694), webPort: Number(process.env.MEASURE_WEB_PORT ?? 18695),
  forkSource: process.env.MEASURE_FORK_URL ?? secondary, forkBlock: process.env.MEASURE_FORK_BLOCK, dist: process.env.MEASURE_DIST });
const { cdp, waitFor, click, evaluate, setPhase, results, log, fault } = h;
const timings = results.timings = {};
const lpResolved = `/Trading settlement result/.test(document.querySelector('#lp-position')?.innerText ?? '')`;
const lpVerified = `!!document.querySelector('#lp-position [data-settlement]')`;
const activityResolved = `!!document.querySelector('#session-activity [data-complete]')`;
const activityComplete = `!!document.querySelector('#session-activity [data-complete="true"]')`;

async function timed(name, expression, timeout = 240_000) {
  const start = Date.now();
  try {
    await waitFor(expression, name, timeout);
    timings[name] = Date.now() - start;
  } catch {
    timings[name] = null;
  }
  return timings[name];
}

try {
  if (process.env.MEASURE_PRUNE_BELOW) fault('prune', primary, process.env.MEASURE_PRUNE_BELOW);
  await h.viewport(1280, 900);
  setPhase('overview-cold');
  const t0 = Date.now();
  await cdp('Page.navigate', { url: `${h.origin}/live/#overview` });
  await waitFor(`document.querySelector('.live-status')?.dataset.status === 'live'`, 'live', 240_000);
  timings['overview-live'] = Date.now() - t0;
  log('overview live', { ms: timings['overview-live'] });

  setPhase('overview-idle');
  await h.sleep(idle * 1000);
  log('overview idle', { seconds: idle });

  // Steady state: the same length again, after any one-time work (such as a first history build) has finished.
  setPhase('overview-steady');
  await h.sleep(idle * 1000);
  log('overview steady', { seconds: idle });

  setPhase('account-cold');
  await cdp('Page.navigate', { url: `${h.origin}/live/#wallet` });
  await click('[data-connector="app05-fork-wallet"]');
  await cdp('Page.navigate', { url: `${h.origin}/live/#liquidity` });
  await timed('lp-resolved-cold', lpResolved);
  results.lpVerifiedCold = await evaluate(lpVerified);
  await cdp('Page.navigate', { url: `${h.origin}/live/#activity` });
  await timed('activity-resolved-cold', activityResolved);
  results.activityCompleteCold = await evaluate(activityComplete);
  await h.sleep(5000);
  log('account cold', { lp: timings['lp-resolved-cold'], activity: timings['activity-resolved-cold'],
    lpVerified: results.lpVerifiedCold, activityComplete: results.activityCompleteCold });

  setPhase('reload-warm');
  const t1 = Date.now();
  await cdp('Page.navigate', { url: `${h.origin}/live/#overview` });
  await cdp('Page.reload');
  await waitFor(`document.querySelector('.live-status')?.dataset.status === 'live'`, 'live after reload', 240_000);
  timings['overview-live-warm'] = Date.now() - t1;
  await cdp('Page.navigate', { url: `${h.origin}/live/#liquidity` });
  await timed('lp-resolved-warm', lpResolved);
  results.lpVerifiedWarm = await evaluate(lpVerified);
  await cdp('Page.navigate', { url: `${h.origin}/live/#activity` });
  await timed('activity-resolved-warm', activityResolved);
  results.activityCompleteWarm = await evaluate(activityComplete);
  await h.sleep(5000);
  log('reload warm', { overview: timings['overview-live-warm'], lp: timings['lp-resolved-warm'],
    activity: timings['activity-resolved-warm'], lpVerified: results.lpVerifiedWarm, activityComplete: results.activityCompleteWarm });
  results.passed = true;
} catch (error) {
  results.passed = false;
  results.error = error.message;
  console.error(error);
} finally {
  results.label = label;
  results.account = account;
  results.measuredAt = new Date().toISOString();
  await h.close();
}
const summary = Object.fromEntries(Object.entries(h.stats.phases).map(([phase, b]) =>
  [phase, { http: b.http, calls: b.calls, duplicates: b.duplicates, errors: b.errors, byEndpoint: b.byEndpoint }]));
console.log(JSON.stringify({ timings, summary }, null, 2));
process.exit(results.passed ? 0 : 1);
