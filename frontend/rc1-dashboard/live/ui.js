// Shared presentation pieces for the live app: icons (24 grid, 1.7 stroke, round caps), token badges, the glass coin,
// hook tags and status chips. Markup only: no amounts and no chain reads live here.

const I = d => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${d}</svg>`;

export const pigMark = '<svg viewBox="0 0 32 32" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M5.5 15C6 10 11 7.5 17 8l5-3 .1 5.3c2 .9 3.2 2.5 3.9 4.7h2v5l-3.8 1.3-2.4 4.2h-3l-.5-2.2c-2 .5-4.3.5-6.5 0l-1 2.2H8L7 21c-1.3-1.3-1.8-3.3-1.5-6Z"/><path d="M5.5 16c-2 1-3.7-.3-3.3-2M11.5 11.5c1.6-.6 3.2-.8 5-.6"/><circle cx="22" cy="14.4" r="1" fill="currentColor" stroke="none"/></svg>';

export const icon = {
  swap: I('<path d="M7 7h11l-3-3M17 17H6l3 3"/>'),
  plus: I('<path d="M12 5v14M5 12h14"/>'),
  down: I('<path d="M12 5v14M6 13l6 6 6-6"/>'),
  wallet: I('<path d="M4 7.5A2.5 2.5 0 0 1 6.5 5H18v3"/><rect x="4" y="8" width="16" height="11" rx="2.5"/><path d="M16 13.5h1.5"/>'),
  check: I('<path d="M5 12.5l4.2 4.2L19 7"/>'),
  checkc: I('<circle cx="12" cy="12" r="9"/><path d="M8 12.3l2.8 2.8L16.5 9.4"/>'),
  clock: I('<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>'),
  alert: I('<path d="M12 4 3 19h18L12 4Z"/><path d="M12 10v4M12 16.5v.5"/>'),
  info: I('<circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8v.5"/>'),
  refresh: I('<path d="M20 11a8 8 0 0 0-14.3-4.6L4 8M4 4v4h4M4 13a8 8 0 0 0 14.3 4.6L20 16M20 20v-4h-4"/>'),
  ext: I('<path d="M14 5h5v5M19 5l-8 8M17 14v4a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V8a1 1 0 0 1 1-1h4"/>'),
  chevd: I('<path d="M6 9l6 6 6-6"/>'),
  gear: I('<circle cx="12" cy="12" r="3"/><path d="M12 3v2M12 19v2M4.2 7.5l1.7 1M18.1 15.5l1.7 1M4.2 16.5l1.7-1M18.1 8.5l1.7-1"/>'),
  x: I('<path d="M6 6l12 12M18 6 6 18"/>'),
  recycle: I('<path d="M7 19h10l2-4M5 15l-1-2 4-7M15 5h-4l-1 2M17 9l2 4"/><path d="M8 6l-2 0 0-2M19 13l0 2-2 0M7 21l-2-2 2-2"/>'),
  key: I('<circle cx="8" cy="15" r="4"/><path d="M11 12l8-8M16 7l2 2"/>'),
  receipt: I('<path d="M6 3h12v18l-3-2-3 2-3-2-3 2V3Z"/><path d="M9 8h6M9 12h4"/>'),
  layers: I('<path d="M12 4 3 9l9 5 9-5-9-5Z"/><path d="M3 14l9 5 9-5"/>'),
  signal: I('<path d="M5 18v-3M10 18v-7M15 18V8M20 18V5"/>'),
  cloudoff: I('<path d="M3 3l18 18"/><path d="M8 8.5A5 5 0 0 0 7 18h10.5M12.5 6.2A5.5 5.5 0 0 1 18 11.5a4 4 0 0 1 2.5 5.2"/>'),
  deposit: I('<path d="M12 4v10M8 10l4 4 4-4"/><path d="M5 16v3h14v-3"/>'),
  withdraw: I('<path d="M12 14V4M8 8l4-4 4 4"/><path d="M5 16v3h14v-3"/>'),
  convert: I('<circle cx="8" cy="8" r="4"/><circle cx="16" cy="16" r="4"/><path d="M13 5h3a3 3 0 0 1 3 3M11 19H8a3 3 0 0 1-3-3"/>'),
  lock: I('<rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>'),
  copy: I('<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M15 9V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h3"/>'),
  gift: I('<rect x="4" y="9" width="16" height="11" rx="2"/><path d="M3 9h18M12 9v11M12 9c-2-4-6-4-6-1.5S9.5 9 12 9Zm0 0c2-4 6-4 6-1.5S14.5 9 12 9Z"/>'),
  pig: pigMark,
};

const usd = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true" focusable="false"><path d="M15.5 8.5c-.7-1-2-1.5-3.5-1.5-2 0-3.5 1-3.5 2.5s1.4 2.1 3.5 2.5 3.5 1 3.5 2.5-1.5 2.5-3.5 2.5c-1.6 0-2.9-.6-3.6-1.7M12 5v14"/></svg>';
const eth = '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" focusable="false"><path d="M12 3 6.5 12 12 15.2 17.5 12 12 3Z" opacity=".95"/><path d="M12 16.3 6.5 13.1 12 21l5.5-7.9-5.5 3.2Z" opacity=".75"/></svg>';

/** Round token badge: jade for pUSD, iris for pETH. Decorative; the symbol is always written next to it. */
export const tokenIcon = (symbol, small = false) =>
  `<span class="tok-ic ${symbol === 'pUSD' ? 'usd' : 'eth'}${small ? ' sm' : ''}">${symbol === 'pUSD' ? usd : eth}</span>`;
export const tokenPill = symbol => `<span class="tok">${tokenIcon(symbol)}<span>${symbol}</span></span>`;

/** The glass coin with the piggy-bank mark (the brand element of the pink glass card). Decorative. */
export const coin = (extra = '') => `<div class="coin ${extra}" aria-hidden="true"><div class="face">${pigMark}</div></div>`;

/** Hook colour square and name. Hook A is always rose (series 1) and Hook B always iris (series 2). */
export const hookTag = hook => `<span class="tag-hook" data-hook="${hook}"><i></i>Hook ${hook}</span>`;

/** A status chip: tone is ok, warn, bad, info or neutral. The text always carries the meaning, never the colour alone. */
export const chip = (tone, text, glyph = '') => `<span class="chip ${tone}">${glyph}${text}</span>`;

/** A banner for network, pricing and history states (Design 11): tone, icon, title, plain text and an optional action. */
export const banner = (tone, glyph, title, text, action = '', attrs = '') =>
  `<div class="banner ${tone}" ${attrs}><span class="banner-ic">${glyph}</span><div><p class="banner-title">${title}</p>
    <p class="banner-text">${text}</p>${action ? `<div class="banner-action">${action}</div>` : ''}</div></div>`;

// ------------------------------------------------------------------ number and time display
// Summary figures (heroes, metric strips, cards) are cut to a few decimals toward zero and marked "≈" when cut; the exact
// value stays in the title and in every table and disclosure. Amounts are never rounded up.
import { units, utc } from '../lib/num.js';
import { esc } from '../lib/render.js';

/** `raw` (integer, `decimals`) cut toward zero to `places` decimals: { text, cut } where `cut` says digits were dropped. */
export function cutUnits(raw, decimals, places) {
  const step = 10n ** BigInt(Math.max(0, decimals - places));
  const cut = raw / step * step;
  return { text: units(cut, decimals), cut: cut !== raw };
}

/** A summary amount: "≈1,234.56" with the exact amount and symbol in the title. No symbol is printed. */
export function approx(raw, token, places = token.decimals > 6 ? 4 : 2) {
  if (raw == null) return '—';
  const { text, cut } = cutUnits(raw, token.decimals, places);
  return `<span class="amt" title="${esc(`${units(raw, token.decimals)} ${token.symbol}`)}">${cut ? '<span class="approx" aria-label="about">≈</span>' : ''}${text}</span>`;
}

/** A legend amount as plain text ("≈1,234.56 pUSD" when cut, exact otherwise); callers put the exact value in a title. */
export function legendAmount(raw, token, places = token.decimals > 6 ? 4 : 2) {
  const { text, cut } = cutUnits(raw, token.decimals, places);
  return `${cut ? '≈' : ''}${text} ${token.symbol}`;
}

/** "14:32 UTC" from Unix seconds. */
export const clock = seconds => `${utc(seconds).slice(11, 16)} UTC`;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** "04 Dec 2026" (or "04 Dec" without the year) from Unix seconds, in UTC. */
export function day(seconds, year = true) {
  const d = new Date(Number(seconds) * 1000);
  return `${String(d.getUTCDate()).padStart(2, '0')} ${MONTHS[d.getUTCMonth()]}${year ? ` ${d.getUTCFullYear()}` : ''}`;
}
/** "04 Dec · 14:32 UTC". */
export const dayClock = seconds => `${day(seconds, false)} · ${clock(seconds)}`;
