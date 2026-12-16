/*
 * Business dates are 'YYYY-MM-DD' strings. Day arithmetic is done in UTC so it never
 * shifts with the device's time zone or DST. "Today" is the calendar day in the business
 * time zone (Asia/Kolkata), whatever zone the phone or computer is set to.
 */

const pad = (n) => String(n).padStart(2, '0');
const DAY = 864e5;

export const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function localISO(d = new Date()) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** The business time zone. India has kept one fixed offset (+05:30, no DST) since 1945. */
export const TZ = 'Asia/Kolkata';
const IST_OFFSET = 330 * 60000;
let FMT = null;
function zoneParts(t) {
  try {
    FMT = FMT || new Intl.DateTimeFormat('en-GB', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
    const o = {};
    for (const p of FMT.formatToParts(new Date(t))) o[p.type] = p.value;
    if (o.year && o.month && o.day) return o;
  } catch {
    /* no time-zone data: fall back to the fixed offset */
  }
  const d = new Date(t + IST_OFFSET);
  return { year: String(d.getUTCFullYear()), month: pad(d.getUTCMonth() + 1), day: pad(d.getUTCDate()), hour: pad(d.getUTCHours()), minute: pad(d.getUTCMinutes()), second: pad(d.getUTCSeconds()) };
}
/** The IST calendar day of an instant (ms or Date): never `toISOString().slice(0, 10)`, which is the UTC day. */
export function istISO(t = Date.now()) {
  const o = zoneParts(+t);
  return `${o.year}-${o.month}-${o.day}`;
}
/** IST wall-clock parts of an instant, for stamps and file names. */
export function istClock(t = Date.now()) {
  const o = zoneParts(+t);
  return { date: `${o.year}-${o.month}-${o.day}`, hh: o.hour === '24' ? '00' : o.hour, mm: o.minute, ss: o.second };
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

/** IST wall-clock stamp for the audit log: "2026-12-11 14:05:09". */
export function stamp(t = Date.now()) {
  const c = istClock(t);
  return `${c.date} ${c.hh}:${c.mm}:${c.ss}`;
}
