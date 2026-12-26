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

const MONTH_NAMES = 'january february march april may june july august september october november december'.split(' ');
/** "Dec", "december", "Sept" → 12, 12, 9: three or more letters of a month's name; anything else → 0. */
const monthNo = (t) => {
  const k = String(t).toLowerCase();
  return k.length >= 3 ? MONTH_NAMES.findIndex((m) => m.startsWith(k)) + 1 : 0;
};
/** Two-digit years are this century (a loan book has no 1920s dates). */
const yr = (y) => (y.length === 2 ? `20${y}` : y);
export function toISODate(v) {
  if (v === null || v === undefined || v === '') return '';
  if (isDate(v)) return Number.isNaN(v.getTime()) ? '' : fromMs(Date.UTC(v.getUTCFullYear(), v.getUTCMonth(), v.getUTCDate()));
  if (typeof v === 'number') return v > 20000 && v < 80000 ? fromMs(Date.UTC(1899, 11, 30) + Math.round(v) * DAY) : '';
  const s = String(v).trim();
  let m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/.exec(s);
  let iso = m ? `${m[1]}-${pad(m[2])}-${pad(m[3])}` : '';
  if (!m) {
    // Day first, as typed in India: 24/12/2026, 24-12-26, 24.12.26
    m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4}|\d{2})(?!\d)/.exec(s);
    iso = m ? `${yr(m[3])}-${pad(m[2])}-${pad(m[1])}` : '';
  }
  if (!m) {
    // Month names: 24 Dec 2026, 24-Dec-26, 3rd Sept 2026, Dec 24, 2026
    m = /^(\d{1,2})(?:st|nd|rd|th)?[\s\-/.]*([a-z]{3,9})[\s\-/.,]*(\d{4}|\d{2})(?!\d)/i.exec(s);
    if (m && monthNo(m[2])) iso = `${yr(m[3])}-${pad(monthNo(m[2]))}-${pad(m[1])}`;
    else {
      m = /^([a-z]{3,9})[\s\-/.]*(\d{1,2})(?:st|nd|rd|th)?[\s,]+(\d{4}|\d{2})(?!\d)/i.exec(s);
      if (m && monthNo(m[1])) iso = `${yr(m[3])}-${pad(monthNo(m[1]))}-${pad(m[2])}`;
    }
  }
  // An Excel serial stored as text: "46015"
  if (!iso && /^\d{5}$/.test(s)) return toISODate(Number(s));
  return isISODate(iso) ? iso : '';
}

/**
 * A mistyped payment date → the one date it can sensibly be, or '' when there is doubt.
 * raw: the text as typed, or an ISO date that lies in the future. after/before: the good dates of the rows
 * around it ('' if none). The day typed is always kept; only a month or year that cannot be right changes,
 * and the result must fit between the neighbours and not be in the future.
 */
export function repairDate(raw, after, before, today) {
  if (!after) return '';
  const s = String(raw).trim();
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  // 14/13/2026, 0612/2026, 06/122026, 08/12/5026
  const p = m ? [m[3], m[2]] : (/^(\d{1,2})\s*[-/.,]+\s*(\d{1,2})\s*[-/.,]+\s*\d{2,4}$/.exec(s) || /^(\d{2})(\d{2})[-/.]?\d{4}$/.exec(s) || /^(\d{1,2})[-/.](\d{2})\d{4}$/.exec(s) || []).slice(1);
  if (p.length !== 2) return '';
  const end = before || (addDays(after, 45) < today ? addDays(after, 45) : today);
  const near = [after, end].map((x) => x.slice(0, 7));
  const fits = (list) => [...new Set(list)].filter((d) => isISODate(d) && d >= after && d <= end);
  // First the month as typed with a neighbour's year, then the day as typed in a neighbour's month.
  const byYear = fits(near.map((x) => `${x.slice(0, 4)}-${pad(p[1])}-${pad(p[0])}`));
  if (byYear.length) return byYear.length === 1 ? byYear[0] : '';
  const byMonth = fits(near.map((x) => `${x}-${pad(p[0])}`));
  return byMonth.length === 1 ? byMonth[0] : '';
}

/** IST wall-clock stamp for the audit log: "2026-12-11 14:05:09". */
export function stamp(t = Date.now()) {
  const c = istClock(t);
  return `${c.date} ${c.hh}:${c.mm}:${c.ss}`;
}
