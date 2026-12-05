// UX-02 guided trading journey on an isolated Sepolia fork. Run: npm run test:e2e:guided (needs anvil, cast, Chrome).
// Same harness as scripts/e2e-fork.mjs. Two fork-only test hooks are added: the injected wallet can switch accounts
// (window.__switchAccount) and the interceptor can fail every RPC request (rpcDown) to exercise outage handling.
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
import { createPublicClient, decodeFunctionResult, encodeFunctionData, http, parseAbi, parseUnits } from 'viem';
import { connectRouter02, releaseManifest } from '../../../../sdk/src/router02.ts';
import { quoteLive02Trade } from '../../../../sdk/src/live02-trades.ts';
import { encodeLive02Trade } from '../../../../sdk/src/live02-transactions.ts';
import { getLive02Capital, getLive02Lending, getLive02Lp, getLive02Oracle, getLive02Shard } from '../../../../sdk/src/live02-reads.ts';

const root = resolve(fileURLToPath(new URL('../../../../', import.meta.url)));
const live = join(root, 'frontend/rc1-dashboard/live');
const dist = join(live, 'dist');
// APP05_OUT redirects evidence (for regression runs that must not overwrite the recorded APP-05 run).
const out = resolve(process.env.UX02_OUT ?? join(root, 'cache/ux02/guided'));
const anvilPort = Number(process.env.UX02_ANVIL_PORT ?? 18680);
const webPort = Number(process.env.UX02_WEB_PORT ?? 18681);
let rpcDown = false;
const forkSource = process.env.UX02_FORK_URL ?? 'https://sepolia.gateway.tenderly.co';
const chromePath = process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const publicRpc = 'https://ethereum-sepolia-rpc.publicnode.com';
// UX-04: the app also has a secondary public RPC it fails over to after verifying it. Both are answered by the same fork,
// and an RPC outage below takes both down.
const rpcUrls = [publicRpc, 'https://sepolia.gateway.tenderly.co'];
const anvilUrl = `http://127.0.0.1:${anvilPort}`;
const trader = '0x3a0428c3eb806dbc2bb1816526c4374055013648';
const manifest = releaseManifest('replacement');
const permit2Abi = parseAbi(['function approve(address,address,uint160,uint48)',
  'function allowance(address,address,address) view returns (uint160,uint48,uint48)']);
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
const forkBlock = process.env.UX02_FORK_BLOCK ?? execFileSync('cast', ['block', 'finalized', '--field', 'number', '--rpc-url', forkSource], { encoding: 'utf8' }).trim();
const anvil = spawn('anvil', ['--host', '127.0.0.1', '--port', String(anvilPort), '--accounts', '0', '--fork-url', forkSource,
  '--fork-block-number', forkBlock, '--auto-impersonate', '--block-time', '2', '--no-storage-caching', '--retries', '8', '--timeout', '45000'],
{ stdio: ['ignore', 'pipe', 'pipe'] });
let anvilOut = '';
let legacyContext;
anvil.stdout.on('data', d => { anvilOut += d; });
const children = [anvil];
process.on('exit', () => children.forEach(child => child.kill()));
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => process.exit(130));
for (let i = 0; i < 120 && !anvilOut.includes(`Listening on 127.0.0.1:${anvilPort}`); i++) await sleep(500);
assert.ok(anvilOut.includes('Listening'), 'anvil did not start');
results.fork = { block: Number(forkBlock), hash: (await rpc('eth_getBlockByNumber', ['0x' + Number(forkBlock).toString(16), false])).hash };
await rpc('anvil_setBalance', [trader, '0x8ac7230489e80000']);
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
  for (const release of ['replacement', 'legacy']) {
    const pf = releases[release];
    const reserve = await getLive02Shard(pf);
    await Promise.all([getLive02Capital(pf, reserve), getLive02Oracle(pf), getLive02Lending(pf)]);
  }
  await getLive02Lp(releases.replacement, trader);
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
const profile = mkdtempSync(join(tmpdir(), 'app05-chrome-'));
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

try {
  // Fork-only setup: clear the trader's pETH and pUSD approvals so the guide has to ask for both layers of both tokens.
  // Addresses come from the pinned, verified manifest (the same source as the app), never from duplicated literals.
  const permit2 = manifest.permit2.address;
  const universalRouter = manifest.universalRouter.address;
  const tokens = [manifest.tokens.counter.address, manifest.tokens.funded.address];
  const erc20Allowance = async token => BigInt(await rpc('eth_call', [{ to: token, data: encodeFunctionData({
    abi: parseAbi(['function allowance(address,address) view returns (uint256)']), functionName: 'allowance', args: [trader, permit2] }) }, 'latest']));
  const permit2Allowance = async token => decodeFunctionResult({ abi: permit2Abi, functionName: 'allowance',
    data: await rpc('eth_call', [{ to: permit2, data: encodeFunctionData({ abi: permit2Abi, functionName: 'allowance',
      args: [trader, token, universalRouter] }) }, 'latest']) })[0];
  const before = {};
  for (const token of tokens) {
    // A wrong address has no code and would make every reset below a silent no-op.
    assert.notEqual(await rpc('eth_getCode', [token, 'latest']), '0x', `token ${token} has code on the fork`);
    before[token] = { erc20: (await erc20Allowance(token)).toString(), permit2: (await permit2Allowance(token)).toString() };
    await rpc('eth_sendTransaction', [{ from: trader, to: token, data: encodeFunctionData({
      abi: parseAbi(['function approve(address,uint256) returns (bool)']), functionName: 'approve', args: [permit2, 0n] }) }]);
    await rpc('eth_sendTransaction', [{ from: trader, to: permit2, data: encodeFunctionData({
      abi: permit2Abi, functionName: 'approve', args: [token, universalRouter, 0n, 1] }) }]);
  }
  await sleep(3000);
  for (const token of tokens) {
    assert.equal(await erc20Allowance(token), 0n, `ERC-20 allowance to Permit2 cleared: ${token}`);
    assert.equal(await permit2Allowance(token), 0n, `Permit2 allowance to the Universal Router cleared: ${token}`);
  }
  log('fork-only setup cleared both approval layers for pETH and pUSD', { before });

  await viewport(1280, 900);
  await cdp('Page.navigate', { url: `${origin}/live/#trade` });
  await waitFor(`document.querySelector('.live-status')?.dataset.status === 'live'`, 'live status', 180_000);
  await click('[data-connector="app05-fork-wallet"]');
  await reveal(evaluate, '#wallet-balances');
  await waitFor(`/Wallet snapshot/.test(document.querySelector('#wallet-balances').textContent)`, 'wallet balances');
  await cdp('Page.navigate', { url: `${origin}/live/#trade` });
  log('wallet connected with no approvals');

  // ---------------------------------------------------------------- guided Hook A sale
  const guide = sel => `document.querySelector('#swap .guide${sel ? ' ' + sel : ''}')`;
  const stepState = id => evaluate(`${guide(`[data-step="${id}"]`)}?.dataset.state`);
  await click('#trade-form [value="sellA"]');
  await type('#trade-form [name="amount"]', '0.1');
  await click('#trade-form button[type="submit"]');
  await waitFor(`!!${guide('[data-guide-step="erc20"]')}`, 'guide asks to approve pETH');
  assert.deepEqual(await evaluate(`[...document.querySelectorAll('#swap .guide-steps li')].map(li => li.dataset.step + ':' + li.dataset.state)`),
    ['erc20:current', 'permit2:next', 'review:next', 'confirm:next']);
  assert.match(await text('#swap .guide'), /Approve token\s+Now/);
  await shot('desktop-guide-approve', '#swap');
  log('the guide shows the missing token approval first');

  async function signInline(panel, label, { reject = false } = {}) {
    await waitFor(`!!document.querySelector('${panel} [data-wallet-action="sign"]')`, `${label} review`);
    const review = await text(`${panel} .guide-transaction`);
    if (reject) await evaluate('window.__walletReject = true');
    await click(`${panel} [data-wallet-action="sign"]`);
    if (reject) {
      await waitFor(`/You declined the request in your wallet/.test(document.querySelector('${panel} .guide').innerText)`, `${label} rejection`);
      return review;
    }
    return review;
  }
  await click('#swap [data-guide-step="erc20"]');
  const approveReview = await signInline('#swap', 'pETH approval');
  assert.match(approveReview, /Exact allowance\s+0\.1 pETH/);
  await waitFor(`${guide('[data-step="erc20"]')}?.dataset.state === 'done' && !!${guide('[data-guide-step="permit2"]')}`, 'token approval verified', 180_000);
  assert.equal(await erc20Allowance(tokens[0]), 10n ** 17n, 'bounded: exactly the maximum payment');
  log('token approval confirmed, verified on-chain and the guide advanced', { allowance: '0.1 pETH' });

  await shot('desktop-guide-authorize', '#swap');
  await click('#swap [data-guide-step="permit2"]');
  const authReview = await signInline('#swap', 'Permit2 authorization');
  assert.match(authReview, /Allowance for\s+Universal Router/);
  await waitFor(`!!${guide('[data-trade-review]')}`, 'authorization verified', 180_000);
  assert.equal(await stepState('permit2'), 'done');
  log('router authorization confirmed and verified; Review swap is next');

  await click('#swap [data-trade-review]');
  await signInline('#swap', 'Hook A sale', { reject: true });
  await shot('desktop-guide-rejected', '#swap');
  await click('#swap [data-wallet-action="dismiss"]');
  await waitFor(`!!${guide('[data-trade-review]')}`, 'review available after rejection');
  log('a rejected wallet confirmation is explained and nothing is sent');

  await click('#swap [data-trade-review]');
  await signInline('#swap', 'Hook A sale');
  await waitFor(`(() => { const g = document.querySelector('#swap .guide'); if (!g || !/Confirmed success/.test(g.innerText)) return false;
    g.querySelectorAll('details').forEach(d => { d.open = true; }); return /Original-funder allocation/.test(g.innerText); })()`, 'sale verified inline', 180_000);
  const sale = await text('#swap .guide');
  const idA = sale.match(/Hook A · #(\d+) · Open/)?.[1];
  assert.ok(idA, 'opened commitment id');
  assert.match(sale, /Confirmed success/);
  await shot('desktop-guide-confirmed', '#swap');
  await click('#swap [data-wallet-action="dismiss"]');
  log('Hook A sale reviewed with a fresh quote, confirmed and verified inside Trade', { quoteId: idA });

  // ---------------------------------------------------------------- discovered commitments
  const replA = manifest.contracts.hookA.address.toLowerCase();
  const replB = manifest.contracts.hookB.address.toLowerCase();
  await waitFor(`!!document.querySelector('[data-commitment="11155111:${replA}:${idA}"][data-status="open"]')`, 'new commitment card', 180_000);
  const cards = await evaluate(`[...document.querySelectorAll('#known-commitments [data-commitment]')].map(c => c.dataset.commitment + '|' + c.dataset.status)`);
  // The fork trader also opened the public replacement quotes #2 on both hooks; they are distinct, expired commitments.
  assert.ok(cards.includes(`11155111:${replA}:2|expired`), 'Hook A #2 expired');
  assert.ok(cards.includes(`11155111:${replB}:2|expired`), 'Hook B #2 expired, separate from Hook A #2');
  assert.match(await text('#known-commitments'), /Trades sent directly from this wallet/);
  await shot('desktop-commitment-cards', '#known-commitments');
  log('discovery lists the new open commitment and the expired public ones by hook and quote ID', { cards: cards.length });

  // ---------------------------------------------------------------- recycle from a card (guided pUSD approvals)
  await click(`[data-commitment="11155111:${replA}:${idA}"] [data-lookup]`);
  const sguide = sel => `document.querySelector('#commitment-lookup .guide${sel ? ' ' + sel : ''}')`;
  await waitFor(`!!${sguide('[data-guide-step]')} || !!${sguide('[data-trade-review]')}`, 'recycle quote with its guide');
  assert.equal(await evaluate(`document.querySelector('#settlement-form [name="quoteId"]').value`), idA);
  assert.equal(await evaluate(`document.querySelector('#settlement-form [name="kind"]').value`), 'recycleA');
  // Follow exactly the steps the guide asks for: each is one wallet confirmation, verified before the next appears.
  // Both pUSD layers were cleared during setup, so the guide must ask for the ERC-20 approval and then the Permit2
  // authorization, each for exactly the recycle payment.
  const asked = [];
  const pUSD = manifest.tokens.funded.address;
  for (let i = 0; i < 2 && await evaluate(`!!${sguide('[data-guide-step]')}`); i++) {
    const kind = await evaluate(`${sguide('[data-guide-step]')}.dataset.guideStep`);
    asked.push(kind);
    await click(`#commitment-lookup [data-guide-step="${kind}"]`);
    const review = await signInline('#commitment-lookup', `pUSD ${kind}`);
    const exact = review.match(/Exact allowance\s+([\d,]+\.\d+) pUSD/);
    assert.ok(exact, 'bounded to the recycle payment');
    assert.match(review, kind === 'erc20' ? /Allowance for\s+Permit2/ : /Allowance for\s+Universal Router/);
    await waitFor(`${sguide(`[data-step="${kind}"]`)}?.dataset.state === 'done'`, `pUSD ${kind} verified`, 180_000);
    const raw = parseUnits(exact[1].replace(/,/g, ''), manifest.tokens.funded.decimals);
    assert.equal(kind === 'erc20' ? await erc20Allowance(pUSD) : await permit2Allowance(pUSD), raw, `pUSD ${kind} allowance is exactly the reviewed amount`);
  }
  assert.deepEqual(asked, ['erc20', 'permit2'], 'both cleared pUSD approval layers were required');
  await waitFor(`!!${sguide('[data-trade-review]')}`, 'recycle ready for review', 180_000);
  await click('#commitment-lookup [data-trade-review]');
  await signInline('#commitment-lookup', 'Hook A recycle');
  await waitFor(`(() => { const g = document.querySelector('#commitment-lookup .guide'); if (!g || !/Confirmed success/.test(g.innerText)) return false;
    g.querySelectorAll('details').forEach(d => { d.open = true; }); return /Original-funder settlement/.test(g.innerText); })()`, 'recycle verified', 180_000);
  await shot('desktop-recycle-confirmed', '#commitment-lookup');
  await click('#commitment-lookup [data-wallet-action="dismiss"]');
  await waitFor(`document.querySelector('[data-commitment="11155111:${replA}:${idA}"]')?.dataset.status === 'settled'`, 'card settled', 180_000);
  assert.match(await content(`[data-commitment="11155111:${replA}:${idA}"]`), /Recycled/);
  log('recycle from the card: hook and quote ID filled in, fresh quote, guided approvals, verified settlement', { quoteId: idA, asked });

  // ---------------------------------------------------------------- recover an expired commitment from its card
  await click(`[data-commitment="11155111:${replA}:2"] [data-trade-settle="recover"]`);
  assert.match(await confirm('recovery of Hook A #2'), /Recover an expired commitment in kind/);
  await dismiss();
  await cdp('Page.navigate', { url: `${origin}/live/#trade` });
  await waitFor(`document.querySelector('[data-commitment="11155111:${replA}:2"]')?.dataset.status === 'settled'`, 'recovered card', 180_000);
  assert.match(await content(`[data-commitment="11155111:${replA}:2"]`), /Recovered or released/);
  log('expired commitment recovered from its card after review; it is shown as settled');

  // ---------------------------------------------------------------- persistence across reload and wallet switch
  await cdp('Page.reload');
  await waitFor(`document.querySelector('.live-status')?.dataset.status === 'live'`, 'live after reload', 180_000);
  await click('.primary-nav a[href="#activity"]');
  await waitFor(`/Saved in this browser · re-verified/.test(document.querySelector('#session-activity').innerText)`, 'saved activity re-verified', 180_000);
  const activity = await text('#session-activity');
  for (const label of ['Approve pETH for Permit2', 'Authorize pETH trading', 'Approve pUSD for Permit2', 'Authorize pUSD trading', 'Trade', 'Recycle commitment', 'Recover an expired commitment in kind']) assert.match(activity, new RegExp(label));
  assert.doesNotMatch(activity, /This session/, 'after a reload nothing is presented as this session');
  // UX-04: the opening trade is one feed row; the commitment's status is listed separately, keyed by hook and quote ID.
  await waitFor(`!!document.querySelector('[data-commitment-status="11155111:${replA}:${idA}"]')`, 'discovered commitment status', 180_000);
  await shot('desktop-activity-reloaded', '#activity');
  log('after a reload, saved transactions are re-verified and on-chain activity is discovered separately');

  const otherAccount = '0xac0a549a286bb3b1037e66a026847c35fc1d6e36';
  await evaluate(`window.__switchAccount(${q(otherAccount)})`);
  await waitFor(`document.querySelector('#session-activity .feed')?.dataset.account === ${q(otherAccount)}`, 'other wallet has its own history', 180_000);
  assert.doesNotMatch(await text('#session-activity'), /Saved in this browser · re-verified/, 'none of the trader\'s saved receipts');
  await evaluate(`window.__switchAccount(${q(trader)})`);
  await waitFor(`/Saved in this browser · re-verified/.test(document.querySelector('#session-activity').innerText)`, 'history back after switching back', 180_000);
  log('switching wallets shows only that wallet\'s saved history');

  // ---------------------------------------------------------------- RPC outage: nothing unverified is shown
  rpcDown = true;
  await cdp('Page.reload');
  await click('.primary-nav a[href="#activity"]');
  await waitFor(`/could not be re-verified|on-chain search is unavailable|Connect a wallet/.test(document.querySelector('#session-activity').innerText)`, 'outage handled', 120_000);
  const down = await text('#session-activity');
  assert.doesNotMatch(down, /Saved in this browser · re-verified/);
  await shot('desktop-activity-rpc-down', '#activity');
  rpcDown = false;
  await cdp('Page.reload');
  await waitFor(`document.querySelector('.live-status')?.dataset.status === 'live'`, 'live after outage', 180_000);
  log('during an RPC outage, saved history is withheld rather than shown unverified', { shown: down.slice(0, 80) });

  // ---------------------------------------------------------------- mobile
  await viewport(390, 844, true);
  await cdp('Page.navigate', { url: `${origin}/live/#trade` });
  await waitFor(`!!document.querySelector('#known-commitments [data-commitment]')`, 'cards on mobile', 180_000);
  await type('#trade-form [name="amount"]', '0.05');
  await click('#trade-form button[type="submit"]');
  await waitFor(`!!${guide('')}`, 'guide on mobile');
  await overflow('mobile-trade');
  assert.equal(results.overflow['mobile-trade'].width, 390, 'measured at 390 px');
  await shot('mobile-guide', '#swap');
  await shot('mobile-commitment-cards', '#known-commitments');
  await viewport(1280, 900);
  log('mobile guide and cards without horizontal overflow');

  // ---------------------------------------------------------------- oracle outage
  await warp(86_401);
  await cdp('Page.navigate', { url: `${origin}/live/#trade` });
  await waitFor(`document.querySelector('.live-status')?.dataset.status === 'live'`, 'live after warp', 180_000);
  await type('#trade-form [name="amount"]', '0.05');
  await click('#trade-form button[type="submit"]');
  await waitFor(`/Prices are paused/.test(document.querySelector('#trade-message').innerText)`, 'oracle outage message', 120_000);
  await shot('desktop-oracle-paused', '#swap');
  log('a stale oracle pauses quoting with a plain explanation');

  await overflow('desktop-final');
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
}
if (!results.passed) process.exit(1);
if (results.consoleErrors.length) { console.error('Console errors:', results.consoleErrors); process.exit(1); }
console.log(`UX-02 guided journey passed: ${results.steps.length} steps, ${results.screenshots.length} screenshots.`);
