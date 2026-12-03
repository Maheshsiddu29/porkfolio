// Desktop and mobile read-only browser exercise. No wallet provider is injected.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, writeFile } from 'node:fs/promises';

const chrome = process.env.CHROME_BIN ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const profile = await mkdtemp('/private/tmp/app03-chrome-');
const browser = spawn(chrome, ['--headless=new', '--disable-gpu', '--disable-extensions', '--no-first-run',
  `--user-data-dir=${profile}`, '--remote-debugging-port=0', 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
let endpoint;
browser.stderr.on('data', chunk => { endpoint ??= /DevTools listening on ws:\/\/([^/]+)/.exec(String(chunk))?.[1]; });
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(check, label) {
  for (let i = 0; i < 400; i++) {
    const result = await check();
    if (result) return result;
    await pause(100);
  }
  throw Error(`Timed out waiting for ${label}`);
}
try {
  await until(() => endpoint, 'Chrome DevTools');
  const tab = await (await fetch(`http://${endpoint}/json/new?about:blank`, { method: 'PUT' })).json();
  const ws = new WebSocket(tab.webSocketDebuggerUrl);
  await once(ws, 'open');
  let id = 0;
  const pending = new Map();
  const exceptions = [];
  ws.addEventListener('message', event => {
    const data = JSON.parse(event.data);
    const task = pending.get(data.id);
    if (task) {
      pending.delete(data.id);
      if (data.error) task.reject(Error(data.error.message));
      else task.resolve(data.result);
    } else if (data.method === 'Runtime.exceptionThrown') exceptions.push(data.params.exceptionDetails.text);
  });
  const call = (method, params = {}) => new Promise((resolve, reject) => {
    pending.set(++id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });
  const run = async expression => {
    const response = await call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (response.exceptionDetails) throw Error(response.exceptionDetails.exception?.description ?? 'Browser evaluation failed');
    return response.result.value;
  };
  const size = (width, height, mobile) => call('Emulation.setDeviceMetricsOverride', { width, height, mobile, deviceScaleFactor: 1 });
  const screenshot = async name => {
    await run("document.querySelector('#trade').scrollIntoView(); document.fonts.ready.then(() => true)");
    const { data } = await call('Page.captureScreenshot', { format: 'png', fromSurface: true });
    await writeFile(new URL(name, import.meta.url), Buffer.from(data, 'base64'));
  };
  const get = selector => run(`document.querySelector(${JSON.stringify(selector)})?.innerText`);
  async function quote(mode, amountOrId) {
    await run(`(() => { const f=document.querySelector('#trade-form');
      f.elements.kind.value=${JSON.stringify(mode)};
      f.elements.kind.dispatchEvent(new Event('input',{bubbles:true}));
      f.elements[${JSON.stringify(mode.startsWith('recycle') ? 'quoteId' : 'amount')}].value=${JSON.stringify(amountOrId)};
      f.requestSubmit(); })()`);
    await until(async () => await get('#trade-quote') || await get('#trade-leg') ||
      ((await get('#trade-message'))?.includes('Reading') ? '' : await get('#trade-message')), mode);
    const message = await get('#trade-message');
    assert.equal(message, '', message);
    return await get(mode.startsWith('recycle') ? '#trade-leg' : '#trade-quote');
  }
  await call('Page.enable');
  await call('Runtime.enable');
  await call('Page.bringToFront');
  await size(1440, 1000, false);
  await call('Page.navigate', { url: 'http://127.0.0.1:4731/live/#trade' });
  await until(() => run("document.querySelector('[data-status]')?.dataset.status === 'live'"), 'live Sepolia dashboard');
  const a = await quote('sellA', '0.5');
  assert.match(a, /Exact pETH input\n0\.5 pETH/);
  assert.match(a, /Minimum pUSD output/);
  assert.match(a, /0\.5% \(50 bps\)/);
  assert.match(a, /Fixed edge\n0 pips/);
  assert.ok(await run("document.querySelector('[data-trade-review]').disabled"));
  assert.ok(await run("document.documentElement.scrollWidth === innerWidth"));
  await screenshot('hook-a-desktop.png');
  await size(390, 844, true);
  await run(`document.querySelector('[data-action=menu]').click(); document.querySelector('.site-nav a[href="#trade"]').click()`);
  const b = await quote('sellB', '2000');
  assert.match(b, /Exact output\n2,000 pUSD/);
  assert.match(b, /Maximum payment[\s\S]+ pETH/);
  assert.match(b, /Size-dependent edge\n18 pips/);
  assert.ok(await run("document.documentElement.scrollWidth === innerWidth"));
  await screenshot('hook-b-mobile.png');
  const closed = await quote('recycleA', '1');
  assert.match(closed, /Hook A[\s\S]+#1/);
  assert.match(closed, /No open commitment · settlement unverified/);
  await screenshot('commitment-mobile.png');
  assert.deepEqual(exceptions, []);
  ws.close();
  console.log(JSON.stringify({ provider: 'public Sepolia read-only', desktop: a, mobile: b, closed,
    checks: ['both quote strategies', '50 bps displayed', 'wallet required for review', 'hook-scoped commitment lookup',
      'closed is not claimed to be settled', 'mobile navigation', 'no horizontal overflow', 'zero exceptions'],
  }, null, 2));
} finally {
  browser.kill();
}
