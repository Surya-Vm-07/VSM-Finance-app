/*
 * Business dates are 'YYYY-MM-DD' strings. Day arithmetic is done in UTC so it never
 * shifts with the device's time zone or DST; "today" is the phone's local calendar day.
 */

const pad = (n) => String(n).padStart(2, '0');
const DAY = 864e5;

export const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function localISO(d = new Date()) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function isISODate(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const [y, m, d] = s.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d && y >= 1990 && y <= 2200;
}

const ms = (s) => {
  const [y, m, d] = s.split('-').map(Number);
  return Date.UTC(y, m - 1, d);
};
const fromMs = (t) => {
  const d = new Date(t);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
};

export const addDays = (s, n) => fromMs(ms(s) + n * DAY);
/** Whole days from b to a (a − b). */
export const daysBetween = (a, b) => Math.round((ms(a) - ms(b)) / DAY);
/** 0 = Sunday. */
export const weekday = (s) => new Date(ms(s)).getUTCDay();

/** Days after `from` up to and including `to` that are collection days. */
export function collectionDays(from, to, skipSundays) {
  const n = daysBetween(to, from);
  if (n <= 0) return 0;
  if (!skipSundays) return n;
  // Count Sundays in (from, to] without looping over every day.
  const first = addDays(from, 1);
  const lead = (7 - weekday(first)) % 7; // days until the first Sunday
  const sundays = n > lead ? Math.floor((n - lead - 1) / 7) + 1 : 0;
  return n - sundays;
}

/** "05/12/2026": receipts, messages, Excel-like text. */
export const fmtDMY = (s) => (s ? `${s.slice(8)}/${s.slice(5, 7)}/${s.slice(0, 4)}` : '');
/** "5 Dec": lists and charts. */
export const fmtShort = (s) => `${Number(s.slice(8))} ${MONTHS[Number(s.slice(5, 7)) - 1]}`;
/** "5 Dec 2026". */
export const fmtLong = (s) => `${fmtShort(s)} ${s.slice(0, 4)}`;

/**
 * Excel cell or typed text → ISO date, or '' if it is not a real date.
 * Excel dates arrive as UTC-midnight Date objects (ExcelJS) or serial numbers.
 * Text is day-first (India): 05/12/2026, 5-12-2026, or ISO 2026-12-05.
 */
/** Works for Dates from any realm (ExcelJS may run in another one). */
export const isDate = (v) => Object.prototype.toString.call(v) === '[object Date]';

export function toISODate(v) {
  if (v === null || v === undefined || v === '') return '';
  if (isDate(v)) return Number.isNaN(v.getTime()) ? '' : fromMs(Date.UTC(v.getUTCFullYear(), v.getUTCMonth(), v.getUTCDate()));
  if (typeof v === 'number') return v > 20000 && v < 80000 ? fromMs(Date.UTC(1899, 11, 30) + Math.round(v) * DAY) : '';
  const s = String(v).trim();
  let m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/.exec(s);
  let iso = m ? `${m[1]}-${pad(m[2])}-${pad(m[3])}` : '';
  if (!m) {
    m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})/.exec(s);
    iso = m ? `${m[3]}-${pad(m[2])}-${pad(m[1])}` : '';
  }
  return isISODate(iso) ? iso : '';
}

/** Local wall-clock stamp for the audit log: "2026-12-11 14:05:09". */
export function stamp(t = Date.now()) {
  const d = new Date(t);
  return `${localISO(d)} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}
