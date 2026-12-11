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
    expect(r.skipped).toEqual(['Notes: not a loan sheet', '9: missing name, amount or date']);
  });

  it('removes sheets of loans deleted in the app', () => {
    const wb = new ExcelJS.Workbook();
    applyToWorkbook(wb, [loan('1', 1000, []), loan('2', 1000, [])], []);
    applyToWorkbook(wb, [], ['V1']);
    expect(wb.worksheets.map((w: any) => w.name)).toEqual(['2']);
  });
});
