// Browser entry: loads the recorded run, keeps view state in the URL hash, re-renders on change.
import { parseLossless } from './lib/num.js';
import { buildModel } from './lib/model.js';
import { renderApp, frames, NAV } from './lib/render.js';

const root = document.getElementById('app');
const ROUTES = new Set(NAV.map(([r]) => r));
// Recordings: the local-chain run is required; the Unichain-fork run is optional and shown only if present.
const RECORDINGS = [
  { key: 'local', file: 'data/demo_run.json', title: 'Local Anvil' },
  { key: 'fork', file: 'data/demo_run_fork.json', title: 'Unichain fork' },
];
const models = {};
let model = null;
const ui = { route: 'overview', frame: 0, lp: null, stage: 0, rec: 'local', recordings: [], mine: false, activityStage: 'all', manifest: { status: 'loading' } };

function readHash() {
  const h = location.hash.replace(/^#\/?/, '');
  const [path, query = ''] = h.split('?');
  const [route, arg] = path.split('/');
  const p = Object.fromEntries(query.split('&').filter(Boolean).map((kv) => kv.split('=').map(decodeURIComponent)));
  ui.route = ROUTES.has(route) ? route : 'overview';
  ui.rec = models[p.rec] ? p.rec : 'local';
  model = models[ui.rec];
  if (model.lpNames.includes(p.lp)) ui.lp = p.lp;
  if (!ui.lp) ui.lp = model.lpNames[0];
  const fr = frames(model);
  if (ui.route === 'walkthrough') {
    const n = Number.parseInt(arg ?? '0', 10);
    ui.frame = Number.isFinite(n) ? Math.min(Math.max(0, n), fr.length - 1) : 0;
    const si = fr[ui.frame].stageIndex;
    if (si >= 0) ui.stage = si;
  } else {
    const s = Number.parseInt(p.stage, 10);
    ui.stage = Number.isFinite(s) && s >= 0 && s < model.stages.length ? s : model.stages.length - 1;
    // Keep the walkthrough link pointing at a frame for the stage being viewed.
    const f = fr.findIndex((x) => x.stageIndex === ui.stage);
    if (f >= 0) ui.frame = f;
  }
}

function setParam(key, value) {
  const h = location.hash.replace(/^#\/?/, '');
  const [path, query = ''] = h.split('?');
  const p = Object.fromEntries(query.split('&').filter(Boolean).map((kv) => kv.split('=').map(decodeURIComponent)));
  p[key] = value;
  if (ui.route !== 'walkthrough' && p.stage === undefined) p.stage = ui.stage;
  const q = Object.entries(p).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&');
  location.hash = `#/${path || 'overview'}?${q}`;
}

function playMascot() {
  if (window.matchMedia('(prefers-reduced-motion: no-preference)').matches) {
    root.querySelector('.coin-face')?.classList.add('mascot-playing');
  }
}

function finishMascot(event) {
  if (event.animationName === 'pig-settle') {
    event.target.closest('.coin-face')?.classList.remove('mascot-playing');
  }
}
root.addEventListener('animationend', finishMascot);
root.addEventListener('animationcancel', finishMascot);

let lastRoute = null;
let lastFrame = null;
function render() {
  const focusId = document.activeElement?.id || null;
  readHash();
  root.innerHTML = renderApp(model, ui);
  document.title = `${NAV.find(([r]) => r === ui.route)?.[1] || 'Walkthrough'} · Porkfolio RC1 demo`;
  const moved = ui.route !== lastRoute || (ui.route === 'walkthrough' && ui.frame !== lastFrame);
  if (moved && lastRoute !== null) {
    document.getElementById('main')?.focus({ preventScroll: true });
    window.scrollTo(0, 0);
  } else if (focusId) {
    document.getElementById(focusId)?.focus({ preventScroll: true });
  }
  if (ui.route === 'overview' && lastRoute !== 'overview') playMascot();
  lastRoute = ui.route;
  lastFrame = ui.frame;
}

root.addEventListener('change', (e) => {
  const a = e.target.dataset?.action;
  if (a === 'lp') setParam('lp', e.target.value);
  else if (a === 'stage') setParam('stage', e.target.value);
  else if (a === 'rec') setParam('rec', e.target.value);
  else if (a === 'act-stage') { ui.activityStage = e.target.value; render(); }
  else if (a === 'act-mine') { ui.mine = e.target.checked; render(); }
});

root.addEventListener('click', (e) => {
  // In-page links share the hash with the router. Keep the selected recording and stage.
  const anchor = e.target.closest('a[href^="#"]');
  if (anchor && !anchor.hash.startsWith('#/')) {
    const target = document.getElementById(anchor.hash.slice(1));
    if (target) {
      e.preventDefault();
      target.tabIndex = -1;
      target.focus();
      target.scrollIntoView({ block: 'start' });
      return;
    }
  }
  const el = e.target.closest('[data-action]');
  if (!el) return;
  if (el.dataset.action === 'play-mascot') playMascot();
  else if (el.dataset.action === 'pick-lp') setParam('lp', el.dataset.lp);
  else if (el.dataset.action === 'filter-stage') {
    ui.activityStage = el.dataset.stage;
    render();
  } else if (el.dataset.action === 'menu') {
    const nav = document.getElementById('site-nav');
    const open = el.getAttribute('aria-expanded') !== 'true';
    el.setAttribute('aria-expanded', String(open));
    nav.classList.toggle('open', open);
  }
});

document.addEventListener('keydown', (e) => {
  if (ui.route !== 'walkthrough' || e.altKey || e.ctrlKey || e.metaKey) return;
  if (/^(INPUT|SELECT|TEXTAREA)$/.test(document.activeElement?.tagName || '')) return;
  const key = e.key === 'ArrowRight' ? 'next' : e.key === 'ArrowLeft' ? 'prev' : null;
  const link = key && document.querySelector(`[data-key="${key}"]`);
  if (link) { e.preventDefault(); location.hash = link.getAttribute('href'); }
});

window.addEventListener('hashchange', render);

async function loadManifest() {
  try {
    const r = await fetch('data/RC1_RELEASE_MANIFEST.json', { cache: 'no-store' });
    if (!r.ok) { ui.manifest = { status: 'missing' }; return; }
    ui.manifest = { status: 'loaded', data: parseLossless(await r.text()) };
  } catch (err) {
    ui.manifest = { status: 'error', error: String(err.message || err) };
  }
}

async function main() {
  try {
    for (const rec of RECORDINGS) {
      const r = await fetch(rec.file, { cache: 'no-store' });
      if (!r.ok) {
        if (rec.key === 'local') throw new Error(`${rec.file}: HTTP ${r.status}. Run ./sync-data.sh first.`);
        continue;
      }
      const m = buildModel(parseLossless(await r.text()));
      m.sourceFile = rec.file;
      if (!m.stages.length) throw new Error(`${rec.file} has no stages.`);
      models[rec.key] = m;
      ui.recordings.push({ ...rec, label: `${rec.title} · chain ${m.env.chainId ?? 'not recorded'}` });
    }
  } catch (err) {
    root.innerHTML = `<main class="page"><h1 class="page-title">Recorded run unavailable</h1><p>${String(err.message || err).replace(/</g, '&lt;')}</p></main>`;
    return;
  }
  render();
  await loadManifest();
  if (ui.route === 'security') render();
}
// Historical hash links still open their exact recording and frame.
if (!location.hash && location.pathname.endsWith('/')) location.replace('live/');
else main();
