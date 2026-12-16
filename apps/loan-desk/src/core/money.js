/*
 * Money is integer paise everywhere inside the app. Rupee values exist only at the
 * edges: Excel cells, text the user types, and what is shown on screen.
 */

const MAX_PAISE = 1e13; // ₹10,000 crore: far above any loan book, well inside 2^53

/** Valid stored amount: a safe integer number of paise. */
export function isPaise(p) {
  return Number.isSafeInteger(p) && Math.abs(p) < MAX_PAISE;
}

/**
 * Rupees (typed text or an Excel number) to paise, or null if it is not a clean amount.
 * Never multiplies a float by 100: numbers go through fixed 2-decimal text first.
 * Accepts "1,25,000", "₹ 1250.5", "1250.50", 1250.5. Rejects 3+ decimals, letters, NaN.
 */
export function toPaise(v) {
  if (v === null || v === undefined || v === '') return null;
  let s;
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) return null;
    s = v.toFixed(2);
    // A spreadsheet number with more than 2 real decimals is not money we can store exactly.
    if (Math.abs(Number(s) - v) > 1e-7 * Math.max(1, Math.abs(v))) return null;
  } else {
    s = String(v).normalize('NFKC').replace(/₹|rs\.?|inr|\/-/gi, '').replace(/[\s,_]/g, '');
  }
  const m = /^(-)?(\d{0,13})(?:\.(\d{0,2}))?$/.exec(s);
  if (!m || (m[2] === '' && !m[3])) return null;
  const p = Number(m[2] || '0') * 100 + Number((m[3] || '').padEnd(2, '0'));
  const out = m[1] ? -p : p;
  return isPaise(out) ? out : null;
}

/** Paise to the rupee number an Excel cell holds (display/storage edge only). */
export function toRupeeNumber(p) {
  return p / 100;
}

/** Paise to plain input text: "1250" or "1250.50". */
export function toRupeeText(p) {
  const neg = p < 0;
  const a = Math.abs(p);
  const whole = Math.trunc(a / 100);
  const frac = a % 100;
  return (neg ? '-' : '') + (frac ? `${whole}.${String(frac).padStart(2, '0')}` : String(whole));
}

export function sumPaise(list) {
  let t = 0;
  for (const p of list) t += p;
  if (!isPaise(t)) throw new RangeError('Amount out of range');
  return t;
}

const INR = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 0 });

/**
 * The one INR formatter. en-IN lakh/crore grouping: 70800000 → "₹7,08,000".
 * Paise appear only when non-zero: 12345 → "₹123.45".
 * compact: axis labels and tight spots: ₹950, ₹10k, ₹2.5L, ₹1.2Cr.
 */
export function formatINR(p, opts = {}) {
  if (!Number.isFinite(p)) return '₹—';
  const neg = p < 0;
  const a = Math.abs(p);
  const sign = neg ? '−' : '';
  if (opts.compact) {
    const r = a / 100;
    const fmt = (n, unit) => `${sign}₹${(Math.round(n * 10) / 10).toString().replace(/\.0$/, '')}${unit}`;
    if (r >= 1e7) return fmt(r / 1e7, 'Cr');
    if (r >= 1e5) return fmt(r / 1e5, 'L');
    if (r >= 1e3) return fmt(r / 1e3, 'k');
    return `${sign}₹${Math.round(r)}`;
  }
  const whole = Math.trunc(a / 100);
  const frac = a % 100;
  return `${sign}₹${INR.format(whole)}${frac ? '.' + String(frac).padStart(2, '0') : ''}`;
}

/**
 * Strict parse of an amount typed by a person: {ok:true, paise} or {ok:false, msg}.
 * Rejects empty, non-numeric ("12abc", "1e3"), more than 2 decimals, zero and negative.
 */
export function parseAmount(v) {
  const s = String(v ?? '').trim();
  if (!s) return { ok: false, msg: 'Enter an amount.' };
  if (/^-/.test(s.replace(/[₹\s]/g, ''))) return { ok: false, msg: 'The amount must be above zero.' };
  const p = toPaise(s);
  if (p === null) return { ok: false, msg: `“${s.slice(0, 20)}” is not an amount. Use digits, like 500 or 250.50.` };
  if (p <= 0) return { ok: false, msg: 'The amount must be above zero.' };
  return { ok: true, paise: p };
}
