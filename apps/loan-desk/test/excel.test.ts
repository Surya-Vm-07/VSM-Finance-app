import { beforeAll, describe, expect, it } from 'vitest';
import { applyToWorkbook, parseWorkbook, totalCell } from '../src/core/excel.js';
import { cleanLoan } from '../src/core/model.js';
import { loadExcelJS } from './exceljs';

let ExcelJS: any;
beforeAll(() => {
  ExcelJS = loadExcelJS();
});

const roundTrip = async (wb: any) => {
  const buf = await wb.xlsx.writeBuffer();
  const w2 = new ExcelJS.Workbook();
  await w2.xlsx.load(buf);
  return w2;
};
let n = 0;
const pay = (d: string, a: number, v: any = null) => ({ id: `p${++n}`, d, a, m: '', n: '', at: n, src: 'app', v });
const loan = (no: string, principal: number, pays: any[]) =>
  cleanLoan({ id: `V${no}`, no, name: `Name ${no}`, work: 'Shop', native: 'Sholai', phone: '9876543210', principal, start: '2026-01-01', pays }, false)!;
const days = (k: number) => Array.from({ length: k }, (_, i) => new Date(Date.UTC(2026, 0, 2 + i)).toISOString().slice(0, 10));

describe('Excel read/write', () => {
  it('writes paise as rupees and reads them back exactly, keeping the book formulas', async () => {
    const wb = new ExcelJS.Workbook();
    const l = loan('101', 2000050, [pay('2026-01-02', 50050), pay('2026-01-03', 10), pay('2026-01-04', 9999, { at: 1, r: 'typo' })]);
    applyToWorkbook(wb, [l], []);
    const w2 = await roundTrip(wb);
    const ws = w2.getWorksheet('101');
    expect(ws.getCell('C106').value.formula).toBe('SUM(C5:C104)');
    expect(ws.getCell('D5').value.formula).toBe('SUM(E2-C106)');
    expect(ws.getCell('D5').value.result).toBe(19499.9);
    const { loans, warnings } = parseWorkbook(w2);
    expect(warnings).toEqual([]);
    expect(loans[0]).toMatchObject({ no: '101', principal: 2000050, start: '2026-01-01', phone: '9876543210', native: 'Sholai', xlBal: 1949990 });
    expect(loans[0].pays).toEqual([['2026-01-02', 50050], ['2026-01-03', 10]]); // voided payment not written
  });

  it('has no 1500-row cap: 2,000 payments move the total down and survive a round trip', async () => {
    const wb = new ExcelJS.Workbook();
    const ds = days(2000);
    const l = loan('7', 100000000, ds.map((d) => pay(d, 1000)));
    applyToWorkbook(wb, [l], []);
    const w2 = await roundTrip(wb);
    const ws = w2.getWorksheet('7');
    expect(totalCell(ws)).toEqual({ row: 2006, end: 2005 });
    expect(ws.getCell('D5').value.formula).toBe('SUM(E2-C2006)');
    const { loans } = parseWorkbook(w2);
    expect(loans[0].pays).toHaveLength(2000);
    expect(loans[0].pays.reduce((t: number, p: any) => t + p[1], 0)).toBe(2000000);
  });

  it('keeps other sheets, styles and user formulas untouched', async () => {
    const wb = new ExcelJS.Workbook();
    const sum = wb.addWorksheet('Summary');
    sum.getCell('A1').value = { formula: "SUM('101'!C106)", result: 0 };
    sum.getCell('A1').font = { bold: true, color: { argb: 'FFFF0000' } };
    applyToWorkbook(wb, [loan('101', 100000, [pay('2026-01-02', 1000)])], []);
    wb.getWorksheet('101').getCell('H20').value = { formula: 'C5*2', result: 20 };
    applyToWorkbook(wb, [loan('101', 100000, [pay('2026-01-02', 1000), pay('2026-01-03', 2000)])], []);
    expect(wb.calcProperties.fullCalcOnLoad).toBe(true);
    const w2 = await roundTrip(wb);
    expect(w2.getWorksheet('Summary').getCell('A1').value.formula).toBe("SUM('101'!C106)");
    expect(w2.getWorksheet('Summary').getCell('A1').font.color.argb).toBe('FFFF0000');
    expect(w2.getWorksheet('101').getCell('H20').value.formula).toBe('C5*2');
  });

  it('reports unreadable rows and rows outside the total instead of dropping them quietly', async () => {
    const wb = new ExcelJS.Workbook();
    applyToWorkbook(wb, [loan('5', 100000, [pay('2026-01-02', 1000)])], []);
    const ws = wb.getWorksheet('5');
    ws.getCell('B6').value = 'next week';
    ws.getCell('C6').value = 500;
    ws.getCell('B105').value = new Date(Date.UTC(2026, 0, 9));
    ws.getCell('C105').value = 700;
    ws.getCell('B7').value = new Date(Date.UTC(2026, 0, 8));
    ws.getCell('C7').value = 12.345;
    const { loans, warnings } = parseWorkbook(await roundTrip(wb));
    expect(warnings).toHaveLength(3);
    expect(warnings.join('\n')).toMatch(/row 6: could not read/);
    expect(warnings.join('\n')).toMatch(/row 7: amount 12.345 rounded/);
    expect(warnings.join('\n')).toMatch(/row 105: payment is outside Excel's total/);
    expect(loans[0].pays).toEqual([['2026-01-02', 100000 / 100], ['2026-01-08', 1235], ['2026-01-09', 70000]]);
  });

  it('skips non-loan sheets and loans without name, amount or date', async () => {
    const wb = new ExcelJS.Workbook();
    wb.addWorksheet('Notes').getCell('A1').value = 'hello';
    const ws = wb.addWorksheet('9');
    ws.getRow(1).values = ['No', 'Name', 'Work', 'Native', 'Amount', 'Date'];
    ws.getRow(2).values = [9, '', '', '', 'abc', ''];
    const r = parseWorkbook(wb);
    expect(r.loans).toEqual([]);
    expect(r.skipped).toEqual([
      'Notes: not a loan sheet (row 1 needs "No" and "Name" headers; it has: hello)',
      '9: missing name, amount or date (no name in row 2; loan amount "abc" is not a number; no loan date in row 2 and no payments to take it from)',
    ]);
    // Only the loan-looking sheet is flagged for the "not imported" banner.
    expect(r.missed).toEqual([{ sheet: '9', why: expect.stringMatching(/^missing name/) }]);
  });

  it('reads sheets whose headers are spelled differently (No., S.No, Customer Name, Amount (₹), Phone No)', async () => {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('326');
    ws.getRow(1).values = ['S.No', 'Customer Name', 'Occupation', 'Area', 'Amount (₹)', 'Loan Date', 'Phone No'];
    ws.getRow(2).values = [326, 'Test Borrower N', 'Shop', 'Sholai', 10000, '24/12/26', 9876543210];
    ws.getCell('B5').value = '25-Dec-26';
    ws.getCell('C5').value = 100;
    const r = parseWorkbook(await roundTrip(wb));
    expect(r.skipped).toEqual([]);
    expect(r.loans[0]).toMatchObject({ no: '326', name: 'Test Borrower N', work: 'Shop', native: 'Sholai', principal: 1000000, start: '2026-12-24', phone: '9876543210' });
    expect(r.loans[0].pays).toEqual([['2026-12-25', 10000]]);
    // Writing back keeps the same columns (no duplicate "Mobile" header added).
    applyToWorkbook(wb, [{ ...r.loans[0], pays: r.loans[0].pays.map(([d, a], i) => ({ id: 'p' + i, d, a, m: 'CASH', n: '', at: i, src: 'xl', v: null })) }], []);
    expect(ws.getCell('G1').value).toBe('Phone No');
    expect(ws.getCell('G2').value).toBe(9876543210);
  });

  it('reads a hand-made sheet with no header row by position', async () => {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('327');
    ws.getRow(2).values = [327, 'Test Borrower P', 'Shop', 'Sholai', 5000, '01/12/2026'];
    ws.getCell('B5').value = '02/12/2026';
    ws.getCell('C5').value = 100;
    // Not positional: row 1 is a title and row 2 holds the headers.
    const t = wb.addWorksheet('328');
    t.getCell('A1').value = 'Loan book';
    t.getRow(2).values = ['No', 'Name', 'Work', 'Native', 'Amount', 'Date'];
    const r = parseWorkbook(await roundTrip(wb));
    expect(r.loans.map((l) => [l.no, l.name, l.principal, l.start])).toEqual([['327', 'Test Borrower P', 500000, '2026-12-01']]);
    expect(r.missed.map((m) => m.sheet)).toEqual(['328']);
  });

  it('a header-less sheet is still read after the app has saved it', async () => {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('327');
    ws.getRow(2).values = [327, 'Test Borrower P', 'Shop', 'Sholai', 5000, '01/12/2026'];
    const first = parseWorkbook(wb).loans[0];
    applyToWorkbook(wb, [{ ...first, pays: [pay('2026-12-02', 10000)] }], []);
    const again = parseWorkbook(await roundTrip(wb));
    expect(again.skipped).toEqual([]);
    expect(again.loans[0]).toMatchObject({ no: '327', name: 'Test Borrower P', principal: 500000, start: '2026-12-01', pays: [['2026-12-02', 10000]] });
  });

  it('an exact header beats a look-alike to its left, so a save never overwrites the other column', async () => {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('5');
    ws.getRow(1).values = ['No', 'Name', 'Area', 'Native', 'Amount', 'Date'];
    ws.getRow(2).values = [5, 'Test Borrower Q', 'Route 7', 'Sholai', 5000, '01/12/2026'];
    const l = parseWorkbook(wb).loans[0];
    expect(l.native).toBe('Sholai');
    applyToWorkbook(wb, [{ ...l, pays: [] }], []);
    expect(ws.getCell('C2').value).toBe('Route 7');
    // The usual Mobile column is taken by the user's own "Interest": Mobile goes to the next free one.
    ws.getCell('G1').value = 'Interest';
    ws.getCell('G2').value = 250;
    for (const c of ['H1', 'I1', 'H2', 'I2']) ws.getCell(c).value = null;
    applyToWorkbook(wb, [{ ...l, phone: '9876543210', pays: [] }], []);
    expect(ws.getCell('G2').value).toBe(250);
    expect([ws.getCell('H1').value, ws.getCell('H2').value]).toEqual(['Mobile', 9876543210]);
  });

  const typed = (rows: [any, any][]) => {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('7');
    ws.getRow(1).values = ['No', 'Name', 'Work', 'Native', 'Amount', 'Date'];
    ws.getRow(2).values = [7, 'Test Borrower T', '', 'Sholai', 5000, '01/12/2026'];
    rows.forEach(([d, a], i) => {
      ws.getCell(5 + i, 2).value = d;
      ws.getCell(5 + i, 3).value = a;
    });
    return wb;
  };

  it('puts mistyped payment dates right from the rows around them, and lists each one', async () => {
    const wb = typed([['12/12/2026', 100], ['14/13/2026', 200], ['1512/2026', 100], ['16/12/2027', 50], ['17/12/2026', 100]]);
    const r = parseWorkbook(await roundTrip(wb), '2026-12-20');
    expect(r.loans[0].pays).toEqual([['2026-12-12', 10000], ['2026-12-14', 20000], ['2026-12-15', 10000], ['2026-12-16', 5000], ['2026-12-17', 10000]]);
    expect(r.fixes).toEqual([
      { id: 'V7', no: '7', row: 6, was: '14/13/2026', from: '', d: '2026-12-14', a: 20000 },
      { id: 'V7', no: '7', row: 7, was: '1512/2026', from: '', d: '2026-12-15', a: 10000 },
      { id: 'V7', no: '7', row: 8, was: '16/12/2027', from: '2027-12-16', d: '2026-12-16', a: 5000 },
    ]);
    expect(r.lost).toEqual([]);
  });

  it('saving a loan never erases notes or payment rows the app could not read', async () => {
    const wb = typed([['12/12/2026', 100], ['next week', 500], ['13/12/2026', 100], ['25 Days', 'Done']]);
    const r = parseWorkbook(wb, '2026-12-20');
    expect(r.lost).toEqual([{ no: '7', row: 6, d: 'next week', a: '500' }]);
    applyToWorkbook(wb, [{ ...r.loans[0], pays: [...r.loans[0].pays.map(([d, a]: any) => pay(d, a)), pay('2026-12-14', 10000), pay('2026-12-15', 10000)] }], []);
    const again = parseWorkbook(await roundTrip(wb), '2026-12-20');
    expect(again.loans[0].pays).toHaveLength(4);
    expect(again.lost.map((x: any) => [x.d, x.a])).toEqual([['next week', '500']]);
    const text = [9, 10, 11].map((i) => [wb.getWorksheet('7').getCell(i, 2).value, wb.getWorksheet('7').getCell(i, 3).value]);
    expect(text).toContainEqual(['25 Days', 'Done']);
  });

  it('reads a mobile number typed in G2 with no heading, and adds the heading on save', () => {
    const wb = typed([]);
    const ws = wb.getWorksheet('7');
    ws.getCell('G2').value = 9876543210;
    const l = parseWorkbook(wb).loans[0];
    expect(l.phone).toBe('9876543210');
    applyToWorkbook(wb, [{ ...l, pays: [] }], []);
    expect([ws.getCell('G1').value, ws.getCell('G2').value]).toEqual(['Mobile', 9876543210]);
  });

  it('flags a new loan sheet with no loan date and no payments', async () => {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('340');
    ws.getRow(1).values = ['No', 'Name', 'Work', 'Native', 'Amount', 'Date'];
    ws.getRow(2).values = [340, 'Test Borrower Z', '', '', 5000, ''];
    const r = parseWorkbook(await roundTrip(wb));
    expect(r.loans).toEqual([]);
    expect(r.missed).toEqual([{ sheet: '340', why: 'missing name, amount or date (no loan date in row 2 and no payments to take it from)' }]);
  });

  it('removes sheets of loans deleted in the app', () => {
    const wb = new ExcelJS.Workbook();
    applyToWorkbook(wb, [loan('1', 1000, []), loan('2', 1000, [])], []);
    applyToWorkbook(wb, [], ['V1']);
    expect(wb.worksheets.map((w: any) => w.name)).toEqual(['2']);
  });
});
