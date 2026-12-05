// DEMO-01 judge journey on an isolated Sepolia fork. Run: npm run test:e2e:judge (needs anvil, cast, python3, Chrome).
// Same harness as the APP-05 test (scripts/e2e-fork.mjs): anvil forks Ethereum Sepolia at a finalized block on
// 127.0.0.1, the production builds are served from 127.0.0.1, Chrome's requests to the public Sepolia RPC are answered
// by the fork and every other external request is blocked and recorded. The judge is a fresh address with no history:
// it starts without ETH or tokens, receives 0.05 ETH (fork balance fixture) and its test tokens through
// script/demo01/fund_judge.py in fork-rehearsal mode, then walks the whole journey in the browser through an injected
// EIP-6963 test wallet (impersonation; no key). New regression evidence goes to cache/ux01/judge unless DEMO01_OUT is set.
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
import { getLive02Capital, getLive02Lending, getLive02Lp, getLive02Oracle, getLive02Shard } from '../../../../sdk/src/live02-reads.ts';

const root = resolve(fileURLToPath(new URL('../../../../', import.meta.url)));
const live = join(root, 'frontend/rc1-dashboard/live');
const dist = join(live, 'dist');
const out = resolve(process.env.DEMO01_OUT ?? join(root, 'cache/ux01/judge'));
const siteDir = join(root, 'frontend/website');
const anvilPort = Number(process.env.DEMO01_ANVIL_PORT ?? 18670);
const webPort = Number(process.env.DEMO01_WEB_PORT ?? 18671);
const sitePort = webPort + 1;
const forkSource = process.env.DEMO01_FORK_URL ?? 'https://sepolia.gateway.tenderly.co';
const chromePath = process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const publicRpc = 'https://ethereum-sepolia-rpc.publicnode.com';
// UX-04: the app also has a secondary public RPC it fails over to after verifying it. Both are answered by the same fork,
// and an RPC outage below takes both down.
const rpcUrls = [publicRpc, 'https://sepolia.gateway.tenderly.co'];
const anvilUrl = `http://127.0.0.1:${anvilPort}`;
const deployer = '0xa5b709025224ba08b8efff1b0d1d28e970a34cf3';
// A fresh judge address derived from a label: no key exists for it; the fork impersonates it.
const judge = ('0x' + execFileSync('cast', ['keccak', 'demo01-e2e-judge'], { encoding: 'utf8' }).trim().slice(-40)).toLowerCase();
const results = { judge, steps: [], screenshots: [], blockedExternal: [], consoleErrors: [], overflow: {}, rpcIssues: [], rpcCount: 0 };
let rpcDown = false;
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
const siteOut = mkdtempSync(join(tmpdir(), 'demo01-site-'));
execFileSync('npx', ['vite', 'build', '--outDir', siteOut, '--emptyOutDir'], { cwd: siteDir, stdio: 'ignore',
  env: { ...process.env, DASHBOARD_URL: `http://127.0.0.1:${webPort}/` } });
const forkBlock = execFileSync('cast', ['block', 'finalized', '--field', 'number', '--rpc-url', forkSource], { encoding: 'utf8' }).trim();
const anvil = spawn('anvil', ['--host', '127.0.0.1', '--port', String(anvilPort), '--accounts', '0', '--fork-url', forkSource,
  '--fork-block-number', forkBlock, '--auto-impersonate', '--block-time', '2', '--no-storage-caching', '--retries', '8', '--timeout', '45000'],
{ stdio: ['ignore', 'pipe', 'pipe'] });
let anvilOut = '';
anvil.stdout.on('data', d => { anvilOut += d; });
const children = [anvil];
process.on('exit', () => children.forEach(child => child.kill()));
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => process.exit(130));
for (let i = 0; i < 120 && !anvilOut.includes(`Listening on 127.0.0.1:${anvilPort}`); i++) await sleep(500);
assert.ok(anvilOut.includes('Listening'), 'anvil did not start');
results.fork = { block: Number(forkBlock), hash: (await rpc('eth_getBlockByNumber', ['0x' + Number(forkBlock).toString(16), false])).hash };
// New fork blocks continue from the (older) finalized fork block's timestamp. Align the chain with the wall clock so
// the dashboard's 120 s freshness rule sees current blocks, as on live Sepolia.
await rpc('evm_setNextBlockTimestamp', [Math.floor(Date.now() / 1000)]);
await rpc('evm_mine');
// Warm the fork: anvil fetches historical state lazily from its source, which can exceed the dashboard's deliberate 8 s
// public-RPC timeout on first use. The same SDK reads with a long timeout load that state into the fork's memory.
{
  const warm = createPublicClient({ transport: http(anvilUrl, { timeout: 180_000 }) });
  const releases = await connectRouter02(warm);
  for (const release of ['replacement', 'legacy']) {
    const pf = releases[release];
    const reserve = await getLive02Shard(pf);
    await Promise.all([getLive02Capital(pf, reserve), getLive02Oracle(pf), getLive02Lending(pf)]);
  }
  await getLive02Lp(releases.replacement, judge);
  results.warmup = { verifiedAt: Number(releases.verifiedAt.blockNumber) };
}

const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json',
  '.woff2': 'font/woff2', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.webp': 'image/webp' };
const server = createServer((req, res) => {
  let path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (path.endsWith('/')) path += 'index.html';
  const file = join(dist, path);
  if (!file.startsWith(dist) || !existsSync(file) || !statSync(file).isFile()) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'content-type': types[extname(file)] ?? 'application/octet-stream' });
  res.end(readFileSync(file));
}).listen(webPort, '127.0.0.1');
const origin = `http://127.0.0.1:${webPort}`;
const site = createServer((req, res) => {
  let path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (path.endsWith('/')) path += 'index.html';
  const file = join(siteOut, path);
  if (!file.startsWith(siteOut) || !existsSync(file) || !statSync(file).isFile()) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'content-type': types[extname(file)] ?? 'application/octet-stream' });
  res.end(readFileSync(file));
}).listen(sitePort, '127.0.0.1');
const siteOrigin = `http://127.0.0.1:${sitePort}`;

// ---------------------------------------------------------------- Chrome over the DevTools pipe
const profile = mkdtempSync(join(tmpdir(), 'demo01-chrome-'));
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
      if (request.url.startsWith(origin) || request.url.startsWith(siteOrigin)) return await cdp('Fetch.continueRequest', { requestId });
      if (rpcUrls.some(u => request.url.startsWith(u)) && rpcDown) {
        results.rpcDownRequests = (results.rpcDownRequests ?? 0) + 1;
        return await cdp('Fetch.failRequest', { requestId, errorReason: 'ConnectionFailed' });
      }
      if (rpcUrls.some(u => request.url.startsWith(u))) {
        if (request.method === 'OPTIONS') return await cdp('Fetch.fulfillRequest', { requestId, responseCode: 204, responseHeaders: cors });
        const started = Date.now();
        const body = await (await fetch(anvilUrl, { method: 'POST', headers: { 'content-type': 'application/json' }, body: request.postData })).text();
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
  if (location.search.includes('nowallet') || !location.pathname.includes('/live/')) return;
  const rpc = ${JSON.stringify(publicRpc)}; const account = ${JSON.stringify(judge)}; const listeners = {}; let id = 0;
  window.__chainId = '0xaa36a7'; window.__walletReject = false;
  const emit = (event, value) => (listeners[event] || []).forEach(f => f(value));
  window.__switchChain = chain => { window.__chainId = chain; emit('chainChanged', chain); };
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
  const detail = Object.freeze({ info: { uuid: 'demo01-fork-wallet', name: 'Fork test wallet', rdns: 'test.fork.wallet',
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
// Guided trades are reviewed inside Trade; other transactions on the Wallet page.
// UX-05: receipts keep their details collapsed ("Full receipt"); open them before reading, as a user would.
const txText = () => evaluate(`(() => { document.querySelectorAll('.guide-transaction details, #wallet-transaction details').forEach(d => { d.open = true; });
  return (document.querySelector('.guide-transaction')?.innerText || document.querySelector('#wallet-transaction')?.innerText) ?? ''; })()`);
const text = selector => evaluate(`document.querySelector(${q(selector)})?.innerText ?? ''`);
const metric = name => evaluate(`document.querySelector('[data-metric="${name}"]')?.dataset.raw ?? null`);
const startStates = () => evaluate(`[...document.querySelectorAll('[data-start-step]')].map(e => e.dataset.startStep + ':' + e.dataset.state).join(' ')`);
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
  await evaluate(`document.querySelectorAll('.guide-transaction details, #wallet-transaction details').forEach(d => d.setAttribute('open', ''))`);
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

const raw6 = s => { const [w, f = ''] = s.replace(/,/g, '').split('.'); return BigInt(w) * 10n ** 6n + BigInt((f + '000000').slice(0, 6)); };
const expiryValue = `(() => { const d = new Date(Date.now() + 7 * 86400e3); const p = n => String(n).padStart(2, '0');
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + 'T' + p(d.getHours()) + ':' + p(d.getMinutes()); })()`;
async function approval(token, kind, amount) {
  await waitFor(`!document.querySelector('#approval-form').hidden`, 'approval form');
  await select('#approval-form [name="token"]', token);
  await select('#approval-form [name="kind"]', kind);
  await type('#approval-form [name="amount"]', amount);
  if (kind === 'permit2') await type('#approval-form [name="expiry"]', await evaluate(expiryValue));
  await click('#approval-form button[type="submit"]');
}
async function quote(kind, { amount, quoteId } = {}) {
  const recycle = kind.includes('recycle');
  if (recycle) await select('#settlement-form [name="kind"]', kind);
  else await click(`#trade-form [value="${kind}"]`);
  const form = recycle ? '#settlement-form' : '#trade-form';
  if (amount !== undefined) await type(form + ' [name="amount"]', amount);
  if (quoteId !== undefined) await type(form + ' [name="quoteId"]', quoteId);
  await click(form + ' button[type="submit"]');
}
async function refreshOverview() {
  await waitFor(`document.querySelector('#refresh-live') && document.querySelector('#refresh-live').getAttribute('aria-disabled') !== 'true'`, 'refresh enabled');
  const before = await evaluate(`document.querySelector('[data-metric="block"]')?.innerText`);
  await click('#refresh-live');
  await waitFor(`document.querySelector('.live-status')?.dataset.status === 'live' &&
    document.querySelector('[data-metric="block"]')?.innerText !== ${q(before)}`, 'overview refreshed', 60_000);
}
async function reloadLive(label) {
  await cdp('Page.reload');
  await waitFor(`document.querySelector('.live-status')?.dataset.status === 'live'`, `live after ${label}`, 180_000);
  await reveal(evaluate, '#wallet-balances');
  await waitFor(`/Wallet snapshot/.test(document.querySelector('#wallet').innerText)`, `wallet after ${label}`, 120_000);
}
function fundJudge(asset) {
  const env = { ...process.env, DEMO01_FORK_TEST: '1', DEMO01_RPC: anvilUrl, DEMO01_XRPC: anvilUrl, DEMO01_STATE_DIR: fundingState };
  const tool = ['-I', join(root, 'script/demo01/fund_judge.py')];
  const preview = execFileSync('python3', [...tool, 'preview', '--judge', judge, '--asset', asset, '--label', 'e2e judge'], { env, encoding: 'utf8' });
  const approvalHash = preview.match(/Approval SHA-256\s+([0-9a-f]{64})/)[1];
  execFileSync('python3', [...tool, 'sign', '--approve', approvalHash], { env, encoding: 'utf8' });
  execFileSync('python3', [...tool, 'broadcast', '--approve', approvalHash], { env, encoding: 'utf8' });
  const verified = execFileSync('python3', [...tool, 'verify', '--timeout', '120'], { env, encoding: 'utf8' }).trim();
  return { asset, approvalHash, preview: preview.split('\n').filter(l => /Call|Amount|Gas limit/.test(l)).map(l => l.trim()), verified };
}
const fundingState = mkdtempSync(join(tmpdir(), 'demo01-funding-'));

try {
  // ---------------------------------------------------------------- website quickstart
  await viewport(1280, 900);
  await cdp('Page.navigate', { url: `${siteOrigin}/` });
  // The page is static HTML: wait for the parser to finish, not just for the first node of the section to appear.
  await waitFor(`document.readyState !== 'loading' && !!document.querySelector('#judges .token-note')`, 'website quickstart');
  assert.match(await text('#judges'), /pUSD and pETH are Porkfolio test tokens/);
  const liveLp = await evaluate(`document.querySelector('#judges a[href$="/live/#lp"]').href`);
  assert.equal(liveLp, `${origin}/live/#lp`);
  await shot('desktop-website-quickstart', '#judges');
  await overflow('desktop-website');
  log('website quickstart: six steps, token disclaimer, links into the live dashboard', { liveLp });

  // ---------------------------------------------------------------- read-only visitor (no wallet)
  await cdp('Page.navigate', { url: `${origin}/live/?nowallet#start` });
  await waitFor(`document.querySelector('.live-status')?.dataset.status === 'live'`, 'live status (read-only)', 180_000);
  await waitFor(`!!document.querySelector('[data-start-step]')`, 'start checklist');
  assert.equal(await startStates(), '1:done 2:todo 3:todo 4:todo 5:todo 6:todo');
  assert.match(await text('#start'), /No browser wallet was found/);
  assert.equal(await evaluate(`document.querySelectorAll('[data-receipt]').length`), 6);
  await overflow('desktop-live-readonly');
  await shot('desktop-readonly-start', '#start');
  await shot('desktop-why', '#why');
  await shot('desktop-receipts', '#receipts');
  const fundable = BigInt(await metric('fundable'));
  await quote('sellA', { amount: '0.5' });
  // Without a wallet the quote shows the trade steps and a connect prompt; there is nothing to review or sign.
  await waitFor(`!!document.querySelector('#trade-quote .guide')`, 'read-only Hook A quote');
  assert.equal(await evaluate(`document.querySelector('[data-trade-review], [data-guide-step]')`), null);
  const quoteA = await text('#trade-quote');
  assert.match(quoteA, /Minimum pUSD output/);
  assert.match(quoteA, /Connect a Sepolia wallet to approve and confirm this trade/);
  await shot('desktop-readonly-quote-hook-a', '#trade');
  await quote('sellB', { amount: '500' });
  await waitFor(`/Maximum payment/.test(document.querySelector('#trade-quote').innerText)`, 'read-only Hook B quote');
  await reveal(evaluate, '#trade-quote details dl');
  assert.match(await text('#trade-quote'), /Size-dependent edge/);
  await shot('desktop-readonly-quote-hook-b', '#trade');
  const tooLarge = (fundable / 10n ** 6n + 1n).toString();
  await quote('sellB', { amount: tooLarge });
  await waitFor(`/not enough available liquidity/.test(document.querySelector('#trade-message').innerText) &&
    /exceeds fundable liquidity/.test(document.querySelector('#trade-message').textContent)`, 'over-capacity refusal');
  log('read-only: live reserve, both quotes, six confirmed receipts; a quote above fundable capital is refused',
    { fundablePUSD: fundable.toString(), refusedPUSD: tooLarge });

  // ---------------------------------------------------------------- fresh judge: connect, wrong network, no gas, no tokens
  await cdp('Page.navigate', { url: `${origin}/live/#start` });
  await waitFor(`document.querySelector('.live-status')?.dataset.status === 'live'`, 'live status', 180_000);
  await click('[data-connector="demo01-fork-wallet"]');
  await reveal(evaluate, '#wallet-balances');
  await waitFor(`/Wallet snapshot/.test(document.querySelector('#wallet').innerText)`, 'wallet balances');
  await waitFor(`document.querySelector('[data-start-step="4"]')?.dataset.state === 'warn'`, 'no-gas state');
  assert.equal(await startStates(), '1:done 2:done 3:done 4:warn 5:todo 6:todo');
  await shot('desktop-start-empty-wallet', '#start');
  await evaluate(`window.__switchChain('0x1')`);
  await waitFor(`document.querySelector('[data-start-step="3"]')?.dataset.state === 'warn'`, 'wrong network');
  assert.match(await text('#start'), /on chain 1\b/);
  assert.match(await text('#lp-status'), /Switch to Ethereum Sepolia/);
  await shot('desktop-start-wrong-network', '#start');
  await evaluate(`window.__switchChain('0xaa36a7')`);
  await waitFor(`document.querySelector('[data-start-step="3"]')?.dataset.state === 'done'`, 'network restored');
  log('fresh judge: connected; wrong network flagged and LP actions hidden; restored');
  await approval('counter', 'erc20', '1');
  await waitFor(`/Insufficient native ETH|insufficient funds/i.test(document.querySelector('#wallet-transaction').innerText)`, 'no-gas refusal');
  await shot('desktop-insufficient-gas', '#wallet');
  await dismiss();
  log('no Sepolia ETH: the approval is refused before the wallet opens');

  await rpc('anvil_setBalance', [judge, '0xb1a2bc2ec50000']); // 0.05 ETH, the guide's recommendation
  await reloadLive('gas funding');
  await waitFor(`document.querySelector('[data-start-step="4"]')?.dataset.state === 'done'`, 'gas step done');
  await quote('sellA', { amount: '0.5' });
  // The guide reads the wallet balance first: with no pETH it explains why and offers no approval or review.
  await waitFor(`/does not hold enough pETH/.test(document.querySelector('#trade-quote .guide')?.innerText ?? '')`, 'no-token refusal');
  assert.equal(await evaluate(`document.querySelector('#trade-quote [data-trade-review], #trade-quote [data-guide-step]')`), null);
  await shot('desktop-insufficient-tokens', '#trade');
  log('no test tokens: the guide refuses the Hook A sale before any approval', { ethWei: '50000000000000000' });

  // ---------------------------------------------------------------- tokens through the owner funding workflow
  const dev0 = execFileSync('cast', ['wallet', 'address', '--mnemonic', 'test test test test test test test test test test test junk',
    '--mnemonic-index', '0'], { encoding: 'utf8' }).trim();
  const transfer = (token, to, amount) => encodeFunctionData({ abi: parseAbi(['function transfer(address,uint256)']), functionName: 'transfer', args: [to, amount] });
  const pUSD = '0x49d5e60035e13b3736e5d26ef7eceaba52f9cc39';
  const pETH = '0x38293a5d8a879af5e2eb2d3eb80121ca82f6acc1';
  await rpc('anvil_setBalance', [dev0, '0xde0b6b3a7640000']);
  await rpc('eth_sendTransaction', [{ from: deployer, to: pUSD, data: transfer(pUSD, dev0, 10_000_000_000n) }]);
  await rpc('eth_sendTransaction', [{ from: deployer, to: pETH, data: transfer(pETH, dev0, 5n * 10n ** 18n) }]);
  await sleep(4000);
  results.funding = [fundJudge('pUSD'), fundJudge('pETH')];
  await reloadLive('token funding');
  await waitFor(`document.querySelector('[data-start-step="6"]')?.dataset.state === 'done'`, 'start ready');
  assert.equal(await startStates(), '1:done 2:done 3:done 4:done 5:done 6:done');
  assert.match(await text('#start'), /You hold 3,000 pUSD and 1 pETH/);
  await shot('desktop-start-ready', '#start');
  await overflow('desktop-live');
  assert.equal(results.overflow['desktop-live'].width, 1280, 'dashboard measured at 1280 px');
  log('judge funded through fund_judge.py (preview, sign, re-checked broadcast, verified receipt): all six steps done',
    { transfers: results.funding.map(f => f.verified) });

  // ---------------------------------------------------------------- approvals for trading (exact, expiring)
  for (const [token, kind, amount] of [['counter', 'erc20', '1'], ['counter', 'permit2', '1'], ['funded', 'erc20', '3000'], ['funded', 'permit2', '3000']]) {
    await approval(token, kind, amount);
    await confirm(`${kind} ${token}`);
    await dismiss();
    await sleep(2500);
  }
  log('four exact approvals confirmed (pETH and pUSD to Permit2, Permit2 to the Universal Router, 7-day expiry)');

  // ---------------------------------------------------------------- liquidity provider
  // UX-03: LP actions run inline in Liquidity; the APP-05 assertions are read from the panels instead of the Wallet page.
  async function signLp(panel, label, { reject = false } = {}) {
    await waitFor(`!!document.querySelector('${panel} [data-wallet-action="sign"]')`, `${label} review`, 120_000);
    const review = await text(panel);
    if (reject) await evaluate('window.__walletReject = true');
    await click(`${panel} [data-wallet-action="sign"]`);
    if (reject) await waitFor(`/User rejected/.test(document.querySelector('${panel}').innerText)`, `${label} rejection`);
    return review;
  }
  await type('#lp-deposit [name="funded"]', '500');
  await waitFor(`/1,000 pUSD minimum/.test(document.querySelector('#lp-steps').innerText) &&
    /at least 1,000 pUSD/.test(document.querySelector('#lp-steps').textContent)`, 'minimum deposit error');
  await shot('desktop-deposit-below-minimum', '#lp');
  await type('#lp-deposit [name="funded"]', '1000');
  await waitFor(`document.querySelector('[data-step="approve-gateway"]')?.dataset.status === 'next'`, 'deposit plan');
  await click('#lp-deposit-next');
  await signLp('#lp-deposit-tx', 'gateway approval (rejected)', { reject: true });
  await shot('desktop-wallet-rejected', '#deposit-panel');
  await click('#lp-deposit-tx [data-wallet-action="dismiss"]');
  await waitFor(`document.querySelector('[data-step="approve-gateway"]')?.dataset.status === 'next'`, 'step offered again');
  log('below-minimum deposit refused before any transaction; a wallet rejection is reported and nothing recorded');
  const labels = [];
  for (let i = 0; i < 4; i++) {
    await click('#lp-deposit-next');
    labels.push((await signLp('#lp-deposit-tx', `deposit step ${i + 1}`)).match(/Action\s+([^\n]+)/)?.[1]);
    await waitFor(i < 3 ? `document.querySelectorAll('#lp-steps [data-status="done"]').length >= ${i + 1} && !document.querySelector('#lp-deposit-tx [data-wallet-action]')`
      : `document.querySelector('#lp-steps [data-step="verify"]')?.dataset.status === 'done'`, `deposit step ${i + 1} verified`, 180_000);
    if (i === 3) {
      assert.match(await text('#lp-steps'), /is in the reserve\. It is held until[\s\S]*\+ 86,400 s/);
      await shot('desktop-deposit-success', '#deposit-panel');
      await click('#lp-deposit-next');
    }
  }
  assert.deepEqual(labels, ['Approve the claim gateway', 'Mint ERC-6909 claims', 'Approve the shard for claims', 'Deposit to the shared shard']);
  await waitFor(`/LP maturity and withdrawal/.test(document.querySelector('#lp-position').innerText)`, 'LP maturity', 180_000);
  assert.match(await text('#lp-position'), /Not withdrawable now|Partially withdrawable now|No unlocked/);
  await evaluate(`document.querySelector('.lp-why').open = true`);
  await shot('desktop-lp-countdown', '#lp');
  await reveal(evaluate, '#lp-withdraw-why');
  await waitFor(`/Nothing can be withdrawn yet\. Deposits younger than 24 hours hold a value floor/.test(document.querySelector('#lp-withdraw-why').innerText)`, 'early withdrawal refused');
  assert.equal(await evaluate(`document.querySelector('#lp-withdraw-review').disabled`), true);
  await shot('desktop-withdraw-refused', '#withdraw-panel');
  log('1,000 pUSD deposited in four verified steps; 24 h countdown shown; early withdrawal refused with its reason', { steps: labels });

  // ---------------------------------------------------------------- trader: Hook A sale and recycle
  await sleep(14_000); // the new tranche activates 12 s after the deposit block
  await refreshOverview();
  const committed0 = BigInt(await metric('committed'));
  const fundable0 = BigInt(await metric('fundable'));
  await quote('sellA', { amount: '0.5' });
  await waitFor(`document.querySelector('[data-trade-review]') && !document.querySelector('[data-trade-review]').disabled`, 'Hook A quote');
  await shot('desktop-hook-a-quote', '#trade');
  await click('[data-trade-review]');
  const reviewA = await confirm('Hook A sale');
  assert.match(reviewA, /Minimum pUSD output/);
  assert.match(reviewA, /Replacement · registry ID 3/);
  const soldA = await txText();
  const idA = soldA.match(/Hook A · #(\d+) · Open/)?.[1];
  assert.ok(idA, 'Hook A commitment id');
  assert.match(soldA, /Original-funder allocation/);
  assert.ok(soldA.toLowerCase().includes(judge), 'the judge funded part of its own sale');
  const outA = raw6(soldA.match(/Actual output\s+([\d,.]+) pUSD/)[1]);
  await shot('desktop-hook-a-sale', '#wallet');
  await dismiss();
  await waitFor(`document.querySelector('[data-metric="committed"]')?.dataset.raw !== ${q(committed0.toString())}`, 'committed after sale', 120_000);
  const committed1 = BigInt(await metric('committed'));
  const fundable1 = BigInt(await metric('fundable'));
  assert.equal(committed1 - committed0, outA, 'committed pUSD rises by exactly the funded amount');
  await shot('desktop-committed-capital', '#overview');
  log('Hook A exact-input sale opened a commitment funded by the shared reserve, including the judge',
    { quoteId: idA, pUSDOut: outA.toString(), committedDelta: (committed1 - committed0).toString(), fundableDelta: (fundable0 - fundable1).toString() });

  await click(`[data-lookup="replacement/A/${idA}"]`);
  await waitFor(`document.querySelector('#settlement-quote [data-trade-review]') && !document.querySelector('#settlement-quote [data-trade-review]').disabled`, 'recycle A quote');
  await reveal(evaluate, '#settlement-quote details dl');
  assert.match(await text('#settlement-quote'), /Maximum payment/);
  await click('#settlement-quote [data-trade-review]');
  await confirm('Hook A recycle');
  const recycledA = await txText();
  assert.match(recycledA, /Original-funder settlement/);
  assert.match(recycledA, /Recycled/);
  assert.ok(recycledA.toLowerCase().includes(judge), 'the judge was credited as an original funder');
  await shot('desktop-hook-a-recycle', '#wallet');
  await dismiss();
  await waitFor(`document.querySelector('[data-metric="committed"]')?.dataset.raw === ${q(committed0.toString())}`, 'committed restored', 120_000);
  log('Hook A recycle settled commitment to its original funders; committed pUSD returned to its prior value', { quoteId: idA });

  // ---------------------------------------------------------------- trader: Hook B buy and recycle
  await quote('sellB', { amount: '500' });
  await waitFor(`document.querySelector('#trade-quote [data-trade-review]') && !document.querySelector('[data-trade-review]').disabled`, 'Hook B quote');
  await reveal(evaluate, '#trade-quote details dl');
  assert.match(await text('#trade-quote'), /Size-dependent edge/);
  await shot('desktop-hook-b-quote', '#trade');
  await click('[data-trade-review]');
  const reviewB = await confirm('Hook B buy');
  assert.match(reviewB, /Maximum payment/);
  assert.match(reviewB, /Replacement · registry ID 4/);
  const soldB = await txText();
  const idB = soldB.match(/Hook B · #(\d+) · Open/)?.[1];
  assert.ok(idB, 'Hook B commitment id');
  assert.ok(soldB.toLowerCase().includes(judge));
  await shot('desktop-hook-b-buy', '#wallet');
  await dismiss();
  await quote('recycleB', { quoteId: idB });
  await waitFor(`document.querySelector('#settlement-quote [data-trade-review]') && !document.querySelector('#settlement-quote [data-trade-review]').disabled`, 'recycle B quote');
  await click('#settlement-quote [data-trade-review]');
  await confirm('Hook B recycle');
  const recycledB = await txText();
  assert.match(recycledB, /Original-funder settlement/);
  await shot('desktop-hook-b-recycle', '#wallet');
  await dismiss();
  log('Hook B exact-output buy from the same reserve, then recycled to its original funders', { quoteId: idB });

  // ---------------------------------------------------------------- maturity, stale oracle, withdrawal, claims
  await click('.primary-nav a[href="#activity"]');
  const activity = await text('#session-activity');
  assert.match(activity, /Recycle commitment/);
  assert.match(activity, new RegExp('Hook B · Replacement · #' + idB));
  assert.equal(await evaluate(`document.querySelectorAll('#session-activity [data-receipt]').length`), 0);
  await shot('desktop-session-activity', '#activity');
  await warp(86_401);
  await sleep(2500);
  await reloadLive('maturity warp');
  await waitFor(`/Fully withdrawable now|Partially withdrawable now/.test(document.querySelector('#lp-position').innerText)`, 'withdrawable', 180_000);
  await shot('desktop-lp-mature', '#lp');
  await waitFor(`/Oracle: Unavailable/.test(document.querySelector('#trade-market').innerText)`, 'stale oracle notice');
  assert.match(await text('#trade-market'), /Trades and recycles wait until the price reference is fresh/);
  await reveal(evaluate, '#hooks');
  assert.match(await text('#hooks'), /Pricing unavailable/);
  await quote('sellA', { amount: '0.1' });
  await waitFor(`/Prices are paused/.test(document.querySelector('#trade-message').innerText) &&
    /Oracle reference is (unavailable|stale)/.test(document.querySelector('#trade-message').textContent)`, 'stale quote refused');
  await shot('desktop-stale-oracle', '#trade');
  assert.equal(await evaluate(`document.querySelectorAll('[data-receipt]').length`), 6);
  log('stale oracle after 24 h of fork time: trading pauses with an explanation; receipts stay available');
  await type('#lp-withdraw [name="percent"]', '100');
  await click('#lp-withdraw button[type="submit"]');
  assert.match(await signLp('#lp-withdraw-tx', 'withdrawal'), /Simulated payout at the review block/);
  await waitFor(`/Withdrew .* as claims/.test(document.querySelector('#lp-withdraw-preview').innerText)`, 'withdrawal paid as claims', 180_000);
  await shot('desktop-withdraw-success', '#withdraw-panel');
  await reveal(evaluate, '#lp-claims');
  await waitFor(`document.querySelector('[data-lp-claims="funded"][data-claims-step="approve"]') !== null`, 'claims approval', 120_000);
  await click('[data-lp-claims="funded"]');
  assert.match(await signLp('#lp-claims-tx', 'gateway claim approval'), /Approve the claim gateway to convert claims/);
  await waitFor(`document.querySelector('[data-lp-claims="funded"][data-claims-step="convert"]') !== null`, 'claims convert', 120_000);
  await click('[data-lp-claims="funded"]');
  assert.match(await signLp('#lp-claims-tx', 'claims to pUSD'), /Convert claims to tokens/);
  await waitFor(`/Converted .* pUSD back to tokens/.test(document.querySelector('#lp-claims').innerText)`, 'claims converted', 180_000);
  await shot('desktop-claims-converted', '#claims-panel');
  log('matured withdrawal previewed and executed without the oracle; claims converted back to pUSD');

  // ---------------------------------------------------------------- public RPC failure
  rpcDown = true;
  await cdp('Page.reload');
  // UX-04: a reload during an outage shows the snapshot saved in this browser, marked stale and not usable for
  // transactions, instead of an empty Unavailable page.
  await waitFor(`document.querySelector('.live-status')?.dataset.status === 'stale' &&
    document.querySelector('.live-status')?.dataset.restored === 'true' && /could not/.test(document.querySelector('.status-note')?.innerText ?? '')`,
  'RPC failure state', 120_000);
  assert.match(await text('.live-status'), /Stale/);
  const down = await text('.status-note');
  assert.match(down, /could not|rate limiting|Retrying/);
  assert.match(down, /saved in this browser: block [\d,]+, read .* cannot be used for transactions/);
  assert.equal(await evaluate(`document.querySelectorAll('[data-receipt]').length`), 6);
  await shot('desktop-rpc-failure');
  rpcDown = false;
  await reloadLive('RPC recovery');
  log('public RPC failure: the dashboard reports Unavailable and retries; receipts and guidance stay readable', { status: down.slice(0, 120) });

  // ---------------------------------------------------------------- mobile
  await viewport(390, 844, true);
  await reloadLive('mobile');
  await overflow('mobile-live');
  assert.equal(results.overflow['mobile-live'].width, 390, 'dashboard measured at 390 px');
  await shot('mobile-start', '#start');
  await shot('mobile-receipts', '#receipts');
  await shot('mobile-trade', '#trade');
  await shot('mobile-lp', '#lp');
  await cdp('Page.navigate', { url: `${siteOrigin}/` });
  await waitFor(`!!document.querySelector('#judges .quick-steps')`, 'website on mobile');
  // A clipped capture beyond the viewport can leave the emulated width stretched; set it again before measuring.
  await viewport(390, 844, true);
  await sleep(500);
  await overflow('mobile-website');
  assert.equal(results.overflow['mobile-website'].width, 390, 'website measured at 390 px');
  await shot('mobile-website-quickstart', '#judges');
  log('mobile 390 x 844: dashboard and website without horizontal overflow');
  await viewport(1280, 900);
  results.passed = true;
} catch (error) {
  results.passed = false;
  results.error = error.message;
  await shot('failure').catch(() => {});
  console.error(error);
} finally {
  results.consoleErrors = [...new Set(results.consoleErrors)];
  results.blockedExternal = [...new Set(results.blockedExternal)];
  writeFileSync(join(out, 'results.json'), JSON.stringify(results, null, 2) + '\n');
  chrome.kill();
  anvil.kill();
  server.close();
  site.close();
}
if (!results.passed) process.exit(1);
if (results.consoleErrors.length) { console.error('Console errors:', results.consoleErrors); process.exit(1); }
console.log(`DEMO-01 judge journey passed: ${results.steps.length} steps, ${results.screenshots.length} screenshots.`);
