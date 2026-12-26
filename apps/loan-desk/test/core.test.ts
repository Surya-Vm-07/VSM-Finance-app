import { describe, expect, it } from 'vitest';
import { formatINR, toPaise, toRupeeText, sumPaise } from '../src/core/money.js';
import { addDays, collectionDays, daysBetween, isISODate, repairDate, toISODate, weekday } from '../src/core/dates.js';
import { addPayment, calc, checkPayment, dayStats, multiLoans, series, severity, usualAmount, voidPayment } from '../src/core/model.js';
import { addNewLoans, applyDateFixes, isDirty, mergeLoan, planSync, sameBook } from '../src/core/merge.js';
import { reconcile } from '../src/core/integrity.js';
import { cleanState } from '../src/core/state.js';

const T = '2026-12-11'; // a Friday
const opts = { today: T, skipSun: true, gap: 3 };
let n = 0;
const pay = (d: string, a: number, extra: object = {}) => ({ id: `p${++n}`, d, a, m: 'CASH', n: '', at: n, src: 'app', v: null, ...extra });
const loan = (no: string, principal: number, start: string, pays: any[] = [], extra: object = {}) => ({
  id: `V${no}`, sheet: no, no, name: `Borrower ${no}`, work: '', native: 'Tiruvarur', address: '', phone: '', notes: '', principal, start, pays, ...extra,
});

describe('money: integer paise', () => {
  it('parses typed and Excel amounts without float multiplication', () => {
    expect(toPaise('1,25,000')).toBe(12500000);
    expect(toPaise('₹ 1250.5')).toBe(125050);
    expect(toPaise(0.1 + 0.2)).toBe(30); // 0.30000000000000004 is still 30 paise
    expect(toPaise(1150.1)).toBe(115010);
    expect(toPaise('12.345')).toBeNull();
    expect(toPaise('abc')).toBeNull();
    expect(toPaise(Number.NaN)).toBeNull();
    expect(toPaise(Infinity)).toBeNull();
    expect(toPaise('')).toBeNull();
    expect(toPaise(1e20)).toBeNull();
  });
  it('formats with Indian grouping everywhere', () => {
    expect(formatINR(70800000)).toBe('₹7,08,000');
    expect(formatINR(12345)).toBe('₹123.45');
    expect(formatINR(-50000)).toBe('−₹500');
    expect(formatINR(1234567800)).toBe('₹1,23,45,678');
    expect(formatINR(1000000, { compact: true })).toBe('₹10k');
    expect(formatINR(25000000, { compact: true })).toBe('₹2.5L');
    expect(formatINR(95000, { compact: true })).toBe('₹950');
    expect(formatINR(Number.NaN)).toBe('₹—');
    expect(toRupeeText(125050)).toBe('1250.50');
    expect(toRupeeText(500000)).toBe('5000');
  });
  it('sums 10,000 ten-paise payments exactly', () => {
    expect(sumPaise(Array(10000).fill(10))).toBe(100000);
  });
});

describe('dates: UTC day arithmetic', () => {
  it('validates real calendar dates only', () => {
    expect(isISODate('2026-02-29')).toBe(false);
    expect(isISODate('2028-02-29')).toBe(true);
    expect(toISODate('05/12/2026')).toBe('2026-12-05');
    expect(toISODate(new Date(Date.UTC(2026, 11, 5)))).toBe('2026-12-05');
    expect(toISODate(46000)).toBe('2025-12-09');
    expect(toISODate('31/02/2026')).toBe('');
    // Repairs keep the day typed and must fit between the neighbours; any doubt gives ''.
    const T = '2026-12-26';
    expect(repairDate('31/11/2026', '2026-10-30', '2026-11-02', T)).toBe('2026-10-31');
    expect(repairDate('0612/2026', '2026-12-04', '2026-12-07', T)).toBe('2026-12-06');
    expect(repairDate('5026-12-09', '2026-12-08', '', T)).toBe('2026-12-09');
    expect(repairDate('05/01/2062', '2026-12-31', '2027-01-08', '2027-02-01')).toBe('2027-01-05');
    expect(repairDate('20/13/2026', '2026-12-12', '2026-12-15', T)).toBe(''); // the 20th does not fit
    expect(repairDate('15/13/2026', '2026-10-10', '2026-12-20', T)).toBe(''); // October or December?
    expect(repairDate('28/12/2027', '2026-12-20', '', T)).toBe(''); // would still be in the future
    expect(repairDate('next week', '2026-12-12', '2026-12-15', T)).toBe('');
    expect(repairDate('14/13/2026', '', '', T)).toBe('');
    // Typed forms seen in real books: two-digit years, month names, a serial stored as text.
    expect(toISODate('24/12/26')).toBe('2026-12-24');
    expect(toISODate('24.12.26')).toBe('2026-12-24');
    expect(toISODate('24-Dec-26')).toBe('2026-12-24');
    expect(toISODate('24 December 2026')).toBe('2026-12-24');
    expect(toISODate('3rd Sept 2026')).toBe('2026-09-03');
    expect(toISODate('Dec 24, 2026')).toBe('2026-12-24');
    expect(toISODate('46000')).toBe('2025-12-09');
    expect(toISODate('24 Dex 2026')).toBe('');
    expect(toISODate('24/12/2026x')).toBe('2026-12-24');
    expect(toISODate('1/2/345')).toBe('');
    expect(toISODate(new Date('nope'))).toBe('');
  });
  it('counts collection days, skipping Sundays', () => {
    expect(weekday('2026-12-13')).toBe(0);
    expect(daysBetween('2026-12-11', '2026-12-01')).toBe(10);
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(collectionDays('2026-12-11', '2026-12-14', true)).toBe(2); // Sat, (Sun), Mon
    expect(collectionDays('2026-12-11', '2026-12-14', false)).toBe(3);
    expect(collectionDays('2026-12-11', '2026-12-11', true)).toBe(0);
    // brute force against a day-by-day count
    for (let k = 0; k < 60; k++) {
      let c = 0;
      for (let i = 1; i <= k; i++) if (weekday(addDays('2026-11-01', i)) !== 0) c++;
      expect(collectionDays('2026-11-01', addDays('2026-11-01', k), true)).toBe(c);
    }
  });
});

describe('model', () => {
  it('computes balance, usual amount, days missed and severity', () => {
    const l = loan('1', 2000000, '2026-11-01', [pay('2026-11-02', 50000), pay('2026-11-03', 50000), pay('2026-11-04', 100000), pay('2026-11-05', 50000, { v: { at: 1, r: 'typo' } })]);
    const c = calc(l, opts);
    expect(c.paid).toBe(200000);
    expect(c.out).toBe(1800000);
    expect(c.usual).toBe(50000);
    expect(c.last).toBe('2026-11-04');
    expect(c.missed).toBe(collectionDays('2026-11-04', T, true));
    expect(c.sev).toBe('mid');
    expect(c.rows[3]!.bal).toBe(1800000); // voided row does not move the balance
    expect([severity(0), severity(14), severity(15), severity(45), severity(46)]).toEqual(['none', 'low', 'mid', 'mid', 'high']);
  });
  it('usual amount falls back to 1% and is capped at the balance', () => {
    expect(usualAmount(loan('2', 1000000, T), 1000000)).toBe(10000);
    expect(usualAmount(loan('3', 1000000, T, [pay(T, 50000)]), 20000)).toBe(20000);
  });
  it('guards overpayment, same-day duplicates, future dates and closed loans', () => {
    const l = loan('4', 100000, '2026-12-01', [pay('2026-12-10', 60000)]);
    expect(checkPayment(l, T, 50000, T).warnings.map((w: any) => w.code)).toEqual(['OVERPAY']);
    expect(checkPayment(l, '2026-12-10', 10000, T).warnings.map((w: any) => w.code)).toEqual(['DUPLICATE']);
    expect(checkPayment(l, '2026-12-12', 10000, T).errors[0].code).toBe('FUTURE');
    expect(checkPayment(l, T, 0, T).errors[0].code).toBe('AMOUNT');
    addPayment(l, { d: T, a: 40000, m: 'UPI', n: 'gpay' }, 5);
    expect(checkPayment(l, T, 100, T).errors[0].code).toBe('CLOSED');
  });
  it('voids instead of deleting, and a void cannot be voided twice', () => {
    const l = loan('5', 100000, '2026-12-01', [pay('2026-12-10', 60000)]);
    const id = l.pays[0].id;
    expect(voidPayment(l, id, 'wrong loan', 9)!.v).toEqual({ at: 9, r: 'wrong loan' });
    expect(voidPayment(l, id, 'again', 10)).toBeNull();
    expect(l.pays).toHaveLength(1);
    expect(calc(l, opts).paid).toBe(0);
  });
  it('day stats: expected uses what was owed that morning; Sunday expects nothing', () => {
    const a = loan('6', 100000, '2026-12-01', [pay('2026-12-10', 10000), pay('2026-12-11', 10000)]);
    const b = loan('7', 30000, '2026-12-01', [pay('2026-12-10', 25000)]); // owes 5,000 paise on the 11th
    const c = loan('8', 30000, '2026-12-20'); // not started yet
    const s = dayStats([a, b, c], T, opts);
    expect(s).toMatchObject({ collected: 10000, expected: 10000 + 5000, active: 2, paidLoans: 1, payments: 1 });
    expect(dayStats([a, b], '2026-12-13', opts).expected).toBe(0);
    const ser = series([a, b], ['2026-12-10', '2026-12-11']);
    expect(ser).toEqual([{ d: '2026-12-10', amt: 35000, loans: 2 }, { d: '2026-12-11', amt: 10000, loans: 1 }]);
  });
  it('groups multiple active loans of the same borrower, not namesakes with other phones', () => {
    const mk = (no: string, name: string, phone: string, out: number) => ({ l: { ...loan(no, out, T), name, phone }, c: { closed: false, out } });
    const g = multiLoans([mk('302', 'Test Borrower M', '9876543210', 100), mk('301', ' test borrower m ', '', 50), mk('200', 'Ravi', '9000000001', 1), mk('201', 'Ravi', '9000000002', 1)]);
    expect(g.get('V302')).toEqual({ ids: ['V302', 'V301'], out: 150 });
    expect(g.has('V200')).toBe(false);
  });
});

describe('merge with Excel', () => {
  const base = (l: any, pairs: [string, number][]) => ({ ...l, pays: pairs });
  it('takes Excel additions, keeps app additions, and flags Excel removals for review', () => {
    const L = loan('9', 100000, '2026-12-01', [pay('2026-12-02', 1000), pay('2026-12-03', 1000), pay('2026-12-04', 2000)]);
    const B = base(L, [['2026-12-02', 1000], ['2026-12-03', 1000]]);
    const N = base(L, [['2026-12-02', 1000], ['2026-12-05', 3000]]); // Excel removed the 3rd, added the 5th
    const ask = mergeLoan(B, L, N, 'app', 7);
    expect(ask.added.map((p: any) => p.d)).toEqual(['2026-12-05']);
    expect(ask.removed.map((p: any) => p.d)).toEqual(['2026-12-03']);
    expect(ask.loan.pays.filter((p: any) => !p.v).map((p: any) => p.d)).toEqual(['2026-12-02', '2026-12-03', '2026-12-04', '2026-12-05']);
    const take = mergeLoan(B, L, N, 'excel', 7);
    const v = take.loan.pays.find((p: any) => p.d === '2026-12-03');
    expect(v.v).toEqual({ at: 7, r: 'Removed in Excel' }); // voided, still on record
    expect(L.pays).toHaveLength(3); // input untouched
  });
  it('detects field conflicts and resolves by policy', () => {
    const L = loan('10', 100000, '2026-12-01', [], { name: 'App Name', phone: '9876543210' });
    const B = base({ ...L, name: 'Old', phone: '9876543210' }, []);
    const N = base({ ...L, name: 'Excel Name', phone: '9123456789' }, []);
    const r = mergeLoan(B, L, N, 'app', 1);
    expect(r.conflicts).toEqual([{ f: 'name', app: 'App Name', excel: 'Excel Name' }]);
    expect(r.loan.name).toBe('App Name');
    expect(r.loan.phone).toBe('9123456789'); // only Excel changed it
    expect(mergeLoan(B, L, N, 'excel', 1).loan.name).toBe('Excel Name');
  });
  it('a sheet deleted in Excel never silently deletes the loan', () => {
    const L = loan('11', 100000, '2026-12-01', [pay('2026-12-02', 1000)]);
    const st = { loans: [L], base: { V11: base(L, [['2026-12-02', 1000]]) }, del: [] };
    const keep = planSync(st, [], 'app', 1);
    expect(keep.review).toBe(true);
    expect(keep.report.removedSheets).toEqual([{ id: 'V11', no: '11', name: 'Borrower 11', live: 1 }]);
    expect(keep.loans).toHaveLength(1);
    expect(isDirty(keep.loans[0], keep.base.V11)).toBe(true); // will be written back
    expect(planSync(st, [], 'excel', 1).loans).toHaveLength(0);
  });
  it('tells a newer copy of the same book from a different book', () => {
    const mk = (no: string, name: string, amt = 100000, start = '2026-12-01') => loan(no, amt, start, [], { name });
    const st = (ls: any[]) => ({ loans: ls, base: Object.fromEntries(ls.map((l) => [l.id, base(l, [])])), del: [] });
    const A = st([mk('101', 'Test A'), mk('102', 'Test B'), mk('103', 'Test C')]);
    expect(sameBook(A, [mk('101', ' test  a '), mk('102', 'Test B'), mk('103', 'Renamed'), mk('104', 'New')])).toBe(true);
    expect(sameBook(A, [mk('101', 'X', 7, '2026-01-01'), mk('102', 'Y', 7, '2026-01-01'), mk('103', 'Test C')])).toBe(false);
    expect(sameBook(A, [mk('900', 'Test A')])).toBe(false); // no sheet in common
    expect(sameBook(st([]), [mk('101', 'X')])).toBe(true);
    // Loans added only in the app: fine beside a file, unless the file uses the same number.
    const own = { loans: [mk('201', 'Mine')], base: {}, del: [] };
    expect([sameBook(own, [mk('101', 'X')]), sameBook(own, [mk('201', 'X')])]).toEqual([true, false]);
  });
  it('a corrected date moves the payment the app already has, so nothing looks removed', () => {
    const L = loan('14', 100000, '2026-12-01', [pay('2026-12-07', 1000), pay('2027-12-08', 500)]);
    const st = { loans: [L], base: { V14: base(L, [['2026-12-07', 1000], ['2027-12-08', 500]]) }, del: [] };
    const N = base(L, [['2026-12-07', 1000], ['2026-12-08', 500]]);
    expect(planSync(st, [N], 'excel', 1).review).toBe(true); // what used to happen
    const r = applyDateFixes(st, [{ id: 'V14', from: '2027-12-08', d: '2026-12-08', a: 500 }]);
    const p = planSync({ ...st, ...r }, [N], 'excel', 1);
    expect([p.review, p.report.newPays, p.loans[0].pays.length]).toEqual([false, 0, 2]);
    expect(L.pays[1].d).toBe('2027-12-08'); // input untouched
  });
  it('a loan that is only in Excel does not wait for a decision about another loan', () => {
    const A = loan('11', 100000, '2026-12-01', [pay('2026-12-02', 1000)]);
    const st = { loans: [A], base: { V11: base(A, [['2026-12-02', 1000]]) }, del: ['V13'] };
    const inc = [base(A, []), base(loan('12', 100000, '2026-12-01', []), []), base(loan('13', 100000, '2026-12-01', []), [])];
    const plan = planSync(st, inc, 'excel', 1);
    expect(plan.review).toBe(true);
    expect(plan.report.deletedHere).toEqual(['13']);
    const r = addNewLoans(st, plan);
    expect(r.loans.map((l: any) => l.no)).toEqual(['11', '12']);
    expect(r.loans[0]).toBe(A); // the loan in question is untouched
    expect(isDirty(r.loans[1], r.base.V12)).toBe(false);
    // Deciding later still sees the same question, and does not add the loan twice.
    const again = planSync({ ...st, ...r }, inc, 'app', 2);
    expect([again.review, again.report.addedLoans, again.loans.length]).toEqual([true, [], 2]);
  });
  it('first link with no base takes the union and asks nothing', () => {
    const L = loan('12', 100000, '2026-12-01', [pay('2026-12-02', 1000)]);
    const N = base(L, [['2026-12-02', 1000], ['2026-12-03', 1000]]);
    const p = planSync({ loans: [L], base: {}, del: [] }, [N], 'excel', 1);
    expect(p.review).toBe(false);
    expect(p.loans[0].pays.map((x: any) => x.d)).toEqual(['2026-12-02', '2026-12-03']);
    expect(p.loans[0].pays[0].m).toBe('CASH'); // the app's record (with its mode) is kept
  });
});

describe('integrity', () => {
  it('reconciles totals and reports bad data', () => {
    const good = loan('13', 100000, '2026-12-01', [pay('2026-12-02', 30000)]);
    const over = loan('14', 10000, '2026-12-01', [pay('2026-12-02', 15000), pay('2026-12-02', 1000)]);
    const r = reconcile([good, over], T);
    expect(r.totals).toEqual({ lent: 110000, collected: 46000, outstanding: 70000, overpaid: 6000 });
    expect(r.ok).toBe(true);
    expect(r.issues.map((i: any) => i.code).sort()).toEqual(['OVERPAID', 'SAME_DAY']);
    const bad = loan('13', Number.NaN, 'x', [pay('2026-13-01', 1.5)]);
    const r2 = reconcile([good, bad], T);
    expect(r2.ok).toBe(false);
    expect(r2.issues.map((i: any) => i.code)).toEqual(expect.arrayContaining(['DUP_NO', 'BAD_AMOUNT', 'BAD_DATE', 'NAN']));
  });
  it('flags an Excel balance that disagrees with the payments', () => {
    const l = loan('15', 100000, '2026-12-01', [pay('2026-12-02', 30000)], { xlBal: 80000 });
    expect(reconcile([l], T).issues[0].code).toBe('XL_BALANCE');
  });
});

describe('state migration v2 → v3', () => {
  it('converts rupee floats to paise and pairs to records, and rejects junk', () => {
    const v2 = {
      v: 2,
      loans: [
        { id: 'V1', no: '1', name: 'A', principal: 20000, start: '2026-11-01', pays: [['2026-11-02', 500], ['2026-11-03', 250.5], ['bad', 5], ['2026-11-04', -1]] },
        { id: 'X', name: 'no id' },
      ],
      base: { V1: { id: 'V1', no: '1', name: 'A', principal: 20000, start: '2026-11-01', pays: [['2026-11-02', 500]] } },
      audit: [{ t: '2026-11-02 10:00', m: 'Payment' }],
      settings: { gap: 999, tpl: '<b>x</b>' },
    };
    const s = cleanState(v2)!;
    expect(s.v).toBe(3);
    expect(s.loans).toHaveLength(1);
    expect(s.loans[0].principal).toBe(2000000);
    expect(s.loans[0].pays.map((p: any) => p.a)).toEqual([50000, 25050]);
    expect(s.base.V1.pays).toEqual([['2026-11-02', 50000]]);
    expect(s.legacyAudit).toHaveLength(1);
    expect(s.settings.gap).toBe(60);
    expect(cleanState({ nope: 1 })).toBeNull();
    // round trip is stable
    expect(cleanState(JSON.parse(JSON.stringify(s)))!.loans).toEqual(s.loans);
  });
});
