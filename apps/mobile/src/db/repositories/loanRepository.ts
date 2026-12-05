/**
 * Borrowers and loans on the device.
 *
 * Creation is one transaction: (optional) borrower + loan + their outbox rows
 * + audit. Terms are validated by the loan engine before anything is written,
 * so an invalid loan never leaves an orphan borrower behind.
 *
 * Roles mirror the server's RLS: OWNER anywhere, BRANCH_MANAGER only in their
 * own branch, COLLECTION_AGENT never (agents collect; they do not lend).
 * Every query is filtered by ctx.orgId.
 */
import {
  buildPassbook,
  buildSchedule,
  cleanLine,
  cleanMultiline,
  dateInZone,
  LoanEngineError,
  loanPosition,
  normalisePhone,
  REPAYMENT_METHODS,
  LOAN_FREQUENCIES,
  toIsoTimestamp,
  uuidv7,
  add,
  allocate,
  type Installment,
  type IsoDate,
  type LedgerEntry,
  type LoanFrequency,
  type LoanPosition,
  type LoanStatus,
  type Minor,
  type PassbookRow,
  type RepaymentMethod,
  type ScheduleTerms,
  type Uuid,
} from '@vsm/shared';
import type { SqlDriver, SqlExecutor } from '../driver';
import type { LedgerContext, LedgerRepository } from './ledgerRepository';

export interface LoanContext extends LedgerContext {
  /** The user's own branch; null for OWNER. */
  branchId: Uuid | null;
}

export type LoanErrorCode =
  | 'FORBIDDEN'
  | 'INVALID_INPUT'
  | 'INVALID_TERMS'
  | 'BORROWER_NOT_FOUND'
  | 'BRANCH_NOT_FOUND'
  | 'LOAN_NO_TAKEN'
  | 'LOAN_NOT_FOUND';

export class LoanError extends Error {
  override readonly name = 'LoanError';
  constructor(readonly code: LoanErrorCode, message: string, readonly field?: string) {
    super(message);
  }
}

export interface BorrowerInput {
  displayName: string;
  phone?: string | null;
  occupation?: string | null;
  nativePlace?: string | null;
  address?: string | null;
  notes?: string | null;
}

export interface LoanTermsInput {
  frequency: LoanFrequency;
  method: RepaymentMethod;
  principalMinor: Minor;
  interestMinor: Minor;
  installmentsCount: number;
  /** FLAT only: fixed installment. Omitted → even split rounded up, the last absorbs the rest. */
  installmentMinor?: Minor | null;
  startDate: IsoDate;
  firstDueDate: IsoDate;
  graceDays: number;
  skipSundays: boolean;
}

export interface CreateLoanInput {
  branchId: Uuid;
  loanNo: string;
  borrower: { id: Uuid } | { new: BorrowerInput };
  terms: LoanTermsInput;
}

export interface BorrowerRow {
  id: Uuid;
  branchId: Uuid;
  displayName: string;
  phone: string | null;
  occupation: string | null;
  nativePlace: string | null;
  address: string | null;
}

export interface LoanRecord {
  id: Uuid;
  orgId: Uuid;
  branchId: Uuid;
  borrowerId: Uuid;
  borrowerName: string;
  borrowerPhone: string | null;
  loanNo: string;
  frequency: LoanFrequency;
  method: RepaymentMethod;
  principalMinor: Minor;
  interestMinor: Minor;
  installmentMinor: Minor;
  installmentsCount: number;
  startDate: IsoDate;
  firstDueDate: IsoDate;
  graceDays: number;
  skipSundays: boolean;
  status: LoanStatus;
  synced: boolean;
}

export interface LoanSummary extends LoanRecord {
  position: LoanPosition;
}

export interface LoanDetail extends LoanSummary {
  schedule: Installment[];
  entries: LedgerEntry[];
  passbook: PassbookRow[];
}

const LOAN_NO = /^[A-Za-z0-9_-]{1,20}$/;
const MAX_MINOR = 1_000_000_000_000;

interface LoanDbRow {
  id: Uuid; org_id: Uuid; branch_id: Uuid; borrower_id: Uuid; borrower_name: string; borrower_phone: string | null;
  loan_no: string; frequency: LoanFrequency; repayment_method: RepaymentMethod; principal_minor: number;
  interest_minor: number; installment_minor: number; installments_count: number; start_date: IsoDate;
  first_due_date: IsoDate; grace_days: number; skip_sundays: number; status: LoanStatus; server_seq: number | null;
}

const LOAN_SELECT = `
  SELECT l.id, l.org_id, l.branch_id, l.borrower_id, b.display_name AS borrower_name, b.phone AS borrower_phone,
         l.loan_no, l.frequency, l.repayment_method, l.principal_minor, l.interest_minor, l.installment_minor,
         l.installments_count, l.start_date, l.first_due_date, l.grace_days, l.skip_sundays, l.status, l.server_seq
    FROM loans l JOIN borrowers b ON b.id = l.borrower_id`;

function toRecord(r: LoanDbRow): LoanRecord {
  return {
    id: r.id, orgId: r.org_id, branchId: r.branch_id, borrowerId: r.borrower_id, borrowerName: r.borrower_name,
    borrowerPhone: r.borrower_phone, loanNo: r.loan_no, frequency: r.frequency, method: r.repayment_method,
    principalMinor: r.principal_minor as Minor, interestMinor: r.interest_minor as Minor,
    installmentMinor: r.installment_minor as Minor, installmentsCount: r.installments_count,
    startDate: r.start_date, firstDueDate: r.first_due_date, graceDays: r.grace_days, skipSundays: r.skip_sundays === 1,
    status: r.status, synced: r.server_seq !== null,
  };
}

/** The schedule a stored loan implies. FLAT loans use the stored installment as the fixed amount. */
export function scheduleTermsOf(l: Pick<LoanRecord, 'frequency' | 'method' | 'principalMinor' | 'interestMinor'
  | 'installmentsCount' | 'firstDueDate' | 'skipSundays' | 'installmentMinor'>): ScheduleTerms {
  return {
    frequency: l.frequency, method: l.method, principalMinor: l.principalMinor, interestMinor: l.interestMinor,
    installmentsCount: l.installmentsCount, firstDueDate: l.firstDueDate, skipSundays: l.skipSundays,
    ...(l.method === 'FLAT' ? { installmentMinor: l.installmentMinor } : {}),
  };
}

/**
 * Validate terms and settle the stored installment amount. Throws LoanError
 * with the offending field. Pure: used by the form for its live preview too.
 */
export function planLoan(t: LoanTermsInput): { installmentMinor: Minor; schedule: Installment[] } {
  const bad = (field: string, msg: string): never => {
    throw new LoanError('INVALID_TERMS', msg, field);
  };
  if (!LOAN_FREQUENCIES.includes(t.frequency)) bad('frequency', 'Unknown frequency');
  if (!REPAYMENT_METHODS.includes(t.method)) bad('method', 'Unknown repayment method');
  if (!Number.isSafeInteger(t.principalMinor) || t.principalMinor <= 0 || t.principalMinor > MAX_MINOR) bad('principal', 'Principal must be more than zero');
  if (!Number.isSafeInteger(t.interestMinor) || t.interestMinor < 0 || t.interestMinor > MAX_MINOR) bad('interest', 'Interest cannot be negative');
  if (!Number.isSafeInteger(t.installmentsCount) || t.installmentsCount < 1 || t.installmentsCount > 3660) bad('installments', 'Installments must be between 1 and 3660');
  if (!Number.isSafeInteger(t.graceDays) || t.graceDays < 0 || t.graceDays > 60) bad('graceDays', 'Grace days must be between 0 and 60');
  if (t.firstDueDate < t.startDate) bad('firstDueDate', 'First due date cannot be before the start date');
  if (t.frequency === 'BULLET' && t.installmentsCount !== 1) bad('installments', 'A bullet loan has exactly one installment');

  const total = add(t.principalMinor, t.interestMinor);
  let fixed: Minor | undefined;
  if (t.method === 'FLAT') {
    if (t.installmentMinor != null) {
      if (!Number.isSafeInteger(t.installmentMinor) || t.installmentMinor <= 0) bad('installment', 'Installment must be more than zero');
      fixed = t.installmentMinor;
    } else {
      // Even split rounded up (integer paise via allocate, never float division).
      fixed = allocate(total, t.installmentsCount).reduce((m, x) => (x > m ? x : m), 0 as Minor);
    }
  }
  let schedule: Installment[];
  try {
    schedule = buildSchedule({
      frequency: t.frequency, method: t.method, principalMinor: t.principalMinor, interestMinor: t.interestMinor,
      installmentsCount: t.installmentsCount, firstDueDate: t.firstDueDate, skipSundays: t.skipSundays,
      ...(fixed !== undefined ? { installmentMinor: fixed } : {}),
    });
  } catch (e) {
    if (e instanceof LoanEngineError) {
      return bad(e.code === 'INVALID_TERMS' ? 'terms' : 'installment', e.message);
    }
    throw e;
  }
  const installmentMinor = (fixed ?? Math.max(...schedule.map((s) => s.amountMinor))) as Minor;
  return { installmentMinor, schedule };
}

function cleanBorrower(b: BorrowerInput) {
  const displayName = cleanLine(b.displayName, 120);
  if (!displayName) throw new LoanError('INVALID_INPUT', 'Name is required', 'displayName');
  let phone: string | null = null;
  if (b.phone && cleanLine(b.phone, 30)) {
    phone = normalisePhone(b.phone);
    if (!phone) throw new LoanError('INVALID_INPUT', 'Phone number is not valid', 'phone');
  }
  const opt = (v: string | null | undefined, max: number) => (v ? cleanLine(v, max) || null : null);
  return {
    displayName,
    phone,
    occupation: opt(b.occupation, 120),
    nativePlace: opt(b.nativePlace, 120),
    address: opt(b.address, 300),
    notes: b.notes ? cleanMultiline(b.notes, 1000) || null : null,
  };
}

export class LoanRepository {
  constructor(
    private readonly db: SqlDriver,
    private readonly ledger: LedgerRepository,
    private readonly clock: () => number = Date.now,
  ) {}

  /** Branches this user may lend in. */
  async lendingBranches(ctx: LoanContext): Promise<{ id: Uuid; name: string; code: string }[]> {
    if (ctx.role === 'COLLECTION_AGENT') return [];
    const all = await this.db.all<{ id: Uuid; name: string; code: string }>(
      'SELECT id, name, code FROM branches WHERE org_id = ? ORDER BY name', [ctx.orgId]);
    return ctx.role === 'OWNER' ? all : all.filter((b) => b.id === ctx.branchId);
  }

  async searchBorrowers(ctx: LoanContext, query: string, limit = 20): Promise<BorrowerRow[]> {
    const q = cleanLine(query, 60);
    const like = `%${q.replaceAll('\\', '\\\\').replaceAll('%', '\\%').replaceAll('_', '\\_')}%`;
    const rows = await this.db.all<{ id: Uuid; branch_id: Uuid; display_name: string; phone: string | null;
      occupation: string | null; native_place: string | null; address: string | null }>(
      `SELECT id, branch_id, display_name, phone, occupation, native_place, address FROM borrowers
        WHERE org_id = ? AND deleted_at IS NULL
          AND (display_name LIKE ? ESCAPE '\\' OR phone LIKE ? ESCAPE '\\')
        ORDER BY display_name COLLATE NOCASE LIMIT ?`,
      [ctx.orgId, like, like, Math.min(Math.max(limit, 1), 100)]);
    return rows.map((r) => ({ id: r.id, branchId: r.branch_id, displayName: r.display_name, phone: r.phone,
      occupation: r.occupation, nativePlace: r.native_place, address: r.address }));
  }

  /** Next free numeric loan number in this org, e.g. after L0041 → L0042. A suggestion; the user may change it. */
  async suggestLoanNo(ctx: LoanContext): Promise<string> {
    const rows = await this.db.all<{ loan_no: string }>('SELECT loan_no FROM loans WHERE org_id = ?', [ctx.orgId]);
    let max = 0;
    for (const r of rows) {
      const m = /(\d+)$/.exec(r.loan_no);
      if (m) max = Math.max(max, Number(m[1]));
    }
    return `L${String(max + 1).padStart(4, '0')}`;
  }

  async create(ctx: LoanContext, input: CreateLoanInput): Promise<LoanRecord> {
    if (ctx.role === 'COLLECTION_AGENT') throw new LoanError('FORBIDDEN', 'Collection agents cannot create loans');
    if (ctx.role === 'BRANCH_MANAGER' && input.branchId !== ctx.branchId) {
      throw new LoanError('FORBIDDEN', 'Managers can lend only in their own branch', 'branchId');
    }
    const loanNo = cleanLine(input.loanNo, 20);
    if (!LOAN_NO.test(loanNo)) {
      throw new LoanError('INVALID_INPUT', 'Loan number: up to 20 letters, digits, - or _', 'loanNo');
    }
    const { installmentMinor } = planLoan(input.terms);
    const newBorrower = 'new' in input.borrower ? cleanBorrower(input.borrower.new) : null;
    const t = input.terms;
    const now = toIsoTimestamp(this.clock());

    return this.db.transaction(async (tx) => {
      const branch = await tx.get<{ id: Uuid }>('SELECT id FROM branches WHERE id = ? AND org_id = ?', [input.branchId, ctx.orgId]);
      if (!branch) throw new LoanError('BRANCH_NOT_FOUND', 'Branch not found', 'branchId');
      const taken = await tx.get('SELECT 1 AS x FROM loans WHERE org_id = ? AND loan_no = ?', [ctx.orgId, loanNo]);
      if (taken) throw new LoanError('LOAN_NO_TAKEN', 'That loan number is already used', 'loanNo');

      let borrowerId: Uuid;
      if (newBorrower) {
        borrowerId = uuidv7();
        await tx.run(
          `INSERT INTO borrowers (id, org_id, branch_id, display_name, occupation, native_place, address, phone, notes,
             created_by, device_id, created_at, updated_at, row_version, dirty)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 1)`,
          [borrowerId, ctx.orgId, input.branchId, newBorrower.displayName, newBorrower.occupation, newBorrower.nativePlace,
            newBorrower.address, newBorrower.phone, newBorrower.notes, ctx.userId, ctx.deviceId, now, now]);
        await this.enqueueUpsert(tx, 'borrower', borrowerId, now);
      } else {
        borrowerId = (input.borrower as { id: Uuid }).id;
        const b = await tx.get('SELECT 1 AS x FROM borrowers WHERE id = ? AND org_id = ? AND deleted_at IS NULL', [borrowerId, ctx.orgId]);
        if (!b) throw new LoanError('BORROWER_NOT_FOUND', 'Borrower not found', 'borrower');
      }

      const loanId = uuidv7();
      await tx.run(
        `INSERT INTO loans (id, org_id, branch_id, borrower_id, loan_no, frequency, repayment_method, principal_minor,
           interest_minor, installment_minor, installments_count, start_date, first_due_date, grace_days, skip_sundays,
           status, created_by, device_id, created_at, updated_at, row_version, dirty)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'ACTIVE', ?, ?, ?, ?, 1, 1)`,
        [loanId, ctx.orgId, input.branchId, borrowerId, loanNo, t.frequency, t.method, t.principalMinor, t.interestMinor,
          installmentMinor, t.installmentsCount, t.startDate, t.firstDueDate, t.graceDays, t.skipSundays ? 1 : 0,
          ctx.userId, ctx.deviceId, now, now]);
      await this.enqueueUpsert(tx, 'loan', loanId, now);
      await tx.run('INSERT INTO local_audit (at, actor_id, action, entity, entity_id, detail) VALUES (?, ?, ?, ?, ?, ?)', [
        now, ctx.userId, 'loan.created', 'loan', loanId,
        JSON.stringify({ loanNo, principal: t.principalMinor, interest: t.interestMinor, borrower: borrowerId }),
      ]);
      const row = await tx.get<LoanDbRow>(`${LOAN_SELECT} WHERE l.id = ?`, [loanId]);
      return toRecord(row!);
    });
  }

  /** Every loan of the org with its live position, most urgent first. */
  async list(ctx: LoanContext, asOf: IsoDate = dateInZone(this.clock(), ctx.timeZone)): Promise<LoanSummary[]> {
    const rows = await this.db.all<LoanDbRow>(`${LOAN_SELECT} WHERE l.org_id = ? ORDER BY l.loan_no`, [ctx.orgId]);
    const entries = await this.db.all<{ id: Uuid; loan_id: Uuid; kind: LedgerEntry['kind']; direction: LedgerEntry['direction'];
      amount_minor: number; parent_txn_id: Uuid | null; value_date: IsoDate }>(
      `SELECT e.id, e.loan_id, e.kind, e.direction, e.amount_minor, e.parent_txn_id, e.value_date
         FROM ledger_entries e WHERE e.org_id = ? ORDER BY e.loan_id, e.chain_index`, [ctx.orgId]);
    const byLoan = new Map<Uuid, { id: Uuid; kind: LedgerEntry['kind']; direction: LedgerEntry['direction'];
      amountMinor: Minor; parentTxnId: Uuid | null; valueDate: IsoDate }[]>();
    for (const e of entries) {
      const list = byLoan.get(e.loan_id) ?? [];
      list.push({ id: e.id, kind: e.kind, direction: e.direction, amountMinor: e.amount_minor as Minor,
        parentTxnId: e.parent_txn_id, valueDate: e.value_date });
      byLoan.set(e.loan_id, list);
    }
    const out = rows.map((r) => {
      const rec = toRecord(r);
      const schedule = buildSchedule(scheduleTermsOf(rec));
      return { ...rec, position: loanPosition(schedule, byLoan.get(rec.id) ?? [], asOf, rec.graceDays) };
    });
    const rank = { OVERDUE: 0, GRACE: 1, CURRENT: 2, CLOSED: 3 } as const;
    return out.sort((a, b) =>
      rank[a.position.status] - rank[b.position.status] || b.position.dpd - a.position.dpd || a.loanNo.localeCompare(b.loanNo));
  }

  async get(ctx: LoanContext, loanId: Uuid, asOf: IsoDate = dateInZone(this.clock(), ctx.timeZone)): Promise<LoanDetail> {
    const row = await this.db.get<LoanDbRow>(`${LOAN_SELECT} WHERE l.id = ? AND l.org_id = ?`, [loanId, ctx.orgId]);
    if (!row) throw new LoanError('LOAN_NOT_FOUND', 'Loan not found');
    const rec = toRecord(row);
    const schedule = buildSchedule(scheduleTermsOf(rec));
    const entries = await this.ledger.listByLoan(loanId);
    const position = loanPosition(schedule, entries, asOf, rec.graceDays);
    const passbook = buildPassbook(add(rec.principalMinor, rec.interestMinor), entries);
    return { ...rec, position, schedule, entries, passbook };
  }

  /** Payments in force (not reversed) with this value date: the day's collection. */
  async collectedOn(ctx: LoanContext, date: IsoDate): Promise<{ count: number; totalMinor: Minor }> {
    const r = await this.db.get<{ n: number; total: number | null }>(
      `SELECT count(*) AS n, sum(e.amount_minor) AS total FROM ledger_entries e
        WHERE e.org_id = ? AND e.kind = 'PAYMENT' AND e.value_date = ?
          AND NOT EXISTS (SELECT 1 FROM ledger_entries r WHERE r.parent_txn_id = e.id AND r.kind = 'REVERSAL')`,
      [ctx.orgId, date]);
    return { count: r?.n ?? 0, totalMinor: (r?.total ?? 0) as Minor };
  }

  /** One pending UPSERT per row is enough: the push sends the row as it is at push time. */
  private async enqueueUpsert(tx: SqlExecutor, entity: 'borrower' | 'loan', id: Uuid, at: string): Promise<void> {
    const pending = await tx.get(
      `SELECT 1 AS x FROM sync_outbox WHERE entity_id = ? AND op = 'UPSERT' AND status = 'PENDING'`, [id]);
    if (pending) return;
    await tx.run(
      `INSERT INTO sync_outbox (client_mutation_id, entity, entity_id, op, status, created_at, updated_at)
       VALUES (?, ?, ?, 'UPSERT', 'PENDING', ?, ?)`,
      [uuidv7(), entity, id, at, at]);
  }
}
