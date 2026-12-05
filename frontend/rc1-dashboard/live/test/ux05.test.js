import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync, readdirSync } from 'node:fs';
import { approx, cutUnits, legendAmount } from '../ui.js';
import { quoteFacts } from '../trade.js';
import { renderHookDiagram, renderMetrics, SERIES } from '../analytics.js';
import { renderLive } from '../view.js';

const here = new URL('../', import.meta.url);
const read = path => readFileSync(new URL(path, here), 'utf8');
const pUSD = { decimals: 6, symbol: 'pUSD' };
const pETH = { decimals: 18, symbol: 'pETH' };

// ------------------------------------------------------------------ number display

test('summary amounts are cut toward zero, marked ≈ only when digits were dropped, and keep the exact value in the title', () => {
  assert.deepEqual(cutUnits(130_010_375_311n, 6, 2), { text: '130,010.37', cut: true });
  assert.deepEqual(cutUnits(130_010_379_999n, 6, 2), { text: '130,010.37', cut: true }, 'never rounded up');
  assert.deepEqual(cutUnits(500_000_000n, 6, 2), { text: '500', cut: false });
  assert.deepEqual(cutUnits(-1_999_999n, 6, 2), { text: '−1.99', cut: true }, 'negative values move toward zero too');
  const html = approx(2_901_637_269_132_729_926n, pETH);
  assert.match(html, /title="2\.901637269132729926 pETH"/);
  assert.match(html, /aria-label="about">≈<\/span>2\.9016/);
  assert.equal(approx(null, pUSD), '—');
  assert.equal(legendAmount(500_000_000n, pUSD, 2), '500 pUSD');
  assert.equal(legendAmount(971_232_340n, pUSD, 2), '≈971.23 pUSD');
});

// ------------------------------------------------------------------ quote facts (Design 02)

test('quote facts: rate is output over input, the bound is the order\'s own, and an expired quote says so', () => {
  const now = 1_800_000_000n;
  const quote = deadline => ({ reserve: { active: 72_000_000_000n }, intent: { quotedInput: 5n * 10n ** 17n, quotedOutput: 1_245_000_000n,
    order: { kind: 'sellA', counterIn: 5n * 10n ** 17n, minFundedOut: 1_238_775_000n, deadline } } });
  const fresh = quoteFacts(quote(now + 42n), now);
  // 1,245 pUSD for 0.5 pETH: 2,490 pUSD per pETH, exact, so no ≈.
  assert.match(fresh, /1 pETH ≈ <span class="amt" title="2,490 pUSD \(quoted output over quoted input\)">2,490<\/span> pUSD/);
  assert.match(fresh, /Minimum received<\/dt><dd>1,238\.775 pUSD/);
  assert.match(fresh, /72,000<\/span> pUSD fundable/);
  assert.match(fresh, /data-tone="ok">0:42</);
  assert.match(fresh, /data-expired="false"/);
  const expired = quoteFacts(quote(now), now);
  assert.match(expired, />Expired</);
  assert.match(expired, /data-expired="true"/);
  const buy = quoteFacts({ reserve: { active: 1n }, intent: { quotedInput: 4n * 10n ** 17n, quotedOutput: 1_000_000_000n,
    order: { kind: 'sellB', fundedOut: 1_000_000_000n, maxCounterIn: 402n * 10n ** 15n, deadline: now + 100n } } }, now);
  assert.match(buy, /Maximum paid<\/dt><dd>0\.402 pETH/, 'Hook B shows the maximum it can pay, not a minimum received');
});

// ------------------------------------------------------------------ overview pieces

test('metric strip shows a dash, never zero, without a snapshot; the diagram never invents per-hook totals', () => {
  const empty = renderMetrics(null);
  assert.equal((empty.match(/aria-label="Unavailable">—/g) ?? []).length, 4);
  assert.doesNotMatch(empty, /data-metric/);
  const diagram = renderHookDiagram({ status: 'syncing' }, '24h');
  assert.match(diagram, /Per-hook totals appear once the indexed history is complete/);
  assert.doesNotMatch(diagram, /\d+ trades?/);
});

test('loading, unavailable and live overview states differ: skeleton, banner with retry, then values', () => {
  const now = 1_796_317_800_000;
  const loading = renderLive({}, now);
  assert.match(loading, /aria-busy="true"/);
  assert.doesNotMatch(loading, /data-metric/);
  const down = renderLive({ error: 'The Sepolia RPC could not return a verified snapshot. Retrying automatically.' }, now);
  assert.match(down, /Can’t reach Sepolia right now/);
  assert.match(down, /data-refresh/);
  assert.match(down, /Nothing can be sent while the network is unreachable/);
});

// ------------------------------------------------------------------ design system checks on the built CSS

const css = read('live.css');
const kit = readFileSync(new URL('../../../../docs/ux05/design-reference/kit.css', import.meta.url), 'utf8');
const token = (source, name) => source.match(new RegExp(`--${name}:\\s*(#[0-9A-Fa-f]{6}|rgba\\([^)]*\\))`))?.[1];
const hex = h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16));
const parse = c => c.startsWith('#') ? [...hex(c), 1] : c.match(/[\d.]+/g).map(Number);
/** Alpha-composite `top` (with its alpha) over an opaque `bottom`. */
const over = (top, bottom) => { const [r, g, b, a] = parse(top); const [R, G, B] = parse(bottom); return [r * a + R * (1 - a), g * a + G * (1 - a), b * a + B * (1 - a)]; };
const lum = rgb => { const [r, g, b] = rgb.map(v => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };

test('design tokens in the app stylesheet equal the approved kit', () => {
  for (const name of ['canvas', 'glass', 'line', 'edge', 'text', 'text-2', 'text-3', 'plum', 'plum-2', 'action', 'action-ink', 'confirmed', 'warning',
    'danger', 's1', 's2', 's3', 's4', 'rose-50', 'rose-200', 'rose-400']) {
    assert.equal(token(css, name)?.toLowerCase(), token(kit, name)?.toLowerCase(), `--${name}`);
  }
  // The chart series used in SVG attributes are the same validated colours (rose, iris, jade, amber).
  assert.deepEqual(SERIES.map(c => c.toLowerCase()), ['s1', 's2', 's3', 's4'].map(n => token(kit, n).toLowerCase()));
});

test('text contrast meets WCAG AA on every surface, including the darkest corner of the pink glass', () => {
  const canvas = hex(token(css, 'canvas'));
  const glass = over(token(css, 'glass'), token(css, 'canvas'));
  const glassHex = `#${glass.map(v => Math.round(v).toString(16).padStart(2, '0')).join('')}`;
  for (const [surface, name] of [[canvas, 'canvas'], [glass, 'dark glass']]) {
    assert.ok(ratio(hex(token(css, 'text')), surface) >= 7, `text on ${name}`);
    assert.ok(ratio(hex(token(css, 'text-2')), surface) >= 7, `secondary text on ${name}`);
    assert.ok(ratio(hex(token(css, 'text-3')), surface) >= 4.5, `captions on ${name}`);
    for (const state of ['confirmed', 'warning', 'danger', 'action']) assert.ok(ratio(hex(token(css, state)), surface) >= 4.5, `${state} on ${name}`);
  }
  // Pink glass runs from rose-50 to rose-400; plum and secondary plum must hold on its darkest stop.
  for (const stop of ['rose-50', 'rose-200', 'rose-400']) {
    assert.ok(ratio(hex(token(css, 'plum')), hex(token(css, stop))) >= 4.5, `plum on ${stop}`);
    assert.ok(ratio(hex(token(css, 'plum-2')), hex(token(css, stop))) >= 4.5, `secondary plum on ${stop}`);
  }
  assert.ok(ratio(hex(token(css, 'action-ink')), hex('#E79BBB')) >= 7, 'button ink on the darkest stop of the primary button');
  // Chips: state colour on its 12% tint over dark glass.
  for (const state of ['confirmed', 'warning', 'danger']) {
    const bg = over(token(css, `${state}-bg`), glassHex);
    assert.ok(ratio(hex(token(css, state)), bg) >= 4.5, `${state} chip`);
  }
  assert.ok(ratio(hex(token(css, 'edge')), canvas) >= 3, 'control edges (non-text) at least 3:1');
});

test('opaque fallbacks exist for missing backdrop-filter and for reduced transparency', () => {
  assert.match(css, /@supports not \(\(backdrop-filter: blur\(1px\)\) or \(-webkit-backdrop-filter: blur\(1px\)\)\)/);
  assert.match(css, /@media \(prefers-reduced-transparency: reduce\)/);
});

test('no illustrative fixture values from the mockups are hard-coded in the live app', () => {
  // Values that exist only in the design reference fixture (guide page 25) or its example wallet and receipts.
  const fixture = ['125,000', '72,000', '43,200', '28,800', '1,246.20', '1,238.775', '12,271,486', '12,271,497', '0x3A04…3648', '1,284',
    '5,600', '2,500 pUSD', '15 h 12 min'];
  const files = readdirSync(here).filter(f => f.endsWith('.js') && !f.endsWith('.config.js')).concat('index.html', 'live.css');
  for (const file of files) {
    const source = read(file);
    for (const value of fixture) assert.ok(!source.includes(value), `${file} contains the fixture value ${value}`);
  }
});
