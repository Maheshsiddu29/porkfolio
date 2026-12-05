// Side-by-side sheets: each UX-05 v2 reference frame (docs/ux05/design-reference/out/png, rendered by its render.mjs)
// next to the implementation capture(s) of the same screen (cache/ux05/capture, from capture-ux05.mjs), both scaled to
// the same width. Run after both exist: npm run compare:ux05. Output: data/ux05/comparison/<frame>.jpg.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { root } from './harness.mjs';

const refDir = join(root, 'docs/ux05/design-reference/out/png');
const capDir = join(root, process.env.UX05_OUT ?? 'cache/ux05/capture');
const outDir = join(root, 'data/ux05/comparison');
mkdirSync(outDir, { recursive: true });
const PAIRS = [
  ['01-overview', ['01-overview']], ['02-trade', ['02-trade']], ['03-approval', ['03-approval']], ['03b-bounded', ['03b-bounded']],
  ['04-review', ['04-review']], ['05-success', ['05-success']], ['06-commitments', ['06-commitments']], ['07-liquidity', ['07-liquidity']],
  ['08-deposit', ['08-deposit']], ['08b-deposit-flow', ['08b-deposit-approval', '08b-deposit-review', '08b-deposit-confirmed']],
  ['09-withdraw', ['09-withdraw']], ['09b-withdraw-flow', ['09b-withdraw-review', '09b-withdraw-complete', '09b-convert-claims']],
  ['10-activity', ['10-activity']], ['11a-network-states', ['11a-rpc-unavailable', '11a-saved-snapshot', '11a-oracle-stale']],
  ['11b-trade-states', ['11b-insufficient-liquidity', '11b-wallet-rejected', '11b-expired-quote']],
  ['11c-history-states', ['11c-history-incomplete', '11c-no-position', '11c-loading']],
  ['12a-m-overview', ['12a-m-overview-viewport']], ['12b-m-trade', ['12b-m-trade']], ['12c-m-liquidity', ['12c-m-liquidity-viewport']],
  ['12d-m-activity', ['12d-m-activity-viewport']], ['12e-m-approval', ['12e-m-approval']], ['12f-m-success', ['12f-m-success']],
  ['12g-m-deposit', ['12g-m-deposit']], ['12h-m-withdraw', ['12h-m-withdraw']],
];

const chrome = spawn(process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', ['--headless=new', '--no-first-run',
  '--allow-file-access-from-files', '--remote-debugging-pipe', `--user-data-dir=${mkdtempSync(join(tmpdir(), 'ux05-compare-'))}`, 'about:blank'],
{ stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });
const pending = new Map();
let buffer = '', id = 0, session;
chrome.stdio[4].setEncoding('utf8');
chrome.stdio[4].on('data', chunk => {
  buffer += chunk;
  let end;
  while ((end = buffer.indexOf('\0')) !== -1) {
    const msg = JSON.parse(buffer.slice(0, end));
    buffer = buffer.slice(end + 1);
    if (msg.id && pending.has(msg.id)) { const p = pending.get(msg.id); pending.delete(msg.id); msg.error ? p.ko(Error(msg.error.message)) : p.ok(msg.result); }
  }
});
const cdp = (method, params = {}, sid = session) => new Promise((ok, ko) => {
  pending.set(++id, { ok, ko });
  chrome.stdio[3].write(JSON.stringify({ id, method, params, ...(sid ? { sessionId: sid } : {}) }) + '\0');
});
const sleep = ms => new Promise(r => setTimeout(r, ms));
const written = [];
try {
  await sleep(600);
  const { targetId } = await cdp('Target.createTarget', { url: 'about:blank' }, null);
  session = (await cdp('Target.attachToTarget', { targetId, flatten: true }, null)).sessionId;
  await cdp('Page.enable');
  await cdp('Runtime.enable');
  for (const [ref, caps] of PAIRS) {
    const refFile = join(refDir, `${ref}.png`);
    const present = caps.filter(c => existsSync(join(capDir, `${c}.jpg`)));
    if (!existsSync(refFile) || !present.length) { console.log('skip', ref, existsSync(refFile) ? 'no capture' : 'no reference'); continue; }
    const mobile = ref.startsWith('12');
    const col = mobile ? 390 : 720;
    const html = `<!doctype html><html><body style="margin:0;background:#050304;font:600 14px system-ui;color:#C9B6BF">
      <div style="display:grid;grid-template-columns:${col}px ${col}px;gap:24px;padding:24px;align-items:start;width:${col * 2 + 72}px">
        <div><div style="margin:0 0 10px">Reference v2 · ${ref}.png</div><img src="${pathToFileURL(refFile).href}" style="width:${col}px;display:block;border-radius:10px"></div>
        <div><div style="margin:0 0 10px">Implementation · ${present.join(', ')}</div>${present.map(c =>
          `<img src="${pathToFileURL(join(capDir, `${c}.jpg`)).href}" style="width:${col}px;display:block;border-radius:10px;margin-bottom:16px">`).join('')}</div>
      </div></body></html>`;
    const page = join(outDir, '.sheet.html');
    writeFileSync(page, html);
    await cdp('Emulation.setDeviceMetricsOverride', { width: col * 2 + 72, height: 900, deviceScaleFactor: 1, mobile: false });
    await cdp('Page.navigate', { url: pathToFileURL(page).href });
    await sleep(900);
    const { result } = await cdp('Runtime.evaluate', { expression: 'document.body.scrollHeight', returnByValue: true });
    const { data } = await cdp('Page.captureScreenshot', { format: 'jpeg', quality: 70, captureBeyondViewport: true,
      clip: { x: 0, y: 0, width: col * 2 + 72, height: Math.min(result.value, 9000), scale: 1 } });
    writeFileSync(join(outDir, `${ref}.jpg`), Buffer.from(data, 'base64'));
    written.push(ref);
  }
  const { rmSync } = await import('node:fs');
  rmSync(join(outDir, '.sheet.html'), { force: true });
  console.log(`comparison sheets: ${written.length} of ${PAIRS.length}`);
} finally {
  chrome.kill();
}
