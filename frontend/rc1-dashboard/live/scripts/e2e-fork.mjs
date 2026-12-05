// APP-05 browser test on an isolated Sepolia fork. Run: npm run test:e2e:fork (needs anvil, cast and Google Chrome).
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
import { getLive02Capital, getLive02Lending, getLive02Lp, getLive02Oracle, getLive02Shard } from '../../../../sdk/src/live02-reads.ts';

const root = resolve(fileURLToPath(new URL('../../../../', import.meta.url)));
const live = join(root, 'frontend/rc1-dashboard/live');
const dist = join(live, 'dist');
// APP05_OUT redirects evidence (for regression runs that must not overwrite the recorded APP-05 run).
const out = process.env.APP05_OUT ? resolve(process.env.APP05_OUT) : join(root, 'cache/ux01/fork');
const anvilPort = Number(process.env.APP05_ANVIL_PORT ?? 18650);
const webPort = Number(process.env.APP05_WEB_PORT ?? 18651);
const forkSource = process.env.APP05_FORK_URL ?? 'https://sepolia.gateway.tenderly.co';
const chromePath = process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const publicRpc = 'https://ethereum-sepolia-rpc.publicnode.com';
// UX-04: the app also has a secondary public RPC it fails over to after verifying it. Both are answered by the same fork,
// and an RPC outage below takes both down.
const rpcUrls = [publicRpc, 'https://sepolia.gateway.tenderly.co'];
const anvilUrl = `http://127.0.0.1:${anvilPort}`;
const trader = '0x3a0428c3eb806dbc2bb1816526c4374055013648';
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
const forkBlock = execFileSync('cast', ['block', 'finalized', '--field', 'number', '--rpc-url', forkSource], { encoding: 'utf8' }).trim();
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
  const rpc = ${JSON.stringify(publicRpc)}; const account = ${JSON.stringify(trader)}; const listeners = {}; let id = 0;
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
  // Setup on the fork only: a fresh Permit2 allowance for the trader (the public one is hour-limited).
  const latest = await rpc('eth_getBlockByNumber', ['latest', false]);
  const permit2 = '0x000000000022d473030f116ddee9f6b43ac78ba3';
  const universalRouter = '0x7e4f6c5e954da5c61b3423d81e2277431ac043f3';
  const pETH = '0x38293a5d8a879af5e2eb2d3eb80121ca82f6acc1';
  // The fork fixture sells 0.1 pETH twice. Establish both allowance layers on loopback,
  // independently of approvals consumed by public Sepolia trades since submission.
  const allowance = encodeFunctionData({ abi: parseAbi(['function approve(address,uint256) returns (bool)']),
    functionName: 'approve', args: [permit2, 2n * 10n ** 17n] });
  await rpc('eth_sendTransaction', [{ from: trader, to: pETH, data: allowance }]);
  const data = encodeFunctionData({ abi: parseAbi(['function approve(address,address,uint160,uint48)']), functionName: 'approve',
    args: [pETH, universalRouter, 2n * 10n ** 17n, Number(BigInt(latest.timestamp)) + 7 * 86_400] });
  await rpc('eth_sendTransaction', [{ from: trader, to: permit2, data }]);
  await sleep(4000);

  await viewport(1280, 900);
  await cdp('Page.navigate', { url: `${origin}/live/` });
  await waitFor(`document.querySelector('.live-status')?.dataset.status === 'live'`, 'live status', 180_000);
  await reveal(evaluate, '#hooks');
  assert.match(await evaluate(`document.body.innerText`), /Replacement release/);
  await evaluate(`document.getElementById('deployment-details').open = false`);
  log('overview verified both releases', { status: 'live' });
  await shot('desktop-overview');
  await overflow('desktop-overview');
  await click('[data-connector="app05-fork-wallet"]');
  await reveal(evaluate, '#wallet-balances');
  await waitFor(`/Wallet snapshot/.test(document.querySelector('#wallet').innerText)`, 'wallet balances');
  await waitFor(`/no LP position|LP maturity/.test(document.querySelector('#lp').innerText)`, 'LP panel');
  log('wallet connected', { lp: await evaluate(`document.querySelector('#lp-position').innerText.slice(0, 80)`) });

  // Wrong-network state: LP actions are hidden and explained.
  await evaluate(`window.__switchChain('0x1')`);
  await waitFor(`/Switch to Ethereum Sepolia/.test(document.querySelector('#lp-status').innerText)`, 'wrong network LP status');
  await shot('desktop-lp-wrong-network', '#lp');
  await evaluate(`window.__switchChain('0xaa36a7')`);
  await waitFor(`document.querySelector('#lp-status').innerText === ''`, 'network restored');
  log('wrong network blocks LP actions with an explanation');

  // Replacement trade opens a commitment; it is recovered after its deadline.
  await click('#trade-form [value="sellA"]');
  await type('#trade-form [name="amount"]', '0.1');
  await click('#trade-form button[type="submit"]');
  await waitFor(`document.querySelector('[data-trade-review]') && !document.querySelector('[data-trade-review]').disabled`, 'trade quote');
  await click('[data-trade-review]');
  const tradeReview = await confirm('replacement Hook A sale');
  assert.match(tradeReview, /Replacement · registry ID 3/);
  const opened = await txText();
  const quoteId = opened.match(/Hook A · #(\d+) · Open/)?.[1];
  assert.ok(quoteId, 'opened commitment id');
  await dismiss();
  log('replacement Hook A sale opened a commitment', { quoteId });

  // Fixture on the fork only: open a legacy Hook A commitment through the SDK, to recover it through the UI.
  const legacyQuote = await quoteLive02Trade(legacyContext, { kind: 'sellA', amount: 10n ** 17n });
  const legacyTx = encodeLive02Trade(legacyContext.manifest, legacyQuote.intent.order);
  const legacyHash = await rpc('eth_sendTransaction', [{ from: trader, to: legacyTx.to, data: legacyTx.data }]);
  let legacyReceipt;
  for (let i = 0; i < 30 && !legacyReceipt; i++) { await sleep(1000); legacyReceipt = await rpc('eth_getTransactionReceipt', [legacyHash]); }
  assert.equal(legacyReceipt?.status, '0x1', 'legacy fixture trade');
  const legacyId = String(Number(await legacyContext.client.readContract({
    address: legacyContext.manifest.contracts.hookA.address,
    abi: parseAbi(['function nonce() view returns (uint256)']), functionName: 'nonce' })));
  log('legacy Hook A commitment opened on the fork (fixture)', { quoteId: legacyId });

  // Before the deadline the recovery action is absent.
  await select('#settlement-form [name="kind"]', 'recycleA');
  await type('#settlement-form [name="quoteId"]', quoteId);
  await click('#settlement-form button[type="submit"]');
  // The trader holds no pUSD approval on the fork, so the guide shows its approval step instead of Review swap.
  await waitFor(`document.querySelector('#settlement-quote .guide') !== null`, 'recycle quote before deadline');
  assert.equal(await evaluate(`document.querySelector('#trade-leg [data-trade-settle]')`), null);
  log('no recovery action before the commitment deadline');

  await warp(601);
  await type('#settlement-form [name="quoteId"]', quoteId);
  await click('#settlement-form button[type="submit"]');
  await waitFor(`document.querySelector('#trade-leg [data-trade-settle="recover"]') !== null`, 'recovery action after deadline');
  await shot('desktop-recovery-eligible', '#trade');
  await click('#trade-leg [data-trade-settle="recover"]');
  const recoverReview = await confirm('replacement recovery');
  assert.match(recoverReview, /Recover an expired commitment in kind/);
  assert.match(await txText(), /Settled in kind/);
  await shot('desktop-recovery-success', '#wallet');
  await dismiss();
  log('expired replacement commitment recovered in kind', { quoteId });

  // Legacy compatibility: the legacy hook's own commitment is recovered through the legacy option.
  await select('#settlement-form [name="kind"]', 'legacy-recycleA');
  await type('#settlement-form [name="quoteId"]', legacyId);
  await click('#settlement-form button[type="submit"]');
  await waitFor(`document.querySelector('#trade-leg [data-trade-settle="recover"][data-release="legacy"]') !== null`, 'legacy recovery action');
  assert.match(await evaluate(`document.querySelector('#trade-leg').innerText`), /Legacy · registry ID 1/);
  await click('#trade-leg [data-trade-settle="recover"]');
  assert.match(await confirm('legacy recovery'), /Legacy Hook A · #/);
  assert.match(await txText(), /Settled in kind/);
  await dismiss();
  log('expired legacy commitment recovered in kind through the legacy option', { quoteId: legacyId });

  // UX-03: LP actions run inline in Liquidity. Each review is signed in its panel and the guide advances only after the
  // verified receipt; the assertions below are the APP-05 ones, read from the panel instead of the Wallet page.
  async function signLp(panel, label, { reject = false } = {}) {
    await waitFor(`!!document.querySelector('${panel} [data-wallet-action="sign"]')`, `${label} review`, 120_000);
    const review = await evaluate(`document.querySelector('${panel}').innerText`);
    if (reject) await evaluate('window.__walletReject = true');
    await click(`${panel} [data-wallet-action="sign"]`);
    if (reject) await waitFor(`/User rejected/.test(document.querySelector('${panel}').innerText)`, `${label} rejection`);
    return review;
  }
  // Deposit: a too-small amount is refused before any transaction (plain message; the original stays under Details).
  await type('#lp-deposit [name="funded"]', '500');
  await waitFor(`/1,000 pUSD minimum/.test(document.querySelector('#lp-steps').innerText) &&
    /at least 1,000 pUSD/.test(document.querySelector('#lp-steps').textContent)`, 'minimum deposit error');
  await shot('desktop-deposit-minimum-error', '#lp');
  log('below-minimum deposit refused before any transaction');

  await type('#lp-deposit [name="funded"]', '1500');
  await waitFor(`document.querySelector('[data-step="approve-gateway"]')?.dataset.status === 'next'`, 'deposit plan');
  await shot('desktop-deposit-plan', '#lp');
  // A wallet rejection is reported and nothing is recorded.
  await click('#lp-deposit-next');
  await signLp('#lp-deposit-tx', 'gateway approval (rejected)', { reject: true });
  await shot('desktop-wallet-rejected', '#deposit-panel');
  await click('#lp-deposit-tx [data-wallet-action="dismiss"]');
  await waitFor(`document.querySelector('[data-step="approve-gateway"]')?.dataset.status === 'next'`, 'step offered again');
  log('wallet rejection reported; no transaction recorded');
  const labels = [];
  for (let i = 0; i < 4; i++) {
    await click('#lp-deposit-next');
    const review = await signLp('#lp-deposit-tx', `deposit step ${i + 1}`);
    labels.push(review.match(/Action\s+([^\n]+)/)?.[1]);
    await waitFor(i < 3 ? `document.querySelectorAll('#lp-steps [data-status="done"]').length >= ${i + 1} && !document.querySelector('#lp-deposit-tx [data-wallet-action]')`
      : `document.querySelector('#lp-steps [data-step="verify"]')?.dataset.status === 'done'`, `deposit step ${i + 1} verified`, 180_000);
    if (i === 3) {
      // The new lot's maturity, now verified from the chain rather than read from the receipt view.
      assert.match(await evaluate(`document.querySelector('#lp-steps').innerText`), /is in the reserve\. It is held until[\s\S]*\+ 86,400 s/);
      await shot('desktop-deposit-success', '#deposit-panel');
      await click('#lp-deposit-next');
    }
  }
  assert.deepEqual(labels, ['Approve the claim gateway', 'Mint ERC-6909 claims', 'Approve the shard for claims', 'Deposit to the shared shard']);
  log('four-step deposit confirmed and verified', { steps: labels });

  // Fresh lot: the countdown is shown from block time and a withdrawal is refused with the reason.
  await waitFor(`/LP maturity and withdrawal/.test(document.querySelector('#lp-position').innerText)`, 'LP maturity panel', 180_000);
  await shot('desktop-lp-countdown', '#lp');
  // The refusal is now shown before any review: the simulated eligible amount is zero and the panel says why.
  await reveal(evaluate, '#lp-withdraw-why');
  await waitFor(`/Nothing can be withdrawn yet\. Deposits younger than 24 hours hold a value floor/.test(document.querySelector('#lp-withdraw-why').innerText)`,
    'withdrawal refused while lot is open', 120_000);
  assert.equal(await evaluate(`document.querySelector('#lp-withdraw-review').disabled`), true);
  await shot('desktop-withdraw-refused', '#withdraw-panel');
  log('withdrawal refused while the new lot is unexpired');

  // After the lot matures (fork block time), the preview shows the exact simulated payout and executes.
  await warp(86_401);
  await sleep(2500);
  await cdp('Page.reload');
  await waitFor(`document.querySelector('.live-status')?.dataset.status === 'live'`, 'live after warp', 180_000);
  await reveal(evaluate, '#wallet-balances');
  await waitFor(`/Wallet snapshot/.test(document.querySelector('#wallet').innerText)`, 'wallet after reload', 120_000);
  await waitFor(`/Fully withdrawable now|Partially withdrawable now/.test(document.querySelector('#lp-position').innerText)`, 'withdrawable', 180_000);
  await shot('desktop-lp-mature', '#lp');
  // An out-of-range percentage is refused before any review (checked here, while a withdrawal is possible).
  await type('#lp-withdraw [name="percent"]', '0');
  await click('#lp-withdraw button[type="submit"]');
  await waitFor(`/0\\.0001% to 100%/.test(document.querySelector('#lp-message').innerText)`, 'percentage error');
  await type('#lp-withdraw [name="percent"]', '100');
  await click('#lp-withdraw button[type="submit"]');
  const withdrawReview = await signLp('#lp-withdraw-tx', 'withdrawal');
  assert.match(withdrawReview, /Simulated payout at the review block/);
  await waitFor(`/Withdrew .* as claims/.test(document.querySelector('#lp-withdraw-preview').innerText)`, 'withdrawal paid as claims', 180_000);
  await shot('desktop-withdraw-success', '#withdraw-panel');
  log('mature withdrawal previewed and executed');
  await reveal(evaluate, '#lp-claims');
  await waitFor(`document.querySelector('[data-lp-claims="funded"][data-claims-step="approve"]') !== null`, 'claims approval button', 120_000);
  await click('[data-lp-claims="funded"]');
  assert.match(await signLp('#lp-claims-tx', 'gateway claim approval'), /Approve the claim gateway to convert claims/);
  await waitFor(`document.querySelector('[data-lp-claims="funded"][data-claims-step="convert"]') !== null`, 'claims convert button', 120_000);
  await click('[data-lp-claims="funded"]');
  assert.match(await signLp('#lp-claims-tx', 'claims to pUSD'), /Convert claims to tokens/);
  await waitFor(`/Converted .* pUSD back to tokens/.test(document.querySelector('#lp-claims').innerText)`, 'claims converted', 180_000);
  await shot('desktop-claims-converted', '#claims-panel');
  log('claims converted back to pUSD after an exact gateway claim approval');

  // Mobile layout.
  await viewport(390, 844, true);
  await cdp('Page.reload');
  await waitFor(`document.querySelector('.live-status')?.dataset.status === 'live'`, 'live on mobile', 180_000);
  await waitFor(`/LP maturity and withdrawal/.test(document.querySelector('#lp-position').innerText)`, 'mobile LP panel', 180_000);
  await overflow('mobile-lp');
  await shot('mobile-lp', '#lp');
  await shot('mobile-trade', '#trade');
  await reveal(evaluate, '#lp-withdraw-summary');
  await shot('mobile-withdraw-panel', '#withdraw-panel');
  await overflow('mobile-withdraw');
  log('mobile layout without horizontal overflow (the percentage error is checked on desktop before the withdrawal)');

  await viewport(1280, 900);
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
console.log(`APP-05 fork browser test passed: ${results.steps.length} steps, ${results.screenshots.length} screenshots.`);
