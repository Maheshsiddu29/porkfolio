// Renders the UX-05 design reference: every mockup frame to 2x PNG (clean and annotated), then guide.html to PDF.
// Run from this folder: node render.mjs [png|pdf|all]   (needs Google Chrome; set CHROME to override its path)
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = resolve(fileURLToPath(new URL('.', import.meta.url)));
const what = process.argv[2] ?? 'all';
const out = join(here, 'out');
for (const d of ['png', 'png-annotated', 'jpg', 'jpg-annotated']) mkdirSync(join(out, d), { recursive: true });

const chromePath = process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const chrome = spawn(chromePath, ['--headless=new', '--no-first-run', '--disable-extensions', '--allow-file-access-from-files',
  '--remote-debugging-pipe', `--user-data-dir=${mkdtempSync(join(tmpdir(), 'ux05-render-'))}`, 'about:blank'],
{ stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });
const pending = new Map();
let buffer = '', nextId = 0, session;
chrome.stdio[4].setEncoding('utf8');
chrome.stdio[4].on('data', chunk => {
  buffer += chunk;
  let end;
  while ((end = buffer.indexOf('\0')) !== -1) {
    const msg = JSON.parse(buffer.slice(0, end));
    buffer = buffer.slice(end + 1);
    if (msg.id && pending.has(msg.id)) {
      const { ok, ko } = pending.get(msg.id);
      pending.delete(msg.id);
      msg.error ? ko(Error(msg.error.message)) : ok(msg.result);
    }
  }
});
const cdp = (method, params = {}, sid = session) => new Promise((ok, ko) => {
  const id = ++nextId;
  pending.set(id, { ok, ko });
  chrome.stdio[3].write(JSON.stringify({ id, method, params, ...(sid ? { sessionId: sid } : {}) }) + '\0');
});
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function evaluate(expression) {
  const { result, exceptionDetails } = await cdp('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (exceptionDetails) throw Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
  return result.value;
}
async function open(url) {
  await cdp('Page.navigate', { url });
  for (let i = 0; i < 100 && await evaluate('document.readyState').catch(() => '') !== 'complete'; i++) await sleep(100);
  await evaluate('document.fonts.ready.then(() => true)');
  await sleep(400);
}

try {
  await sleep(600);
  const { targetId } = await cdp('Target.createTarget', { url: 'about:blank' }, null);
  session = (await cdp('Target.attachToTarget', { targetId, flatten: true }, null)).sessionId;
  await cdp('Page.enable');
  await cdp('Runtime.enable');
  await cdp('Emulation.setDeviceMetricsOverride', { width: 1600, height: 1000, deviceScaleFactor: 2, mobile: false });

  if (what === 'png' || what === 'all') {
    for (const [mode, dir] of [['render&clean', 'png'], ['render', 'png-annotated']]) {
      await open(`${pathToFileURL(join(here, 'mockups.html')).href}?${mode}`);
      const boxes = await evaluate(`[...document.querySelectorAll('.frame')].map(f => { const a = f.querySelector('.app');
        const r = a.getBoundingClientRect(); return { name: f.dataset.name, x: r.left + scrollX, y: r.top + scrollY, width: r.width, height: r.height }; })`);
      for (const b of boxes) {
        const { data } = await cdp('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true,
          clip: { x: b.x, y: b.y, width: b.width, height: b.height, scale: 1 } });
        writeFileSync(join(out, dir, `${b.name}.png`), Buffer.from(data, 'base64'));
      }
      // JPEG copies (quality 78) keep the PDF small; the PNGs stay the deliverable.
      for (const b of boxes) execFileSync('sips', ['-s', 'format', 'jpeg', '-s', 'formatOptions', '78', join(out, dir, `${b.name}.png`),
        '--out', join(out, dir.replace('png', 'jpg'), `${b.name}.jpg`)], { stdio: 'ignore' });
      console.log(`${dir}: ${boxes.length} frames`);
    }
  }
  if (what === 'pdf' || what === 'all') {
    await open(pathToFileURL(join(here, 'guide.html')).href);
    const { data } = await cdp('Page.printToPDF', { printBackground: true, preferCSSPageSize: true, marginTop: 0, marginBottom: 0,
      marginLeft: 0, marginRight: 0 });
    const file = join(out, 'Porkfolio-UX-05-Visual-Design-Reference-and-Implementation-Guide-v2.pdf');
    writeFileSync(file, Buffer.from(data, 'base64'));
    console.log('pdf:', file);
  }
} finally {
  chrome.kill();
}
