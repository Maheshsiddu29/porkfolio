// Static checks for the RC1 dashboard. Run: node check.mjs   (from frontend/rc1-dashboard/, Node 20+)
//
// 1. data/demo_run.json (and data/demo_run_fork.json when the recorder has one) are byte-identical to the
//    recorder's files under ../../data/rc1/demo/.
// Checks 2-5 run for every recording present (local chain, and the Unichain-fork run when present).
// 2. Every recorded stage renders on every page (walkthrough frames and all destinations, for every demo wallet),
//    every stage appears in at least one walkthrough frame, and rendering throws nothing.
// 3. The environment banner carries every environment string from the JSON on every rendered page.
// 4. No amount is hard-coded in the app source (HTML, CSS, JS outside data/): no comma-grouped digit runs such as
//    "50,000" and no bare integers of 5+ digits. Amounts must come from the recorded data.
// 5. Arithmetic cross-checks shown on the Security page all pass.
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join, dirname, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseLossless } from './lib/num.js';
import { buildModel } from './lib/model.js';
import { renderApp, frames, banner, derivedChecks, NAV } from './lib/render.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const results = [];
const check = (name, ok, detail = '') => results.push({ name, ok, detail });

// 1. data copy
const RECS = [
  { key: 'local', file: 'demo_run.json', required: true },
  { key: 'fork', file: 'demo_run_fork.json', required: false },
];
const recordings = [];
for (const r of RECS) {
  const local = join(HERE, 'data', r.file);
  const source = join(HERE, '../../data/rc1/demo', r.file);
  if (!existsSync(source)) {
    check(`recorder file data/rc1/demo/${r.file} present`, !r.required, r.required ? source : 'informational');
    continue;
  }
  const same = existsSync(local) && readFileSync(source, 'utf8') === readFileSync(local, 'utf8');
  check(`data/${r.file} matches data/rc1/demo/${r.file}`, same, 'run ./sync-data.sh if not');
  if (existsSync(local)) recordings.push({ ...r, text: readFileSync(local, 'utf8') });
}
const recList = recordings.map((r) => ({ key: r.key, file: `data/${r.file}`, label: r.key }));
const manSrc = join(HERE, '../../data/rc1/RC1_RELEASE_MANIFEST.json');
const manLocal = join(HERE, 'data/RC1_RELEASE_MANIFEST.json');
if (existsSync(manSrc)) check('release manifest copied and identical', existsSync(manLocal) && readFileSync(manSrc, 'utf8') === readFileSync(manLocal, 'utf8'), 'run ./sync-data.sh');
else check('release manifest absent upstream: Security page shows "not yet generated"', true, 'informational');

for (const rec of recordings) {
const P = `[${rec.key}] `;
const m = buildModel(parseLossless(rec.text));
m.sourceFile = `data/${rec.file}`;
const UI = { rec: rec.key, recordings: recList };
check(`${P}recording has stages`, m.stages.length > 0, `${m.stages.length} stages`);
check(`${P}stage ids are unique`, new Set(m.stages.map((s) => s.key)).size === m.stages.length, m.stages.map((s) => s.key).join(', '));

// 2 + 3. rendering
const envStrings = ['description', 'tokens', 'lendingVault', 'pricing', 'signers'].map((k) => m.env[k]).filter(Boolean);
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
const bannerHtml = banner(m);
for (const s of envStrings) check(`${P}banner shows: ${s.slice(0, 60)}…`, bannerHtml.includes(esc(s)));
check(`${P}banner shows "Not audited."`, m.env.notAudited === true ? bannerHtml.includes('Not audited.') : true);

const fr = frames(m);
const uncovered = m.stages.filter((s) => !fr.some((f) => f.stageIndex === s.index));
check(`${P}every recorded stage has a walkthrough frame`, uncovered.length === 0, uncovered.map((s) => s.key).join(', '));
check(`${P}every walkthrough frame maps to a recorded stage`, fr.every((f) => f.stageIndex >= 0), fr.filter((f) => f.stageIndex < 0).map((f) => f.title).join(', '));

let renders = 0;
const failures = [];
const manifests = [{ status: 'missing' }, { status: 'loaded', data: { example: true } }];
for (const lp of m.lpNames) {
  fr.forEach((f, n) => {
    try {
      const html = renderApp(m, { ...UI, route: 'walkthrough', frame: n, lp, stage: f.stageIndex, manifest: manifests[0] });
      renders++;
      const s = m.stages[f.stageIndex];
      if (!html.includes(bannerHtml)) failures.push(`frame ${n} (${lp}): banner missing`);
      if (!html.includes(esc(s.label))) failures.push(`frame ${n} (${lp}): stage label missing`);
      if (!html.includes(`block ${Number(s.block).toLocaleString('en-US')}`)) failures.push(`frame ${n} (${lp}): block missing`);
      if (/undefined|NaN|\[object Object\]/.test(html)) failures.push(`frame ${n} (${lp}): undefined/NaN/object in output`);
    } catch (e) {
      failures.push(`frame ${n} (${lp}): ${e.stack}`);
    }
  });
  for (const [route] of NAV.filter(([r]) => r !== 'walkthrough')) {
    for (const s of m.stages) {
      for (const man of manifests) {
        for (const mine of [false, true]) {
          try {
            const html = renderApp(m, { ...UI, route, frame: 0, lp, stage: s.index, manifest: man, mine, activityStage: 'all' });
            renders++;
            if (!html.includes(bannerHtml)) failures.push(`${route} stage ${s.key} (${lp}): banner missing`);
            if (['overview', 'position', 'hooks', 'monitor'].includes(route) && !html.includes(`(<code class="mono">${esc(s.key)}</code>)`))
              failures.push(`${route} stage ${s.key} (${lp}): provenance for the stage missing`);
            if (/undefined|NaN|\[object Object\]/.test(html)) failures.push(`${route} stage ${s.key} (${lp}): undefined/NaN/object in output`);
          } catch (e) {
            failures.push(`${route} stage ${s.key} (${lp}): ${e.stack}`);
          }
        }
      }
    }
  }
}
const act = renderApp(m, { ...UI, route: 'activity', lp: m.lpNames[0], stage: 0, manifest: manifests[0], activityStage: 'all' });
const allHashes = m.stages.flatMap((s) => (s.transactions || []).map((t) => t.hash));
check(`${P}Activity lists every recorded transaction hash`, allHashes.every((h) => act.includes(h)), `${allHashes.length} transactions`);
const sec = renderApp(m, { ...UI, route: 'security', lp: m.lpNames[0], stage: 0, manifest: { status: 'missing' } });
check(`${P}Security page says "Release manifest not yet generated" when absent`, sec.includes('Release manifest not yet generated'));
const verif = m.verification.map((x) => x.v);
check(`${P}Security page shows each recorded verification method text`, verif.every((v) => sec.includes(esc(v.method))), `${verif.length} checks`);
check(`${P}all pages render for all stages, frames and wallets (${renders} renders)`, failures.length === 0, failures.slice(0, 10).join('\n'));

const swaps = m.stages.flatMap((s) => s.transactions || []).filter((t) => /^swap\(/.test(t.function || ''));
check(`${P}every swap is attributed to a hook from its decoded PoolKey`, swaps.every((t) => m.swapHook(t)), `${swaps.length} swaps`);
if (m.build) check(`${P}Security page shows the build commit`, sec.includes(esc(m.build.gitCommit)));

// 5. arithmetic
for (const d of derivedChecks(m)) check(`${P}arithmetic: ${d.name}`, d.ok);
const rec2 = m.stages.flatMap((s) => Object.entries(s.state.reconciliation || {}).map(([k, v]) => [s.key, k, v]));
check(`${P}recorded reconciliation booleans all true (${rec2.length})`, rec2.every((r) => r[2]), rec2.filter((r) => !r[2]).map((r) => r.join(':')).join(', '));
}

// 4. hard-coded amounts in the app source
const files = [];
(function walk(d) {
  for (const f of readdirSync(d)) {
    const p = join(d, f);
    // The live app has its own contract-backed checks, build artifacts and tooling.
    if (statSync(p).isDirectory()) { if (!['data', 'node_modules', 'screenshots', 'live'].includes(f)) walk(p); continue; }
    if (/\.(html|css|js|mjs)$/.test(f) && f !== 'check.mjs') files.push(p);
  }
})(HERE);
const hits = [];
for (const f of files) {
  readFileSync(f, 'utf8').split('\n').forEach((line, k) => {
    const clean = line.replace(/#[0-9a-fA-F]{3,8}\b/g, ''); // colour tokens are not amounts
    const found = clean.match(/\b\d{1,3}(?:,\d{3})+\b|\b\d{5,}\b/g);
    if (found) hits.push(`${relative(HERE, f)}:${k + 1}: ${found.join(' ')}`);
  });
}
check(`no hard-coded amounts in app source (${files.length} files scanned)`, hits.length === 0, hits.join('\n'));


let bad = 0;
for (const r of results) {
  if (!r.ok) bad++;
  console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.detail && (!r.ok || r.detail === 'informational' || /\d/.test(r.detail)) ? `  [${r.detail}]` : ''}`);
}
console.log(`\n${results.length - bad}/${results.length} checks passed`);
process.exit(bad ? 1 : 0);
