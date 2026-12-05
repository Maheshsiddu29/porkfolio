// Rendering cost of the glass effects on a phone-sized viewport. Run: npm run measure:glass [-- --fork]
//
// Loads the live Overview (read-only public Sepolia by default; --fork for an isolated fork), emulates 390 × 844 at
// device scale 3 with 4× CPU throttling, scrolls the page with a fixed script and records requestAnimationFrame
// intervals for three variants of the same page:
//   shipped  — the app's CSS: in-flow panels without backdrop blur on phones; header, tab bar and sheets keep it
//   kit      — every glass panel blurred (24 px) as drawn in the design kit
//   none     — no backdrop blur anywhere
// For each run it records frame intervals and the rendering work in a Chrome trace (paint, layerize, raster, composite).
// and the same with the deposit sheet open (blurred sheet and backdrop over the page). Headless Chrome renders with
// software compositing, so the numbers compare variants with each other on this machine; they are not device timings.
import { join } from 'node:path';
import { writeFileSync } from 'node:fs';
import { startHarness, root } from './harness.mjs';

const primary = 'https://ethereum-sepolia-rpc.publicnode.com';
const secondary = 'https://sepolia.gateway.tenderly.co';
const fork = process.argv.includes('--fork');
const out = join(root, process.env.UX05_OUT ?? 'cache/ux05/measure');
const h = await startHarness({ mode: fork ? 'fork' : 'live', out, rpcUrls: [primary, secondary], anvilPort: 18740, webPort: 18741,
  forkSource: secondary, build: !process.argv.includes('--no-build') });
const { cdp, evaluate, waitFor, sleep, log } = h;
// Rendering work from a Chrome trace: main-thread paint and layerization plus raster and compositor tasks, in ms of
// thread time while the scripted scroll runs. Frame pacing alone is pinned at 60 Hz in headless Chrome.
const WORK = ['Paint', 'PaintArtifactCompositor::Update', 'Layerize', 'UpdateLayerTree', 'RasterTask', 'CompositeLayers', 'DrawFrame',
  'ProxyImpl::ScheduledActionDraw', 'Display::DrawAndSwap'];
let traceEvents = [];
let traceDone = null;
h.on(msg => {
  if (msg.method === 'Tracing.dataCollected') traceEvents.push(...msg.params.value);
  if (msg.method === 'Tracing.tracingComplete') traceDone?.();
});
async function traced(run) {
  traceEvents = [];
  await cdp('Tracing.start', { categories: 'devtools.timeline,disabled-by-default-devtools.timeline,cc,viz,gpu', transferMode: 'ReportEvents' });
  const value = await run();
  const complete = new Promise(r => { traceDone = r; });
  await cdp('Tracing.end');
  await complete;
  const work = {};
  for (const e of traceEvents) if (e.ph === 'X' && WORK.includes(e.name)) work[e.name] = (work[e.name] ?? 0) + (e.tdur ?? e.dur ?? 0) / 1000;
  const total = Object.values(work).reduce((a, b) => a + b, 0);
  return { ...value, renderMs: +total.toFixed(1), work: Object.fromEntries(Object.entries(work).map(([k, v]) => [k, +v.toFixed(1)])) };
}
const VARIANTS = {
  shipped: '',
  kit: '.glass, .panel, .swap-ticket, .empty-state, .commitment-card, .banner, .stat-tile { backdrop-filter: blur(24px) saturate(140%) !important; -webkit-backdrop-filter: blur(24px) saturate(140%) !important; }',
  none: '*, *::backdrop { backdrop-filter: none !important; -webkit-backdrop-filter: none !important; }',
};

/** Scrolls down and up in 4 px steps per frame and returns the frame intervals (ms) observed meanwhile. */
const scrollRun = `new Promise(resolve => {
  const times = []; let y = 0, dir = 1, last = performance.now(), frames = 0;
  const max = Math.max(0, document.documentElement.scrollHeight - innerHeight);
  function step(t) {
    times.push(t - last); last = t; frames++;
    y += 12 * dir; if (y >= max || y <= 0) dir = -dir;
    window.scrollTo(0, Math.max(0, Math.min(max, y)));
    if (frames < 360) requestAnimationFrame(step); else resolve(times.slice(5));
  }
  requestAnimationFrame(step);
})`;
const stats = times => {
  const s = [...times].sort((a, b) => a - b);
  const q = p => +s[Math.min(s.length - 1, Math.floor(p * s.length))].toFixed(2);
  return { frames: s.length, median: q(0.5), p95: q(0.95), max: +s[s.length - 1].toFixed(2), over33ms: s.filter(v => v > 33.4).length,
    meanFps: +(1000 / (s.reduce((a, b) => a + b, 0) / s.length)).toFixed(1) };
};

const results = { mode: fork ? 'fork' : 'live', viewport: '390x844 @3x, mobile', cpuThrottling: 4, runs: {} };
try {
  await cdp('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 3, mobile: true });
  await cdp('Page.navigate', { url: `${h.origin}/live/#overview` });
  await waitFor(`document.querySelector('.live-status')?.dataset.status === 'live'`, 'live', 240_000);
  await waitFor(`document.querySelector('#hook-activity')?.dataset.period !== 'none'`, 'history', 240_000).catch(() => {});
  await cdp('Emulation.setCPUThrottlingRate', { rate: 4 });
  for (const sheet of [false, true]) {
    for (const [name, rule] of Object.entries(VARIANTS)) {
      await evaluate(`(() => { let s = document.getElementById('measure-style'); if (!s) { s = document.createElement('style'); s.id = 'measure-style'; document.head.append(s); }
        s.textContent = ${JSON.stringify(rule)}; })()`);
      if (sheet) await evaluate(`(() => { location.hash = 'liquidity'; const d = document.getElementById('deposit-panel'); if (!d.open) d.showModal(); })()`);
      await sleep(800);
      const runs = [];
      for (let i = 0; i < 3; i++) runs.push(await traced(async () => stats(await evaluate(sheet
        ? scrollRun.replaceAll('window.scrollTo(0, Math.max(0, Math.min(max, y)))', 'document.getElementById("deposit-panel").scrollTop = y % 200')
        : scrollRun))));
      const key = `${sheet ? 'sheet-open' : 'overview-scroll'}/${name}`;
      results.runs[key] = runs;
      log(key, runs[1]);
      if (sheet) await evaluate(`document.getElementById('deposit-panel').close(); location.hash = 'overview'`);
      await sleep(500);
    }
  }
  // Layers with a backdrop filter at rest in the shipped CSS (what a phone composites continuously).
  await evaluate(`document.getElementById('measure-style').textContent = ''`);
  results.blurredElements = await evaluate(`[...document.querySelectorAll('*')].filter(e => { const s = getComputedStyle(e);
    return (s.backdropFilter && s.backdropFilter !== 'none') || (s.webkitBackdropFilter && s.webkitBackdropFilter !== 'none'); })
    .map(e => e.id || e.className.toString().split(' ')[0])`);
  writeFileSync(join(out, 'glass-performance.json'), JSON.stringify(results, null, 2) + '\n');
} finally {
  await cdp('Emulation.setCPUThrottlingRate', { rate: 1 }).catch(() => {});
  await h.close();
}
