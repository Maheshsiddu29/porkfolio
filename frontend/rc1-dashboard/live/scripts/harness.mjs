// Shared browser harness for the UX-04 journeys and RPC measurements. The UX-01..UX-03 journeys keep their own copies.
//
// Two modes:
// - fork: anvil forks Ethereum Sepolia at a finalized block on 127.0.0.1. Chrome's requests to the app's public RPC
//   URLs are answered by the fork. Faults (an endpoint down, an endpoint that prunes history below a block) are
//   injected here, per endpoint, and recorded. Nothing reaches a public network except anvil's reads from its source.
// - live: Chrome's requests to the public RPC URLs go to the real public endpoints, read-only. The injected wallet
//   refuses every signing method, so no transaction can be sent.
// In both modes every other external request is blocked and recorded, and every JSON-RPC call is counted per endpoint,
// method and phase, with identical calls (same endpoint, method and parameters) counted as duplicates.
import { spawn, execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdirSync, readFileSync, writeFileSync, existsSync, statSync, mkdtempSync } from 'node:fs';
import { extname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { afterShot, reveal, revealForShot } from './task-navigation.mjs';

export const root = resolve(fileURLToPath(new URL('../../../../', import.meta.url)));
export const live = join(root, 'frontend/rc1-dashboard/live');
export const sleep = ms => new Promise(r => setTimeout(r, ms));

const PRUNED = 'pruned history unavailable';
const historyMethods = new Set(['eth_call', 'eth_getBalance', 'eth_getCode', 'eth_getStorageAt', 'eth_getTransactionCount']);

/** Block number a call reads at, when it names one explicitly (null for tags such as latest). */
function blockOf(call) {
  const p = call.params ?? [];
  if (call.method === 'eth_getLogs') {
    const from = p[0]?.fromBlock;
    return typeof from === 'string' && from.startsWith('0x') ? BigInt(from) : null;
  }
  if (historyMethods.has(call.method)) {
    const tag = p[call.method === 'eth_getStorageAt' ? 2 : 1];
    const value = typeof tag === 'object' && tag ? tag.blockNumber : tag;
    return typeof value === 'string' && value.startsWith('0x') ? BigInt(value) : null;
  }
  return null;
}

export async function startHarness({ mode = 'fork', out, anvilPort = 18690, webPort = 18691, forkSource, forkBlock,
  account, warmAccounts = [], rpcUrls, build = true, profile, dist: distDir, allowOrigins = [] } = {}) {
  assert.ok(rpcUrls?.length, 'RPC URLs to intercept');
  mkdirSync(out, { recursive: true });
  // `dist` serves another build output (for example a baseline build measured next to the current one); it is never built.
  const dist = distDir ?? join(live, 'dist');
  if (distDir) build = false;
  const anvilUrl = `http://127.0.0.1:${anvilPort}`;
  const results = { mode, steps: [], screenshots: [], blockedExternal: [], consoleErrors: [], overflow: {}, faults: [] };
  const children = [];
  process.on('exit', () => children.forEach(child => child.kill()));
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => process.exit(130));
  const plain = value => JSON.parse(JSON.stringify(value, (_, v) => typeof v === 'bigint' ? v.toString() : v));
  const log = (step, detail = {}) => {
    results.steps.push({ step, ...plain(detail) });
    console.log('✓', step, Object.keys(detail).length ? JSON.stringify(plain(detail)) : '');
  };

  async function rpc(method, params = []) {
    const r = await fetch(anvilUrl, { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
    const j = await r.json();
    if (j.error) throw Error(`${method}: ${j.error.message}`);
    return j.result;
  }

  if (build) execFileSync('npm', ['run', 'build'], { cwd: live, stdio: 'ignore' });
  if (mode === 'fork') {
    forkBlock ??= execFileSync('cast', ['block', 'finalized', '--field', 'number', '--rpc-url', forkSource], { encoding: 'utf8' }).trim();
    const anvil = spawn('anvil', ['--host', '127.0.0.1', '--port', String(anvilPort), '--accounts', '0', '--fork-url', forkSource,
      '--fork-block-number', String(forkBlock), '--auto-impersonate', '--block-time', '2', '--no-storage-caching', '--retries', '4',
      // A stalled upstream fetch blocks every later request on the fork; fail it within ~1 min instead of ~6 min.
      '--timeout', '15000'], { stdio: ['ignore', 'pipe', 'pipe'] });
    let anvilOut = '';
    const { createWriteStream } = await import('node:fs');
    const anvilLog = createWriteStream(join(out, 'anvil.log'));
    anvil.stdout.on('data', d => { anvilOut += d; anvilLog.write(d); });
    anvil.stderr.on('data', d => anvilLog.write(d));
    anvil.on('exit', (code, signal) => { results.anvilExit = { code, signal, at: stats.phase }; anvilLog.write(`\nexit ${code} ${signal}\n`); });
    children.push(anvil);
    for (let i = 0; i < 120 && !anvilOut.includes(`Listening on 127.0.0.1:${anvilPort}`); i++) await sleep(500);
    assert.ok(anvilOut.includes('Listening'), 'anvil did not start');
    results.fork = { source: new URL(forkSource).host, block: Number(forkBlock),
      hash: (await rpc('eth_getBlockByNumber', ['0x' + Number(forkBlock).toString(16), false])).hash };
    if (account) await rpc('anvil_setBalance', [account, '0x8ac7230489e80000']);
    // New fork blocks continue from the older finalized block's timestamp; align with the wall clock so the app's
    // freshness rules see current blocks, as on live Sepolia.
    await rpc('evm_setNextBlockTimestamp', [Math.floor(Date.now() / 1000)]);
    await rpc('evm_mine');
    // Warm the fork: anvil loads historical state lazily from its source, which can exceed the app's deliberate 8 s
    // public-RPC timeout on first use. The same SDK reads with a long timeout load that state into the fork's memory.
    const { createPublicClient, http } = await import('viem');
    const { connectRouter02 } = await import('../../../../sdk/src/router02.ts');
    const reads = await import('../../../../sdk/src/live02-reads.ts');
    const warm = createPublicClient({ transport: http(anvilUrl, { timeout: 180_000 }) });
    const releases = await connectRouter02(warm);
    for (const release of ['replacement', 'legacy']) {
      const pf = releases[release];
      const reserve = await reads.getLive02Shard(pf);
      await Promise.all([reads.getLive02Capital(pf, reserve), reads.getLive02Oracle(pf).catch(() => null), reads.getLive02Lending(pf)]);
    }
    for (const who of [account, ...warmAccounts].filter(Boolean)) await reads.getLive02Lp(releases.replacement, who).catch(() => null);
    // The LP portfolio also reads every commitment's part for the account: load those storage slots too.
    const { getLive02LpPortfolio } = await import('../../../../sdk/src/live02-lp-portfolio.ts');
    for (const who of warmAccounts) await getLive02LpPortfolio(releases, who).catch(() => null);
    results.warmup = { verifiedAt: Number(releases.verifiedAt.blockNumber) };
  }

  const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json',
    '.woff2': 'font/woff2', '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp', '.ico': 'image/x-icon' };
  const server = createServer((req, res) => {
    let path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (path.endsWith('/')) path += 'index.html';
    const file = join(dist, path);
    if (!file.startsWith(dist) || !existsSync(file) || !statSync(file).isFile()) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'content-type': types[extname(file)] ?? 'application/octet-stream' });
    res.end(readFileSync(file));
  }).listen(webPort, '127.0.0.1');
  const origin = `http://127.0.0.1:${webPort}`;

  // ---------------------------------------------------------------- RPC accounting and faults
  const faults = { down: new Set(), prunedBelow: new Map(), status429: new Set() };
  const stats = { phase: 'start', phases: {} };
  /** Requests forwarded to the node and not answered yet: a stuck node shows up here, not as a slow answer. */
  const inflight = new Set();
  const seen = new Map();
  function bucket() {
    return stats.phases[stats.phase] ??= { startedAt: Date.now(), http: 0, calls: 0, byEndpoint: {}, byMethod: {}, duplicates: 0,
      duplicateByMethod: {}, errors: 0, errorSamples: [], failedHttp: 0, bytes: 0 };
  }
  function setPhase(name) {
    const previous = stats.phases[stats.phase];
    if (previous) previous.unansweredAtEnd = [...inflight].map(t => ({ ageMs: Date.now() - t.started, methods: t.methods })).slice(0, 10);
    stats.phase = name;
    seen.clear();
    bucket();
  }
  function count(endpoint, call, reply) {
    const b = bucket();
    b.calls++;
    b.byEndpoint[endpoint] = (b.byEndpoint[endpoint] ?? 0) + 1;
    b.byMethod[call.method] = (b.byMethod[call.method] ?? 0) + 1;
    const key = `${endpoint}|${call.method}|${JSON.stringify(call.params ?? [])}`;
    if (seen.has(key)) {
      b.duplicates++;
      b.duplicateByMethod[call.method] = (b.duplicateByMethod[call.method] ?? 0) + 1;
    }
    seen.set(key, (seen.get(key) ?? 0) + 1);
    // The most repeated calls of the phase, for diagnosis (parameters shortened).
    const short = `${call.method} ${JSON.stringify(call.params ?? []).slice(0, 140)}`;
    b.repeated ??= {};
    if (seen.get(key) > 1) b.repeated[short] = seen.get(key);
    if (reply?.error) {
      b.errors++;
      if (b.errorSamples.length < 12) b.errorSamples.push(`${endpoint} ${call.method}: ${String(reply.error.message).slice(0, 100)}`);
    }
  }
  const hostOf = url => new URL(url).host;

  async function answer(url, postData) {
    const endpoint = hostOf(url);
    const calls = [].concat(JSON.parse(postData ?? 'null') ?? []);
    const batch = Array.isArray(JSON.parse(postData ?? 'null'));
    const b = bucket();
    b.http++;
    b.bytes += (postData ?? '').length;
    if (faults.status429.has(endpoint)) {
      calls.forEach(call => count(endpoint, call, { error: { message: 'HTTP 429' } }));
      return { status: 429, body: '{"error":"rate limited"}' };
    }
    const replies = new Map();
    const forward = [];
    for (const call of calls) {
      const prune = faults.prunedBelow.get(endpoint);
      const at = blockOf(call);
      if (prune != null && at != null && at < prune) {
        replies.set(call.id, { jsonrpc: '2.0', id: call.id, error: { code: -32000, message: PRUNED } });
      } else forward.push(call);
    }
    const started = Date.now();
    if (forward.length) {
      const target = mode === 'fork' ? anvilUrl : url;
      const ticket = { started, phase: stats.phase, methods: forward.map(c => c.method).join(',') };
      inflight.add(ticket);
      let response, text;
      try {
        response = await fetch(target, { method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify(batch ? forward : forward[0]) });
        text = await response.text();
      } finally {
        inflight.delete(ticket);
      }
      if (!response.ok && mode === 'live') {
        calls.forEach(call => count(endpoint, call, { error: { message: `HTTP ${response.status}` } }));
        return { status: response.status, body: text };
      }
      for (const reply of [].concat(JSON.parse(text))) replies.set(reply.id, reply);
    }
    const ordered = calls.map(call => replies.get(call.id) ?? { jsonrpc: '2.0', id: call.id, error: { code: -32603, message: 'no reply' } });
    // Answers slower than the app's 8 s timeout reach the page too late to be used.
    const ms = Date.now() - started;
    if (ms > 4000) {
      b.slow = (b.slow ?? 0) + 1;
      if ((b.slowSamples ??= []).length < 10) b.slowSamples.push({ ms, methods: calls.map(c => c.method).join(',') });
    }
    calls.forEach((call, i) => count(endpoint, call, ordered[i]));
    return { status: 200, body: JSON.stringify(batch ? ordered : ordered[0]) };
  }

  // ---------------------------------------------------------------- Chrome over the DevTools pipe
  const chromePath = process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  const profileDir = profile ?? mkdtempSync(join(tmpdir(), 'ux04-chrome-'));
  const chrome = spawn(chromePath, ['--headless=new', '--no-first-run', '--disable-background-networking', '--disable-sync',
    '--disable-extensions', '--remote-debugging-pipe', `--user-data-dir=${profileDir}`, 'about:blank'],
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
        // `allowOrigins`: other local servers a script runs itself (for example a website build next to the dashboard).
        if (request.url.startsWith(origin) || allowOrigins.some(o => request.url.startsWith(o))) return await cdp('Fetch.continueRequest', { requestId });
        const url = rpcUrls.find(u => request.url.startsWith(u));
        if (url) {
          if (request.method === 'OPTIONS') return await cdp('Fetch.fulfillRequest', { requestId, responseCode: 204, responseHeaders: cors });
          if (faults.down.has(hostOf(url))) {
            bucket().failedHttp++;
            return await cdp('Fetch.failRequest', { requestId, errorReason: 'ConnectionRefused' });
          }
          // Chrome may leave `postData` out and send the body as `postDataEntries` (base64) instead.
          const posted = request.postData ?? (request.postDataEntries ?? []).map(e => Buffer.from(e.bytes ?? '', 'base64').toString('utf8')).join('');
          if (!posted) {
            bucket().emptyBodies = (bucket().emptyBodies ?? 0) + 1;
            return await cdp('Fetch.continueRequest', { requestId, url: mode === 'fork' ? anvilUrl : request.url });
          }
          const { status, body } = await answer(url, posted);
          return await cdp('Fetch.fulfillRequest', { requestId, responseCode: status,
            responseHeaders: [...cors, { name: 'Content-Type', value: 'application/json' }], body: Buffer.from(body).toString('base64') });
        }
        results.blockedExternal.push(request.url);
        return await cdp('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' });
      } catch (error) {
        if (!/Invalid InterceptionId/.test(error.message)) results.consoleErrors.push(`interceptor: ${error.message}`);
      }
    }
    if (msg.method === 'Runtime.exceptionThrown') results.consoleErrors.push(msg.params.exceptionDetails.exception?.description ?? msg.params.exceptionDetails.text);
    if (msg.method === 'Log.entryAdded' && msg.params.entry.url?.endsWith('/favicon.ico')) return;
    if (msg.method === 'Log.entryAdded' && msg.params.entry.level === 'error' && !rpcUrls.some(u => msg.params.entry.url?.startsWith(u))) {
      results.consoleErrors.push(`${msg.params.entry.text} ${msg.params.entry.url ?? ''}`.trim());
    }
  });

  // EIP-6963 test wallet. In fork mode it forwards transactions to the fork as the impersonated account; in live mode it
  // refuses every signing method, so a measurement can never send a transaction.
  const walletScript = `(() => {
    const rpc = ${JSON.stringify(rpcUrls[0])}; let account = ${JSON.stringify(account ?? null)}; const listeners = {}; let id = 0;
    const readOnly = ${JSON.stringify(mode === 'live')};
    window.__chainId = '0xaa36a7'; window.__walletReject = false;
    const emit = (event, value) => (listeners[event] || []).forEach(f => f(value));
    window.__switchChain = chain => { window.__chainId = chain; emit('chainChanged', chain); };
    window.__switchAccount = next => { account = next; emit('accountsChanged', [next]); };
    const provider = {
      async request({ method, params = [] }) {
        if (method === 'eth_requestAccounts' || method === 'eth_accounts') return account ? [account] : [];
        if (method === 'eth_chainId') return window.__chainId;
        if (method === 'wallet_switchEthereumChain') { window.__switchChain(params[0].chainId); return null; }
        if (readOnly && /^(eth_send|eth_sign|personal_sign|wallet_)/.test(method)) {
          throw Object.assign(new Error('Read-only measurement wallet'), { code: 4001 });
        }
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
  await cdp('Page.addScriptToEvaluateOnNewDocument', { source: walletScript });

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
      if (await evaluate(expression).catch(() => false)) return Date.now() - start;
      await sleep(250);
    }
    throw Error(`Timed out waiting for ${label}`);
  }
  const q = selector => JSON.stringify(selector);
  const text = selector => evaluate(`document.querySelector(${q(selector)})?.innerText ?? ''`);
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
  async function shot(name, selector, label) {
    await sleep(300);
    if (label) {
      await evaluate(`(() => { const el = document.createElement('div'); el.id = '__harness-label'; el.textContent = ${q(label)};
        el.style.cssText = 'position:fixed;top:0;right:0;z-index:99999;background:#f59e0b;color:#000;font:600 12px system-ui;padding:4px 8px';
        document.body.append(el); })()`);
    }
    let clip;
    if (selector) {
      await revealForShot(evaluate, selector);
      const box = await evaluate(`(() => { const el = document.querySelector(${q(selector)}); el.scrollIntoView({ block: 'start' });
        const r = el.getBoundingClientRect(); return { x: r.x, y: r.y + scrollY, width: r.width, height: Math.min(r.height, 2600) }; })()`);
      clip = { ...box, scale: 1 };
    }
    const { data } = await cdp('Page.captureScreenshot', { format: 'jpeg', quality: 72, captureBeyondViewport: true, ...(clip ? { clip } : {}) });
    writeFileSync(join(out, `${name}.jpg`), Buffer.from(data, 'base64'));
  await afterShot(evaluate);
    results.screenshots.push(`${name}.jpg`);
    if (label) await evaluate(`document.getElementById('__harness-label')?.remove()`);
  }
  async function overflow(label) {
    const value = await evaluate(`({ scroll: document.documentElement.scrollWidth, width: innerWidth })`);
    results.overflow[label] = value;
    if (value.scroll > value.width + 1) {
      // Name the widest offenders so the cause is in the log, not only the symptom.
      value.offenders = await evaluate(`[...document.querySelectorAll('body *')].filter(e => e.getBoundingClientRect().right > innerWidth + 1 && e.offsetParent)
        .map(e => e.tagName + (e.id ? '#' + e.id : '') + '.' + String(e.className).split(' ')[0] + ' ' + Math.round(e.getBoundingClientRect().right))
        .sort((a, b) => +b.split(' ').pop() - +a.split(' ').pop()).slice(0, 12)`).catch(() => []);
    }
    assert.ok(value.scroll <= value.width + 1, `horizontal overflow at ${label}: ${JSON.stringify(value)}`);
  }
  function fault(kind, endpoint, value) {
    const host = endpoint.includes('://') ? hostOf(endpoint) : endpoint;
    if (kind === 'down') value ? faults.down.add(host) : faults.down.delete(host);
    if (kind === '429') value ? faults.status429.add(host) : faults.status429.delete(host);
    if (kind === 'prune') value == null ? faults.prunedBelow.delete(host) : faults.prunedBelow.set(host, BigInt(value));
    results.faults.push({ kind, endpoint: host, value: value == null ? null : String(value), at: stats.phase });
  }
  async function close() {
    results.consoleErrors = [...new Set(results.consoleErrors)];
    results.blockedExternal = [...new Set(results.blockedExternal)];
    const last = stats.phases[stats.phase];
    if (last) last.unansweredAtEnd = [...inflight].map(t => ({ ageMs: Date.now() - t.started, methods: t.methods })).slice(0, 10);
    for (const b of Object.values(stats.phases)) {
      b.topRepeated = Object.entries(b.repeated ?? {}).sort((x, y) => y[1] - x[1]).slice(0, 15);
      delete b.repeated;
    }
    results.rpc = stats.phases;
    writeFileSync(join(out, 'results.json'), JSON.stringify(results, (_, v) => typeof v === 'bigint' ? v.toString() : v, 2) + '\n');
    server.close();
    for (const child of children) child.kill();
    for (let i = 0; i < 30 && children.some(child => child.exitCode === null && child.signalCode === null); i++) await sleep(100);
    for (const child of children) if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
  }
  return { results, log, rpc, cdp, evaluate, waitFor, text, content, click, type, shot, viewport, overflow, fault, setPhase,
    stats, close, origin, anvilUrl, q, sleep, on: handler => handlers.push(handler) };
}
