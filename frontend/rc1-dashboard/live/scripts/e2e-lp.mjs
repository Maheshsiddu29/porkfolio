// UX-03 liquidity-provider journey on an isolated Sepolia fork. Run: npm run test:e2e:lp (needs anvil, cast, Chrome).
// Same harness as scripts/e2e-guided.mjs (account switching via window.__switchAccount, RPC outage via rpcDown).
// - Time is advanced ONLY on the local anvil fork (evm_increaseTime), never on Sepolia. Each advance is logged as
//   "FORK-ONLY time advance" and screenshots taken after one carry a visible fork-only label added by this script.
// - A fresh LP account is funded on the fork by impersonating the public test trader (fork-only token transfers). A
//   second account opens a trade so the LP has committed capital. No key is used and nothing is broadcast publicly.
// - anvil forks Ethereum Sepolia at a finalized block on 127.0.0.1 (2 s blocks, impersonation; no key is used).
// - The production build is served from 127.0.0.1. Chrome's requests to the public Sepolia RPC are answered by the
//   fork; every other external request is blocked and recorded. Nothing reaches a public network except anvil's reads
//   from its fork source.
// - An injected EIP-6963 test wallet forwards transactions to the fork as the impersonated trader.
// Regression evidence defaults to cache/ux01/fork; APP05_OUT overrides the directory.
import { afterShot, reveal, revealForShot } from './task-navigation.mjs';
import { spawn, execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdirSync, readFileSync, writeFileSync, existsSync, statSync, mkdtempSync } from 'node:fs';
import { extname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { createPublicClient, encodeFunctionData, http, parseAbi } from 'viem';
import { connectRouter02 } from '../../../../sdk/src/router02.ts';
import { quoteLive02Trade } from '../../../../sdk/src/live02-trades.ts';
import { encodeLive02Trade } from '../../../../sdk/src/live02-transactions.ts';
import { getLive02Capital, getLive02Lending, getLive02Oracle, getLive02Shard } from '../../../../sdk/src/live02-reads.ts';
import { getLive02LpPortfolio } from '../../../../sdk/src/live02-lp-portfolio.ts';

const root = resolve(fileURLToPath(new URL('../../../../', import.meta.url)));
const live = join(root, 'frontend/rc1-dashboard/live');
const dist = join(live, 'dist');
// APP05_OUT redirects evidence (for regression runs that must not overwrite the recorded APP-05 run).
const out = resolve(process.env.UX03_OUT ?? join(root, 'cache/ux03/lp'));
const anvilPort = Number(process.env.UX03_ANVIL_PORT ?? 18690);
const webPort = Number(process.env.UX03_WEB_PORT ?? 18691);
let rpcDown = false;
const forkSource = process.env.UX03_FORK_URL ?? 'https://ethereum-sepolia-rpc.publicnode.com';
const chromePath = process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const publicRpc = 'https://ethereum-sepolia-rpc.publicnode.com';
// UX-04: the app also has a secondary public RPC it fails over to after verifying it. Both are answered by the same fork,
// and an RPC outage below takes both down.
const rpcUrls = [publicRpc, 'https://sepolia.gateway.tenderly.co'];
const anvilUrl = `http://127.0.0.1:${anvilPort}`;
const trader = '0x3a0428c3eb806dbc2bb1816526c4374055013648';
// A fresh address with no code and no Sepolia history: the new LP of this journey.
const newLp = '0x0000000000000000000000000000000000ab0003';
// An existing public LP (slot 1 on Sepolia): its mature position and open commitments are viewed read-only.
const publicLp = '0xac0a549a286bb3b1037e66a026847c35fc1d6e36';
const results = { steps: [], screenshots: [], blockedExternal: [], consoleErrors: [], overflow: {}, rpcIssues: [], rpcCount: 0 };
mkdirSync(out, { recursive: true });

const sleep = ms => new Promise(r => setTimeout(r, ms));
const log = (step, detail = {}) => { results.steps.push({ step, ...detail }); console.log('✓', step, Object.keys(detail).length ? JSON.stringify(detail) : ''); };
async function rpc(method, params = []) {
  const r = await fetch(anvilUrl, { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
  const j = await r.json();
  if (j.error) throw Error(`${method}: ${j.error.message}`);
  return j.result;
}

// ---------------------------------------------------------------- fork, build, static server
execFileSync('npm', ['run', 'build'], { cwd: live, stdio: 'ignore' });
const forkBlock = process.env.UX03_FORK_BLOCK ?? execFileSync('cast', ['block', 'finalized', '--field', 'number', '--rpc-url', forkSource], { encoding: 'utf8' }).trim();
const anvil = spawn('anvil', ['--host', '127.0.0.1', '--port', String(anvilPort), '--accounts', '0', '--fork-url', forkSource,
  '--fork-block-number', forkBlock, '--auto-impersonate', '--block-time', '2', '--no-storage-caching', '--retries', '4', '--timeout', '15000'],
{ stdio: ['ignore', 'pipe', 'pipe'] });
let anvilOut = '';
let legacyContext;
let releasesCtx;
anvil.stdout.on('data', d => { anvilOut += d; globalThis.__anvilTail = (globalThis.__anvilTail ?? '') .slice(-4000) + d; });
const children = [anvil];
process.on('exit', () => children.forEach(child => child.kill()));
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => process.exit(130));
for (let i = 0; i < 120 && !anvilOut.includes(`Listening on 127.0.0.1:${anvilPort}`); i++) await sleep(500);
assert.ok(anvilOut.includes('Listening'), 'anvil did not start');
results.fork = { block: Number(forkBlock), hash: (await rpc('eth_getBlockByNumber', ['0x' + Number(forkBlock).toString(16), false])).hash };
for (const account of [trader, newLp]) await rpc('anvil_setBalance', [account, '0x8ac7230489e80000']);
// New fork blocks continue from the (older) finalized fork block's timestamp. Align the chain with the wall clock so
// the dashboard's 120 s freshness rule sees current blocks, as on live Sepolia.
await rpc('evm_setNextBlockTimestamp', [Math.floor(Date.now() / 1000)]);
await rpc('evm_mine');
// Warm the fork: anvil fetches historical state lazily from its source, which can exceed the dashboard's deliberate 8 s
// public-RPC timeout on first use. The same SDK reads with a long timeout load that state into the fork's memory.
{
  const warm = createPublicClient({ transport: http(anvilUrl, { timeout: 180_000 }) });
  const releases = await connectRouter02(warm);
  legacyContext = releases.legacy;
  releasesCtx = releases;
  for (const release of ['replacement', 'legacy']) {
    const pf = releases[release];
    const reserve = await getLive02Shard(pf);
    await Promise.all([getLive02Capital(pf, reserve), getLive02Oracle(pf), getLive02Lending(pf)]);
  }
  for (const account of [newLp, publicLp]) await getLive02LpPortfolio(releases, account);
  results.warmup = { verifiedAt: Number(releases.verifiedAt.blockNumber) };
}

const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json',
  '.woff2': 'font/woff2', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon' };
const server = createServer((req, res) => {
  let path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (path.endsWith('/')) path += 'index.html';
  const file = join(dist, path);
  if (!file.startsWith(dist) || !existsSync(file) || !statSync(file).isFile()) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'content-type': types[extname(file)] ?? 'application/octet-stream' });
  res.end(readFileSync(file));
}).listen(webPort, '127.0.0.1');
const origin = `http://127.0.0.1:${webPort}`;

// ---------------------------------------------------------------- Chrome over the DevTools pipe
const profile = mkdtempSync(join(tmpdir(), 'ux03-chrome-'));
const chrome = spawn(chromePath, ['--headless=new', '--no-first-run', '--disable-background-networking', '--disable-sync',
  '--disable-extensions', '--remote-debugging-pipe', `--user-data-dir=${profile}`, 'about:blank'],
{ stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });
children.push(chrome);
const pending = new Map();
let buffer = '';
let nextId = 0;
let session;
const handlers = [];
chrome.stdio[4].setEncoding('utf8');
chrome.stdio[4].on('data', chunk => {
  buffer += chunk;
  let end;
  while ((end = buffer.indexOf('\0')) !== -1) {
    const msg = JSON.parse(buffer.slice(0, end));
    buffer = buffer.slice(end + 1);
    if (msg.id && pending.has(msg.id)) {
      const { resolve: ok, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      msg.error ? reject(Error(msg.error.message)) : ok(msg.result);
    } else if (msg.method) handlers.forEach(h => h(msg));
  }
});
function cdp(method, params = {}, sessionId = session) {
  const id = ++nextId;
  return new Promise((ok, reject) => {
    pending.set(id, { resolve: ok, reject });
    chrome.stdio[3].write(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }) + '\0');
  });
}

const cors = [{ name: 'Access-Control-Allow-Origin', value: '*' }, { name: 'Access-Control-Allow-Headers', value: '*' },
  { name: 'Access-Control-Allow-Methods', value: 'POST, OPTIONS' }];
handlers.push(async msg => {
  if (msg.method === 'Fetch.requestPaused') {
    const { requestId, request } = msg.params;
    try {
      if (request.url.startsWith(origin)) return await cdp('Fetch.continueRequest', { requestId });
      if (rpcUrls.some(u => request.url.startsWith(u))) {
        if (rpcDown && request.method !== 'OPTIONS') return await cdp('Fetch.failRequest', { requestId, errorReason: 'ConnectionRefused' });
        if (request.method === 'OPTIONS') return await cdp('Fetch.fulfillRequest', { requestId, responseCode: 204, responseHeaders: cors });
        const started = Date.now();
        const ticket = { t: Date.now(), body: (request.postData ?? `<no postData, entries ${request.postDataEntries?.length}>`).slice(0, 200) };
        globalThis.__inflight ??= new Set(); globalThis.__inflight.add(ticket);
        let body;
        try { body = await (await fetch(anvilUrl, { method: 'POST', headers: { 'content-type': 'application/json' }, body: request.postData })).text(); }
        finally { globalThis.__inflight.delete(ticket); }
        try {
          const calls = [].concat(JSON.parse(request.postData ?? 'null') ?? []);
          const replies = [].concat(JSON.parse(body));
          for (const call of calls) {
            const reply = replies.find(r => r.id === call.id);
            if (reply?.error || Date.now() - started > 4000) {
              results.rpcIssues.push({ method: call.method, ms: Date.now() - started,
                error: reply?.error?.message?.replace(/[\x00-\x1f]+/g, '').slice(0, 120) });
            }
          }
          results.rpcCount += calls.length;
        } catch { results.rpcIssues.push({ unparsed: (request.postData ?? '').slice(0, 80) }); }
        return await cdp('Fetch.fulfillRequest', { requestId, responseCode: 200,
          responseHeaders: [...cors, { name: 'Content-Type', value: 'application/json' }], body: Buffer.from(body).toString('base64') });
      }
      results.blockedExternal.push(request.url);
      return await cdp('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' });
    } catch (error) {
      // A navigation cancels requests still paused here; Chrome then rejects the reply as an invalid interception.
      if (!/Invalid InterceptionId/.test(error.message)) results.consoleErrors.push(`interceptor: ${error.message}`);
    }
  }
  if (msg.method === 'Runtime.exceptionThrown') results.consoleErrors.push(msg.params.exceptionDetails.exception?.description ?? msg.params.exceptionDetails.text);
  // The page declares no icon, so Chrome's default /favicon.ico request 404s (pre-existing; recorded, not a failure).
  if (msg.method === 'Log.entryAdded' && msg.params.entry.url?.endsWith('/favicon.ico')) {
    results.ignored = [...new Set([...(results.ignored ?? []), 'favicon.ico 404 (no icon declared)'])];
    return;
  }
  if (msg.method === 'Log.entryAdded' && msg.params.entry.level === 'error' && !rpcUrls.some(u => msg.params.entry.url?.startsWith(u))) {
    results.consoleErrors.push(`${msg.params.entry.text} ${msg.params.entry.url ?? ''}`.trim());
  }
});

const wallet = `(() => {
  const rpc = ${JSON.stringify(publicRpc)}; let account = ${JSON.stringify(trader)}; const listeners = {}; let id = 0;
  window.__chainId = '0xaa36a7'; window.__walletReject = false;
  const emit = (event, value) => (listeners[event] || []).forEach(f => f(value));
  window.__switchChain = chain => { window.__chainId = chain; emit('chainChanged', chain); };
  window.__switchAccount = next => { account = next; emit('accountsChanged', [next]); };
  const provider = {
    async request({ method, params = [] }) {
      if (method === 'eth_requestAccounts' || method === 'eth_accounts') return [account];
      if (method === 'eth_chainId') return window.__chainId;
      if (method === 'wallet_switchEthereumChain') { window.__switchChain(params[0].chainId); return null; }
      if (method === 'eth_sendTransaction' && window.__walletReject) {
        window.__walletReject = false; throw Object.assign(new Error('User rejected the request.'), { code: 4001 });
      }
      const r = await fetch(rpc, { method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }) });
      const j = await r.json();
      if (j.error) throw Object.assign(new Error(j.error.message), { code: j.error.code });
      return j.result;
    },
    on(event, f) { (listeners[event] ||= []).push(f); },
    removeListener(event, f) { listeners[event] = (listeners[event] || []).filter(x => x !== f); },
  };
  const detail = Object.freeze({ info: { uuid: 'app05-fork-wallet', name: 'Fork test wallet', rdns: 'test.fork.wallet',
    icon: 'data:image/svg+xml,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22/%3E' }, provider });
  const announce = () => window.dispatchEvent(new CustomEvent('eip6963:announceProvider', { detail }));
  window.addEventListener('eip6963:requestProvider', announce);
  announce();
})();`;

await sleep(800);
const { targetId } = await cdp('Target.createTarget', { url: 'about:blank' }, null);
session = (await cdp('Target.attachToTarget', { targetId, flatten: true }, null)).sessionId;
await cdp('Page.enable');
await cdp('Runtime.enable');
await cdp('Log.enable');
await cdp('Fetch.enable', { patterns: [{ urlPattern: '*' }] });
await cdp('Page.addScriptToEvaluateOnNewDocument', { source: wallet });

async function viewport(width, height, mobile = false) {
  await cdp('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile });
}
async function evaluate(expression) {
  const { result, exceptionDetails } = await cdp('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (exceptionDetails) throw Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
  return result.value;
}
async function waitFor(expression, label, timeout = 120_000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    if (await evaluate(expression).catch(() => false)) return;
    await sleep(500);
  }
  const text = await evaluate(`document.querySelector('#wallet-transaction')?.innerText ?? ''`).catch(() => '');
  throw Error(`Timed out waiting for ${label}. Wallet panel: ${text.slice(0, 400)}`);
}
const q = selector => JSON.stringify(selector);
const text = selector => evaluate(`document.querySelector(${q(selector)})?.innerText ?? ''`);
// Settled cards are inside a collapsed section, so their full text is read rather than the rendered text.
const content = selector => evaluate(`document.querySelector(${q(selector)})?.textContent ?? ''`);
async function click(selector) {
  await reveal(evaluate, selector);
  await waitFor(`!!document.querySelector(${q(selector)}) && !document.querySelector(${q(selector)}).disabled`, `enabled ${selector}`);
  await evaluate(`document.querySelector(${q(selector)}).click()`);
}
async function type(selector, value) {
  await reveal(evaluate, selector);
  await evaluate(`(() => { const el = document.querySelector(${q(selector)}); el.value = ${q(value)};
    el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); })()`);
}
async function select(selector, value) { await type(selector, value); }
const txText = () => evaluate(`document.querySelector('#wallet-transaction')?.innerText ?? ''`);
async function shot(name, selector) {
  await sleep(300);
  let clip;
  if (selector) {
    await revealForShot(evaluate, selector);
    const box = await evaluate(`(() => { const el = document.querySelector(${q(selector)}); el.scrollIntoView({ block: 'start' });
      const r = el.getBoundingClientRect(); return { x: r.x, y: r.y + scrollY, width: r.width, height: Math.min(r.height, 2600) }; })()`);
    clip = { ...box, scale: 1 };
  }
  const { data } = await cdp('Page.captureScreenshot', { format: 'jpeg', quality: 70, captureBeyondViewport: true, ...(clip ? { clip } : {}) });
  writeFileSync(join(out, `${name}.jpg`), Buffer.from(data, 'base64'));
  await afterShot(evaluate);
  results.screenshots.push(`${name}.jpg`);
}
async function overflow(label) {
  const value = await evaluate(`({ scroll: document.documentElement.scrollWidth, width: innerWidth })`);
  results.overflow[label] = value;
  assert.ok(value.scroll <= value.width + 1, `horizontal overflow at ${label}: ${JSON.stringify(value)}`);
}
/** Review -> wallet confirmation -> two confirmations -> verified success, then dismiss. */
async function confirm(label, { reject = false } = {}) {
  await waitFor(`document.querySelector('[data-wallet-action="sign"]') !== null`, `${label} review`);
  await evaluate(`document.querySelector('#wallet-transaction details')?.setAttribute('open', '')`);
  const review = await txText();
  if (reject) await evaluate('window.__walletReject = true');
  await click('[data-wallet-action="sign"]');
  if (reject) {
    await waitFor(`/User rejected/.test(document.querySelector('#wallet-transaction').innerText)`, `${label} rejection`);
    return review;
  }
  await waitFor(`/Confirmed success/.test(document.querySelector('#wallet-transaction').innerText)`, `${label} success`, 180_000);
  return review;
}
async function dismiss() {
  await click('[data-wallet-action="dismiss"]');
  await waitFor(`document.querySelector('#wallet-transaction').hidden`, 'dismissed');
}
async function warp(seconds) {
  await rpc('evm_increaseTime', [seconds]);
  await rpc('evm_mine');
}


// ---------------------------------------------------------------- UX-03 helpers
const fork = createPublicClient({ transport: http(anvilUrl, { timeout: 180_000 }) });
const erc20 = parseAbi(['function approve(address,uint256) returns (bool)', 'function transfer(address,uint256) returns (bool)',
  'function balanceOf(address) view returns (uint256)', 'function allowance(address,address) view returns (uint256)']);
const claimsAbi = parseAbi(['function approve(address,uint256,uint256) returns (bool)', 'function balanceOf(address,uint256) view returns (uint256)',
  'function allowance(address,address,uint256) view returns (uint256)']);
const permit2Abi = parseAbi(['function approve(address,address,uint160,uint48)']);
results.timeAdvances = [];
results.forkSetup = [];
const nowOnFork = async () => BigInt((await rpc('eth_getBlockByNumber', ['latest', false])).timestamp);

/** Fork-only impersonated transaction (setup, never part of what the app asked for), waited to a successful receipt. */
async function forkSend(from, to, data, label) {
  const hash = await rpc('eth_sendTransaction', [{ from, to, data }]);
  for (let i = 0; i < 90; i++) {
    const receipt = await rpc('eth_getTransactionReceipt', [hash]);
    if (receipt) {
      assert.equal(receipt.status, '0x1', `${label} reverted`);
      results.forkSetup.push({ label, from, hash });
      return receipt;
    }
    await sleep(1000);
  }
  throw Error(`${label}: no receipt`);
}
/** Advances time on the local anvil fork only. Sepolia time is never touched. */
async function forkWarp(seconds, why) {
  await warp(seconds);
  results.timeAdvances.push({ seconds, why, chainTime: Number(await nowOnFork()) });
  log(`FORK-ONLY time advance of ${seconds} s: ${why}`);
}
/** Marks a screenshot taken after a fork-only time advance. The label is added by this script, not by the app. */
async function forkLabel(text) {
  await evaluate(`(() => { let el = document.getElementById('ux03-fork-label'); if (!el) { el = document.createElement('div');
    el.id = 'ux03-fork-label'; el.style.cssText = 'position:fixed;z-index:99;right:12px;bottom:12px;padding:6px 10px;border-radius:8px;background:#5c2b00;color:#ffd9b3;font:600 12px system-ui;border:1px solid #ffb066';
    document.body.append(el); } el.textContent = ${q(text)}; })()`);
}
const step = (action, token = '') => `document.querySelector('#lp-steps [data-step="${action}"][data-token="${token}"]')?.dataset.status`;
const stepStates = () => evaluate(`[...document.querySelectorAll('#lp-steps [data-step]')].map(li => li.dataset.step + (li.dataset.token ? '/' + li.dataset.token : '') + ':' + li.dataset.status)`);
const snapshotBlock = () => evaluate(`document.querySelector('#lp-position .lp-snapshot a')?.textContent ?? ''`);
async function refreshPortfolio(label) {
  const before = await snapshotBlock();
  // UX-04: the portfolio is read at the index's newest block, which can be the block the previous read used when the
  // refresh comes within the same 2 s fork block. Mine one block first so a newer snapshot exists to be read.
  await rpc('evm_mine');
  await click('#lp-refresh');
  await waitFor(`(document.querySelector('#lp-position .lp-snapshot a')?.textContent ?? '') !== ${q(before)}`, `${label}: new snapshot`, 180_000);
}
/** Signs the inline review shown in an LP panel; the panel advances only after the verified receipt and a re-read. */
async function signLp(panel, label, { reject = false } = {}) {
  await waitFor(`!!document.querySelector('${panel} [data-wallet-action="sign"]')`, `${label} review`, 120_000);
  const review = await text(panel);
  if (reject) await evaluate('window.__walletReject = true');
  await click(`${panel} [data-wallet-action="sign"]`);
  if (reject) await waitFor(`/Nothing was sent/.test(document.querySelector('${panel}').innerText)`, `${label} rejection`);
  return review;
}
// Every address comes from the pinned manifest the app itself uses.
const manifest = releasesCtx.replacement.manifest;
const funded = { address: manifest.tokens.funded.address, id: BigInt(manifest.tokens.funded.claimId) };
const counter = { address: manifest.tokens.counter.address, id: BigInt(manifest.tokens.counter.claimId) };
const gateway = manifest.contracts.gateway.address;
const poolManager = manifest.poolManager.address;
/** Reloads the page; the injected test wallet restarts on its default account, so the LP account is selected again. */
async function reloadAs(account) {
  await cdp('Page.reload');
  await waitFor(`document.querySelector('.live-status')?.dataset.status === 'live'`, 'live after reload', 180_000);
  await evaluate(`window.__switchAccount(${q(account)})`);
}
const balanceOf = (token, who) => fork.readContract({ address: token.address, abi: erc20, functionName: 'balanceOf', args: [who] });
const claimsOf = (token, who) => fork.readContract({ address: poolManager, abi: claimsAbi, functionName: 'balanceOf', args: [who, token.id] });

try {
  // ---------------------------------------------------------------- fork-only funding of a fresh LP account
  await forkSend(trader, funded.address, encodeFunctionData({ abi: erc20, functionName: 'transfer', args: [newLp, 6_000_000_000n] }), 'fund new LP with 6,000 pUSD');
  await forkSend(trader, counter.address, encodeFunctionData({ abi: erc20, functionName: 'transfer', args: [newLp, 10n ** 18n] }), 'fund new LP with 1 pETH');
  assert.equal(await balanceOf(funded, newLp), 6_000_000_000n);
  log('fork-only: fresh LP account funded by the impersonated trader', { newLp });

  // ---------------------------------------------------------------- an existing public LP, viewed read-only
  await viewport(1280, 900);
  await cdp('Page.navigate', { url: `${origin}/live/#liquidity` });
  await waitFor(`document.querySelector('.live-status')?.dataset.status === 'live'`, 'live status', 180_000);
  await evaluate(`window.__switchAccount(${q(publicLp)})`);
  await click('[data-connector="app05-fork-wallet"]');
  await cdp('Page.navigate', { url: `${origin}/live/#liquidity` });
  await waitFor(`!!document.querySelector('#lp-position [data-tile="position"]')`, 'existing LP portfolio', 180_000);
  const existing = await text('#lp-position');
  assert.match(existing, /Fully withdrawable now/);
  assert.match(existing, /These parts add up to your committed 74\.71018 pUSD/, 'exposures reconcile to the committed balance');
  assert.match(existing, /The unexpired lots reproduce the shard’s own floor|No deposits found/);
  assert.match(await content('#lp-position [data-settlement]'), /−271\.180841 pUSD · \+0\.174841763220136926 pETH/);
  await evaluate(`document.getElementById('lp-history').open = true`);
  await shot('desktop-lp-existing-public', '#lp');
  log('existing public LP: mature lots, two open trades reconciled to the committed balance, verified net settlement', { publicLp });

  // ---------------------------------------------------------------- new LP: empty portfolio
  await evaluate(`window.__switchAccount(${q(newLp)})`);
  await waitFor(`!!document.querySelector('#lp-position [data-lp-state="new"]')`, 'new LP empty state', 180_000);
  await shot('desktop-lp-new', '#lp');
  log('a new LP sees an empty portfolio with the minimum and holding period explained');

  // ---------------------------------------------------------------- guided deposit with an interruption after every step
  await evaluate(`document.getElementById('deposit-panel').open = true`);
  await type('#lp-deposit [name="funded"]', '500');
  await waitFor(`/1,000 pUSD minimum/.test(document.querySelector('#lp-steps').innerText)`, 'minimum deposit error');
  assert.equal(await evaluate(`document.querySelector('#lp-deposit-next').disabled`), true);
  log('below-minimum deposit refused before any wallet request');
  await type('#lp-deposit [name="funded"]', '1500');
  await waitFor(`${step('approve-gateway', 'funded')} === 'next'`, 'deposit plan');
  assert.deepEqual(await stepStates(), ['approve-gateway/funded:next', 'mint-claims/funded:pending', 'approve-claims/funded:pending', 'deposit:pending', 'verify:pending']);
  await shot('desktop-deposit-plan', '#deposit-panel');
  log('the guided deposit lists only the steps the wallet needs');

  await click('#lp-deposit-next');
  const approveReview = await signLp('#lp-deposit-tx', 'gateway approval');
  assert.match(approveReview, /Approve the claim gateway/);
  assert.match(approveReview, /Exact amount\s+1,500 pUSD/);
  await waitFor(`${step('approve-gateway', 'funded')} === 'done' && ${step('mint-claims', 'funded')} === 'next' && document.querySelector('#lp-deposit-tx').innerHTML.trim() === ''`, 'gateway approval verified', 180_000);
  assert.equal(await fork.readContract({ address: funded.address, abi: erc20, functionName: 'allowance', args: [newLp, gateway] }), 1_500_000_000n, 'exact');
  log('step 1 confirmed and verified: exact 1,500 pUSD gateway approval');

  await reloadAs(newLp);
  await waitFor(`${step('mint-claims', 'funded')} === 'next' && ${step('approve-gateway', 'funded')} === 'done'`, 'resumed after reload', 180_000);
  assert.match(await text('#lp-steps'), /Resuming your deposit/);
  await shot('desktop-deposit-resumed', '#deposit-panel');
  log('interrupted after step 1 (reload): the remaining steps are rebuilt from chain state');

  await click('#lp-deposit-next');
  assert.match(await signLp('#lp-deposit-tx', 'mint'), /Mint ERC-6909 claims/);
  await waitFor(`${step('approve-claims', 'funded')} === 'next' && document.querySelector('#lp-deposit-tx').innerHTML.trim() === ''`, 'mint verified', 180_000);
  assert.equal(await claimsOf(funded, newLp), 1_500_000_000n);
  await evaluate(`window.__switchAccount(${q(trader)})`);
  await waitFor(`!document.querySelector('#lp-steps [data-step]') || document.querySelector('#lp-deposit [name="funded"]').value === '0'`, 'other wallet has no plan');
  assert.equal(await evaluate(`document.querySelector('#lp-deposit [name="funded"]').value`), '0', 'amounts are not carried to another account');
  await evaluate(`window.__switchAccount(${q(newLp)})`);
  await waitFor(`${step('approve-claims', 'funded')} === 'next' && ${step('mint-claims', 'funded')} === 'done'`, 'plan restored for the LP', 180_000);
  log('interrupted after step 2 (wallet switch and back): only this wallet sees its plan, which resumes at the claim approval');

  await click('#lp-deposit-next');
  assert.match(await signLp('#lp-deposit-tx', 'claim approval'), /Approve the shard for claims/);
  await waitFor(`${step('deposit')} === 'next' && document.querySelector('#lp-deposit-tx').innerHTML.trim() === ''`, 'claim approval verified', 180_000);
  await reloadAs(newLp);
  await waitFor(`${step('deposit')} === 'next' && ${step('approve-claims', 'funded')} === 'done'`, 'resumed at deposit', 180_000);
  log('interrupted after step 3 (reload): only the deposit remains');

  await click('#lp-deposit-next');
  await signLp('#lp-deposit-tx', 'deposit', { reject: true });
  assert.match(await text('#lp-deposit-tx'), /your tokens and claims stay in your wallet/);
  await shot('desktop-deposit-rejected', '#deposit-panel');
  await click('#lp-deposit-tx [data-wallet-action="dismiss"]');
  await waitFor(`${step('deposit')} === 'next'`, 'deposit offered again after rejection');
  assert.equal(await claimsOf(funded, newLp), 1_500_000_000n, 'a rejected deposit moved nothing');
  log('a rejected deposit sends nothing and keeps the claims; the step is offered again');

  await click('#lp-deposit-next');
  assert.match(await signLp('#lp-deposit-tx', 'deposit'), /Deposit to the shared shard/);
  await waitFor(`${step('deposit')} === 'done' && document.querySelector('#lp-deposit-tx').innerHTML.trim() === ''`, 'deposit confirmed', 180_000);
  await reloadAs(newLp); // interrupted after step 4: verification must come from the chain
  await waitFor(`${step('verify')} === 'done'`, 'deposit verified after reload', 180_000);
  const verified = await text('#lp-steps');
  assert.match(verified, /Verified at block [\d,]+: your deposit of 1,500 pUSD · 0 pETH is in the reserve/);
  const onChain = await getLive02LpPortfolio(releasesCtx, newLp);
  const lot1 = onChain.lots.lots.at(-1);
  assert.equal(lot1.maturesAt, lot1.depositedAt + 86_400n);
  assert.ok(verified.includes(`(block ${lot1.blockNumber.toLocaleString('en-US')} time + 86,400 s)`), 'maturity from the deposit block');
  assert.equal(await claimsOf(funded, newLp), 0n);
  await shot('desktop-deposit-verified', '#deposit-panel');
  await click('#lp-deposit-next'); // Done
  await waitFor(`!document.querySelector('#lp-steps .lp-result')`, 'plan cleared');
  log('step 4 confirmed; after a reload the position and its 24 h maturity are verified from the chain', { lotBlock: Number(lot1.blockNumber) });

  // ---------------------------------------------------------------- before maturity: nothing withdrawable
  await evaluate(`document.getElementById('withdraw-panel').open = true`);
  await waitFor(`/Nothing can be withdrawn yet/.test(document.querySelector('#lp-withdraw-why').innerText)`, 'withdrawal refused before maturity', 120_000);
  assert.equal(await evaluate(`document.querySelector('#lp-withdraw-review').disabled`), true);
  assert.match(await text('#lp-withdraw-summary'), /Held by maturity\s+1,500 pUSD · 0 pETH/);
  await shot('desktop-withdraw-before-maturity', '#withdraw-panel');
  log('before maturity the withdrawal is not offered, and the panel says why and until when');

  // ---------------------------------------------------------------- a trade commits part of the LP's capital
  await sleep(14_000); // the new tranche activates 12 s after the deposit block
  const pf = releasesCtx.replacement;
  const sale = await quoteLive02Trade(pf, { kind: 'sellA', amount: 10n ** 18n }, 100n);
  const permit2 = manifest.permit2.address;
  const universalRouter = manifest.universalRouter.address;
  await forkSend(trader, counter.address, encodeFunctionData({ abi: erc20, functionName: 'approve', args: [permit2, 10n ** 18n] }), 'trader pETH approval (fork-only)');
  await forkSend(trader, permit2, encodeFunctionData({ abi: permit2Abi, functionName: 'approve',
    args: [counter.address, universalRouter, 10n ** 18n, Number(sale.intent.order.deadline + 600n)] }), 'trader Permit2 authorization (fork-only)');
  const tx = encodeLive02Trade(pf.manifest, sale.intent.order);
  await forkSend(trader, tx.to, tx.data, 'trader sells 1 pETH through Hook A (fork-only)');
  await refreshPortfolio('after trade');
  await waitFor(`/These parts add up to your committed/.test(document.querySelector('#lp-position').innerText)`, 'committed capital reconciled', 120_000);
  const committed = await text('#lp-position [data-tile="committed"]');
  assert.match(committed, /1 open trade/);
  await shot('desktop-lp-committed', '#lp-position');
  log('another account\'s trade commits part of the new LP\'s capital; the exposure reconciles to the committed balance', { committed: committed.replace(/\s+/g, ' ') });

  // ---------------------------------------------------------------- a second deposit (pETH) two hours later
  await forkWarp(7_200, 'give the second deposit a later maturity than the first');
  await evaluate(`document.getElementById('deposit-panel').open = true`);
  await evaluate(`document.querySelector('#lp-deposit [name="use-funded"]').checked = false`);
  await click('#lp-deposit [name="use-counter"]');
  await type('#lp-deposit [name="counter"]', '0.5');
  await waitFor(`${step('approve-gateway', 'counter')} === 'next'`, 'pETH deposit plan');
  for (const [i, expected] of ['Approve the claim gateway', 'Mint ERC-6909 claims', 'Approve the shard for claims', 'Deposit to the shared shard'].entries()) {
    await click('#lp-deposit-next');
    assert.match(await signLp('#lp-deposit-tx', `pETH deposit step ${i + 1}`), new RegExp(expected));
    await waitFor(i < 3 ? `document.querySelectorAll('#lp-steps [data-status="done"]').length >= ${i + 1} && !document.querySelector('#lp-deposit-tx [data-wallet-action]')`
      : `${step('verify')} === 'done'`, `pETH deposit step ${i + 1} verified`, 180_000);
  }
  await click('#lp-deposit-next');
  await refreshPortfolio('two lots');
  await waitFor(`document.querySelectorAll('#lp-position [data-lot]').length === 2`, 'two lots', 120_000);
  await forkLabel('Isolated Sepolia fork · time advanced 2 h (fork only)');
  await shot('desktop-lp-two-lots', '#lp-position');
  log('two deposits with different maturities are listed separately with block-time progress');

  // ---------------------------------------------------------------- first lot matures; the trade's deadline has passed
  const lots = (await getLive02LpPortfolio(releasesCtx, newLp)).lots.lots;
  await forkWarp(Number(lots[0].maturesAt - await nowOnFork() + 1n), 'mature the first lot only');
  await refreshPortfolio('first lot mature');
  await waitFor(`document.querySelector('#lp-position [data-lot][data-mature="true"]') && document.querySelector('#lp-position [data-lot][data-mature="false"]')`, 'one mature, one not', 120_000);
  assert.match(await text('#lp-position'), /Partially withdrawable now/);
  assert.match(await text('#lp-position'), /No combined value: the price reference at this block is out of date/, 'stale price: no equivalent value');
  await forkLabel('Isolated Sepolia fork · time advanced past the first lot (fork only)');
  await shot('desktop-lp-partially-mature', '#lp-position');
  log('first lot mature, second not: partially withdrawable; the stale price withholds combined values, quantities stay');

  await click('#lp-position [data-lp-settle="recover"]');
  assert.match(await confirm('in-kind recovery of the expired trade'), /Recover an expired commitment in kind/);
  await dismiss();
  await cdp('Page.navigate', { url: `${origin}/live/#liquidity` });
  await refreshPortfolio('after recovery');
  await waitFor(`/None of your capital funds an open trade/.test(document.querySelector('#lp-position').innerText)`, 'no exposure after recovery', 120_000);
  const settlement = await content('#lp-position [data-settlement]');
  assert.match(settlement, /^−[\d.,]+ pUSD · \+[\d.,]+ pETH/, 'negative pUSD, positive pETH');
  assert.match(await text('#lp-position'), /pUSD exchanged for pETH, not necessarily a loss/);
  await evaluate(`document.getElementById('lp-history').open = true`);
  await forkLabel('Isolated Sepolia fork · time advanced (fork only)');
  await shot('desktop-lp-settlement', '#lp-position');
  log('the expired trade is recovered in kind from the LP view; the settlement result is negative pUSD with pETH received', { settlement });

  // ---------------------------------------------------------------- partial withdrawal of the eligible amount
  await evaluate(`document.getElementById('withdraw-panel').open = true`);
  await click('[data-lp-share="50"]');
  await waitFor(`/Estimated payout/.test(document.querySelector('#lp-withdraw-preview').innerText)`, 'withdrawal preview', 120_000);
  const estimate = (await text('#lp-withdraw-preview')).match(/Estimated payout: (.+?) as claims/)[1];
  await forkLabel('Isolated Sepolia fork · time advanced (fork only)');
  await shot('desktop-withdraw-preview', '#withdraw-panel');
  const before = { funded: await claimsOf(funded, newLp), counter: await claimsOf(counter, newLp) };
  await click('#lp-withdraw-review');
  assert.match(await signLp('#lp-withdraw-tx', 'partial withdrawal'), /Simulated payout at the review block/);
  await waitFor(`/Withdrew /.test(document.querySelector('#lp-withdraw-preview').innerText)`, 'withdrawal verified', 180_000);
  assert.match(await text('#lp-withdraw-preview'), new RegExp(`Withdrew ${estimate.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} as claims`), 'paid exactly the previewed amount');
  const paidClaims = { funded: await claimsOf(funded, newLp) - before.funded, counter: await claimsOf(counter, newLp) - before.counter };
  assert.ok(paidClaims.funded > 0n);
  log('50% of the eligible amount: previewed by simulation, reviewed, confirmed and paid exactly as claims', { estimate });

  // ---------------------------------------------------------------- claims back to tokens: missing and sufficient allowances
  await forkSend(newLp, poolManager, encodeFunctionData({ abi: claimsAbi, functionName: 'approve', args: [gateway, counter.id, 10n * 10n ** 18n] }),
    'fork-only: pre-existing pETH claim allowance to the gateway (sufficient-allowance case)');
  await evaluate(`document.getElementById('claims-panel').open = true`);
  await waitFor(`!!document.querySelector('[data-lp-claims="funded"][data-claims-step="approve"]')`, 'pUSD claims need an approval', 120_000);
  await shot('desktop-claims-plan', '#claims-panel');
  await click('[data-lp-claims="funded"]');
  assert.match(await signLp('#lp-claims-tx', 'claim approval'), /Approve the claim gateway to convert claims/);
  await waitFor(`!!document.querySelector('[data-lp-claims="funded"][data-claims-step="convert"]')`, 'pUSD convert offered', 180_000);
  const tokensBefore = await balanceOf(funded, newLp);
  const claimsBefore = await claimsOf(funded, newLp);
  await click('[data-lp-claims="funded"]');
  assert.match(await signLp('#lp-claims-tx', 'pUSD conversion'), /Convert claims to tokens/);
  await waitFor(`/Converted /.test(document.querySelector('#lp-claims').innerText)`, 'pUSD converted', 180_000);
  assert.equal(await balanceOf(funded, newLp) - tokensBefore, claimsBefore, 'every claim came back as a token');
  assert.equal(await claimsOf(funded, newLp), 0n);
  if (await claimsOf(counter, newLp) > 0n) {
    await waitFor(`!!document.querySelector('[data-lp-claims="counter"][data-claims-step="convert"]')`, 'pETH needs no approval', 120_000);
    assert.match(await text('[data-claims-token="counter"]'), /Already in place/);
    await click('[data-lp-claims="counter"]');
    await signLp('#lp-claims-tx', 'pETH conversion');
    await waitFor(`/Converted .* pETH/.test(document.querySelector('#lp-claims').innerText)`, 'pETH converted', 180_000);
    assert.equal(await claimsOf(counter, newLp), 0n);
  }
  await shot('desktop-claims-converted', '#claims-panel');
  log('claims converted to tokens: pUSD after an exact claim approval, pETH with an existing allowance and no extra request');

  // ---------------------------------------------------------------- all lots mature: full eligible withdrawal
  await forkWarp(Number(lots[1].maturesAt - await nowOnFork() + 1n), 'mature the second lot');
  await refreshPortfolio('all mature');
  await waitFor(`/Fully withdrawable now/.test(document.querySelector('#lp-position').innerText)`, 'fully withdrawable', 120_000);
  await evaluate(`document.getElementById('withdraw-panel').open = true`);
  await click('[data-lp-share="100"]');
  await waitFor(`/Estimated payout/.test(document.querySelector('#lp-withdraw-preview').innerText)`, 'full preview', 120_000);
  await click('#lp-withdraw-review');
  await signLp('#lp-withdraw-tx', 'full withdrawal');
  await waitFor(`/Withdrew /.test(document.querySelector('#lp-withdraw-preview').innerText)`, 'full withdrawal verified', 180_000);
  const after = await getLive02LpPortfolio(releasesCtx, newLp);
  assert.equal(after.capital.funded.unlocked + after.capital.counter.unlocked, 0n, 'nothing unlocked remains');
  await forkLabel('Isolated Sepolia fork · time advanced past both lots (fork only)');
  await shot('desktop-withdraw-full', '#lp');
  log('after both lots mature the whole eligible balance is withdrawn');

  // Existing claims make a new deposit shorter: no mint step.
  await evaluate(`document.getElementById('deposit-panel').open = true`);
  await click('[data-lp-use-claims]');
  await waitFor(`!!document.querySelector('#lp-steps [data-step="deposit"]')`, 'claims deposit plan');
  const reuse = await stepStates();
  assert.ok(!reuse.some(s => s.startsWith('mint-claims')), `no mint: ${reuse}`);
  await shot('desktop-deposit-existing-claims', '#deposit-panel');
  await type('#lp-deposit [name="funded"]', '0');
  await type('#lp-deposit [name="counter"]', '0');
  log('a deposit from claims already held skips the conversion steps', { steps: reuse });

  // ---------------------------------------------------------------- RPC outage and wrong network
  rpcDown = true;
  await click('#lp-refresh');
  await waitFor(`!!document.querySelector('#lp-position .lp-stale')`, 'last verified snapshot kept', 120_000);
  assert.match(await text('#lp-position .lp-stale'), /Showing the last verified snapshot, block/);
  await shot('desktop-lp-rpc-down', '#lp-position');
  rpcDown = false;
  await refreshPortfolio('after outage');
  assert.equal(await evaluate(`!!document.querySelector('#lp-position .lp-stale')`), false);
  log('during an RPC outage the last verified snapshot stays, labelled with its block');
  await evaluate(`window.__switchChain('0x1')`);
  await waitFor(`/Switch to Ethereum Sepolia/.test(document.querySelector('#lp-status').innerText)`, 'wrong network');
  await shot('desktop-lp-wrong-network', '#lp');
  await evaluate(`window.__switchChain('0xaa36a7')`);
  await waitFor(`document.querySelector('#lp-status').innerText === ''`, 'network restored', 120_000);
  log('wrong network blocks LP actions with a plain instruction');

  // ---------------------------------------------------------------- tablet and mobile
  for (const [name, width, height] of [['tablet', 820, 1180], ['mobile', 390, 844]]) {
    await viewport(width, height, name === 'mobile');
    await evaluate(`window.__switchAccount(${q(publicLp)})`);
    await cdp('Page.navigate', { url: `${origin}/live/#liquidity` });
    await waitFor(`!!document.querySelector('#lp-position [data-tile="position"]')`, `${name} portfolio`, 180_000);
    await overflow(`${name}-lp`);
    await shot(`${name}-lp`, '#lp');
    await evaluate(`document.getElementById('withdraw-panel').open = true`);
    await overflow(`${name}-withdraw`);
    await shot(`${name}-withdraw`, '#withdraw-panel');
  }
  await viewport(1280, 900);
  log('tablet (820 px) and mobile (390 px) layouts without horizontal overflow');

  await overflow('desktop-final');
  results.passed = true;
} catch (error) {
  results.passed = false;
  results.error = error.message;
  results.diagInflight = [...(globalThis.__inflight ?? [])].map(x => ({ age: Date.now() - x.t, body: x.body }));
  results.diagAnvilTail = (globalThis.__anvilTail ?? '').slice(-1500);
  await shot('failure').catch(() => {});
  console.error(error);
} finally {
  results.consoleErrors = [...new Set(results.consoleErrors)];
  results.blockedExternal = [...new Set(results.blockedExternal)];
  writeFileSync(join(out, 'results.json'), JSON.stringify(results, null, 2) + '\n');
  chrome.kill();
  anvil.kill();
  server.close();
}
if (!results.passed) process.exit(1);
if (results.consoleErrors.length) { console.error('Console errors:', results.consoleErrors); process.exit(1); }
console.log(`UX-03 LP journey passed: ${results.steps.length} steps, ${results.screenshots.length} screenshots.`);
