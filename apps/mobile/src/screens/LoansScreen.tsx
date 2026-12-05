import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useMemo, useState } from 'react';
import { dateInZone, type IsoDate } from '@vsm/shared';
import { useUnlocked } from '../app/SessionContext';
import { Banner, Card, Spinner, TextField } from '../components/ui';
import { useI18n } from '../i18n/i18n';
import type { LoanSummary } from '../db/repositories/loanRepository';
import { StatusChip, dateLabel, money, useLoanCtx } from './loanUi';

function matches(l: LoanSummary, q: string): boolean {
  if (!q) return true;
  const needle = q.toLowerCase();
  const digits = q.replace(/\D/g, '');
  return (
    l.loanNo.toLowerCase().includes(needle) ||
    l.borrowerName.toLowerCase().includes(needle) ||
    (digits.length >= 3 && (l.borrowerPhone ?? '').includes(digits))
  );
}

function Stat({ label, value, tone, wide }: { label: string; value: string; tone?: 'danger' | undefined; wide?: boolean }) {
  return (
    <div className={`${wide ? 'col-span-2 sm:col-span-1 ' : ''}flex flex-col gap-0.5 rounded-xl border border-line bg-card px-3 py-2`}>
      <span className="text-xs text-muted">{label}</span>
      <span className={`font-display text-lg font-semibold ${tone === 'danger' ? 'text-danger' : ''}`}>{value}</span>
    </div>
  );
}

function LoanCard({ l, lang }: { l: LoanSummary; lang: string }) {
  const { t } = useI18n();
  const p = l.position;
  const sub =
    p.status === 'OVERDUE' || p.status === 'GRACE'
      ? t('loans.dpd', { n: p.dpd })
      : p.nextDue
        ? t('loans.nextDue', { date: dateLabel(p.nextDue.dueDate, lang), amount: money(p.nextDue.remainingMinor) })
        : null;
  return (
    <li>
      <Link
        to="/loans/$loanId"
        params={{ loanId: l.id }}
        className="flex min-h-touch flex-col gap-1 rounded-xl border border-line bg-card p-3 hover:bg-hover focus-visible:outline-2 focus-visible:outline-primary"
      >
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="truncate font-semibold">{l.borrowerName}</p>
            <p className="text-sm text-muted">
              {l.loanNo}
              {l.synced ? null : <span className="ms-2 text-warn">· {t('loans.notSynced')}</span>}
            </p>
          </div>
          <StatusChip status={p.status} />
        </div>
        <div className="flex flex-wrap items-baseline justify-between gap-x-3">
          <span className={`text-sm ${p.status === 'OVERDUE' ? 'text-danger' : 'text-muted'}`}>{sub}</span>
          <span className="text-sm">
            <span className="text-muted">{t('loans.outstanding')} </span>
            <span className="font-semibold">{money(p.outstandingMinor)}</span>
          </span>
        </div>
      </Link>
    </li>
  );
}

export function LoansScreen() {
  const { t, lang } = useI18n();
  const { db } = useUnlocked();
  const ctx = useLoanCtx();
  const [q, setQ] = useState('');
  const today: IsoDate = dateInZone(Date.now(), ctx.timeZone);

  const loans = useQuery({ queryKey: ['loans', 'list', today], queryFn: () => db.loans.list(ctx, today) });
  const collected = useQuery({ queryKey: ['loans', 'collected', today], queryFn: () => db.loans.collectedOn(ctx, today) });
  const branches = useQuery({ queryKey: ['loans', 'branches'], queryFn: () => db.loans.lendingBranches(ctx) });

  const all = loans.data ?? [];
  const shown = useMemo(() => all.filter((l) => matches(l, q.trim())), [all, q]);
  const dueToday = all.filter((l) => l.position.nextDue?.dueDate === today).length;
  const overdue = all.filter((l) => l.position.status === 'OVERDUE').length;
  const canLend = (branches.data?.length ?? 0) > 0;

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center justify-between gap-3">
        <h1 className="font-display text-2xl font-semibold">{t('loans.title')}</h1>
        {canLend ? (
          <Link
            to="/loans/new"
            className="inline-flex min-h-touch items-center rounded-lg border border-primary bg-primary px-4 font-medium text-on-primary hover:brightness-110"
          >
            {t('loans.new')}
          </Link>
        ) : null}
      </div>

      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
        <Stat label={t('loans.dueToday')} value={String(dueToday)} />
        <Stat label={t('loans.overdueCount')} value={String(overdue)} tone={overdue > 0 ? 'danger' : undefined} />
        <Stat
          wide
          label={t('loans.collectedToday')}
          value={
            collected.data
              ? t('loans.collectedValue', { amount: money(collected.data.totalMinor), count: collected.data.count })
              : '…'
          }
        />
      </div>

      {all.length > 0 ? (
        <TextField
          label={t('loans.search')}
          type="search"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          autoComplete="off"
        />
      ) : null}

      {loans.isPending ? (
        <Spinner label="…" />
      ) : loans.isError ? (
        <Banner tone="danger">{t('err.unknown', { detail: String(loans.error) })}</Banner>
      ) : all.length === 0 ? (
        <Card>
          <p className="text-muted">{canLend ? t('loans.emptyLender') : t('loans.empty')}</p>
        </Card>
      ) : shown.length === 0 ? (
        <p className="text-muted">{t('loans.noMatch', { q: q.trim() })}</p>
      ) : (
        <ul className="flex flex-col gap-2">
          {shown.map((l) => (
            <LoanCard key={l.id} l={l} lang={lang} />
          ))}
        </ul>
      )}
    </div>
  );
}
