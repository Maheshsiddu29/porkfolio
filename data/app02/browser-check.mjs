// UI exercise with an injected EIP-1193 wallet stand-in. This provider cannot broadcast.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, writeFile } from 'node:fs/promises';

const chrome = process.env.CHROME_BIN ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const profile = await mkdtemp('/private/tmp/app02-chrome-');
const browser = spawn(chrome, ['--headless=new', '--disable-gpu', '--disable-extensions', '--no-first-run',
  `--user-data-dir=${profile}`, '--remote-debugging-port=0', 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
const origin = 'http://127.0.0.1:4731';
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
let devtools;
browser.stderr.on('data', chunk => { devtools ??= /DevTools listening on ws:\/\/([^/]+)/.exec(String(chunk))?.[1]; });

async function until(read, label) {
  for (let i = 0; i < 350; i++) {
    const value = await read();
    if (value) return value;
    await pause(100);
  }
  throw Error(`Timed out waiting for ${label}`);
}

try {
  await until(() => devtools, 'Chrome');
  const tab = await (await fetch(`http://${devtools}/json/new?about:blank`, { method: 'PUT' })).json();
  const socket = new WebSocket(tab.webSocketDebuggerUrl);
  await once(socket, 'open');
  let id = 0;
  const pending = new Map();
  const exceptions = [];
  socket.addEventListener('message', event => {
    const data = JSON.parse(event.data);
    const resolver = pending.get(data.id);
    if (resolver) {
      pending.delete(data.id);
      if (data.error) resolver.reject(Error(data.error.message));
      else resolver.resolve(data.result);
    } else if (data.method === 'Runtime.exceptionThrown') exceptions.push(data.params.exceptionDetails.text);
  });
  const call = (method, params = {}) => new Promise((resolve, reject) => {
    pending.set(++id, { resolve, reject });
    socket.send(JSON.stringify({ id, method, params }));
  });
  const run = async expression => {
    const response = await call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (response.exceptionDetails) throw Error(response.exceptionDetails.exception?.description ?? 'Browser script failed');
    return response.result.value;
  };
  const click = selector => run(`document.querySelector(${JSON.stringify(selector)}).click()`);
  const has = text => run(`document.querySelector('#wallet')?.innerText.includes(${JSON.stringify(text)})`);
  const size = (width, height, mobile) => call('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile });
  const capture = async name => {
    await run("document.querySelector('#wallet').scrollIntoView(); document.fonts.ready.then(() => true)");
    const { data } = await call('Page.captureScreenshot', { format: 'png', fromSurface: true });
    await writeFile(new URL(name, import.meta.url), Buffer.from(data, 'base64'));
  };
  await call('Page.enable');
  await call('Runtime.enable');
  await call('Page.bringToFront');
  await size(1440, 1000, false);
  await call('Page.addScriptToEvaluateOnNewDocument', { source: `
    globalThis.app02 = { chain: sessionStorage.getItem('test-chain') ?? '0x1',
      account: sessionStorage.getItem('test-account') ?? '0x1350226d96a6b98f18129d6495de1a77306fc06d', calls: [],
      listeners: new Map() };
    const fixture = globalThis.app02;
    fixture.emit = (event, value) => fixture.listeners.get(event)?.forEach(handler => handler(value));
    const provider = {
      isMetaMask: true,
      on(event, handler) {
        if (!fixture.listeners.has(event)) fixture.listeners.set(event, new Set());
        fixture.listeners.get(event).add(handler);
      },
      removeListener(event, handler) { fixture.listeners.get(event)?.delete(handler); },
      async request({ method, params }) {
        fixture.calls.push(method);
        if (method === 'eth_accounts' || method === 'eth_requestAccounts') return [fixture.account];
        if (method === 'eth_chainId') return fixture.chain;
        if (method === 'wallet_switchEthereumChain') {
          fixture.chain = params[0].chainId;
          sessionStorage.setItem('test-chain', fixture.chain);
          fixture.emit('chainChanged', fixture.chain);
          return null;
        }
        if (method === 'eth_sendTransaction') fixture.lastRequest = params[0];
        throw Object.assign(Error('Disabled in browser check'), { code: 4001 });
      },
    };
    addEventListener('eip6963:requestProvider', () => dispatchEvent(new CustomEvent('eip6963:announceProvider',
      { detail: { info: { uuid: '73ebcfc4-6bb4-4b27-93c6-1de0d3ea008a', name: 'MetaMask', rdns: 'io.metamask' }, provider } })));
    const fetchRpc = globalThis.fetch;
    globalThis.fetch = async (url, options) => {
      const response = await fetchRpc(url, options);
      if (!fixture.previewCredit || !String(url).startsWith('https://ethereum-sepolia-rpc.publicnode.com')) return response;
      const payload = JSON.parse(options.body);
      const requests = Array.isArray(payload) ? payload : [payload];
      const balance = requests.find(request => request.method === 'eth_getBalance' &&
        request.params[0].toLowerCase() === fixture.account);
      if (!balance) return response;
      const results = await response.json();
      const fund = result => result.id === balance.id ?
        { jsonrpc: '2.0', id: result.id, result: '0x1bc16d674ec80000' } : result;
      return Response.json(Array.isArray(results) ? results.map(fund) : fund(results));
    };
  ` });
  await call('Page.navigate', { url: `${origin}/live/#wallet` });
  await until(() => has('Connect MetaMask'), 'provider discovery');
  await click('[data-connector]');
  await until(() => has('Wrong network'), 'wrong chain indicator');
  assert.equal(await run("document.querySelector('#approval-form').hidden"), true);
  await click('[data-wallet-action=switch]');
  await until(() => has('Effective allowance'), 'read-only wallet balances');
  await until(() => run("document.querySelector('[data-status]')?.dataset.status === 'live'"), 'live dashboard still verifies');
  assert.equal(await run("document.documentElement.scrollWidth === innerWidth"), true);
  await capture('wallet-desktop.png');
  const desktop = await run("document.querySelector('#wallet').innerText");

  await run(`app02.account = '0xa0253da9d93ce30f94b250c26cab61ab10ef3d80';
    sessionStorage.setItem('test-account', app02.account); app02.emit('accountsChanged', [app02.account]); true`);
  await until(() => run("document.querySelector('.wallet-connection a')?.href.toLowerCase().endsWith(app02.account)"), 'account switch');
  await until(() => has('Effective allowance'), 'switched account balances');
  const initialCalls = await run('app02.calls');
  await call('Page.reload', { ignoreCache: true });
  await until(() => has('Effective allowance'), 'silent reconnect');
  const reconnectCalls = await run('app02.calls');
  assert.ok(!reconnectCalls.includes('eth_requestAccounts'));

  await size(390, 844, true);
  await run(`document.querySelector('[data-action=menu]').click(); document.querySelector('.site-nav a[href="#wallet"]').click()`);
  assert.equal(await run("document.documentElement.scrollWidth === innerWidth"), true);
  const mobile = await run("document.querySelector('#wallet').innerText");
  await capture('wallet-mobile.png');
  await run("const f=document.querySelector('#approval-form'); f.elements.kind.value='permit2'; f.elements.kind.dispatchEvent(new Event('change',{bubbles:true}));");
  assert.equal(await run("document.querySelector('#approval-expiry').hidden"), false);
  const implicitCalls = [...initialCalls, ...reconnectCalls, ...await run('app02.calls')];
  assert.ok(implicitCalls.every(method => ['eth_accounts', 'eth_requestAccounts', 'eth_chainId', 'wallet_switchEthereumChain'].includes(method)));
  await run(`app02.previewCredit = true;
    const approval = document.querySelector('#approval-form');
    approval.elements.kind.value = 'erc20';
    approval.elements.kind.dispatchEvent(new Event('change', { bubbles: true }));
    approval.elements.amount.value = '7.000001';
    approval.requestSubmit();`);
  await until(() => has('Review approval'), 'approval preview');
  for (const label of ['Ethereum Sepolia · 11155111', '7.000001 pUSD', 'Maximum estimated fee', 'No on-chain ERC-20 expiry',
    '0x000000000022d473030f116ddee9f6b43ac78ba3']) assert.equal(await has(label), true, label);
  assert.equal(await run("app02.calls.includes('eth_sendTransaction')"), false);
  await click('[data-wallet-action=sign]');
  await until(() => has('User rejected'), 'wallet rejection');
  const request = await run('app02.lastRequest');
  assert.equal(request.chainId, '0xaa36a7');
  assert.equal(request.to.toLowerCase(), '0x49d5e60035e13b3736e5d26ef7eceaba52f9cc39');
  assert.ok(request.data.startsWith('0x095ea7b3'));
  assert.equal(await run("app02.calls.filter(call => call === 'eth_sendTransaction').length"), 1);
  await click('[data-wallet-action=dismiss]');
  await click('[data-wallet-action=disconnect]');
  await until(() => has('Connect MetaMask'), 'wallet disconnect');
  assert.equal(await run("document.querySelector('#wallet-balances').innerText"), '');
  assert.deepEqual(exceptions, []);
  socket.close();
  console.log(JSON.stringify({ browser: 'headless Chrome', provider: 'injected EIP-6963 stand-in',
    syntheticPreviewBalance: true, desktop, mobile, implicitCalls, rejectedRequest: request,
    checks: ['connection', 'wrong chain', 'explicit switch', 'account change', 'silent reconnect',
      'disconnect', 'balances and allowances', 'approval expiry field', 'desktop and mobile overflow',
      'explicit approval preview', 'wallet rejection', 'no broadcaster'],
  }, null, 2));
} finally {
  browser.kill();
}
