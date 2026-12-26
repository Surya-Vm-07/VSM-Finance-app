import { beforeAll, describe, expect, it } from 'vitest';
import { parseAmount } from '../src/core/money.js';
import { istClock, istISO, stamp } from '../src/core/dates.js';
import { areaCounts, areaName, areaVariants, cleanAliases, cleanArea, looseKey } from '../src/core/areas.js';
import { MAX_ENTRIES, MAX_INFLATED, MAX_XLSX, applyToWorkbook, checkXlsxBytes, checkXlsxFile, formulaSafe, fromFormulaSafe, parseWorkbook } from '../src/core/excel.js';
import { pendingEntries } from '../src/core/merge.js';
import { checkPayment, cleanLoan } from '../src/core/model.js';
import { cleanSettings, cleanState } from '../src/core/state.js';
import { loadExcelJS } from './exceljs';

describe('IST dates (Asia/Kolkata)', () => {
  it('is already the next day in India before 05:30 UTC… and still the same day after 18:30 UTC', () => {
    // 2026-12-15 18:29:59 UTC = 23:59:59 IST on the 15th; one second later it is the 16th in India.
    expect(istISO(Date.UTC(2026, 11, 15, 18, 29, 59))).toBe('2026-12-15');
    expect(istISO(Date.UTC(2026, 11, 15, 18, 30, 0))).toBe('2026-12-16');
    // 00:10 IST on the 16th is still the 15th in UTC: the old toISOString().slice(0, 10) bug.
    const t = Date.UTC(2026, 11, 15, 18, 40);
    expect(new Date(t).toISOString().slice(0, 10)).toBe('2026-12-15');
    expect(istISO(t)).toBe('2026-12-16');
  });
  it('crosses month and year ends correctly', () => {
    expect(istISO(Date.UTC(2026, 11, 31, 19, 0))).toBe('2027-01-01');
    expect(istISO(Date.UTC(2028, 1, 28, 18, 30))).toBe('2028-02-29');
  });
  it('stamps audit entries and backup names in IST wall-clock time', () => {
    const t = Date.UTC(2026, 11, 15, 20, 5, 9); // 01:35:09 IST on the 16th
    expect(stamp(t)).toBe('2026-12-16 01:35:09');
    expect(istClock(t)).toEqual({ date: '2026-12-16', hh: '01', mm: '35', ss: '09' });
  });
  it('matches Intl for every hour across a year (no DST drift)', () => {
    const f = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' });
    for (let t = Date.UTC(2026, 0, 1); t < Date.UTC(2027, 0, 1); t += 3600e3 + 17e3) expect(istISO(t)).toBe(f.format(t));
  });
});

describe('strict amounts', () => {
  it.each([
    ['', false], ['  ', false], ['abc', false], ['12abc', false], ['1e3', false], ['0', false], ['0.00', false],
    ['-50', false], ['− 50', false], ['10.505', false], ['NaN', false], ['Infinity', false], ['1..2', false],
  ])('rejects %j', (v, ok) => expect(parseAmount(v).ok).toBe(ok));
  it('accepts rupee forms and returns paise', () => {
    expect(parseAmount('500')).toEqual({ ok: true, paise: 50000 });
    expect(parseAmount('₹1,00,000.5')).toEqual({ ok: true, paise: 10000050 });
    expect(parseAmount(' 250.50 ')).toEqual({ ok: true, paise: 25050 });
  });
  it('payment guard: blocks zero, NaN and a closed loan; warns on overpay and same day', () => {
    const l = cleanLoan({ id: 'V1', no: '1', name: 'A', principal: 10000, start: '2026-12-01', pays: [{ id: 'p1', d: '2026-12-10', a: 2000, m: 'CASH', n: '', at: 1, src: 'app', v: null }] }, false)!;
    expect(checkPayment(l, '2026-12-10', 0, '2026-12-16').errors[0].code).toBe('AMOUNT');
    expect(checkPayment(l, '2026-12-10', Number.NaN, '2026-12-16').errors[0].code).toBe('AMOUNT');
    expect(checkPayment(l, '2026-12-17', 100, '2026-12-16').errors[0].code).toBe('FUTURE');
    const w = checkPayment(l, '2026-12-10', 9000, '2026-12-16').warnings.map((x: any) => x.code);
    expect(w).toEqual(expect.arrayContaining(['OVERPAY', 'DUPLICATE']));
    l.pays.push({ id: 'p2', d: '2026-12-11', a: 8000, m: 'CASH', n: '', at: 2, src: 'app', v: null });
    expect(checkPayment(l, '2026-12-12', 100, '2026-12-16').errors[0].code).toBe('CLOSED');
  });
});

describe('area names', () => {
  it('cleans spacing and groups case-insensitively in the most common spelling', () => {
    expect(cleanArea('  Tiru   varur\t')).toBe('Tiru varur');
    expect(areaCounts(['Sholai', ' sholai ', 'Sholai', 'Kovil  Street', ''])).toEqual([
      { name: 'Kovil Street', count: 1 }, { name: 'Sholai', count: 3 }, { name: '', count: 1 },
    ]);
  });
  it('flags transliteration variants and merges them only through a confirmed alias', () => {
    const names = ['Tiruvarur', 'Tiruvarur', 'Thiruvarur', 'Kumbakonam', 'Kumbakkonam', 'Sholai'];
    expect(looseKey('Thiruvarur')).toBe(looseKey('Tiruvarur'));
    const v = areaVariants(names, {});
    expect(v).toEqual(expect.arrayContaining([
      { keep: 'Tiruvarur', names: ['Tiruvarur', 'Thiruvarur'], count: 3 },
      { keep: 'Kumbakkonam', names: ['Kumbakkonam', 'Kumbakonam'], count: 2 },
    ]));
    const al = cleanAliases({ thiruvarur: 'Tiruvarur' });
    expect(areaName('Thiruvarur', al)).toBe('Tiruvarur');
    expect(areaVariants(names, al).map((g: any) => g.keep)).toEqual(['Kumbakkonam']);
  });
  it('suggests names one slip apart, but never numbered places or short names', () => {
    const v = areaVariants(['Rampuram', 'Rampuram', 'Ramapuram', 'Street 1 North', 'Street 2 North', 'Kadai', 'Kudai'], {});
    expect(v).toEqual([{ keep: 'Rampuram', names: ['Rampuram', 'Ramapuram'], count: 3 }]);
  });
  it('alias map rejects prototype keys, junk and self-aliases', () => {
    const al = cleanAliases(JSON.parse('{"__proto__":"x","constructor":"y","a":"","sholai":"Sholai","b":"B2"}'));
    expect(Object.keys(al)).toEqual(['b']);
    expect(Object.getPrototypeOf(al)).toBe(null);
    expect(({} as any).x).toBeUndefined();
    expect(cleanAliases(['x'])).toEqual({});
  });
  it('settings keep the alias map through save and restore', () => {
    const s = cleanSettings({ areas: { Thiruvarur: 'Tiruvarur' } });
    expect(JSON.parse(JSON.stringify(s)).areas).toEqual({ thiruvarur: 'Tiruvarur' });
    expect(s.lockMin).toBe(15);
    expect(cleanSettings({ ui: 2, lockMin: 5, theme: 'light' })).toMatchObject({ lockMin: 5, theme: 'light' });
  });
});

describe('formula injection', () => {
  it.each(['=HYPERLINK("http://x","y")', '+1+1', '-2+3', '@SUM(A1)', '\tx', '\rx', '＝1+1'])('neutralises %j', (v) => {
    expect(formulaSafe(v)).toBe(`'${v}`);
    expect(fromFormulaSafe(formulaSafe(v))).toBe(v);
  });
  it('leaves ordinary text and apostrophes alone', () => {
    expect(formulaSafe('Ravi')).toBe('Ravi');
    expect(fromFormulaSafe("'Ravi")).toBe("'Ravi");
    expect(formulaSafe(null)).toBe('');
  });

  let ExcelJS: any;
  beforeAll(() => {
    ExcelJS = loadExcelJS();
  });
  it('xlsx: hostile names, areas and notes are stored as inert text and read back unchanged', async () => {
    const l = cleanLoan({ id: 'V7', no: '7', name: '=cmd|"/c calc"!A1', work: '+shop', native: '@Sholai', phone: '9876543210', notes: '-1+2', principal: 50000, start: '2026-01-01', pays: [] }, false)!;
    const wb = new ExcelJS.Workbook();
    applyToWorkbook(wb, [l], []);
    const w2 = new ExcelJS.Workbook();
    await w2.xlsx.load(await wb.xlsx.writeBuffer());
    const ws = w2.getWorksheet('7');
    for (const a of ['B2', 'C2', 'D2']) {
      const v = ws.getCell(a).value;
      expect(typeof v).toBe('string');
      expect(v.startsWith("'")).toBe(true);
      expect(ws.getCell(a).formula).toBeUndefined();
    }
    const back = parseWorkbook(w2).loans[0];
    expect([back.name, back.work, back.native, back.notes]).toEqual([l.name, l.work, l.native, l.notes]);
  });
  it('a header named __proto__ in the sheet cannot pollute objects', async () => {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('9');
    ['No', 'Name', '__proto__', 'constructor', 'Amount', 'Date'].forEach((t, i) => (ws.getCell(1, i + 1).value = t));
    ['9', 'X', 'p', 'q', 100, '01/01/2026'].forEach((t, i) => (ws.getCell(2, i + 1).value = t));
    const r = parseWorkbook(wb);
    expect(r.loans).toHaveLength(1);
    expect(({} as any).polluted).toBeUndefined();
    expect(Object.prototype.hasOwnProperty.call(Object.prototype, 'p')).toBe(false);
  });
  it('a restored backup with __proto__ keys is cleaned, not merged into the prototype', () => {
    const s = cleanState(JSON.parse('{"v":3,"loans":[],"settings":{"__proto__":{"polluted":1},"areas":{"__proto__":"x"}},"base":{"__proto__":{"a":1}}}'))!;
    expect(({} as any).polluted).toBeUndefined();
    expect(Object.keys(s.settings.areas)).toEqual([]);
  });
});

describe('offline queue: pendingEntries counts what has not reached Excel', () => {
  const pay = (id: string, d: string, a: number, v: unknown = null) => ({ id, d, a, m: 'CASH', n: '', at: 1, src: 'app', v });
  const loan = (pays: ReturnType<typeof pay>[], name = 'A') => cleanLoan({ id: 'V1', no: '1', name, principal: 10000, start: '2026-12-01', pays }, false)!;
  const baseOf = (l: NonNullable<ReturnType<typeof cleanLoan>>) => ({ ...l, pays: l.pays.filter((p) => !p.v).map((p) => [p.d, p.a]) });

  it('is zero right after a sync', () => {
    const l = loan([pay('p1', '2026-12-10', 2000)]);
    expect(pendingEntries({ loans: [l], base: { V1: baseOf(l) }, del: [] })).toBe(0);
  });
  it('counts each payment taken while disconnected, a void, an edit and a deletion', () => {
    const synced = loan([pay('p1', '2026-12-10', 2000)]);
    const B = baseOf(synced);
    const now = loan([pay('p1', '2026-12-10', 2000, { at: 2, why: 'wrong' }), pay('p2', '2026-12-11', 2000), pay('p3', '2026-12-12', 2000)], 'A renamed');
    // two new payments + one voided (removed from Excel) + one name change + one deleted loan
    expect(pendingEntries({ loans: [now], base: { V1: B }, del: ['V9'] })).toBe(5);
  });
  it('a loan added offline counts itself plus its payments', () => {
    const l = loan([pay('p1', '2026-12-10', 2000), pay('p2', '2026-12-11', 2000)]);
    expect(pendingEntries({ loans: [l], base: {}, del: [] })).toBe(3);
  });
  it('two equal payments on one day are two entries, not one', () => {
    const synced = loan([pay('p1', '2026-12-10', 2000)]);
    const l = loan([pay('p1', '2026-12-10', 2000), pay('p2', '2026-12-10', 2000)]);
    expect(pendingEntries({ loans: [l], base: { V1: baseOf(synced) }, del: [] })).toBe(1);
  });
});

describe('workbook file checks run before any parsing', () => {
  const X = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
  it('accepts a normal .xlsx', () => {
    expect(checkXlsxFile({ name: 'VSM Finance.xlsx', size: 40000, type: X })).toBe('');
    expect(checkXlsxFile({ name: 'book.XLSX', size: 40000, type: '' })).toBe('');
  });
  it.each([
    [{ name: 'old.xls', size: 100, type: 'application/vnd.ms-excel' }, /old \.xls/],
    [{ name: 'macro.xlsm', size: 100, type: '' }, /Macro/],
    [{ name: 'bin.xlsb', size: 100, type: '' }, /Macro/],
    [{ name: 'list.csv', size: 100, type: 'text/csv' }, /CSV/],
    [{ name: 'page.html', size: 100, type: 'text/html' }, /Choose an Excel/],
    [{ name: 'evil.xlsx', size: 100, type: 'text/html' }, /does not look like/],
    [{ name: 'empty.xlsx', size: 0, type: X }, /empty/],
    [{ name: 'huge.xlsx', size: MAX_XLSX + 1, type: X }, /20 MB/],
  ])('refuses %o', (f, re) => {
    expect(checkXlsxFile(f)).toMatch(re);
  });
  it('requires the ZIP signature every real .xlsx starts with', () => {
    expect(checkXlsxBytes(new TextEncoder().encode('<html><script>').buffer)).toMatch(/not a real/);
    expect(checkXlsxBytes(new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0, 0]).buffer)).toMatch(/not a real/);
    expect(checkXlsxBytes(new Uint8Array([0x50, 0x4b]).buffer)).toMatch(/not a real/);
    expect(checkXlsxBytes(new ArrayBuffer(0))).toMatch(/not a real/);
  });

  /** A ZIP that is only a central directory: what a zip bomb's listing looks like to the check. */
  const fakeZip = (entries: { name: string; unpacked: number }[], trimEnd = 0) => {
    const enc = new TextEncoder();
    const local = new Uint8Array(30); // a local header's worth of bytes, so offsets look real
    new DataView(local.buffer).setUint32(0, 0x04034b50, true);
    const cds = entries.map((x) => {
      const nm = enc.encode(x.name);
      const b = new Uint8Array(46 + nm.length);
      const d = new DataView(b.buffer);
      d.setUint32(0, 0x02014b50, true);
      d.setUint32(20, 1000, true); // packed size
      d.setUint32(24, x.unpacked >>> 0, true);
      d.setUint16(28, nm.length, true);
      b.set(nm, 46);
      return b;
    });
    const cdSize = cds.reduce((t, b) => t + b.length, 0);
    const end = new Uint8Array(22);
    const ed = new DataView(end.buffer);
    ed.setUint32(0, 0x06054b50, true);
    ed.setUint16(8, entries.length, true);
    ed.setUint16(10, entries.length, true);
    ed.setUint32(12, cdSize, true);
    ed.setUint32(16, local.length, true);
    const all = new Uint8Array(local.length + cdSize + end.length);
    let o = 0;
    for (const b of [local, ...cds, end]) {
      all.set(b, o);
      o += b.length;
    }
    return all.slice(0, all.length - trimEnd).buffer;
  };
  it('reads the ZIP directory: a real workbook passes, a zip bomb or a cut-off file does not', async () => {
    const wb = new (loadExcelJS().Workbook)();
    wb.addWorksheet('101').getCell('A1').value = 'No';
    const real = new Uint8Array(await wb.xlsx.writeBuffer());
    expect(checkXlsxBytes(real)).toBe('');
    expect(checkXlsxBytes(real.buffer)).toBe('');
    expect(checkXlsxBytes(real.slice(0, real.length - 10))).toMatch(/not a real/);
    expect(checkXlsxBytes(fakeZip([{ name: 'xl/workbook.xml', unpacked: 4000 }]))).toBe('');
    expect(checkXlsxBytes(fakeZip([{ name: 'xl/a.xml', unpacked: 200e6 }, { name: 'xl/b.xml', unpacked: 60e6 }]))).toMatch(/250 MB/);
    expect(checkXlsxBytes(fakeZip([{ name: 'xl/a.xml', unpacked: 0xffffffff }]))).toMatch(/250 MB/);
    expect(checkXlsxBytes(fakeZip(Array.from({ length: MAX_ENTRIES + 1 }, (_, i) => ({ name: `p${i}`, unpacked: 1 }))))).toMatch(/too many parts/);
    expect(checkXlsxBytes(fakeZip([{ name: 'xl/workbook.xml', unpacked: 4000 }], 5))).toMatch(/not a real/);
    expect(MAX_INFLATED).toBe(250e6);
  });
});
