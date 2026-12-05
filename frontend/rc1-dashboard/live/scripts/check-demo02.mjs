// DEMO-02 layout and behaviour check: the "Request demo tokens" surfaces on desktop and mobile.
// Run: npm run check:demo02 (fork mode; nothing reaches a public network, and the GitHub link is checked, never opened).
//
// Dashboard (anvil fork of Ethereum Sepolia, a fresh account with no tokens): Wallet page panel and Start here step 5 at
// 1440, 820, 390 and 320 px: no horizontal overflow, nothing outside its panel, the address field and the prefilled link
// carry the connected address, the link opens in a new tab, Copy writes the address to the clipboard (and announces it).
// Website (production build served locally): the quickstart card at 1280, 390 and 320 px, and the docs section.
// Output: cache/demo02/check (results.json and screenshots).
import { createServer } from 'node:http';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import { startHarness, root } from './harness.mjs';

const primary = 'https://ethereum-sepolia-rpc.publicnode.com';
const secondary = 'https://sepolia.gateway.tenderly.co';
const fresh = '0x000000000000000000000000000000000000d602';
const out = join(root, 'cache/demo02/check');
const webPort = 18801;
const sitePort = webPort + 2;
const siteOrigin = `http://127.0.0.1:${sitePort}`;

// Website production build pointing at the dashboard this harness serves.
const siteDir = mkdtempSync(join(tmpdir(), 'demo02-site-'));
execFileSync('npx', ['vite', 'build', '--outDir', siteDir, '--emptyOutDir'], { cwd: join(root, 'frontend/website'), stdio: 'ignore',
  env: { ...process.env, DASHBOARD_URL: `http://127.0.0.1:${webPort}/` } });
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.webp': 'image/webp', '.woff2': 'font/woff2', '.png': 'image/png' };
const site = createServer((req, res) => {
  let file = join(siteDir, decodeURIComponent(new URL(req.url, siteOrigin).pathname));
  if (existsSync(file) && statSync(file).isDirectory()) file = join(file, 'index.html');
  if (!file.startsWith(siteDir) || !existsSync(file)) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'Content-Type': types[extname(file)] ?? 'application/octet-stream' });
  res.end(readFileSync(file));
}).listen(sitePort, '127.0.0.1');

const h = await startHarness({ mode: 'fork', out, account: fresh, rpcUrls: [primary, secondary], anvilPort: 18800, webPort,
  forkSource: process.env.UX05_FORK_URL ?? secondary, allowOrigins: [siteOrigin] });
const { cdp, evaluate, waitFor, click, log, results, sleep, q } = h;
results.checks = {};
const failures = [];
const check = (name, ok, detail) => {
  results.checks[name] = { ok: !!ok, ...(detail === undefined ? {} : { detail }) };
  if (!ok) failures.push(name);
  console.log(ok ? '✓' : '✗', name, detail === undefined ? '' : JSON.stringify(detail).slice(0, 300));
};
async function size(width, height = 900) {
  await cdp('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: width <= 760 });
  await sleep(400);
}
/** Page overflow and any descendant of `selector` sticking out of it. */
const fits = (selector, width) => evaluate(`(() => {
  const box = document.querySelector(${q(selector)}); if (!box) return { missing: true };
  const b = box.getBoundingClientRect(); const out = [];
  for (const el of box.querySelectorAll('*')) { if (el.closest('.sr')) continue; const r = el.getBoundingClientRect();
    if (r.width && (r.right > b.right + 1 || r.left < b.left - 1)) out.push(el.tagName + '.' + String(el.className).split(' ')[0] + ' ' + Math.round(r.right - b.right)); }
  return { page: document.documentElement.scrollWidth, width: innerWidth, overflow: document.documentElement.scrollWidth > ${width} + 1 || innerWidth > ${width} + 1,
    sticking: out.slice(0, 6), boxWidth: Math.round(b.width),
    widest: document.documentElement.scrollWidth > ${width} + 1 ? [...document.querySelectorAll('body *')].filter(e => e.getBoundingClientRect().right > ${width} + 1)
      .map(e => e.tagName + (e.id ? '#' + e.id : '') + '.' + String(e.className).split(' ')[0] + ' ' + Math.round(e.getBoundingClientRect().right)).slice(0, 8) : [] };
})()`);
async function shot(name, selector) {
  await sleep(300);
  const box = await evaluate(`(() => { const el = document.querySelector(${q(selector)}); el.scrollIntoView({ block: 'start' });
    const r = el.getBoundingClientRect(); return { x: Math.max(0, r.x - 12), y: r.y + scrollY - 12, width: r.width + 24, height: r.height + 24 }; })()`);
  const { data } = await cdp('Page.captureScreenshot', { format: 'jpeg', quality: 78, captureBeyondViewport: true, clip: { ...box, scale: 1 } });
  writeFileSync(join(out, `${name}.jpg`), Buffer.from(data, 'base64'));
  results.screenshots.push(`${name}.jpg`);
}

try {
  await cdp('Browser.grantPermissions', { origin: h.origin, permissions: ['clipboardReadWrite', 'clipboardSanitizedWrite'] }, null);
  await size(1440);
  await cdp('Page.navigate', { url: `${h.origin}/live/#wallet` });
  await waitFor(`document.querySelector('.live-status')?.dataset.status === 'live'`, 'live', 240_000);
  // Before connecting: placeholder link, no copy button.
  await waitFor(`!!document.querySelector('#token-request [data-token-request]')`, 'token panel', 30_000);
  const before = await evaluate(`({ copy: !!document.querySelector('#token-request [data-copy-address]'),
    href: document.querySelector('#token-request [data-token-request]').href })`);
  check('no wallet: request link with a placeholder address, no copy button', !before.copy && /paste%20your%20Sepolia%20wallet%20address/.test(before.href), before);
  await click('[data-connector="app05-fork-wallet"]');
  await waitFor(`document.querySelector('#wallet-link')?.dataset.connected === 'true'`, 'connected', 60_000);
  await waitFor(`!!document.querySelector('#token-request [data-copy-address]')`, 'copy button', 60_000);
  const panel = await evaluate(`(() => { const a = document.querySelector('#token-request [data-token-request]'); const u = new URL(a.href);
    return { host: u.host, path: u.pathname, target: a.target, rel: a.rel, title: u.searchParams.get('title'), body: u.searchParams.get('body'),
      field: document.querySelector('#token-request-address').value, label: document.querySelector('label[for="token-request-address"]')?.textContent,
      terms: document.querySelectorAll('#token-request .token-terms li').length }; })()`);
  check('connected: link opens a new GitHub issue on the project repository in a new tab',
    panel.host === 'github.com' && panel.path === '/Maheshsiddu29/porkfolio/issues/new' && panel.target === '_blank' && /noopener/.test(panel.rel), panel);
  check('connected: the issue carries the connected address, the allocation and the public notice',
    panel.body.toLowerCase().includes(`**address:** ${fresh}`) && /3,000 pUSD and 1 pETH/.test(panel.title) && /this issue is public/.test(panel.body), { title: panel.title });
  check('connected: the address field shows the address and is labelled', panel.field.toLowerCase() === fresh && /Sepolia wallet address/.test(panel.label ?? ''), panel.field);
  check('the four conditions are listed (public, manual, Sepolia ETH separate, no secrets)', panel.terms === 4, panel.terms);
  await click('#token-request [data-copy-address]');
  await sleep(300);
  const copied = await evaluate(`navigator.clipboard.readText().then(t => ({ text: t, label: document.querySelector('#token-request [data-copy-address] span').textContent,
    status: document.querySelector('#token-request [data-copy-status]').textContent }))`);
  check('Copy writes the address to the clipboard and announces it', copied.text.toLowerCase() === fresh && copied.label === 'Copied' && /copied/.test(copied.status), copied);

  for (const width of [1440, 820, 390, 320]) {
    await size(width, width <= 390 ? 844 : 900);
    await evaluate(`location.hash = 'wallet'`);
    await sleep(500);
    const w = await fits('#token-request', width);
    check(`dashboard ${width}px: Wallet token panel fits`, !w.missing && !w.overflow && !w.sticking.length, w);
    await shot(`dashboard-${width}-wallet`, '#token-request');
    await evaluate(`location.hash = 'start'`);
    await waitFor(`!!document.querySelector('[data-start-step="5"] [data-token-request]')`, 'start step 5', 60_000);
    const s = await fits('[data-start-step="5"]', width);
    check(`dashboard ${width}px: Start here step 5 fits and offers the request`, !s.missing && !s.overflow && !s.sticking.length, s);
    await shot(`dashboard-${width}-start`, '[data-start-step="5"]');
  }

  // Website quickstart card and docs section.
  for (const width of [1280, 390, 320]) {
    await size(width, width <= 390 ? 844 : 900);
    await cdp('Page.navigate', { url: `${siteOrigin}/` });
    // 'complete', not just parsed: layout is measured only after the stylesheets and images have loaded.
    await waitFor(`document.readyState === 'complete' && !!document.querySelector('#request-tokens')`, 'website card', 30_000);
    const c = await fits('#request-tokens', width);
    const link = await evaluate(`(() => { const a = document.querySelector('#request-tokens a.button'); const u = new URL(a.href);
      return { path: u.pathname, target: a.target, body: u.searchParams.get('body'), wallet: document.querySelector('#request-tokens a.quiet-link').href }; })()`);
    check(`website ${width}px: quickstart request card fits`, !c.missing && !c.overflow && !c.sticking.length, c);
    if (width === 1280) check('website: button opens the prefilled issue in a new tab; second link goes to the app Wallet page',
      link.path === '/Maheshsiddu29/porkfolio/issues/new' && link.target === '_blank' && /paste your Sepolia wallet address/.test(link.body) &&
      link.wallet === `${h.origin}/live/#wallet`, link);
    await shot(`website-${width}-quickstart`, '#request-tokens');
    await cdp('Page.navigate', { url: `${siteOrigin}/docs/app/` });
    await waitFor(`document.readyState === 'complete' && !!document.querySelector('#test-tokens')`, 'docs section', 30_000);
    const d = await evaluate(`(() => { const s = document.getElementById('test-tokens'); const sec = s.closest('section') ?? s.parentElement;
      return { overflow: document.documentElement.scrollWidth > ${width} + 1, widest: [...document.querySelectorAll('body *')].filter(e => e.getBoundingClientRect().right > ${width} + 1)
        .map(e => e.tagName + '.' + String(e.className).split(' ')[0] + ' ' + Math.round(e.getBoundingClientRect().right)).slice(0, 8), button: !!sec.querySelector('a.button[target="_blank"][href*="/issues/new"]') }; })()`);
    check(`docs ${width}px: Request test tokens section with the button, no overflow`, d.button && !d.overflow, d);
    await shot(`docs-${width}-test-tokens`, '#test-tokens');
  }
  check('no console errors', !results.consoleErrors.length, results.consoleErrors.slice(0, 3));
  check('no request left the machine except the fork RPC (GitHub was never contacted)', !results.blockedExternal.length, results.blockedExternal.slice(0, 3));
  results.failures = failures;
  results.passed = !failures.length;
} catch (error) {
  results.passed = false;
  results.error = error.message;
  console.error(error);
} finally {
  site.close();
  await h.close();
}
console.log(results.passed ? `DEMO-02 check passed: ${Object.keys(results.checks).length} checks.` : `DEMO-02 check failed: ${failures.join('; ')} ${results.error ?? ''}`);
process.exit(results.passed ? 0 : 1);
