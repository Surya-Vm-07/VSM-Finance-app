import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { useEffect, useId, useMemo, useState, type FormEvent } from 'react';
import {
  LOAN_FREQUENCIES,
  addDays,
  addMonths,
  dateInZone,
  isIsoDate,
  parseMajor,
  sum,
  type IsoDate,
  type LoanFrequency,
  type Minor,
  type Uuid,
} from '@vsm/shared';
import { useUnlocked } from '../app/SessionContext';
import { Banner, Button, Card, Spinner, TextField, Toggle } from '../components/ui';
import { useI18n, type MessageKey } from '../i18n/i18n';
import {
  LoanError,
  planLoan,
  type BorrowerRow,
  type CreateLoanInput,
  type LoanTermsInput,
} from '../db/repositories/loanRepository';
import { dateLabel, loanErrorText, money, selectClass, useLoanCtx } from './loanUi';

type Method = LoanTermsInput['method'];
const METHODS: readonly Method[] = ['FLAT', 'INTEREST_ONLY'];

interface Form {
  name: string;
  phone: string;
  occupation: string;
  nativePlace: string;
  address: string;
  loanNo: string;
  branchId: string;
  frequency: LoanFrequency;
  method: Method;
  principal: string;
  interest: string;
  installments: string;
  installment: string;
  startDate: string;
  firstDue: string;
  firstDueTouched: boolean;
  grace: string;
  skipSundays: boolean;
}

type Errors = Partial<Record<string, string>>;

function defaultFirstDue(start: IsoDate, f: LoanFrequency): IsoDate {
  switch (f) {
    case 'DAILY':
      return addDays(start, 1);
    case 'WEEKLY':
      return addDays(start, 7);
    case 'MONTHLY':
    case 'BULLET':
      return addMonths(start, 1);
  }
}

const WHOLE = /^\d{1,5}$/;

/**
 * Text fields → engine terms. Every field problem is reported at once, keyed
 * by the same names LoanError.field uses, so server-side and client-side
 * messages land in the same place.
 */
function readTerms(f: Form, t: (k: MessageKey) => string): { terms: LoanTermsInput | null; errors: Errors } {
  const errors: Errors = {};
  const principal = parseMajor(f.principal);
  if (principal === null) errors.principal = t('err.amount');
  const interest = f.interest.trim() === '' ? (0 as Minor) : parseMajor(f.interest);
  if (interest === null) errors.interest = t('err.amount');
  if (!WHOLE.test(f.installments.trim())) errors.installments = t('err.whole');
  let installment: Minor | null = null;
  if (f.method === 'FLAT' && f.installment.trim() !== '') {
    installment = parseMajor(f.installment);
    if (installment === null) errors.installment = t('err.amount');
  }
  if (!WHOLE.test(f.grace.trim())) errors.graceDays = t('err.whole');
  if (!isIsoDate(f.startDate)) errors.startDate = t('err.required');
  if (!isIsoDate(f.firstDue)) errors.firstDueDate = t('err.required');
  if (Object.keys(errors).length > 0) return { terms: null, errors };
  return {
    errors,
    terms: {
      frequency: f.frequency,
      method: f.method,
      principalMinor: principal!,
      interestMinor: interest!,
      installmentsCount: Number(f.installments.trim()),
      installmentMinor: installment,
      startDate: f.startDate as IsoDate,
      firstDueDate: f.firstDue as IsoDate,
      graceDays: Number(f.grace.trim()),
      skipSundays: f.skipSundays,
    },
  };
}

function Select<V extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: V;
  options: readonly { value: V; label: string }[];
  onChange: (v: V) => void;
}) {
  const id = useId();
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-sm font-medium text-muted">
        {label}
      </label>
      <select id={id} value={value} onChange={(e) => onChange(e.target.value as V)} className={selectClass}>
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </div>
  );
}

function BorrowerPicker({
  chosen,
  onChoose,
}: {
  chosen: BorrowerRow | null;
  onChoose: (b: BorrowerRow | null) => void;
}) {
  const { t } = useI18n();
  const { db } = useUnlocked();
  const ctx = useLoanCtx();
  const [q, setQ] = useState('');
  const term = q.trim();
  const found = useQuery({
    queryKey: ['borrowers', 'search', term],
    queryFn: () => db.loans.searchBorrowers(ctx, term, 8),
    enabled: term.length >= 2 && !chosen,
  });

  if (chosen) {
    return (
      <div className="flex min-h-touch items-center justify-between gap-3 rounded-lg border border-line bg-canvas px-3">
        <span>{t('newLoan.borrowerChosen', { name: chosen.displayName })}</span>
        <Button variant="ghost" onClick={() => onChoose(null)}>
          {t('newLoan.borrowerChange')}
        </Button>
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-2">
      <TextField label={t('newLoan.borrowerSearch')} type="search" value={q} onChange={(e) => setQ(e.target.value)} autoComplete="off" />
      {term.length >= 2 ? (
        found.isPending ? (
          <Spinner />
        ) : (found.data ?? []).length === 0 ? (
          <p className="text-sm text-muted">{t('newLoan.borrowerNone')}</p>
        ) : (
          <ul className="flex flex-col gap-1">
            {found.data!.map((b) => (
              <li key={b.id}>
                <button
                  type="button"
                  onClick={() => onChoose(b)}
                  className="flex min-h-touch w-full flex-col items-start justify-center rounded-lg border border-line bg-card px-3 text-start hover:bg-hover"
                >
                  <span className="font-medium">{b.displayName}</span>
                  {b.phone ? <span className="text-sm text-muted">{b.phone}</span> : null}
                </button>
              </li>
            ))}
          </ul>
        )
      ) : null}
    </div>
  );
}

export function NewLoanScreen() {
  const { t, lang } = useI18n();
  const { db } = useUnlocked();
  const ctx = useLoanCtx();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const today = dateInZone(Date.now(), ctx.timeZone);

  const branches = useQuery({ queryKey: ['loans', 'branches'], queryFn: () => db.loans.lendingBranches(ctx) });
  const suggested = useQuery({ queryKey: ['loans', 'suggestNo'], queryFn: () => db.loans.suggestLoanNo(ctx), staleTime: 0 });

  const [mode, setMode] = useState<'new' | 'existing'>('new');
  const [chosen, setChosen] = useState<BorrowerRow | null>(null);
  const [errors, setErrors] = useState<Errors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [f, setF] = useState<Form>(() => ({
    name: '',
    phone: '',
    occupation: '',
    nativePlace: '',
    address: '',
    loanNo: '',
    branchId: '',
    frequency: 'DAILY',
    method: 'FLAT',
    principal: '',
    interest: '',
    installments: '100',
    installment: '',
    startDate: today,
    firstDue: defaultFirstDue(today, 'DAILY'),
    firstDueTouched: false,
    grace: '0',
    skipSundays: true,
  }));
  const set = <K extends keyof Form>(k: K, v: Form[K]) => setF((prev) => ({ ...prev, [k]: v }));

  // Fill server-derived defaults once they arrive, without overwriting what the user typed.
  useEffect(() => {
    if (suggested.data) setF((p) => (p.loanNo ? p : { ...p, loanNo: suggested.data }));
  }, [suggested.data]);
  useEffect(() => {
    const first = branches.data?.[0];
    if (first) setF((p) => (p.branchId ? p : { ...p, branchId: first.id }));
  }, [branches.data]);
  // The first due date follows the loan date and frequency until the user picks one.
  useEffect(() => {
    if (!f.firstDueTouched && isIsoDate(f.startDate)) {
      const next = defaultFirstDue(f.startDate, f.frequency);
      if (next !== f.firstDue) set('firstDue', next);
    }
  }, [f.startDate, f.frequency, f.firstDueTouched, f.firstDue]);

  const preview = useMemo(() => {
    const { terms } = readTerms(f, t);
    if (!terms) return null;
    try {
      return planLoan(terms);
    } catch (e) {
      return e instanceof LoanError ? e : null;
    }
  }, [f, t]);

  const create = useMutation({
    mutationFn: (input: CreateLoanInput) => db.loans.create(ctx, input),
    onSuccess: async (rec) => {
      await qc.invalidateQueries({ queryKey: ['loans'] });
      await qc.invalidateQueries({ queryKey: ['borrowers'] });
      await qc.invalidateQueries({ queryKey: ['outbox'] });
      void navigate({ to: '/loans/$loanId', params: { loanId: rec.id } });
    },
    onError: (e) => {
      const { field, text } = loanErrorText(e, t);
      if (field) setErrors({ [field]: text });
      else setFormError(text);
    },
  });

  function submit(ev: FormEvent) {
    ev.preventDefault();
    setFormError(null);
    const { terms, errors: termErrors } = readTerms(f, t);
    const next: Errors = { ...termErrors };
    if (mode === 'new' && f.name.trim() === '') next.displayName = t('err.required');
    if (mode === 'existing' && !chosen) next.borrower = t('err.required');
    if (f.loanNo.trim() === '') next.loanNo = t('err.required');
    setErrors(next);
    if (Object.keys(next).length > 0 || !terms) return;
    create.mutate({
      branchId: f.branchId as Uuid,
      loanNo: f.loanNo.trim(),
      borrower:
        mode === 'existing' && chosen
          ? { id: chosen.id }
          : {
              new: {
                displayName: f.name,
                phone: f.phone.trim() || null,
                occupation: f.occupation.trim() || null,
                nativePlace: f.nativePlace.trim() || null,
                address: f.address.trim() || null,
              },
            },
      terms,
    });
  }

  if (branches.isPending) return <Spinner label="…" />;
  if ((branches.data ?? []).length === 0) {
    return (
      <div className="flex flex-col gap-4">
        <Banner tone="warn">{t('newLoan.notAllowed')}</Banner>
        <Link to="/loans" className="text-primary underline">
          {t('loan.back')}
        </Link>
      </div>
    );
  }

  const err = (k: string) => errors[k] ?? null;
  const planned = preview && !(preview instanceof LoanError) ? preview : null;
  const previewError = preview instanceof LoanError ? loanErrorText(preview, t) : null;

  return (
    <form onSubmit={submit} noValidate className="flex flex-col gap-4">
      <div className="flex items-center justify-between gap-3">
        <h1 className="font-display text-2xl font-semibold">{t('newLoan.title')}</h1>
        <Link to="/loans" className="text-sm text-primary underline">
          {t('loan.back')}
        </Link>
      </div>

      <Card className="flex flex-col gap-3">
        <h2 className="font-semibold">{t('newLoan.borrower')}</h2>
        <div role="radiogroup" aria-label={t('newLoan.borrower')} className="grid grid-cols-2 gap-2">
          {(['new', 'existing'] as const).map((m) => (
            <button
              key={m}
              type="button"
              role="radio"
              aria-checked={mode === m}
              onClick={() => setMode(m)}
              className={`min-h-touch rounded-lg border px-3 text-sm font-medium ${
                mode === m ? 'border-primary bg-primary text-on-primary' : 'border-line bg-card hover:bg-hover'
              }`}
            >
              {t(m === 'new' ? 'newLoan.borrowerNew' : 'newLoan.borrowerExisting')}
            </button>
          ))}
        </div>
        {mode === 'existing' ? (
          <>
            <BorrowerPicker chosen={chosen} onChoose={setChosen} />
            {err('borrower') ? <p className="text-sm text-danger">{err('borrower')}</p> : null}
          </>
        ) : (
          <div className="grid gap-3 sm:grid-cols-2">
            <TextField label={t('newLoan.name')} value={f.name} onChange={(e) => set('name', e.target.value)} error={err('displayName')} autoComplete="off" maxLength={120} />
            <TextField label={t('newLoan.phone')} type="tel" inputMode="tel" value={f.phone} onChange={(e) => set('phone', e.target.value)} error={err('phone')} autoComplete="off" maxLength={20} />
            <TextField label={t('newLoan.occupation')} value={f.occupation} onChange={(e) => set('occupation', e.target.value)} autoComplete="off" maxLength={120} />
            <TextField label={t('newLoan.nativePlace')} value={f.nativePlace} onChange={(e) => set('nativePlace', e.target.value)} autoComplete="off" maxLength={120} />
            <TextField className="sm:col-span-2" label={t('newLoan.address')} value={f.address} onChange={(e) => set('address', e.target.value)} autoComplete="off" maxLength={300} />
          </div>
        )}
      </Card>

      <Card className="flex flex-col gap-3">
        <h2 className="font-semibold">{t('newLoan.terms')}</h2>
        <div className="grid gap-3 sm:grid-cols-2">
          <TextField label={t('newLoan.loanNo')} value={f.loanNo} onChange={(e) => set('loanNo', e.target.value)} error={err('loanNo')} autoComplete="off" maxLength={20} />
          {(branches.data ?? []).length > 1 ? (
            <Select
              label={t('newLoan.branch')}
              value={f.branchId}
              options={branches.data!.map((b) => ({ value: b.id, label: `${b.name} (${b.code})` }))}
              onChange={(v) => set('branchId', v)}
            />
          ) : null}
          <Select
            label={t('newLoan.frequency')}
            value={f.frequency}
            options={LOAN_FREQUENCIES.map((v) => ({ value: v, label: t(`freq.${v}`) }))}
            onChange={(v) => setF((p) => ({ ...p, frequency: v, installments: v === 'BULLET' ? '1' : p.installments }))}
          />
          <Select
            label={t('newLoan.method')}
            value={f.method}
            options={METHODS.map((v) => ({ value: v, label: t(`method.${v}`) }))}
            onChange={(v) => set('method', v)}
          />
          <TextField label={t('newLoan.principal')} inputMode="decimal" value={f.principal} onChange={(e) => set('principal', e.target.value)} error={err('principal')} autoComplete="off" />
          <TextField label={t('newLoan.interest')} inputMode="decimal" value={f.interest} onChange={(e) => set('interest', e.target.value)} error={err('interest')} autoComplete="off" />
          <TextField label={t('newLoan.installments')} inputMode="numeric" value={f.installments} onChange={(e) => set('installments', e.target.value)} error={err('installments')} autoComplete="off" />
          {f.method === 'FLAT' ? (
            <TextField label={t('newLoan.installment')} hint={t('newLoan.installmentHint')} inputMode="decimal" value={f.installment} onChange={(e) => set('installment', e.target.value)} error={err('installment')} autoComplete="off" />
          ) : null}
          <TextField label={t('newLoan.startDate')} type="date" value={f.startDate} onChange={(e) => set('startDate', e.target.value)} error={err('startDate')} />
          <TextField
            label={t('newLoan.firstDue')}
            type="date"
            value={f.firstDue}
            onChange={(e) => setF((p) => ({ ...p, firstDue: e.target.value, firstDueTouched: true }))}
            error={err('firstDueDate')}
          />
          <TextField label={t('newLoan.grace')} inputMode="numeric" value={f.grace} onChange={(e) => set('grace', e.target.value)} error={err('graceDays')} autoComplete="off" />
        </div>
        {f.frequency === 'DAILY' ? (
          <Toggle label={t('newLoan.skipSundays')} checked={f.skipSundays} onChange={(v) => set('skipSundays', v)} />
        ) : null}
      </Card>

      <Card className="flex flex-col gap-2">
        <h2 className="font-semibold">{t('newLoan.preview')}</h2>
        {planned && planned.schedule.length > 0 ? (
          <p aria-live="polite">
            {t('newLoan.previewLine', {
              count: planned.schedule.length,
              first: money(planned.schedule[0]!.amountMinor),
              total: money(sum(planned.schedule.map((s) => s.amountMinor))),
              last: dateLabel(planned.schedule.at(-1)!.dueDate, lang),
            })}
          </p>
        ) : previewError ? (
          <p className="text-danger" aria-live="polite">{previewError.text}</p>
        ) : (
          <p className="text-muted">{t('newLoan.previewInvalid')}</p>
        )}
      </Card>

      {formError ? <Banner tone="danger">{formError}</Banner> : null}
      <Button type="submit" variant="primary" busy={create.isPending} className="w-full sm:w-auto sm:self-end">
        {t('newLoan.create')}
      </Button>
    </form>
  );
}
