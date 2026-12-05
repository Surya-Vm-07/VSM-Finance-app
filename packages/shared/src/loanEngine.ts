/**
 * Loan engine: repayment schedules, payment allocation, delinquency (DPD) and
 * the passbook. Pure functions over integer paise; no floats, no I/O.
 *
 * Invariants (all covered by tests/unit/loanEngine.test.ts):
 *  - Σ installment.principal === principal and Σ installment.interest === interest,
 *    exactly, for any installment count.
 *  - Allocation never creates or loses a paisa: Σ allocated + advance === credits.
 *  - Passbook closing balance === principal + interest + Σ outstandingEffect(entries).
 */
import type { Direction, LedgerKind, LoanFrequency } from './domain';
import { outstandingEffect } from './domain';
import type { Uuid } from './ids';
import { add, allocate, mulDiv, sub, ZERO, type Minor } from './money';
import { addDays, addMonths, daysBetween, dayOfWeek, type IsoDate } from './time';

/**
 * FLAT           principal + flat interest spread over every installment
 *                (the prototype's daily card model).
 * INTEREST_ONLY  each installment carries only interest; the full principal
 *                falls due with the last installment.
 */
export const REPAYMENT_METHODS = ['FLAT', 'INTEREST_ONLY'] as const;
export type RepaymentMethod = (typeof REPAYMENT_METHODS)[number];

export const MAX_INSTALLMENTS = 3660;

export interface ScheduleTerms {
  frequency: LoanFrequency;
  method: RepaymentMethod;
  principalMinor: Minor;
  /** Total flat interest/charges for the whole term. */
  interestMinor: Minor;
  installmentsCount: number;
  firstDueDate: IsoDate;
  /** Move dues that land on a Sunday to Monday; daily cards skip Sundays entirely. */
  skipSundays: boolean;
  /**
   * FLAT only: fixed installment amount (e.g. ₹200/day). All installments but
   * the last are exactly this; the last absorbs the remainder. When omitted
   * the total is split evenly (amounts differ by at most 1 paisa).
   */
  installmentMinor?: Minor;
}

export interface Installment {
  /** 1-based. */
  no: number;
  dueDate: IsoDate;
  principalMinor: Minor;
  interestMinor: Minor;
  amountMinor: Minor;
}

export class LoanEngineError extends Error {
  override readonly name = 'LoanEngineError';
  constructor(
    readonly code: 'INVALID_TERMS' | 'INSTALLMENT_TOO_LARGE' | 'INSTALLMENT_TOO_SMALL',
    message: string,
  ) {
    super(message);
  }
}

const SUNDAY = 0;
const offSunday = (d: IsoDate, skip: boolean): IsoDate => (skip && dayOfWeek(d) === SUNDAY ? addDays(d, 1) : d);

/** Due dates for every installment. Monthly dates are computed from the anchor, never cumulatively. */
export function dueDates(terms: Pick<ScheduleTerms, 'frequency' | 'installmentsCount' | 'firstDueDate' | 'skipSundays'>): IsoDate[] {
  const { frequency, installmentsCount: n, firstDueDate, skipSundays } = terms;
  const out: IsoDate[] = [];
  switch (frequency) {
    case 'DAILY': {
      let d = offSunday(firstDueDate, skipSundays);
      for (let i = 0; i < n; i++) {
        out.push(d);
        d = offSunday(addDays(d, 1), skipSundays);
      }
      return out;
    }
    case 'WEEKLY':
      for (let i = 0; i < n; i++) out.push(offSunday(addDays(firstDueDate, 7 * i), skipSundays));
      return out;
    case 'MONTHLY':
      for (let i = 0; i < n; i++) out.push(offSunday(addMonths(firstDueDate, i), skipSundays));
      return out;
    case 'BULLET':
      return [offSunday(firstDueDate, skipSundays)];
  }
}

function validate(t: ScheduleTerms): void {
  const bad = (m: string) => new LoanEngineError('INVALID_TERMS', m);
  if (!Number.isSafeInteger(t.principalMinor) || t.principalMinor <= 0) throw bad('Principal must be above zero');
  if (!Number.isSafeInteger(t.interestMinor) || t.interestMinor < 0) throw bad('Interest cannot be negative');
  if (!Number.isSafeInteger(t.installmentsCount) || t.installmentsCount < 1 || t.installmentsCount > MAX_INSTALLMENTS) {
    throw bad(`Installments must be between 1 and ${MAX_INSTALLMENTS}`);
  }
  if (t.frequency === 'BULLET' && t.installmentsCount !== 1) throw bad('A bullet loan has exactly one installment');
  if (t.installmentMinor !== undefined && t.method !== 'FLAT') throw bad('A fixed installment applies to FLAT loans only');
}

/**
 * Interest share of each installment, proportional to its amount, by the
 * cumulative method: share_k = round(cum_k·I/T) − round(cum_{k−1}·I/T).
 * Rounding never accumulates, and the shares sum to I exactly.
 */
function proportionalInterest(amounts: readonly Minor[], interest: Minor, total: Minor): Minor[] {
  const out: Minor[] = [];
  let cum = ZERO;
  let prev = ZERO;
  for (const a of amounts) {
    cum = add(cum, a);
    const upto = mulDiv(cum, interest, total);
    out.push(sub(upto, prev));
    prev = upto;
  }
  return out;
}

export function buildSchedule(terms: ScheduleTerms): Installment[] {
  validate(terms);
  const n = terms.installmentsCount;
  const dates = dueDates(terms);
  const P = terms.principalMinor;
  const I = terms.interestMinor;

  if (terms.method === 'INTEREST_ONLY') {
    const interest = allocate(I, n);
    return dates.map((dueDate, i) => {
      const principalMinor = (i === n - 1 ? P : ZERO);
      const interestMinor = interest[i]!;
      return { no: i + 1, dueDate, principalMinor, interestMinor, amountMinor: add(principalMinor, interestMinor) };
    });
  }

  const total = add(P, I);
  let amounts: Minor[];
  if (terms.installmentMinor === undefined) {
    amounts = allocate(total, n);
  } else {
    const inst = terms.installmentMinor;
    if (!Number.isSafeInteger(inst) || inst <= 0) throw new LoanEngineError('INVALID_TERMS', 'Installment must be above zero');
    const head = mulDiv(inst, n - 1, 1);
    if (head >= total) {
      throw new LoanEngineError('INSTALLMENT_TOO_LARGE', 'Installments repay the loan before the last one');
    }
    const last = sub(total, head);
    // The last may be smaller, or at most one extra installment larger; beyond
    // that the count/amount pair is a data-entry mistake.
    if (last > inst * 2) throw new LoanEngineError('INSTALLMENT_TOO_SMALL', 'Installments do not cover the loan');
    amounts = Array.from({ length: n }, (_, i) => (i === n - 1 ? last : inst));
  }
  const interest = proportionalInterest(amounts, I, total);
  return dates.map((dueDate, i) => {
    const amountMinor = amounts[i]!;
    const interestMinor = interest[i]!;
    return { no: i + 1, dueDate, principalMinor: sub(amountMinor, interestMinor), interestMinor, amountMinor };
  });
}

// --------------------------------------------------------------- allocation

/** The ledger fields the engine needs. Any `LedgerEntry` satisfies this. */
export interface EngineEntry {
  id: Uuid;
  kind: LedgerKind;
  direction: Direction;
  amountMinor: Minor;
  parentTxnId: Uuid | null;
  valueDate: IsoDate;
}

export type InstallmentState = 'PAID' | 'PARTIAL' | 'UNPAID';

export interface InstallmentAllocation extends Installment {
  interestPaidMinor: Minor;
  principalPaidMinor: Minor;
  paidMinor: Minor;
  remainingMinor: Minor;
  state: InstallmentState;
}

export interface Allocation {
  installments: InstallmentAllocation[];
  /** Penalties/charges (DEBIT adjustments) still in force. */
  chargesMinor: Minor;
  chargesPaidMinor: Minor;
  /** Payments + waivers still in force (reversed entries excluded). */
  creditsMinor: Minor;
  /** Credit left after everything is paid (overpayment). */
  advanceMinor: Minor;
}

/** Entries still in force: drops every REVERSAL and the entry each one cancels. */
export function effectiveEntries<E extends EngineEntry>(entries: readonly E[]): E[] {
  const reversed = new Set<Uuid>();
  for (const e of entries) if (e.kind === 'REVERSAL' && e.parentTxnId) reversed.add(e.parentTxnId);
  return entries.filter((e) => e.kind !== 'REVERSAL' && !reversed.has(e.id));
}

/**
 * Waterfall: charges first, then installments oldest-first; inside an
 * installment, interest before principal (a partial payment clears interest
 * first). Only entries with valueDate ≤ asOf count when `asOf` is given.
 */
export function allocatePayments(schedule: readonly Installment[], entries: readonly EngineEntry[], asOf?: IsoDate): Allocation {
  const live = effectiveEntries(asOf ? entries.filter((e) => e.valueDate <= asOf) : entries);
  let charges = ZERO;
  let credits = ZERO;
  for (const e of live) {
    if (e.direction === 'CREDIT') credits = add(credits, e.amountMinor);
    else charges = add(charges, e.amountMinor);
  }
  let pool = credits;
  const take = (want: Minor): Minor => {
    const got = (pool < want ? pool : want);
    pool = sub(pool, got);
    return got;
  };
  const chargesPaid = take(charges);
  const installments = schedule.map((inst): InstallmentAllocation => {
    const interestPaidMinor = take(inst.interestMinor);
    const principalPaidMinor = take(inst.principalMinor);
    const paidMinor = add(interestPaidMinor, principalPaidMinor);
    const remainingMinor = sub(inst.amountMinor, paidMinor);
    const state: InstallmentState = remainingMinor === 0 ? 'PAID' : paidMinor === 0 ? 'UNPAID' : 'PARTIAL';
    return { ...inst, interestPaidMinor, principalPaidMinor, paidMinor, remainingMinor, state };
  });
  return { installments, chargesMinor: charges, chargesPaidMinor: chargesPaid, creditsMinor: credits, advanceMinor: pool };
}

// --------------------------------------------------------------- delinquency

export type DelinquencyStatus = 'CURRENT' | 'GRACE' | 'OVERDUE' | 'CLOSED';

export interface LoanPosition {
  asOf: IsoDate;
  /** Principal + interest + charges in force. */
  totalDueMinor: Minor;
  paidMinor: Minor;
  outstandingMinor: Minor;
  advanceMinor: Minor;
  /** Installments (and charges) due on or before `asOf`. */
  dueToDateMinor: Minor;
  overdueMinor: Minor;
  /** Days past the oldest unpaid due date (0 = nothing late, due today counts as 0). */
  dpd: number;
  missedInstallments: number;
  nextDue: { no: number; dueDate: IsoDate; remainingMinor: Minor } | null;
  status: DelinquencyStatus;
}

export function loanPosition(
  schedule: readonly Installment[],
  entries: readonly EngineEntry[],
  asOf: IsoDate,
  graceDays: number,
): LoanPosition {
  if (!Number.isSafeInteger(graceDays) || graceDays < 0) throw new LoanEngineError('INVALID_TERMS', 'Grace days must be ≥ 0');
  const alloc = allocatePayments(schedule, entries, asOf);
  let scheduled = ZERO;
  let dueToDate = alloc.chargesMinor;
  let overdue = sub(alloc.chargesMinor, alloc.chargesPaidMinor);
  let oldestUnpaid: IsoDate | null = null;
  let missed = 0;
  let nextDue: LoanPosition['nextDue'] = null;
  for (const a of alloc.installments) {
    scheduled = add(scheduled, a.amountMinor);
    if (a.dueDate <= asOf) {
      dueToDate = add(dueToDate, a.amountMinor);
      if (a.remainingMinor > 0) {
        // Due today is collectable, not late.
        if (a.dueDate < asOf) {
          overdue = add(overdue, a.remainingMinor);
          missed++;
          oldestUnpaid ??= a.dueDate;
        }
        nextDue ??= { no: a.no, dueDate: a.dueDate, remainingMinor: a.remainingMinor };
      }
    } else if (a.remainingMinor > 0) {
      nextDue ??= { no: a.no, dueDate: a.dueDate, remainingMinor: a.remainingMinor };
    }
  }
  const totalDue = add(scheduled, alloc.chargesMinor);
  const outstandingRaw = sub(totalDue, alloc.creditsMinor);
  const outstanding = (outstandingRaw < 0 ? ZERO : outstandingRaw);
  const dpd = oldestUnpaid ? daysBetween(asOf, oldestUnpaid) : 0;
  const status: DelinquencyStatus =
    outstanding === 0 ? 'CLOSED' : dpd === 0 ? 'CURRENT' : dpd <= graceDays ? 'GRACE' : 'OVERDUE';
  return {
    asOf,
    totalDueMinor: totalDue,
    paidMinor: alloc.creditsMinor,
    outstandingMinor: outstanding,
    advanceMinor: alloc.advanceMinor,
    dueToDateMinor: dueToDate,
    overdueMinor: overdue,
    dpd,
    missedInstallments: missed,
    nextDue,
    status,
  };
}

// --------------------------------------------------------------- passbook

export interface PassbookRow {
  entryId: Uuid;
  valueDate: IsoDate;
  kind: LedgerKind;
  debitMinor: Minor;
  creditMinor: Minor;
  balanceMinor: Minor;
  /** True when a later REVERSAL cancels this entry (it stays visible: append-only). */
  reversed: boolean;
}

/**
 * Running balance in chain order. Reversed entries stay in the passbook and
 * their REVERSAL rows bring the balance back, exactly as the ledger recorded it.
 */
export function buildPassbook(openingMinor: Minor, entries: readonly EngineEntry[]): PassbookRow[] {
  const reversed = new Set<Uuid>();
  for (const e of entries) if (e.kind === 'REVERSAL' && e.parentTxnId) reversed.add(e.parentTxnId);
  let bal = openingMinor;
  return entries.map((e) => {
    bal = add(bal, outstandingEffect(e));
    return {
      entryId: e.id,
      valueDate: e.valueDate,
      kind: e.kind,
      debitMinor: e.direction === 'DEBIT' ? e.amountMinor : ZERO,
      creditMinor: e.direction === 'CREDIT' ? e.amountMinor : ZERO,
      balanceMinor: bal,
      reversed: reversed.has(e.id),
    };
  });
}

