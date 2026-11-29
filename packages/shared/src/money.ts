/**
 * Integer minor-unit money (paise for INR).
 *
 * Every currency amount in the system is a safe integer count of minor units.
 * Floating point is never used for arithmetic: parsing works on the decimal
 * string, and every operation re-checks the result stays a safe integer.
 */

declare const MinorBrand: unique symbol;
/** An integer amount of minor units (1 INR = 100 paise). */
export type Minor = number & { readonly [MinorBrand]: true };

/** Upper bound for a single amount: ₹1,000 crore. Guards against fat-finger and overflow. */
export const MAX_MINOR = 10_000_000_000_00 as Minor;
export const ZERO = 0 as Minor;
export const MINOR_PER_MAJOR = 100;

export class MoneyError extends Error {
  override readonly name = 'MoneyError';
}

function assertSafe(n: number, what: string): asserts n is Minor {
  if (!Number.isSafeInteger(n)) throw new MoneyError(`${what} is not a safe integer: ${n}`);
  if (Math.abs(n) > MAX_MINOR) throw new MoneyError(`${what} exceeds the maximum amount`);
}

/** Brand an integer as Minor after validation. */
export function minor(n: number): Minor {
  assertSafe(n, 'amount');
  return n;
}

export function isMinor(n: unknown): n is Minor {
  return typeof n === 'number' && Number.isSafeInteger(n) && Math.abs(n) <= MAX_MINOR;
}

export function add(...xs: Minor[]): Minor {
  let s = 0;
  for (const x of xs) {
    s += x;
    assertSafe(s, 'sum');
  }
  return s as Minor; // every partial sum was checked above
}

export function sub(a: Minor, b: Minor): Minor {
  const r = a - b;
  assertSafe(r, 'difference');
  return r;
}

export function neg(a: Minor): Minor {
  return (a === 0 ? 0 : -a) as Minor;
}

export function sum(xs: readonly Minor[]): Minor {
  return add(...xs);
}

export function max(a: Minor, b: Minor): Minor {
  return (a > b ? a : b) as Minor;
}

export function min(a: Minor, b: Minor): Minor {
  return (a < b ? a : b) as Minor;
}

export function clampZero(a: Minor): Minor {
  return (a < 0 ? 0 : a) as Minor;
}

/**
 * Multiply by a rational `num/den` and round half-up (away from zero for
 * positives). Used for percentages: `mulDiv(x, 50, 100)` is 50%.
 * Uses BigInt for the intermediate product so no precision is lost.
 */
export function mulDiv(a: Minor, num: number, den: number): Minor {
  if (!Number.isSafeInteger(num) || !Number.isSafeInteger(den) || den === 0) {
    throw new MoneyError('mulDiv needs integer numerator and non-zero denominator');
  }
  const p = BigInt(a) * BigInt(num);
  const d = BigInt(den);
  const sign = (p < 0n) !== (d < 0n) ? -1n : 1n;
  const ap = p < 0n ? -p : p;
  const ad = d < 0n ? -d : d;
  const q = (ap * 2n + ad) / (ad * 2n); // round half up on magnitude
  const r = Number(sign * q);
  assertSafe(r, 'product');
  return r;
}

/**
 * Split `total` into `parts` integer amounts that sum exactly to `total`.
 * Remainder paise go to the earliest parts (e.g. 100 / 3 → 34, 33, 33).
 */
export function allocate(total: Minor, parts: number): Minor[] {
  if (!Number.isSafeInteger(parts) || parts <= 0) throw new MoneyError('parts must be a positive integer');
  const base = Math.trunc(total / parts);
  let rem = total - base * parts;
  const step = rem >= 0 ? 1 : -1;
  const out: Minor[] = [];
  for (let i = 0; i < parts; i++) {
    let v = base;
    if (rem !== 0) {
      v += step;
      rem -= step;
    }
    out.push(v as Minor);
  }
  return out;
}

const AMOUNT_RE = /^(-)?(\d{1,13})(?:\.(\d{0,2}))?$/;

/**
 * Parse a user-entered rupee string ("1,250", "₹ 1,250.5", "Rs. 99/-") into paise.
 * Rejects more than 2 decimal places instead of silently rounding.
 * Returns `null` for anything that is not a clean amount.
 */
export function parseMajor(input: string | number | null | undefined): Minor | null {
  if (input === null || input === undefined) return null;
  if (typeof input === 'number') {
    if (!Number.isFinite(input)) return null;
    // Numbers arrive from spreadsheets. Convert via fixed decimal text, never via * 100.
    return parseMajor(numberToDecimalString(input));
  }
  const cleaned = input
    .normalize('NFKC')
    .replace(/(?:₹|rs\.?|inr|\/-)/gi, '')
    .replace(/[\s,_]/g, '')
    .trim();
  if (cleaned === '' || cleaned === '-' || cleaned === '.') return null;
  const m = AMOUNT_RE.exec(cleaned);
  if (!m) return null;
  const [, sign, whole = '0', frac = ''] = m;
  const paise = Number(whole) * MINOR_PER_MAJOR + Number(frac.padEnd(2, '0'));
  const v = sign ? -paise : paise;
  return isMinor(v) ? v : null;
}

/** Exact decimal text for a JS number with at most 2 meaningful decimals. */
function numberToDecimalString(n: number): string {
  // toFixed(2) rounds the binary float to the nearest cent, which is what a
  // spreadsheet cell displaying 2 decimals means. Values with >2 real decimals
  // (e.g. 10.005) are rejected upstream by the caller's own validation.
  const fixed = n.toFixed(2);
  const back = Number(fixed);
  if (Math.abs(back - n) > 1e-9 * Math.max(1, Math.abs(n))) {
    return 'invalid';
  }
  return fixed;
}

/** "1234.50" style plain decimal string (no grouping). */
export function toDecimalString(a: Minor): string {
  const neg_ = a < 0;
  const abs = Math.abs(a);
  const whole = Math.trunc(abs / MINOR_PER_MAJOR);
  const frac = abs % MINOR_PER_MAJOR;
  return `${neg_ ? '-' : ''}${whole}.${String(frac).padStart(2, '0')}`;
}

const formatters = new Map<string, Intl.NumberFormat>();
function nf(locale: string, fractionDigits: number): Intl.NumberFormat {
  const key = `${locale}|${fractionDigits}`;
  let f = formatters.get(key);
  if (!f) {
    f = new Intl.NumberFormat(locale, {
      minimumFractionDigits: fractionDigits,
      maximumFractionDigits: fractionDigits,
      useGrouping: true,
    });
    formatters.set(key, f);
  }
  return f;
}

export interface FormatOptions {
  /** Show paise only when non-zero (default) or always. */
  paise?: 'auto' | 'always' | 'never';
  symbol?: boolean;
  /** Indian digit grouping (12,34,567). */
  locale?: string;
}

/**
 * Format paise as "₹12,34,567.50". Formatting goes through the integer
 * whole/fraction split, so the float passed to Intl is always exact.
 */
export function formatMinor(a: Minor, opts: FormatOptions = {}): string {
  const { paise = 'auto', symbol = true, locale = 'en-IN' } = opts;
  const negative = a < 0;
  const abs = Math.abs(a);
  const whole = Math.trunc(abs / MINOR_PER_MAJOR);
  const frac = abs % MINOR_PER_MAJOR;
  const showFrac = paise === 'always' || (paise === 'auto' && frac !== 0);
  const wholeText = nf(locale, 0).format(whole);
  const body = showFrac ? `${wholeText}.${String(frac).padStart(2, '0')}` : wholeText;
  return `${negative ? '−' : ''}${symbol ? '₹' : ''}${body}`;
}

/** WhatsApp/SMS friendly format used by the prototype's messages: "Rs. 1,250/-". */
export function formatRs(a: Minor): string {
  return `Rs. ${formatMinor(a, { symbol: false })}/-`;
}
