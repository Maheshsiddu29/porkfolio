// Local Chromium DevTools verification. Usage: node data/app01/browser-check.mjs
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { once } from 'node:events';
import { resolve } from 'node:path';

const origin = 'http://127.0.0.1:4731';
const chrome = process.env.CHROME_BIN ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const profile = await mkdtemp('/private/tmp/app01-chrome-');
const child = spawn(chrome, ['--headless=new', '--disable-gpu', '--disable-extensions', '--no-first-run',
  `--user-data-dir=${profile}`, '--remote-debugging-port=0', 'about:blank'],
{ stdio: ['ignore', 'ignore', 'pipe'] });
const delay = (ms) => new Promise(resolve => setTimeout(resolve, ms));
const evidence = resolve('data/app01');

async function until(read, label, timeout = 35000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    const result = await read();
    if (result) return result;
    await delay(100);
  }
  throw Error(`Timed out waiting for ${label}`);
}

let devtools;
child.stderr.on('data', chunk => {
  devtools ??= /DevTools listening on ws:\/\/([^/]+)/.exec(String(chunk))?.[1];
});

async function open() {
  const descriptor = await (await fetch(`http://${devtools}/json/new?about:blank`, { method: 'PUT' })).json();
  const socket = new WebSocket(descriptor.webSocketDebuggerUrl);
  await once(socket, 'open');
  let id = 0;
  const requests = new Map();
  const problems = [];
  socket.addEventListener('message', event => {
    const result = JSON.parse(event.data);
    const handler = requests.get(result.id);
    if (handler) {
      requests.delete(result.id);
      if (result.error) handler.reject(Error(result.error.message));
      else handler.resolve(result.result);
    } else if (result.method === 'Runtime.exceptionThrown') {
      problems.push(result.params.exceptionDetails.exception?.description ?? result.params.exceptionDetails.text);
    }
  });
  const call = (method, params = {}) => new Promise((resolve, reject) => {
    requests.set(++id, { resolve, reject });
    socket.send(JSON.stringify({ id, method, params }));
  });
  const run = async expression => {
    const response = await call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (response.exceptionDetails) throw Error(response.exceptionDetails.exception?.description ?? 'Browser evaluation failed');
    return response.result.value;
  };
  const status = () => run("document.querySelector('[data-status]')?.dataset.status");
  const state = () => run(`({
    input: Object.fromEntries([...document.querySelectorAll('[data-raw][data-metric]')]
      .map(node => [node.dataset.metric, { raw: node.dataset.raw, displayed: node.textContent.trim() }])),
    block: document.querySelector('[data-metric=block] a')?.getAttribute('href')?.split('/').at(-1),
    poolA: document.querySelector('[data-pool=A]')?.textContent,
    poolB: document.querySelector('[data-pool=B]')?.textContent,
    status: document.querySelector('[data-status]')?.dataset.status,
    text: document.querySelector('main')?.innerText,
    scrollWidth: document.documentElement.scrollWidth,
    width: innerWidth,
  })`);
  const size = (width, height, mobile) => call('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile });
  const screenshot = async name => {
    await run("document.fonts.ready.then(() => true)");
    const { cssContentSize } = await call('Page.getLayoutMetrics');
    const { data } = await call('Page.captureScreenshot', {
      format: 'png', captureBeyondViewport: true, fromSurface: true,
      clip: { x: 0, y: 0, width: cssContentSize.width, height: cssContentSize.height, scale: 1 },
    });
    await writeFile(resolve(evidence, name), Buffer.from(data, 'base64'));
  };
  await call('Page.enable');
  await call('Runtime.enable');
  await call('Page.bringToFront');
  return { call, run, status, state, size, screenshot, problems, close: () => socket.close() };
}

try {
  await until(() => devtools, 'Chromium DevTools', 10000);
  const page = await open();
  await page.size(1440, 1000, false);
  // Fault injection is local to this verification browser. The live capture forwards every real RPC response.
  await page.call('Page.addScriptToEvaluateOnNewDocument', { source: `
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async (url, options) => {
      if (String(url).startsWith("https://ethereum-sepolia-rpc.publicnode.com")) {
        await new Promise(r => setTimeout(r, 160));
        if (globalThis.app01Fault === "offline") throw Error("APP-01 browser test offline");
        if (globalThis.app01Fault === "rate") return new Response("", { status: 429 });
        if (globalThis.app01Fault === "oracle") {
          const payload = JSON.parse(options.body);
          const calls = Array.isArray(payload) ? payload : [payload];
          const oracle = calls.filter(call => call.method === "eth_call" && call.params[0].data === "0x1b63d815");
          if (oracle.length) {
            const response = await originalFetch(url, options);
            const results = await response.json();
            const replace = result => oracle.some(call => call.id === result.id)
              ? { jsonrpc: "2.0", id: result.id, error: { code: -32000, message: "oracle unavailable in browser test" } }
              : result;
            return Response.json(Array.isArray(results) ? results.map(replace) : replace(results));
          }
        }
      }
      return originalFetch(url, options);
    };
  ` });
  await page.call('Page.navigate', { url: `${origin}/live/` });
  await until(async () => await page.status() === 'loading', 'initial loading state');
  await until(async () => ['live', 'unavailable'].includes(await page.status()), 'real Sepolia snapshot');
  const desktop = await page.state();
  assert.equal(desktop.status, 'live', desktop.text);
  for (const key of ['physical-pusd', 'physical-peth', 'fundable', 'committed', 'locked-pusd', 'locked-peth',
    'lp-count', 'open', 'lent', 'lending-income']) assert.ok(desktop.input[key], key);
  assert.equal(desktop.width, desktop.scrollWidth);
  await page.screenshot('live-overview-desktop.png');

  await page.size(390, 844, true);
  await page.run('window.scrollTo(0, 0)');
  const mobile = await page.state();
  assert.equal(mobile.width, 390);
  assert.equal(mobile.width, mobile.scrollWidth);
  assert.deepEqual(mobile.input, desktop.input);
  assert.equal(mobile.block, desktop.block);
  await page.screenshot('live-overview-mobile.png');
  await page.run('document.querySelector(".menu-btn").click()');
  assert.equal(await page.run('document.querySelector(".menu-btn").getAttribute("aria-expanded")'), 'true');
  await page.run('document.querySelector("nav a[href=\\"#hooks\\"]").click()');
  await until(async () => await page.run("location.hash") === '#hooks', 'mobile hook navigation');
  assert.equal(await page.run('document.querySelector(".menu-btn").getAttribute("aria-expanded")'), 'false');

  await page.run('globalThis.app01Fault = "oracle"; document.getElementById("refresh-live").click();');
  await until(async () => {
    const s = await page.state();
    return s.status === 'live' && s.text.includes('Pricing unavailable') && s.input['physical-pusd'];
  }, 'oracle-only error state');
  const oracleFailure = await page.state();
  assert.equal(oracleFailure.input['reserve-value'], undefined);
  assert.ok(oracleFailure.input['lent']);
  assert.ok(oracleFailure.input['fundable']);

  await page.run('globalThis.app01Fault = "rate"; document.getElementById("refresh-live").click();');
  await until(async () => await page.status() === 'stale', 'stale snapshot after rate limit');
  const stale = await page.state();
  assert.deepEqual(stale.input['physical-pusd'], oracleFailure.input['physical-pusd']);
  assert.match(stale.text, /rate limiting|could not return/);
  assert.equal(stale.input['reserve-value'], undefined);

  await page.call('Page.addScriptToEvaluateOnNewDocument', { source: 'globalThis.app01Fault = "offline";' });
  await page.call('Page.reload', { ignoreCache: true });
  await until(async () => await page.status() === 'unavailable', 'verification unavailable on cold start');
  const offline = await page.state();
  assert.deepEqual(offline.input, {});
  assert.doesNotMatch(offline.text, /Recorded demo|private Anvil/);

  await page.call('Page.navigate', { url: `${origin}/index.html` });
  await until(() => page.run('Boolean(document.querySelector(".site-nav a[href=\\"live/index.html\\"]"))'), 'cross-link from replay');
  assert.deepEqual(page.problems, []);
  page.close();
  console.log(JSON.stringify({ browser: 'headless Chrome', desktop, mobile, oracleFailure, stale, offline,
    checks: ['loading', 'live', 'mobile navigation', 'oracle-only failure', 'RPC rate limit and stale state',
      'cold-start unavailable', 'recorded replay cross-link', 'no exceptions'] }, null, 2));
} finally {
  child.kill();
}
