/*
 * Reading and writing the loan workbook through ExcelJS (passed in, never imported, so
 * the same code runs in the page and in tests).
 *
 * Layout, one sheet per loan:
 *   row 1  headers: No, Name, Work, Native, Amount, Date [, Mobile, Address, Notes]
 *   row 2  the values
 *   row 4  Date | Amount | Balance
 *   row 5+ payments: B = date, C = amount (rupees)
 *   D5 = SUM(E2-C<total>)  balance;  C<total> = SUM(C5:C<total-1>)  total paid
 * Writes touch only the cells above; other sheets, styles and formulas are kept.
 */
import { toPaise, toRupeeNumber } from './money.js';
import { isDate, isISODate, istISO, repairDate, toISODate } from './dates.js';
import { cleanLine, cleanPhone, cleanText, livePairs } from './model.js';

export const MAX_SHEETS = 3000;

/*
 * Formula injection: text that starts with = + - @ (or their full-width forms), a tab or a
 * carriage return can be run as a formula by Excel, Sheets or LibreOffice when the cell is
 * edited or the file is saved as CSV. Such text is written with a leading apostrophe, and the
 * apostrophe is removed again when the app reads it back, so names round-trip unchanged.
 */
const FORMULA_LEAD = /^[=+\-@\t\r\uFF1D\uFF0B\uFF0D\uFF20]/;
export const formulaSafe = (v) => {
  const t = String(v ?? '');
  return FORMULA_LEAD.test(t) ? `'${t}` : t;
};
export const fromFormulaSafe = (v) => (typeof v === 'string' && v.startsWith("'") && FORMULA_LEAD.test(v.slice(1)) ? v.slice(1) : v);
const xlText = (v) => (v ? formulaSafe(v) : null);

/*
 * File checks before ExcelJS sees any bytes: an .xlsx is a ZIP (starts with "PK\x03\x04").
 * Old .xls, macro books, CSV, renamed files and oversized files are refused with a reason.
 */
export const MAX_XLSX = 20e6;
const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const OK_MIME = new Set(['', XLSX_MIME, 'application/octet-stream', 'application/zip', 'application/x-zip-compressed']);
/** {name, size, type} of a picked file → '' if acceptable, else the reason. */
export function checkXlsxFile(f) {
  const name = String((f && f.name) || '');
  const ext = (/\.([a-z0-9]{1,6})$/i.exec(name) || ['', ''])[1].toLowerCase();
  const type = String((f && f.type) || '').toLowerCase();
  if (ext === 'xls') return 'This is an old .xls file. Open it in Excel and save it as .xlsx first.';
  if (ext === 'xlsm' || ext === 'xlsb') return 'Macro and binary workbooks are not accepted. Save it as a plain .xlsx workbook.';
  if (ext === 'csv') return 'This is a CSV file. Use the .xlsx workbook with one sheet per loan.';
  if (ext !== 'xlsx' && type !== XLSX_MIME) return 'Choose an Excel workbook (.xlsx).';
  if (!OK_MIME.has(type)) return 'This file does not look like an Excel workbook.';
  const size = Number(f && f.size);
  if (!(size > 0)) return 'The file is empty.';
  if (size > MAX_XLSX) return 'The file is larger than 20 MB.';
  return '';
}
const DAMAGED = 'The file is damaged or is not a real .xlsx workbook.';
/** Unpacked size and file count a workbook may claim before it is opened (a real loan book is a few MB). */
export const MAX_INFLATED = 250e6;
export const MAX_ENTRIES = 20000;
const bytesOf = (buf) => (buf instanceof Uint8Array ? buf : ArrayBuffer.isView(buf) ? new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength) : new Uint8Array(buf || new ArrayBuffer(0)));
/**
 * The whole file → '' if it is a sane ZIP container (as every .xlsx is), else the reason. Besides the
 * signature it reads the ZIP's central directory and refuses a "zip bomb": a small file that would unpack
 * to hundreds of MB or millions of parts and freeze the phone inside ExcelJS.
 */
export function checkXlsxBytes(buf) {
  const u = bytesOf(buf);
  const n = u.length;
  if (n < 26 || u[0] !== 0x50 || u[1] !== 0x4b || u[2] !== 0x03 || u[3] !== 0x04) return DAMAGED;
  const dv = new DataView(u.buffer, u.byteOffset, n);
  let e = -1;
  for (let i = n - 22; i >= Math.max(4, n - 22 - 0xffff); i--) {
    if (dv.getUint32(i, true) === 0x06054b50) {
      e = i;
      break;
    }
  }
  if (e < 0) return DAMAGED;
  const count = dv.getUint16(e + 10, true);
  const size = dv.getUint32(e + 12, true);
  const off = dv.getUint32(e + 16, true);
  if (count === 0xffff || size === 0xffffffff || off === 0xffffffff) return 'The workbook is too large to open safely.';
  if (count === 0 || off + size > e) return DAMAGED;
  if (count > MAX_ENTRIES) return 'The workbook has too many parts to open safely.';
  let p = off;
  let total = 0;
  for (let k = 0; k < count; k++) {
    if (p + 46 > e || dv.getUint32(p, true) !== 0x02014b50) return DAMAGED;
    const unpacked = dv.getUint32(p + 24, true);
    total += unpacked;
    if (unpacked === 0xffffffff || total > MAX_INFLATED) return 'The workbook unpacks to more than 250 MB, so it was not opened. A real loan book is a few MB.';
    p += 46 + dv.getUint16(p + 28, true) + dv.getUint16(p + 30, true) + dv.getUint16(p + 32, true);
  }
  return '';
}
const MAX_ROWS = 100000;
const TOTAL = /^SUM\(C5:C(\d+)\)$/i;

/** A cell's plain value: formula results, rich text and hyperlinks unwrapped. */
export function cellValue(c) {
  let v = c && c.value;
  if (v && typeof v === 'object' && !isDate(v)) {
    if ('result' in v) v = v.result;
    else if (v.richText) v = v.richText.map((t) => t.text).join('');
    else if (v.text !== undefined) v = v.text;
    else v = null;
    if (v && typeof v === 'object' && !isDate(v)) v = null;
  }
  return v === undefined ? null : v;
}

/** A cell's value without creating the cell (ExcelJS's getCell adds empty ones, which slows big books). */
const peek = (ws, r, c) => {
  const row = ws.findRow(r);
  const v = cellValue(row && row.findCell(c));
  return v === '' ? null : v;
};

/*
 * Header names as people actually type them: "No.", "S.No", "Loan No", "Customer Name", "Amount (₹)",
 * "Loan Date", "Phone No", "Area". Each is folded (case, dots, brackets, ₹) and mapped to one field.
 * The exact name ("Native") beats a look-alike ("Area") wherever it stands; then the first match wins.
 */
const HEAD_ALIASES = {
  no: ['no', 's no', 'sno', 'sl no', 'slno', 'sr no', 'srno', 'loan no', 'loan number', 'number', 'num', 'account no', 'ac no', 'a c no', 'card no', 'id', '#'],
  name: ['name', 'customer', 'customer name', 'borrower', 'borrower name', 'party', 'party name', 'client', 'client name', 'full name'],
  work: ['work', 'occupation', 'business', 'job', 'profession'],
  native: ['native', 'area', 'place', 'village', 'town', 'route', 'location', 'city', 'line'],
  amount: ['amount', 'loan amount', 'loan amt', 'amt', 'principal', 'given amount'],
  date: ['date', 'loan date', 'start date', 'date of loan', 'issue date', 'given date', 'start', 'disbursed', 'disbursal date'],
  mobile: ['mobile', 'phone', 'whatsapp', 'mobile no', 'phone no', 'mobile number', 'phone number', 'cell', 'cell no', 'contact', 'contact no', 'ph', 'ph no'],
  address: ['address', 'addr', 'full address'],
  notes: ['notes', 'note', 'remarks', 'remark', 'comments', 'comment'],
};
const HEAD_KEY = new Map(Object.entries(HEAD_ALIASES).flatMap(([k, names]) => names.map((n) => [n, k])));
export const headKey = (v) =>
  HEAD_KEY.get(
    String(v ?? '')
      .normalize('NFKC')
      .toLowerCase()
      .replace(/\(.*?\)|₹|rs\.?(?=\s|$)/g, ' ')
      .replace(/[^a-z0-9#]+/g, ' ')
      .trim(),
  ) || '';
const headers = (ws) => {
  const h = Object.create(null); // header text is untrusted: no prototype to pollute
  const alias = [];
  for (let c = 1; c <= 15; c++) {
    const v = cellValue(ws.getCell(1, c));
    const k = headKey(v);
    if (!k) continue;
    if (String(v).trim().toLowerCase() === k) h[k] = h[k] || c;
    else alias.push([k, c]);
  }
  for (const [k, c] of alias) if (!h[k]) h[k] = c;
  // A 10-digit Indian mobile typed in G2 with no heading above it is the phone number.
  if (!h.mobile && peek(ws, 1, 7) === null && /^[6-9]\d{9}$/.test(String(peek(ws, 2, 7) ?? '').replace(/\s/g, ''))) h.mobile = 7;
  return h;
};
/** The standard columns, used when a hand-made sheet has no headers at all. */
const POSITIONS = Object.freeze({ no: 1, name: 2, work: 3, native: 4, amount: 5, date: 6, mobile: 7, address: 8, notes: 9 });
/** Nothing in A1:F1, but the sheet is named like a loan and row 2 has a name (B) and an amount (E). */
const looksPositional = (ws) => {
  if (!LOAN_SHEET.test(ws.name)) return false;
  for (let c = 1; c <= 6; c++) if ((cellValue(ws.getCell(1, c)) ?? '') !== '') return false;
  const name = cellValue(ws.getCell(2, 2));
  const amt = cellPaise(cellValue(ws.getCell(2, 5))).p;
  return typeof name === 'string' && !!name.trim() && !/^\d+$/.test(name.trim()) && amt !== null && amt > 0;
};
/** Row 1 as typed, for a skip reason the user can act on. */
const headerText = (ws) => {
  const out = [];
  for (let c = 1; c <= 9; c++) {
    const v = cellValue(ws.getCell(1, c));
    if (v != null && v !== '') out.push(String(v).trim().slice(0, 20));
  }
  return out.join(', ') || 'nothing';
};
/** A sheet meant to be a loan: named like a loan number, or with a No or Name header. Summary sheets are not. */
const LOAN_SHEET = /^\s*[A-Za-z]{0,4}[\s-]*\d{1,6}\s*$/;
const looksLikeLoan = (ws) => {
  const h = headers(ws);
  return LOAN_SHEET.test(ws.name) || 'no' in h || 'name' in h;
};

/** The total cell: {row, end} where C<row> = SUM(C5:C<end>), or null if the sheet has none. */
export function totalCell(ws) {
  const last = Math.min(Math.max(ws.rowCount, 106), MAX_ROWS);
  for (let r = 5; r <= last; r++) {
    const row = ws.findRow(r);
    const cell = row && row.findCell(3);
    const v = cell ? cell.value : null;
    const m = v && typeof v === 'object' ? TOTAL.exec(v.formula || '') : null;
    if (m && Number(m[1]) < r) return { row: r, end: Number(m[1]) };
  }
  return null;
}

/** Rupees in a cell → paise. Values with stray sub-paisa decimals are rounded (and reported). */
function cellPaise(v) {
  if (typeof v === 'number' && Number.isFinite(v)) {
    const p = toPaise(v);
    if (p !== null) return { p, rounded: false };
    const q = toPaise(v.toFixed(2));
    return q === null ? { p: null, rounded: false } : { p: q, rounded: true };
  }
  return { p: toPaise(v), rounded: false };
}

/**
 * One payment row → what it is:
 *   null     empty, or a zero with no date
 *   note     not a payment ("84 Days | Done", or a date with 0): kept in the file, never a payment
 *   pay      d and a are readable
 *   bad      it looks like money but the date or the amount cannot be read
 */
function payRow(ws, r) {
  const rawD = peek(ws, r, 2);
  const rawA = peek(ws, r, 3);
  if (rawD === null && rawA === null) return null;
  const a = cellPaise(rawA);
  const d = toISODate(rawD);
  const o = { r, rawD, rawA, d, a: a.p, rounded: a.rounded };
  if (d && a.p > 0) return { ...o, kind: 'pay' };
  if (a.p === 0) return rawD === null ? null : { ...o, kind: 'note' };
  if (a.p === null && (rawA === null ? typeof rawD === 'string' && !d : typeof rawA === 'string' && !/\d/.test(rawA))) return { ...o, kind: 'note' };
  return { ...o, kind: 'bad' };
}
/**
 * The payment rows of a sheet, with mistyped dates put right where the rows around them leave no doubt:
 * "14/13/2026" between 12 and 15 December is 14 December; "08/12/2027" after 7 December 2026 is 2026.
 * A corrected row carries fix = the date as typed. When in doubt the row stays 'bad' and is reported.
 */
function payRows(ws, t, start, today) {
  const end = Math.min(Math.max(ws.rowCount, t ? t.row : 0), MAX_ROWS);
  const rows = [];
  for (let r = 5; r <= end; r++) {
    if (t && r === t.row) continue;
    const x = payRow(ws, r);
    if (x) rows.push(x);
  }
  const sane = (x) => x.kind === 'pay' && x.d <= today;
  rows.forEach((x, i) => {
    if (sane(x) || !(x.a > 0) || x.rawD === null) return;
    const prev = rows.slice(0, i).reverse().find(sane);
    const next = rows.slice(i + 1).find(sane);
    const d = repairDate(isDate(x.rawD) ? x.d : x.rawD, prev ? prev.d : start, next ? next.d : '', today);
    if (d) Object.assign(x, { fix: isDate(x.rawD) ? x.d : String(x.rawD).trim(), from: x.d, d, kind: 'pay' });
  });
  return rows;
}

/**
 * Workbook → {loans, skipped, warnings, missed, fixes, lost}. Every payment row up to the total row is read,
 * and rows below it too (with a warning, since Excel's total leaves them out).
 * A row that has a date or an amount but not both readable is reported, never dropped quietly.
 */
export function parseWorkbook(wb, today = istISO()) {
  if (wb.worksheets.length > MAX_SHEETS) throw new Error(`more than ${MAX_SHEETS} sheets`);
  const loans = [];
  const skipped = [];
  const warnings = [];
  const missed = []; // loan-looking sheets that were not imported: {sheet, why}
  const fixes = []; // mistyped dates put right: {id, no, row, was, from, d, a}
  const lost = []; // payment rows that could not be read, so are not counted: {no, row, d, a}
  const skip = (ws, why) => {
    skipped.push(`${ws.name}: ${why}`);
    if (looksLikeLoan(ws)) missed.push({ sheet: ws.name, why });
  };
  wb.eachSheet((ws) => {
    let h = headers(ws);
    if (!('no' in h) && !('name' in h) && looksPositional(ws)) h = { ...POSITIONS, ...h };
    if (!('no' in h) || !('name' in h)) {
      skip(ws, `not a loan sheet (row 1 needs "No" and "Name" headers; it has: ${headerText(ws)})`);
      return;
    }
    const g = (k) => (h[k] ? cellValue(ws.getCell(2, h[k])) : null);
    const T = (v) => (v == null ? '' : isDate(v) ? toISODate(v) : String(fromFormulaSafe(String(v).trim())).trim());
    let ph = g('mobile');
    ph = typeof ph === 'number' ? String(Math.round(ph)) : T(ph);
    const amt = cellPaise(g('amount'));
    const l = {
      id: `V${ws.name}`,
      sheet: ws.name,
      no: cleanLine(T(g('no')) || ws.name, 30),
      name: cleanLine(T(g('name')), 80),
      work: cleanLine(T(g('work')), 80),
      native: cleanLine(T(g('native')), 80),
      address: cleanLine(T(g('address')), 200),
      phone: cleanPhone(ph),
      notes: cleanText(T(g('notes')), 500),
      principal: amt.p,
      start: toISODate(g('date')),
      pays: [],
    };
    const t = totalCell(ws);
    const rowFixes = [];
    for (const x of payRows(ws, t, l.start, today)) {
      const at = `${ws.name} row ${x.r}`;
      if (x.kind === 'note') continue;
      if (x.kind === 'bad') {
        lost.push({ no: l.no, row: x.r, d: T(x.rawD).slice(0, 30), a: T(x.rawA).slice(0, 30) });
        warnings.push(`${at}: could not read the payment (date "${T(x.rawD)}", amount "${T(x.rawA)}"). It was not imported.`);
        continue;
      }
      if (x.fix) {
        rowFixes.push({ id: l.id, no: l.no, row: x.r, was: isISODate(x.fix) ? x.fix.split('-').reverse().join('/') : x.fix.slice(0, 30), from: x.from, d: x.d, a: x.a });
        warnings.push(`${at}: date "${rowFixes[rowFixes.length - 1].was}" read as ${x.d.split('-').reverse().join('/')}, from the rows around it.`);
      }
      if (x.rounded) warnings.push(`${at}: amount ${x.rawA} rounded to the paisa.`);
      if (t && x.r > t.end) warnings.push(`${at}: payment is outside Excel's total (C5:C${t.end}), so Excel's balance leaves it out. Saving from the app fixes the layout.`);
      l.pays.push([x.d, x.a]);
    }
    l.pays.sort((x, y) => (x[0] < y[0] ? -1 : x[0] > y[0] ? 1 : 0));
    if (!l.start && l.pays.length) l.start = l.pays[0][0];
    const d5 = ws.getCell('D5').value;
    if (d5 && typeof d5 === 'object' && typeof d5.result === 'number') {
      const b = cellPaise(d5.result);
      if (b.p !== null) l.xlBal = b.p;
    }
    const why = [];
    if (!l.name) why.push('no name in row 2');
    if (!l.principal || l.principal <= 0) why.push(g('amount') == null || g('amount') === '' ? 'no loan amount in row 2' : `loan amount "${T(g('amount')).slice(0, 20)}" is not a number`);
    if (!l.start) why.push(g('date') == null || g('date') === '' ? 'no loan date in row 2 and no payments to take it from' : `loan date "${T(g('date')).slice(0, 20)}" is not a date`);
    if (why.length) {
      skip(ws, `missing name, amount or date (${why.join('; ')})`);
      return;
    }
    fixes.push(...rowFixes);
    loans.push(l);
  });
  return { loans, skipped, warnings, missed, fixes, lost };
}

const clone = (o) => JSON.parse(JSON.stringify(o ?? {}));
const restyle = (c, p) => {
  c.style = Object.assign({}, clone(c.style), p);
};
const utc = (s) => {
  const [y, m, d] = s.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d));
};
const HDR = { font: { name: 'Arial', bold: true }, fill: { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFC9DAF8' } }, alignment: { horizontal: 'center' } };
const CTR = { font: { name: 'Arial' }, alignment: { horizontal: 'center' } };
const GREEN = { font: { name: 'Arial', bold: true }, fill: { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFB6D7A8' } } };

/** A new sheet in the same layout as the existing book. */
function initSheet(ws) {
  ['No', 'Name', 'Work', 'Native', 'Amount', 'Date', 'Mobile', 'Address', 'Notes'].forEach((t, i) => {
    const c = ws.getCell(1, i + 1);
    c.value = t;
    c.style = clone(HDR);
  });
  [5, 16, 16, 16, 10, 12, 14, 24, 24].forEach((w, i) => (ws.getColumn(i + 1).width = w));
  ['Date', 'Amount', 'Balance'].forEach((t, i) => {
    const c = ws.getCell(4, i + 2);
    c.value = t;
    c.style = { font: { name: 'Arial', bold: true }, alignment: { horizontal: 'center' } };
  });
  for (let i = 1; i <= 100; i++) {
    const c = ws.getCell(4 + i, 1);
    c.value = i;
    c.style = clone(CTR);
  }
  for (let r = 5; r <= 104; r++) {
    ws.getCell(r, 2).style = { font: { name: 'Arial' }, numFmt: 'dd/mm/yyyy', alignment: { horizontal: 'center' } };
    ws.getCell(r, 3).style = { font: { name: 'Arial' }, fill: { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFE599' } } };
  }
  ws.getCell('D5').value = { formula: 'SUM(E2-C106)', result: 0 };
  ws.getCell('D5').style = clone(GREEN);
  ws.getCell('C106').value = { formula: 'SUM(C5:C104)', result: 0 };
  ws.getCell('C106').style = clone(GREEN);
}

/** Write one loan into its sheet (created if missing). Returns the sheet name. */
export function writeLoan(wb, l) {
  let ws = wb.getWorksheet(l.sheet || l.no);
  if (!ws) {
    ws = wb.addWorksheet(String(l.sheet || l.no));
    initSheet(ws);
  }
  if (looksPositional(ws)) ['No', 'Name', 'Work', 'Native', 'Amount', 'Date'].forEach((t, i) => (ws.getCell(1, i + 1).value = t));
  const hc = headers(ws);
  const free = (c) => [1, 2].every((r) => (cellValue(ws.getCell(r, c)) ?? '') === '');
  // A field's column: its header, else its usual column if that is free, else the next free one.
  // A column someone uses for something else is never written to. 0 = no room.
  const col = (k, def, title) => {
    if (hc[k]) return hc[k];
    let at = def;
    while (at <= 15 && !free(at)) at++;
    if (at > 15) return 0;
    hc[k] = at;
    const c = ws.getCell(1, at);
    c.value = title;
    c.style = clone(ws.getCell(1, 6).style);
    return at;
  };
  const set = (c, v) => {
    if (c) ws.getCell(2, c).value = v;
  };
  set(hc.no || 1, /^\d{1,15}$/.test(l.no) ? Number(l.no) : formulaSafe(l.no));
  set(hc.name || 2, formulaSafe(l.name));
  if (hc.work || l.work) set(col('work', 3, 'Work'), xlText(l.work));
  if (hc.native || l.native) set(col('native', 4, 'Native'), xlText(l.native));
  const amountCol = hc.amount || 5;
  set(amountCol, toRupeeNumber(l.principal));
  const dateCol = col('date', 6, 'Date');
  if (dateCol) {
    const dc = ws.getCell(2, dateCol);
    dc.value = utc(l.start);
    if (dc.numFmt !== 'dd/mm/yyyy') restyle(dc, { numFmt: 'dd/mm/yyyy' });
  }
  if (hc.mobile === 7 && peek(ws, 1, 7) === null) {
    ws.getCell(1, 7).value = 'Mobile';
    ws.getCell(1, 7).style = clone(ws.getCell(1, 6).style);
  }
  set(col('mobile', 7, 'Mobile'), l.phone ? (/^\d{8,15}$/.test(l.phone) ? Number(l.phone) : formulaSafe(l.phone)) : null);
  set(col('address', 8, 'Address'), xlText(l.address));
  set(col('notes', 9, 'Notes'), xlText(l.notes));

  const pairs = livePairs(l);
  const n = pairs.length;
  let t = totalCell(ws);
  if (!t) {
    // No total yet: add one below the payment rows, in the book's own layout.
    const row = Math.max(106, 5 + n + 1);
    t = { row, end: row - 2 };
    ws.getCell(t.row, 3).style = clone(GREEN);
    ws.getCell(t.row, 3).value = { formula: `SUM(C5:C${t.end})`, result: 0 };
    ws.getCell('D5').value = { formula: `SUM(${String.fromCharCode(64 + amountCol)}2-C${t.row})`, result: 0 };
  }
  if (n > t.end - 4) {
    // More payments than the total covers: move the total down and widen it.
    const row = 5 + n + 1;
    for (let c = 2; c <= 4; c++) {
      const o = ws.getCell(t.row, c);
      const d = ws.getCell(row, c);
      d.value = o.value;
      d.style = clone(o.style);
      o.value = null;
    }
    ws.getCell(row, 3).value = { formula: `SUM(C5:C${row - 1})`, result: 0 };
    const d5 = ws.getCell('D5').value;
    if (d5 && typeof d5 === 'object' && typeof d5.formula === 'string') {
      ws.getCell('D5').value = { formula: d5.formula.replace(new RegExp(`C${t.row}(?!\\d)`, 'g'), `C${row}`), result: 0 };
    }
    t = { row, end: row - 1 };
  }
  // Rows that are not payments (notes such as "84 Days | Done", or money the app could not read) are the
  // user's own text: they are lifted out here and put back below the payments, never erased.
  const kept = payRows(ws, t, l.start, istISO())
    .filter((x) => x.kind !== 'pay')
    .map((x) => ({ r: x.r, b: ws.getCell(x.r, 2).value, c: ws.getCell(x.r, 3).value }));
  // Payments go in rows 5.. inside the total's range; everything else in B:C below row 4 is cleared.
  const last = Math.min(Math.max(ws.rowCount, t.row), MAX_ROWS);
  for (let r = 5; r <= last; r++) {
    if (r === t.row) continue;
    const i = r - 5;
    if (i < n && r <= t.end && !ws.getCell(r, 1).value) {
      ws.getCell(r, 1).value = i + 1;
      restyle(ws.getCell(r, 1), { alignment: { horizontal: 'center' } });
    }
    const b = ws.getCell(r, 2);
    const c = ws.getCell(r, 3);
    if (i < n) {
      b.value = utc(pairs[i][0]);
      if (b.numFmt !== 'dd/mm/yyyy') restyle(b, { numFmt: 'dd/mm/yyyy', alignment: { horizontal: 'center' } });
      c.value = toRupeeNumber(pairs[i][1]);
    } else if (b.value !== null || c.value !== null) {
      const f = (v) => v && typeof v === 'object' && 'formula' in v;
      if (f(b.value) || f(c.value)) continue;
      b.value = null;
      c.value = null;
    }
  }
  let at = 5 + n;
  for (const k of kept) {
    let r = Math.max(at, k.r);
    if (r === t.row) r++;
    ws.getCell(r, 2).value = k.b;
    ws.getCell(r, 3).value = k.c;
    at = r + 1;
  }
  // Refresh the cached results so the file reads right even before Excel recalculates.
  let paid = 0;
  for (const p of pairs) paid += p[1];
  const tc = ws.getCell(t.row, 3).value;
  if (tc && typeof tc === 'object' && tc.formula) ws.getCell(t.row, 3).value = { formula: tc.formula, result: toRupeeNumber(paid) };
  const d5 = ws.getCell('D5').value;
  if (d5 && typeof d5 === 'object' && d5.formula) ws.getCell('D5').value = { formula: d5.formula, result: toRupeeNumber(l.principal - paid) };
  return ws.name;
}

export function removeSheet(wb, id) {
  const ws = wb.getWorksheet(id.slice(1));
  if (ws) wb.removeWorksheet(ws.id);
}

/** Write the given loans and deletions, and ask Excel to recalculate on open. */
export function applyToWorkbook(wb, loans, delIds) {
  for (const l of loans) l.sheet = writeLoan(wb, l);
  for (const id of delIds) removeSheet(wb, id);
  wb.calcProperties = { fullCalcOnLoad: true };
}
