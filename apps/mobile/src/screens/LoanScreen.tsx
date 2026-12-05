import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  PAYMENT_MODES,
  allocatePayments,
  dateInZone,
  parseMajor,
  type IsoDate,
  type LedgerEntry,
  type Minor,
  type PassbookRow,
  type PaymentMode,
  type Uuid,
} from '@vsm/shared';
import { useUnlocked } from '../app/SessionContext';
import { Banner, Button, Card, Spinner, TextField } from '../components/ui';
import { useI18n } from '../i18n/i18n';
import { LedgerError } from '../db/repositories/ledgerRepository';
import { LoanError, type LoanContext, type LoanDetail } from '../db/repositories/loanRepository';
import { StatusChip, dateLabel, ledgerErrorText, money, phoneLabel, toRupeeInput, useLoanCtx } from './loanUi';

function Figure({ label, value, tone }: { label: string; value: string; tone?: 'danger' | undefined }) {
  return (
    <div className="flex flex-col gap-0.5">
      <dt className="text-xs text-muted">{label}</dt>
      <dd className={`font-semibold ${tone === 'danger' ? 'text-danger' : ''}`}>{value}</dd>
    </div>
  );
}

/** Mirrors LedgerRepository.reverse: agents only their own entries of today; managers and owners any. */
function canReverse(ctx: LoanContext, e: LedgerEntry, today: IsoDate): boolean {
  if (e.kind === 'REVERSAL') return false;
  if (ctx.role !== 'COLLECTION_AGENT') return true;
  return e.collectorId === ctx.userId && e.valueDate === today;
}

function CollectPanel({ loan, today, onDone }: { loan: LoanDetail; today: IsoDate; onDone: (msg: string) => void }) {
  const { t } = useI18n();
  const { db } = useUnlocked();
  const ctx = useLoanCtx();
  const p = loan.position;
  const suggested = p.nextDue ? (p.overdueMinor > p.nextDue.remainingMinor ? p.overdueMinor : p.nextDue.remainingMinor) : p.outstandingMinor;
  const [amount, setAmount] = useState(() => (suggested > 0 ? toRupeeInput(suggested) : ''));
  const [mode, setMode] = useState<PaymentMode>('CASH');
  const [amountError, setAmountError] = useState<string | null>(null);
  const [overpay, setOverpay] = useState<Minor | null>(null);

  useEffect(() => {
    setAmount(suggested > 0 ? toRupeeInput(suggested) : '');
  }, [suggested]);

  const pay = useMutation({
    mutationFn: (v: { amountMinor: Minor; allowOverpayment: boolean }) =>
      db.ledger.recordPayment(ctx, { loanId: loan.id, amountMinor: v.amountMinor, mode, valueDate: today, allowOverpayment: v.allowOverpayment }),
    onSuccess: (entry) => {
      setOverpay(null);
      onDone(t('loan.recorded', { amount: money(entry.amountMinor), receipt: entry.receiptNo ?? '—' }));
    },
    onError: (e, v) => {
      if (e instanceof LedgerError && e.code === 'OVERPAYMENT') setOverpay(v.amountMinor);
    },
  });

  const parsed = parseMajor(amount);
  const valid = parsed !== null && parsed > 0;

  function submit(ev: FormEvent) {
    ev.preventDefault();
    setOverpay(null);
    pay.reset();
    if (!valid) {
      setAmountError(t('err.amount'));
      return;
    }
    setAmountError(null);
    pay.mutate({ amountMinor: parsed, allowOverpayment: false });
  }

  return (
    <Card>
      <form onSubmit={submit} noValidate className="flex flex-col gap-3">
        <h2 className="font-semibold">{t('loan.collect')}</h2>
        <TextField
          label={t('loan.amount')}
          inputMode="decimal"
          value={amount}
          onChange={(e) => {
            setAmount(e.target.value);
            setOverpay(null);
            pay.reset();
          }}
          error={amountError}
          autoComplete="off"
        />
        <div role="radiogroup" aria-label={t('loan.mode')} className="grid grid-cols-3 gap-2">
          {PAYMENT_MODES.map((m) => (
            <button
              key={m}
              type="button"
              role="radio"
              aria-checked={mode === m}
              onClick={() => setMode(m)}
              className={`min-h-touch rounded-lg border px-3 font-medium ${
                mode === m ? 'border-primary bg-primary text-on-primary' : 'border-line bg-card hover:bg-hover'
              }`}
            >
              {t(`mode.${m}`)}
            </button>
          ))}
        </div>
        {overpay !== null ? (
          <div className="flex flex-col gap-2">
            <Banner tone="warn">{t('loan.overpay', { amount: money(p.outstandingMinor) })}</Banner>
            <Button variant="danger" busy={pay.isPending} onClick={() => pay.mutate({ amountMinor: overpay, allowOverpayment: true })}>
              {t('loan.overpayYes')}
            </Button>
          </div>
        ) : (
          <>
            {pay.isError && !(pay.error instanceof LedgerError && pay.error.code === 'OVERPAYMENT') ? <Banner tone="danger">{ledgerErrorText(pay.error, t)}</Banner> : null}
            <Button type="submit" variant="primary" busy={pay.isPending} disabled={!valid}>
              {valid ? t('loan.confirm', { amount: money(parsed), mode: t(`mode.${mode}`) }) : t('loan.collect')}
            </Button>
          </>
        )}
      </form>
    </Card>
  );
}

function ReverseForm({ row, lang, onDone, onCancel }: { row: PassbookRow; lang: string; onDone: (msg: string) => void; onCancel: () => void }) {
  const { t } = useI18n();
  const { db } = useUnlocked();
  const ctx = useLoanCtx();
  const [reason, setReason] = useState('');
  const amount = row.creditMinor > 0 ? row.creditMinor : row.debitMinor;
  const rev = useMutation({
    mutationFn: () => db.ledger.reverse(ctx, { parentId: row.entryId, reason }),
    onSuccess: () => onDone(t('loan.reverseDone')),
  });
  return (
    <form
      noValidate
      onSubmit={(ev) => {
        ev.preventDefault();
        rev.mutate();
      }}
      className="flex flex-col gap-2 rounded-lg border border-danger/40 bg-danger/5 p-3"
    >
      <p className="font-medium">{t('loan.reverseTitle', { amount: money(amount), date: dateLabel(row.valueDate, lang) })}</p>
      <TextField label={t('loan.reverseReason')} value={reason} onChange={(e) => setReason(e.target.value)} autoComplete="off" maxLength={500} autoFocus />
      {rev.isError ? <Banner tone="danger">{ledgerErrorText(rev.error, t)}</Banner> : null}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" variant="danger" busy={rev.isPending} disabled={reason.trim().length < 3}>
          {t('loan.reverseConfirm')}
        </Button>
        <Button variant="ghost" onClick={onCancel}>
          {t('common.cancel')}
        </Button>
      </div>
    </form>
  );
}

function Passbook({ loan, today, onDone }: { loan: LoanDetail; today: IsoDate; onDone: (msg: string) => void }) {
  const { t, lang } = useI18n();
  const ctx = useLoanCtx();
  const [reversing, setReversing] = useState<Uuid | null>(null);
  const byId = useMemo(() => new Map(loan.entries.map((e) => [e.id, e])), [loan.entries]);

  return (
    <Card className="flex flex-col gap-3">
      <h2 className="font-semibold">{t('loan.passbook')}</h2>
      {loan.passbook.length === 0 ? (
        <p className="text-muted">{t('loan.passbookEmpty')}</p>
      ) : (
        <ol className="flex flex-col divide-y divide-line">
          {loan.passbook.map((row) => {
            const e = byId.get(row.entryId);
            const allowed = e !== undefined && !row.reversed && canReverse(ctx, e, today);
            return (
              <li key={row.entryId} className="flex flex-col gap-2 py-2">
                <div className="flex items-start justify-between gap-3">
                  <div className={`min-w-0 ${row.reversed ? 'text-muted line-through' : ''}`}>
                    <p className="font-medium">
                      {t(`kind.${row.kind}`)}
                      {e?.mode ? ` · ${t(`mode.${e.mode}`)}` : ''}
                    </p>
                    <p className="text-sm text-muted">
                      {dateLabel(row.valueDate, lang)}
                      {e?.receiptNo ? ` · ${e.receiptNo}` : ''}
                    </p>
                    {e?.reason ? <p className="text-sm text-muted">{e.reason}</p> : null}
                  </div>
                  <div className="shrink-0 text-end">
                    <p className={`font-semibold ${row.reversed ? 'text-muted line-through' : row.creditMinor > 0 ? 'text-ok' : ''}`}>
                      {row.creditMinor > 0 ? `− ${money(row.creditMinor)}` : `+ ${money(row.debitMinor)}`}
                    </p>
                    <p className="text-sm text-muted">
                      {t('loan.colBalance')} {money(row.balanceMinor)}
                    </p>
                    {row.reversed ? <p className="text-xs font-semibold text-warn">{t('loan.reversed')}</p> : null}
                  </div>
                </div>
                {allowed && reversing !== row.entryId ? (
                  <Button variant="ghost" className="self-start text-danger" onClick={() => setReversing(row.entryId)}>
                    {t('loan.reverse')}
                  </Button>
                ) : null}
                {reversing === row.entryId ? (
                  <ReverseForm
                    row={row}
                    lang={lang}
                    onCancel={() => setReversing(null)}
                    onDone={(m) => {
                      setReversing(null);
                      onDone(m);
                    }}
                  />
                ) : null}
              </li>
            );
          })}
        </ol>
      )}
    </Card>
  );
}

function Schedule({ loan }: { loan: LoanDetail }) {
  const { t, lang } = useI18n();
  const rows = useMemo(() => allocatePayments(loan.schedule, loan.entries).installments, [loan.schedule, loan.entries]);
  return (
    <Card>
      <details>
        <summary className="flex min-h-touch cursor-pointer items-center font-semibold">
          {t('loan.schedule')} ({rows.length})
        </summary>
        <div className="mt-2 overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-start text-muted">
                <th className="py-1 pe-2 text-start font-medium">{t('loan.colNo')}</th>
                <th className="py-1 pe-2 text-start font-medium">{t('loan.colDue')}</th>
                <th className="py-1 pe-2 text-end font-medium">{t('loan.colAmount')}</th>
                <th className="py-1 text-end font-medium">{t('loan.colState')}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.no} className="border-t border-line">
                  <td className="py-1 pe-2">{r.no}</td>
                  <td className="py-1 pe-2">{dateLabel(r.dueDate, lang)}</td>
                  <td className="py-1 pe-2 text-end">{money(r.amountMinor)}</td>
                  <td className={`py-1 text-end ${r.state === 'PAID' ? 'text-ok' : r.state === 'PARTIAL' ? 'text-warn' : 'text-muted'}`}>
                    {t(`inst.${r.state}`)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </Card>
  );
}

export function LoanScreen({ loanId }: { loanId: Uuid }) {
  const { t, lang } = useI18n();
  const { db } = useUnlocked();
  const ctx = useLoanCtx();
  const qc = useQueryClient();
  const today = dateInZone(Date.now(), ctx.timeZone);
  const [notice, setNotice] = useState<string | null>(null);

  const detail = useQuery({
    queryKey: ['loans', 'detail', loanId, today],
    queryFn: () => db.loans.get(ctx, loanId, today),
    retry: false,
  });

  async function written(msg: string) {
    setNotice(msg);
    await qc.invalidateQueries({ queryKey: ['loans'] });
    await qc.invalidateQueries({ queryKey: ['outbox'] });
  }

  const back = (
    <Link to="/loans" className="inline-flex min-h-touch items-center text-primary underline">
      ← {t('loan.back')}
    </Link>
  );

  if (detail.isPending) return <Spinner label="…" />;
  if (detail.isError) {
    const notFound = detail.error instanceof LoanError && detail.error.code === 'LOAN_NOT_FOUND';
    return (
      <div className="flex flex-col gap-3">
        {back}
        <Banner tone="danger">{notFound ? t('loan.notFound') : t('err.unknown', { detail: String(detail.error) })}</Banner>
      </div>
    );
  }

  const l = detail.data;
  const p = l.position;
  return (
    <div className="flex flex-col gap-4">
      {back}
      <Card className="flex flex-col gap-3">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h1 className="font-display text-xl font-semibold">{l.borrowerName}</h1>
            <p className="text-sm text-muted">
              {t('loan.heading', { no: l.loanNo })}
              {l.borrowerPhone ? ` · ${phoneLabel(l.borrowerPhone)}` : ''}
              {l.synced ? '' : ` · ${t('loans.notSynced')}`}
            </p>
            <p className="text-sm text-muted">
              {t('loan.terms', {
                principal: money(l.principalMinor),
                interest: money(l.interestMinor),
                count: l.installmentsCount,
                frequency: t(`freq.${l.frequency}`),
              })}
            </p>
          </div>
          <StatusChip status={p.status} />
        </div>
        <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <Figure label={t('loans.outstanding')} value={money(p.outstandingMinor)} />
          <Figure label={t('loan.paid')} value={money(p.paidMinor)} />
          <Figure label={t('loan.overdue')} value={money(p.overdueMinor)} tone={p.overdueMinor > 0 ? 'danger' : undefined} />
          <Figure label={t('loan.daysLate')} value={String(p.dpd)} tone={p.dpd > 0 ? 'danger' : undefined} />
        </dl>
        <p className="text-sm">
          <span className="text-muted">{t('loan.nextDue')}: </span>
          {p.nextDue
            ? t('loan.nextDueValue', { date: dateLabel(p.nextDue.dueDate, lang), amount: money(p.nextDue.remainingMinor) })
            : t('loan.none')}
        </p>
      </Card>

      {notice ? <Banner tone="ok">{notice}</Banner> : null}

      {l.status === 'ACTIVE' ? <CollectPanel loan={l} today={today} onDone={(m) => void written(m)} /> : null}
      <Passbook loan={l} today={today} onDone={(m) => void written(m)} />
      <Schedule loan={l} />
    </div>
  );
}
