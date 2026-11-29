/**
 * Calendar-date and timestamp helpers.
 *
 * Business dates (due dates, value dates) are `IsoDate` strings "YYYY-MM-DD"
 * and are never converted through local-time Date objects, so a device in a
 * different time zone cannot shift a payment onto another day.
 * Instants (when a payment was recorded) are `IsoTimestamp` strings in UTC
 * with exactly millisecond precision, which is also the canonical form used
 * in the ledger hash.
 */

declare const IsoDateBrand: unique symbol;
declare const IsoTsBrand: unique symbol;
export type IsoDate = string & { readonly [IsoDateBrand]: true };
export type IsoTimestamp = string & { readonly [IsoTsBrand]: true };

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const TS_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const DAY_MS = 86_400_000;

const pad = (n: number, w = 2) => String(n).padStart(w, '0');

export function isIsoDate(s: unknown): s is IsoDate {
  if (typeof s !== 'string') return false;
  const m = DATE_RE.exec(s);
  if (!m) return false;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (y < 1990 || y > 2100) return false;
  const t = new Date(Date.UTC(y, mo - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === mo - 1 && t.getUTCDate() === d;
}

export function isoDate(s: string): IsoDate {
  if (!isIsoDate(s)) throw new RangeError(`Invalid calendar date: ${s}`);
  return s;
}

export function isIsoTimestamp(s: unknown): s is IsoTimestamp {
  return typeof s === 'string' && TS_RE.test(s) && !Number.isNaN(Date.parse(s));
}

/** Canonical UTC timestamp, millisecond precision: 2026-08-01T04:30:00.000Z */
export function toIsoTimestamp(d: Date | number = Date.now()): IsoTimestamp {
  const date = typeof d === 'number' ? new Date(d) : d;
  if (Number.isNaN(date.getTime())) throw new RangeError('Invalid date');
  return date.toISOString() as IsoTimestamp;
}

/** Calendar date for an instant in a given IANA zone (default Asia/Kolkata). */
export function dateInZone(at: Date | number, timeZone = 'Asia/Kolkata'): IsoDate {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(typeof at === 'number' ? new Date(at) : at);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
  return isoDate(`${get('year')}-${get('month')}-${get('day')}`);
}

function toUtcMs(d: IsoDate): number {
  const [y, m, day] = d.split('-').map(Number) as [number, number, number];
  return Date.UTC(y, m - 1, day);
}

function fromUtcMs(ms: number): IsoDate {
  const t = new Date(ms);
  return `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}` as IsoDate;
}

export function addDays(d: IsoDate, n: number): IsoDate {
  return fromUtcMs(toUtcMs(d) + n * DAY_MS);
}

/**
 * Add calendar months, clamping to the last day of the target month
 * (Jan 31 + 1 month = Feb 28/29), which is how monthly EMIs fall due.
 */
export function addMonths(d: IsoDate, n: number): IsoDate {
  const [y, m, day] = d.split('-').map(Number) as [number, number, number];
  const total = y * 12 + (m - 1) + n;
  const ty = Math.floor(total / 12);
  const tm = total - ty * 12;
  const last = new Date(Date.UTC(ty, tm + 1, 0)).getUTCDate();
  return `${ty}-${pad(tm + 1)}-${pad(Math.min(day, last))}` as IsoDate;
}

/** Whole days from `b` to `a` (a - b). */
export function daysBetween(a: IsoDate, b: IsoDate): number {
  return Math.round((toUtcMs(a) - toUtcMs(b)) / DAY_MS);
}

/** 0 = Sunday … 6 = Saturday. */
export function dayOfWeek(d: IsoDate): number {
  return new Date(toUtcMs(d)).getUTCDay();
}

export function compareDates(a: IsoDate, b: IsoDate): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Count of days in (from, to] that are not Sundays when `skipSundays` is set. */
export function collectionDaysBetween(from: IsoDate, to: IsoDate, skipSundays: boolean): number {
  const span = daysBetween(to, from);
  if (span <= 0) return 0;
  if (!skipSundays) return span;
  // Sundays in (from, to]: count via week arithmetic, no per-day loop.
  const startDow = dayOfWeek(from);
  const firstSundayOffset = startDow === 0 ? 7 : 7 - startDow; // days after `from`
  const sundays = span >= firstSundayOffset ? 1 + Math.floor((span - firstSundayOffset) / 7) : 0;
  return span - sundays;
}

/** "01/08/2026" */
export function formatDmy(d: IsoDate): string {
  const [y, m, day] = d.split('-');
  return `${day}/${m}/${y}`;
}

/**
 * Parse loosely formatted dates as found in legacy spreadsheets:
 * ISO "2026-08-01", Indian "01/08/2026" or "1-8-2026", JS Date, or an Excel
 * serial day number. Returns null when the value is not a real date.
 */
export function parseLooseDate(v: unknown): IsoDate | null {
  if (v === null || v === undefined || v === '') return null;
  if (v instanceof Date) {
    if (Number.isNaN(v.getTime())) return null;
    const s = `${v.getUTCFullYear()}-${pad(v.getUTCMonth() + 1)}-${pad(v.getUTCDate())}`;
    return isIsoDate(s) ? s : null;
  }
  if (typeof v === 'number') {
    // Excel serial: days since 1899-12-30 (accounts for the 1900 leap-year bug).
    if (!Number.isFinite(v) || v < 20000 || v > 80000) return null;
    return fromUtcMs(Date.UTC(1899, 11, 30) + Math.round(v) * DAY_MS);
  }
  const s = String(v).trim();
  let m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/.exec(s);
  if (m) {
    const c = `${m[1]}-${pad(Number(m[2]))}-${pad(Number(m[3]))}`;
    return isIsoDate(c) ? c : null;
  }
  m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})/.exec(s);
  if (m) {
    const c = `${m[3]}-${pad(Number(m[2]))}-${pad(Number(m[1]))}`;
    return isIsoDate(c) ? c : null;
  }
  return null;
}
