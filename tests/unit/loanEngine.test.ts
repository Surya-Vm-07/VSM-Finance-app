/**
 * Loan engine: schedules, allocation, DPD/grace and the passbook.
 * The passbook section cross-checks the pure engine against the real device
 * ledger repository so the two can never disagree about a balance.
 */
import { describe, expect, it } from 'vitest';
import {
  addDays, allocatePayments, buildPassbook, buildSchedule, dayOfWeek, loanPosition, LoanEngineError, sum, uuidv7,
  type EngineEntry, type IsoDate, type Minor, type ScheduleTerms, type Uuid,
} from '@vsm/shared';
import { openLocalDevice, seedLoan, today } from '../support/localDevice';

const m = (n: number) => n as Minor;
const d = (s: string) => s as IsoDate;

const flat = (over: Partial<ScheduleTerms> = {}): ScheduleTerms => ({
  frequency: 'DAILY',
  method: 'FLAT',
  principalMinor: m(2_000_000),
  interestMinor: m(0),
  installmentsCount: 100,
  firstDueDate: d('2026-08-03'), // Monday
  skipSundays: true,
  ...over,
});

/** Deterministic LCG so "random" cases are reproducible. */
function rng(seed: number) {
  let s = seed >>> 0;
  return (lo: number, hi: number) => {
    s = (Math.imul(s, 1_664_525) + 1_013_904_223) >>> 0;
    return lo + (s % (hi - lo + 1));
  };
}

const entry = (p: Partial<EngineEntry> & Pick<EngineEntry, 'amountMinor'>): EngineEntry => ({
  id: uuidv7(),
  kind: 'PAYMENT',
  direction: 'CREDIT',
  parentTxnId: null,
  valueDate: d('2026-08-03'),
  ...p,
});

describe('schedules: exact integer paise, no drift', () => {
  it('sums exactly to principal and interest across 100+ installments, for 300 random loans', () => {
    const r = rng(42);
    for (let k = 0; k < 300; k++) {
      const n = r(100, 1200);
      const P = m(r(100_000, 500_000_000));
      const I = m(r(0, 90_000_000));
      const s = buildSchedule(flat({ principalMinor: P, interestMinor: I, installmentsCount: n }));
      expect(s).toHaveLength(n);
      expect(sum(s.map((x) => x.principalMinor))).toBe(P);
      expect(sum(s.map((x) => x.interestMinor))).toBe(I);
      expect(sum(s.map((x) => x.amountMinor))).toBe(P + I);
      for (const x of s) {
        expect(Number.isSafeInteger(x.amountMinor)).toBe(true);
        expect(x.principalMinor + x.interestMinor).toBe(x.amountMinor);
        expect(x.interestMinor).toBeGreaterThanOrEqual(0);
        expect(x.principalMinor).toBeGreaterThanOrEqual(0);
      }
      const amounts = s.map((x) => x.amountMinor);
      expect(Math.max(...amounts) - Math.min(...amounts)).toBeLessThanOrEqual(1);
    }
  });

  it('beats the float approach: 1/3 splits stay exact where floats drift', () => {
    const P = m(100_000_00); // ₹1,00,000
    const I = m(33_333_33);
    const n = 365;
    let floatTotal = 0;
    for (let i = 0; i < n; i++) floatTotal += (P + I) / 100 / n; // what naive code does in rupees
    expect(floatTotal).not.toBe((P + I) / 100); // proves the trap is real
    const s = buildSchedule(flat({ principalMinor: P, interestMinor: I, installmentsCount: n }));
    expect(sum(s.map((x) => x.amountMinor))).toBe(P + I);
  });

  it('spreads interest in proportion to each installment (cumulative method)', () => {
    const s = buildSchedule(flat({ principalMinor: m(1_000_000), interestMinor: m(200_000), installmentsCount: 120 }));
    for (const x of s) {
      // interest is 1/6 of every installment, within 1 paisa
      expect(Math.abs(x.interestMinor * 6 - x.amountMinor)).toBeLessThanOrEqual(6);
    }
  });

  it('daily: never due on a Sunday when skipping, strictly increasing', () => {
    const s = buildSchedule(flat({ firstDueDate: d('2026-08-02') })); // a Sunday
    expect(s[0]!.dueDate).toBe('2026-08-03');
    for (let i = 0; i < s.length; i++) {
      expect(dayOfWeek(s[i]!.dueDate)).not.toBe(0);
      if (i > 0) expect(s[i]!.dueDate > s[i - 1]!.dueDate).toBe(true);
    }
    // 100 collection days skipping Sundays span 116 calendar days
    expect(s[99]!.dueDate).toBe(addDays(d('2026-08-03'), 115));
  });

  it('daily without Sunday skipping uses consecutive days', () => {
    const s = buildSchedule(flat({ skipSundays: false, installmentsCount: 10 }));
    expect(s.map((x) => x.dueDate)).toEqual(Array.from({ length: 10 }, (_, i) => addDays(d('2026-08-03'), i)));
  });

  it('weekly: every 7 days for 104 weeks', () => {
    const s = buildSchedule(flat({ frequency: 'WEEKLY', installmentsCount: 104, firstDueDate: d('2026-08-05') }));
    for (let i = 1; i < s.length; i++) expect(s[i]!.dueDate).toBe(addDays(s[i - 1]!.dueDate, 7));
    expect(sum(s.map((x) => x.amountMinor))).toBe(2_000_000);
  });

  it('monthly: anchored to the first due date, clamped at month end, no cumulative slide', () => {
    const s = buildSchedule(flat({ frequency: 'MONTHLY', installmentsCount: 14, firstDueDate: d('2027-01-31'), skipSundays: false }));
    expect(s.slice(0, 4).map((x) => x.dueDate)).toEqual(['2027-01-31', '2027-02-28', '2027-03-31', '2027-04-30']);
    expect(s[13]!.dueDate).toBe('2028-02-29'); // leap year
  });

  it('interest-only: interest every period, all principal in the last', () => {
    const s = buildSchedule(
      flat({ frequency: 'MONTHLY', method: 'INTEREST_ONLY', installmentsCount: 120, principalMinor: m(50_000_000), interestMinor: m(36_000_001) }),
    );
    expect(s.slice(0, -1).every((x) => x.principalMinor === 0)).toBe(true);
    expect(s[119]!.principalMinor).toBe(50_000_000);
    expect(sum(s.map((x) => x.interestMinor))).toBe(36_000_001);
    const ints = s.map((x) => x.interestMinor);
    expect(Math.max(...ints) - Math.min(...ints)).toBeLessThanOrEqual(1);
  });

  it('bullet: one installment of principal + interest', () => {
    const s = buildSchedule(flat({ frequency: 'BULLET', installmentsCount: 1, interestMinor: m(240_000) }));
    expect(s).toEqual([{ no: 1, dueDate: '2026-08-03', principalMinor: 2_000_000, interestMinor: 240_000, amountMinor: 2_240_000 }]);
    expect(() => buildSchedule(flat({ frequency: 'BULLET', installmentsCount: 2 }))).toThrow(LoanEngineError);
  });

  it('fixed installment (the prototype card): last installment absorbs the remainder', () => {
    const exact = buildSchedule(flat({ installmentMinor: m(20_000) }));
    expect(exact.every((x) => x.amountMinor === 20_000)).toBe(true);
    const odd = buildSchedule(flat({ principalMinor: m(2_000_050), installmentMinor: m(20_000) }));
    expect(odd[99]!.amountMinor).toBe(20_050);
    expect(() => buildSchedule(flat({ installmentMinor: m(25_000) }))).toThrow(/before the last/);
    expect(() => buildSchedule(flat({ installmentMinor: m(5_000) }))).toThrow(/do not cover/);
  });

  it('rejects nonsense terms', () => {
    expect(() => buildSchedule(flat({ principalMinor: m(0) }))).toThrow(LoanEngineError);
    expect(() => buildSchedule(flat({ interestMinor: m(-1) }))).toThrow(LoanEngineError);
    expect(() => buildSchedule(flat({ installmentsCount: 0 }))).toThrow(LoanEngineError);
    expect(() => buildSchedule(flat({ installmentsCount: 1.5 }))).toThrow(LoanEngineError);
    expect(() => buildSchedule(flat({ method: 'INTEREST_ONLY', installmentMinor: m(100) }))).toThrow(LoanEngineError);
  });
});

describe('payment allocation', () => {
  const sched = buildSchedule(flat({ principalMinor: m(100_000), interestMinor: m(20_000), installmentsCount: 10 }));
  // each installment: 12,000 = 10,000 principal + 2,000 interest

  it('a partial payment clears interest before principal', () => {
    const a = allocatePayments(sched, [entry({ amountMinor: m(1_500) })]);
    expect(a.installments[0]).toMatchObject({ interestPaidMinor: 1_500, principalPaidMinor: 0, state: 'PARTIAL', remainingMinor: 10_500 });
    const b = allocatePayments(sched, [entry({ amountMinor: m(5_000) })]);
    expect(b.installments[0]).toMatchObject({ interestPaidMinor: 2_000, principalPaidMinor: 3_000, state: 'PARTIAL' });
  });

  it('fills installments oldest first and never creates or loses a paisa', () => {
    const r = rng(7);
    for (let k = 0; k < 200; k++) {
      const pays = Array.from({ length: r(1, 15) }, () => entry({ amountMinor: m(r(1, 20_000)) }));
      const a = allocatePayments(sched, pays);
      const allocated = sum(a.installments.map((x) => x.paidMinor));
      expect(allocated + a.advanceMinor + a.chargesPaidMinor).toBe(sum(pays.map((p) => p.amountMinor)));
      const states = a.installments.map((x) => x.state);
      const firstNotPaid = states.findIndex((s) => s !== 'PAID');
      if (firstNotPaid >= 0) expect(states.slice(firstNotPaid + 1).every((s) => s === 'UNPAID')).toBe(true);
    }
  });

  it('pays penalties first, honours waivers, ignores reversed payments', () => {
    const p1 = entry({ amountMinor: m(12_000) });
    const a = allocatePayments(sched, [
      entry({ kind: 'ADJUSTMENT', direction: 'DEBIT', amountMinor: m(500) }), // late fee
      p1,
      entry({ kind: 'REVERSAL', direction: 'DEBIT', amountMinor: m(12_000), parentTxnId: p1.id }),
      entry({ amountMinor: m(12_500) }),
      entry({ kind: 'ADJUSTMENT', direction: 'CREDIT', amountMinor: m(1_000) }), // waiver
    ]);
    expect(a.chargesMinor).toBe(500);
    expect(a.chargesPaidMinor).toBe(500);
    expect(a.creditsMinor).toBe(13_500);
    expect(a.installments[0]!.state).toBe('PAID');
    expect(a.installments[1]!.paidMinor).toBe(1_000);
  });
});

describe('delinquency: DPD and grace', () => {
  // Daily ₹200 card from Mon 2026-08-03, Sundays skipped, 3 grace days.
  const sched = buildSchedule(flat({ installmentMinor: m(20_000) }));
  const pay = (amount: number, on = '2026-08-03') => entry({ amountMinor: m(amount), valueDate: d(on) });

  it('due today is collectable, not late', () => {
    const p = loanPosition(sched, [], d('2026-08-03'), 3);
    expect(p).toMatchObject({ dpd: 0, overdueMinor: 0, dueToDateMinor: 20_000, status: 'CURRENT', missedInstallments: 0 });
    expect(p.nextDue).toEqual({ no: 1, dueDate: '2026-08-03', remainingMinor: 20_000 });
  });

  it('counts calendar days from the oldest unpaid due date and moves CURRENT → GRACE → OVERDUE', () => {
    const paid3 = [pay(60_000)]; // covers Mon, Tue, Wed
    expect(loanPosition(sched, paid3, d('2026-08-06'), 3)).toMatchObject({ dpd: 0, status: 'CURRENT' }); // Thu due today
    expect(loanPosition(sched, paid3, d('2026-08-07'), 3)).toMatchObject({ dpd: 1, status: 'GRACE', overdueMinor: 20_000 });
    expect(loanPosition(sched, paid3, d('2026-08-09'), 3)).toMatchObject({ dpd: 3, status: 'GRACE' }); // Sunday, nothing new due
    const late = loanPosition(sched, paid3, d('2026-08-10'), 3);
    expect(late).toMatchObject({ dpd: 4, status: 'OVERDUE', missedInstallments: 3, overdueMinor: 60_000 });
  });

  it('a partial payment keeps the installment late; payments after asOf are ignored', () => {
    const p = loanPosition(sched, [pay(15_000), pay(100_000, '2026-08-20')], d('2026-08-05'), 0);
    expect(p).toMatchObject({ dpd: 2, status: 'OVERDUE', overdueMinor: 25_000, paidMinor: 15_000 });
  });

  it('a reversed payment re-opens the arrears', () => {
    const p1 = pay(60_000);
    const rev = entry({ kind: 'REVERSAL', direction: 'DEBIT', amountMinor: m(60_000), parentTxnId: p1.id, valueDate: d('2026-08-05') });
    expect(loanPosition(sched, [p1, rev], d('2026-08-06'), 0)).toMatchObject({ dpd: 3, overdueMinor: 60_000, paidMinor: 0 });
  });

  it('a fully paid loan is CLOSED and an overpayment becomes an advance', () => {
    const p = loanPosition(sched, [pay(2_000_000 + 700)], d('2026-08-03'), 0);
    expect(p).toMatchObject({ status: 'CLOSED', outstandingMinor: 0, advanceMinor: 700, nextDue: null });
  });
});

describe('passbook running balance', () => {
  it('runs exactly over 150 synthetic entries with reversals and charges', () => {
    const r = rng(99);
    const opening = m(2_000_000);
    const entries: EngineEntry[] = [];
    let expected = 2_000_000;
    for (let i = 0; i < 150; i++) {
      const roll = r(1, 20);
      if (roll === 1 && entries.length > 0) {
        const target = entries.find((e) => e.kind === 'PAYMENT' && !entries.some((x) => x.parentTxnId === e.id));
        if (target) {
          entries.push(entry({ kind: 'REVERSAL', direction: 'DEBIT', amountMinor: target.amountMinor, parentTxnId: target.id }));
          expected += target.amountMinor;
          continue;
        }
      }
      if (roll === 2) {
        entries.push(entry({ kind: 'ADJUSTMENT', direction: 'DEBIT', amountMinor: m(500) }));
        expected += 500;
        continue;
      }
      const amt = r(100, 20_000);
      entries.push(entry({ amountMinor: m(amt) }));
      expected -= amt;
    }
    const book = buildPassbook(opening, entries);
    expect(book).toHaveLength(150);
    expect(book[149]!.balanceMinor).toBe(expected);
    let bal = 2_000_000;
    for (const row of book) {
      bal = bal - row.creditMinor + row.debitMinor;
      expect(row.balanceMinor).toBe(bal);
    }
    const reversedIds = new Set(entries.filter((e) => e.kind === 'REVERSAL').map((e) => e.parentTxnId));
    expect(book.filter((b) => b.reversed).map((b) => b.entryId).sort()).toEqual([...reversedIds].sort());
  });

  it('agrees with the device ledger repository to the paisa', async () => {
    const dev = await openLocalDevice();
    const org = uuidv7() as Uuid;
    const branch = uuidv7() as Uuid;
    const owner = uuidv7() as Uuid;
    const device = uuidv7() as Uuid;
    const ctx = dev.ctx(owner, 'OWNER', org, device);
    const { loanId } = await seedLoan(dev, { orgId: org, branchId: branch, createdBy: owner, deviceId: device, interestMinor: 400_000 });
    const r = rng(3);
    const ids: Uuid[] = [];
    for (let i = 0; i < 30; i++) {
      ids.push((await dev.ledger.recordPayment(ctx, { loanId, amountMinor: m(r(1_000, 30_000)), mode: 'CASH', valueDate: today() })).id);
    }
    await dev.ledger.reverse(ctx, { parentId: ids[4]!, reason: 'Wrong loan' });
    await dev.ledger.adjust(ctx, { loanId, direction: 'DEBIT', amountMinor: m(5_000), valueDate: today(), reason: 'Late fee' });
    await dev.ledger.adjust(ctx, { loanId, direction: 'CREDIT', amountMinor: m(2_000), valueDate: today(), reason: 'Festival waiver' });

    const entries = await dev.ledger.listByLoan(loanId);
    const book = buildPassbook(m(2_400_000), entries);
    const repoOutstanding = await dev.ledger.outstanding(loanId);
    expect(book[book.length - 1]!.balanceMinor).toBe(repoOutstanding);

    const sched = buildSchedule(flat({ principalMinor: m(2_000_000), interestMinor: m(400_000), firstDueDate: d('2026-08-01') }));
    expect(loanPosition(sched, entries, today(), 3).outstandingMinor).toBe(repoOutstanding);
    await dev.close();
  });
});
