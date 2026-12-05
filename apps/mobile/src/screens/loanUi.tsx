/** Small pieces shared by the loan screens. */
import { useMemo } from 'react';
import { formatMinor, type DelinquencyStatus, type IsoDate, type Minor } from '@vsm/shared';
import { useSession } from '../app/SessionContext';
import { LedgerError } from '../db/repositories/ledgerRepository';
import { LoanError, type LoanContext } from '../db/repositories/loanRepository';
import { useI18n, type MessageKey } from '../i18n/i18n';

type T = ReturnType<typeof useI18n>['t'];

export function useLoanCtx(): LoanContext {
  const session = useSession();
  // Identity and device are fixed for the whole unlocked session.
  return useMemo(() => session.loanContext(), [session]);
}

export const money = (m: Minor): string => formatMinor(m);

/** Stored phones are normalised digits ("919876543210"); show "+91 98765 43210". */
export function phoneLabel(p: string): string {
  const m = /^(\d{2})(\d{5})(\d{5})$/.exec(p);
  return m ? `+${m[1]} ${m[2]} ${m[3]}` : `+${p}`;
}

/** Paise → the plain rupee text an input expects ("1250" or "1250.50"); integer maths only. */
export function toRupeeInput(m: Minor): string {
  const whole = Math.trunc(m / 100);
  const frac = m % 100;
  return frac === 0 ? String(whole) : `${whole}.${String(frac).padStart(2, '0')}`;
}

/** A business date as "5 Dec 2026" / Tamil equivalent. Parsed as UTC so the day never shifts. */
export function dateLabel(d: IsoDate, lang: string): string {
  const [y, m, day] = d.split('-').map(Number) as [number, number, number];
  return new Intl.DateTimeFormat(lang === 'ta' ? 'ta-IN' : 'en-IN', {
    day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC',
  }).format(Date.UTC(y, m - 1, day));
}

const CHIP: Record<DelinquencyStatus, string> = {
  CURRENT: 'border-ok/40 bg-balance/40 text-ink',
  GRACE: 'border-warn/40 bg-paid/40 text-ink',
  OVERDUE: 'border-danger/50 bg-danger/10 text-danger',
  CLOSED: 'border-line bg-hover text-muted',
};

export function StatusChip({ status }: { status: DelinquencyStatus }) {
  const { t } = useI18n();
  return (
    <span className={`inline-flex shrink-0 items-center rounded-full border px-2.5 py-0.5 text-xs font-semibold ${CHIP[status]}`}>
      {t(`status.${status}`)}
    </span>
  );
}

const LOAN_FIELD_KEYS: Record<string, MessageKey> = {
  principal: 'err.principal',
  interest: 'err.interest',
  installments: 'err.installments',
  graceDays: 'err.grace',
  firstDueDate: 'err.firstDue',
  installment: 'err.installment',
  terms: 'err.terms',
  frequency: 'err.terms',
  method: 'err.terms',
  phone: 'err.phone',
  displayName: 'err.required',
  loanNo: 'err.loanNo',
};

/** A LoanError → which field it belongs to and the translated message. */
export function loanErrorText(e: unknown, t: T): { field: string | null; text: string } {
  if (e instanceof LoanError) {
    if (e.code === 'LOAN_NO_TAKEN') return { field: 'loanNo', text: t('err.loanNoTaken') };
    if (e.code === 'FORBIDDEN') return { field: null, text: t('err.forbidden') };
    const key = e.field ? LOAN_FIELD_KEYS[e.field] : undefined;
    if (key) return { field: e.field ?? null, text: t(key) };
    return { field: null, text: t('err.unknown', { detail: e.message }) };
  }
  return { field: null, text: t('err.unknown', { detail: e instanceof Error ? e.message : String(e) }) };
}

const LEDGER_KEYS: Partial<Record<LedgerError['code'], MessageKey>> = {
  LOAN_NOT_ACTIVE: 'ledgerErr.LOAN_NOT_ACTIVE',
  INVALID_AMOUNT: 'ledgerErr.INVALID_AMOUNT',
  FUTURE_DATE: 'ledgerErr.FUTURE_DATE',
  ALREADY_REVERSED: 'ledgerErr.ALREADY_REVERSED',
  REASON_REQUIRED: 'ledgerErr.REASON_REQUIRED',
  FORBIDDEN: 'ledgerErr.FORBIDDEN',
};

export function ledgerErrorText(e: unknown, t: T): string {
  if (e instanceof LedgerError) {
    const key = LEDGER_KEYS[e.code];
    if (key) return t(key);
    return t('ledgerErr.OTHER', { detail: e.message });
  }
  return t('ledgerErr.OTHER', { detail: e instanceof Error ? e.message : String(e) });
}

export const selectClass =
  'min-h-touch w-full rounded-lg border border-line bg-canvas px-3 text-ink aria-invalid:border-danger';
