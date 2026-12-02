// Exact number handling for the recorded demo run.
//
// Raw on-chain amounts can exceed 2^53 (for example 18-decimal WETH or 12-decimal vault shares), so every integer
// in the JSON is parsed as a BigInt and every displayed amount is formatted from that BigInt without rounding.

const MARK = '\u0000int:';

/** Parses JSON text, turning every integer literal into a BigInt. Non-integer numbers stay JS numbers. */
export function parseLossless(text) {
  let out = '';
  let i = 0;
  const n = text.length;
  while (i < n) {
    const c = text[i];
    if (c === '"') {
      let j = i + 1;
      while (j < n) {
        if (text[j] === '\\') j += 2;
        else if (text[j] === '"') break;
        else j++;
      }
      out += text.slice(i, j + 1);
      i = j + 1;
    } else if (c === '-' || (c >= '0' && c <= '9')) {
      let j = i + 1;
      while (j < n && /[0-9eE.+-]/.test(text[j])) j++;
      const tok = text.slice(i, j);
      out += /^-?\d+$/.test(tok) ? `"\\u0000int:${tok}"` : tok;
      i = j;
    } else {
      out += c;
      i++;
    }
  }
  return JSON.parse(out, (_k, v) => (typeof v === 'string' && v.startsWith(MARK) ? BigInt(v.slice(MARK.length)) : v));
}

/** Coerces a recorded value to BigInt (missing values become null, never zero). */
export function big(v) {
  if (v === null || v === undefined) return null;
  if (typeof v === 'bigint') return v;
  if (typeof v === 'number' && Number.isInteger(v)) return BigInt(v);
  if (typeof v === 'string' && /^-?\d+$/.test(v)) return BigInt(v);
  return null;
}

function group(digits) {
  return digits.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

/**
 * Formats a raw integer amount with `dec` decimals exactly: thousands separators, no rounding, trailing zeros of the
 * fraction removed. `signed` prefixes a plus sign on positive values.
 */
export function units(raw, dec, { signed = false } = {}) {
  if (raw === null || raw === undefined) return '—';
  const v0 = big(raw);
  const neg = v0 < 0n;
  const v = neg ? -v0 : v0;
  const base = 10n ** BigInt(dec);
  const whole = v / base;
  const frac = v % base;
  let s = group(whole.toString());
  if (frac !== 0n) s += '.' + frac.toString().padStart(dec, '0').replace(/0+$/, '');
  if (neg) return '−' + s;
  if (signed && v !== 0n) return '+' + s;
  return s;
}

/** Plain integer with separators (block numbers, gas). */
export function int(raw) {
  if (raw === null || raw === undefined) return '—';
  return group(big(raw).toString());
}

/** a / b as a percentage with `dp` decimals, truncated toward zero. Returns null when b is zero. */
export function pct(a, b, dp = 2) {
  const A = big(a);
  const B = big(b);
  if (A === null || B === null || B === 0n) return null;
  const scale = 10n ** BigInt(dp);
  const q = (A * 100n * scale) / B;
  const neg = q < 0n;
  const m = neg ? -q : q;
  const s = (m / scale).toString() + (dp ? '.' + (m % scale).toString().padStart(dp, '0') : '');
  return (neg ? '−' : '') + s + '%';
}

/** Parts per million as a percentage string (exact for whole-ppm values). */
export function ppm(raw) {
  return pct(big(raw), 10n ** 6n, 2);
}

export function sum(list) {
  return list.reduce((a, b) => a + (big(b) ?? 0n), 0n);
}

export function utc(seconds) {
  const s = big(seconds);
  if (s === null) return '—';
  return new Date(Number(s) * 1000).toISOString().replace('T', ' ').replace('.000Z', ' UTC');
}

export function duration(seconds) {
  const s = Number(big(seconds));
  if (s % 3600 === 0 && s >= 3600) return `${s / 3600} h (${int(BigInt(s))} s)`;
  return `${int(BigInt(s))} s`;
}
