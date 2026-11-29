import {
  add,
  cleanLine,
  cleanMultiline,
  computeEntryHash,
  dateInZone,
  GENESIS_HASH,
  mulDiv,
  outstandingEffect,
  sub,
  toIsoTimestamp,
  uuidv7,
  verifyChain,
  type ChainVerification,
  type Direction,
  type GeoTag,
  type HashableEntry,
  type IsoDate,
  type IsoTimestamp,
  type LedgerEntry,
  type LedgerKind,
  type Minor,
  type PaymentMode,
  type Role,
  type Uuid,
} from '@vsm/shared';
import type { SqlDriver, SqlExecutor } from '../driver';

export interface LedgerContext {
  orgId: Uuid;
  userId: Uuid;
  deviceId: Uuid;
  role: Role;
  /** IANA zone of the org, used for "today" and same-day rules. */
  timeZone: string;
}

export interface PaymentInput {
  loanId: Uuid;
  amountMinor: Minor;
  mode: PaymentMode;
  valueDate: IsoDate;
  geo?: GeoTag | null;
  /** Accept an amount above the outstanding balance (explicit user confirmation). */
  allowOverpayment?: boolean;
}

export interface ReversalInput {
  parentId: Uuid;
  reason: string;
}

export interface AdjustmentInput {
  loanId: Uuid;
  direction: Direction;
  amountMinor: Minor;
  valueDate: IsoDate;
  reason: string;
  /** Optional link to the entry this corrects. */
  parentTxnId?: Uuid | null;
}

export type LedgerErrorCode =
  | 'LOAN_NOT_FOUND'
  | 'LOAN_NOT_ACTIVE'
  | 'INVALID_AMOUNT'
  | 'OVERPAYMENT'
  | 'FUTURE_DATE'
  | 'PARENT_NOT_FOUND'
  | 'ALREADY_REVERSED'
  | 'CANNOT_REVERSE_REVERSAL'
  | 'REASON_REQUIRED'
  | 'FORBIDDEN';

export class LedgerError extends Error {
  override readonly name = 'LedgerError';
  constructor(readonly code: LedgerErrorCode, message: string) {
    super(message);
  }
}

interface LoanRow {
  id: string;
  org_id: string;
  branch_id: string;
  status: string;
  principal_minor: number;
  interest_minor: number;
}

interface EntryRow {
  id: string;
  org_id: string;
  branch_id: string;
  loan_id: string;
  chain_index: number;
  kind: string;
  direction: string;
  amount_minor: number;
  principal_minor: number;
  interest_minor: number;
  mode: string | null;
  receipt_no: string | null;
  value_date: string;
  occurred_at: string;
  parent_txn_id: string | null;
  reason: string | null;
  gps_lat: number | null;
  gps_lng: number | null;
  gps_accuracy_m: number | null;
  collector_id: string;
  device_id: string;
  client_mutation_id: string;
  prev_hash: string;
  entry_hash: string;
  server_seq: number | null;
}

const ENTRY_COLUMNS = `id, org_id, branch_id, loan_id, chain_index, kind, direction, amount_minor,
  principal_minor, interest_minor, mode, receipt_no, value_date, occurred_at, parent_txn_id, reason,
  gps_lat, gps_lng, gps_accuracy_m, collector_id, device_id, client_mutation_id, prev_hash, entry_hash, server_seq`;

function toEntry(r: EntryRow): LedgerEntry {
  return {
    id: r.id as Uuid,
    orgId: r.org_id as Uuid,
    branchId: r.branch_id as Uuid,
    loanId: r.loan_id as Uuid,
    chainIndex: r.chain_index,
    kind: r.kind as LedgerKind,
    direction: r.direction as Direction,
    amountMinor: r.amount_minor as Minor,
    principalMinor: r.principal_minor as Minor,
    interestMinor: r.interest_minor as Minor,
    mode: r.mode as PaymentMode | null,
    receiptNo: r.receipt_no,
    valueDate: r.value_date as IsoDate,
    occurredAt: r.occurred_at as IsoTimestamp,
    parentTxnId: r.parent_txn_id as Uuid | null,
    reason: r.reason,
    geo:
      r.gps_lat !== null && r.gps_lng !== null
        ? { lat: r.gps_lat, lng: r.gps_lng, accuracyM: r.gps_accuracy_m ?? 0 }
        : null,
    collectorId: r.collector_id as Uuid,
    deviceId: r.device_id as Uuid,
    clientMutationId: r.client_mutation_id as Uuid,
    prevHash: r.prev_hash,
    entryHash: r.entry_hash,
    serverSeq: r.server_seq,
  };
}

const opposite = (d: Direction): Direction => (d === 'CREDIT' ? 'DEBIT' : 'CREDIT');

/**
 * Append-only, hash-chained ledger on the encrypted device database.
 *
 * Every append runs in one transaction that: reads the loan's chain head,
 * validates business rules, computes the SHA-256 entry hash, inserts the
 * entry, enqueues it in the sync outbox and writes a local audit row. The
 * driver's single queue serialises appends, so two taps cannot fork a chain.
 */
export class LedgerRepository {
  constructor(
    private readonly db: SqlDriver,
    private readonly clock: () => number = Date.now,
  ) {}

  async recordPayment(ctx: LedgerContext, input: PaymentInput): Promise<LedgerEntry> {
    if (!Number.isSafeInteger(input.amountMinor) || input.amountMinor <= 0) {
      throw new LedgerError('INVALID_AMOUNT', 'Payment amount must be above zero');
    }
    return this.db.transaction(async (tx) => {
      const loan = await this.loadLoan(tx, ctx, input.loanId);
      if (loan.status !== 'ACTIVE') {
        throw new LedgerError('LOAN_NOT_ACTIVE', `Loan is ${loan.status}; payments are not accepted`);
      }
      this.assertNotFuture(ctx, input.valueDate);
      const outstanding = await this.outstandingTx(tx, loan);
      if (input.amountMinor > outstanding && !input.allowOverpayment) {
        throw new LedgerError('OVERPAYMENT', 'Amount is more than the outstanding balance');
      }
      const split = splitPayment(loan, input.amountMinor);
      return this.append(tx, ctx, loan, {
        kind: 'PAYMENT',
        direction: 'CREDIT',
        amountMinor: input.amountMinor,
        principalMinor: split.principal,
        interestMinor: split.interest,
        mode: input.mode,
        valueDate: input.valueDate,
        parentTxnId: null,
        reason: null,
        geo: input.geo ?? null,
        withReceipt: true,
      });
    });
  }

  async reverse(ctx: LedgerContext, input: ReversalInput): Promise<LedgerEntry> {
    const reason = cleanMultiline(input.reason, 500);
    if (reason.length < 3) throw new LedgerError('REASON_REQUIRED', 'A reversal needs a reason');
    return this.db.transaction(async (tx) => {
      const parentRow = await tx.get<EntryRow>(`SELECT ${ENTRY_COLUMNS} FROM ledger_entries WHERE id = ? AND org_id = ?`, [
        input.parentId,
        ctx.orgId,
      ]);
      if (!parentRow) throw new LedgerError('PARENT_NOT_FOUND', 'Entry to reverse was not found');
      const parent = toEntry(parentRow);
      if (parent.kind === 'REVERSAL') {
        throw new LedgerError('CANNOT_REVERSE_REVERSAL', 'A reversal cannot be reversed; record a new entry');
      }
      const already = await tx.get<{ id: string }>(
        `SELECT id FROM ledger_entries WHERE parent_txn_id = ? AND kind = 'REVERSAL'`,
        [parent.id],
      );
      if (already) throw new LedgerError('ALREADY_REVERSED', 'This entry was already reversed');
      if (ctx.role === 'COLLECTION_AGENT') {
        const today = dateInZone(this.clock(), ctx.timeZone);
        if (parent.collectorId !== ctx.userId || parent.valueDate !== today) {
          throw new LedgerError('FORBIDDEN', 'Agents can only reverse their own entries on the same day');
        }
      }
      const loan = await this.loadLoan(tx, ctx, parent.loanId);
      return this.append(tx, ctx, loan, {
        kind: 'REVERSAL',
        direction: opposite(parent.direction),
        amountMinor: parent.amountMinor,
        principalMinor: parent.principalMinor,
        interestMinor: parent.interestMinor,
        mode: null,
        valueDate: dateInZone(this.clock(), ctx.timeZone),
        parentTxnId: parent.id,
        reason,
        geo: null,
        withReceipt: false,
      });
    });
  }

  async adjust(ctx: LedgerContext, input: AdjustmentInput): Promise<LedgerEntry> {
    if (ctx.role === 'COLLECTION_AGENT') throw new LedgerError('FORBIDDEN', 'Agents cannot post adjustments');
    if (!Number.isSafeInteger(input.amountMinor) || input.amountMinor <= 0) {
      throw new LedgerError('INVALID_AMOUNT', 'Adjustment amount must be above zero');
    }
    const reason = cleanMultiline(input.reason, 500);
    if (reason.length < 3) throw new LedgerError('REASON_REQUIRED', 'An adjustment needs a reason');
    return this.db.transaction(async (tx) => {
      const loan = await this.loadLoan(tx, ctx, input.loanId);
      this.assertNotFuture(ctx, input.valueDate);
      if (input.parentTxnId) {
        const p = await tx.get<{ loan_id: string }>('SELECT loan_id FROM ledger_entries WHERE id = ?', [input.parentTxnId]);
        if (!p || p.loan_id !== loan.id) throw new LedgerError('PARENT_NOT_FOUND', 'Linked entry is not on this loan');
      }
      return this.append(tx, ctx, loan, {
        kind: 'ADJUSTMENT',
        direction: input.direction,
        amountMinor: input.amountMinor,
        principalMinor: input.amountMinor,
        interestMinor: 0 as Minor,
        mode: null,
        valueDate: input.valueDate,
        parentTxnId: input.parentTxnId ?? null,
        reason,
        geo: null,
        withReceipt: false,
      });
    });
  }

  async listByLoan(loanId: Uuid): Promise<LedgerEntry[]> {
    const rows = await this.db.all<EntryRow>(
      `SELECT ${ENTRY_COLUMNS} FROM ledger_entries WHERE loan_id = ? ORDER BY chain_index`,
      [loanId],
    );
    return rows.map(toEntry);
  }

  async outstanding(loanId: Uuid): Promise<Minor> {
    return this.db.transaction(async (tx) => {
      const loan = await tx.get<LoanRow>(
        'SELECT id, org_id, branch_id, status, principal_minor, interest_minor FROM loans WHERE id = ?',
        [loanId],
      );
      if (!loan) throw new LedgerError('LOAN_NOT_FOUND', 'Loan not found');
      return this.outstandingTx(tx, loan);
    });
  }

  async verifyLoanChain(loanId: Uuid): Promise<ChainVerification> {
    return verifyChain(await this.listByLoan(loanId));
  }

  /** Recompute every chain on the device. Used by the integrity screen and before sync. */
  async verifyAll(): Promise<{ loans: number; entries: number; broken: { loanId: Uuid; result: ChainVerification }[] }> {
    const loans = await this.db.all<{ loan_id: string }>('SELECT DISTINCT loan_id FROM ledger_entries ORDER BY loan_id');
    let entries = 0;
    const broken: { loanId: Uuid; result: ChainVerification }[] = [];
    for (const { loan_id } of loans) {
      const list = await this.listByLoan(loan_id as Uuid);
      entries += list.length;
      const result = await verifyChain(list);
      if (!result.ok) broken.push({ loanId: loan_id as Uuid, result });
    }
    return { loans: loans.length, entries, broken };
  }

  /**
   * Move this device's not-yet-synced tail of a loan's chain on top of a new
   * base (the server head after other devices' entries arrived), recomputing
   * each hash. Content of the entries is unchanged; only chain_index,
   * prev_hash and entry_hash move, which the local trigger permits solely for
   * rows with server_seq IS NULL.
   */
  async rebaseUnsynced(loanId: Uuid, base: { nextIndex: number; prevHash: string }): Promise<LedgerEntry[]> {
    return this.db.transaction(async (tx) => {
      const pending = (
        await tx.all<EntryRow>(
          `SELECT ${ENTRY_COLUMNS} FROM ledger_entries WHERE loan_id = ? AND server_seq IS NULL ORDER BY chain_index`,
          [loanId],
        )
      ).map(toEntry);
      if (pending.length === 0) return [];
      const first = pending[0]!;
      if (base.nextIndex < first.chainIndex) {
        throw new Error('Rebase target is behind the local unsynced tail');
      }
      const moved: LedgerEntry[] = [];
      let prev = base.prevHash;
      for (let i = 0; i < pending.length; i++) {
        const e = { ...pending[i]!, chainIndex: base.nextIndex + i, prevHash: prev };
        e.entryHash = await computeEntryHash(e);
        moved.push(e);
        prev = e.entryHash;
      }
      // Highest index first so every target slot is already free.
      for (let i = moved.length - 1; i >= 0; i--) {
        const e = moved[i]!;
        await tx.run('UPDATE ledger_entries SET chain_index = ?, prev_hash = ?, entry_hash = ? WHERE id = ?', [
          e.chainIndex,
          e.prevHash,
          e.entryHash,
          e.id,
        ]);
      }
      return moved;
    });
  }

  // ------------------------------------------------------------------ internals

  private async loadLoan(tx: SqlExecutor, ctx: LedgerContext, loanId: Uuid): Promise<LoanRow> {
    const loan = await tx.get<LoanRow>(
      'SELECT id, org_id, branch_id, status, principal_minor, interest_minor FROM loans WHERE id = ? AND org_id = ?',
      [loanId, ctx.orgId],
    );
    if (!loan) throw new LedgerError('LOAN_NOT_FOUND', 'Loan not found');
    return loan;
  }

  private assertNotFuture(ctx: LedgerContext, valueDate: IsoDate): void {
    if (valueDate > dateInZone(this.clock(), ctx.timeZone)) {
      throw new LedgerError('FUTURE_DATE', 'That date is in the future');
    }
  }

  private async outstandingTx(tx: SqlExecutor, loan: LoanRow): Promise<Minor> {
    const rows = await tx.all<{ direction: Direction; amount_minor: number }>(
      'SELECT direction, amount_minor FROM ledger_entries WHERE loan_id = ?',
      [loan.id],
    );
    let bal = add(loan.principal_minor as Minor, loan.interest_minor as Minor);
    for (const r of rows) {
      bal = add(bal, outstandingEffect({ direction: r.direction, amountMinor: r.amount_minor as Minor }));
    }
    return bal;
  }

  private async nextReceiptNo(tx: SqlExecutor, ctx: LedgerContext, valueDate: IsoDate): Promise<string> {
    // Offline-unique without coordination: <device tag>-<yyyymmdd>-<counter>.
    const key = `receipt_seq:${valueDate}`;
    const row = await tx.get<{ value: string }>('SELECT value FROM kv WHERE key = ?', [key]);
    const n = (row ? Number(row.value) : 0) + 1;
    await tx.run('INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value', [
      key,
      String(n),
    ]);
    const tag = ctx.deviceId.replaceAll('-', '').slice(-4).toUpperCase();
    return `${tag}-${valueDate.replaceAll('-', '')}-${String(n).padStart(3, '0')}`;
  }

  private async append(
    tx: SqlExecutor,
    ctx: LedgerContext,
    loan: LoanRow,
    p: {
      kind: LedgerKind;
      direction: Direction;
      amountMinor: Minor;
      principalMinor: Minor;
      interestMinor: Minor;
      mode: PaymentMode | null;
      valueDate: IsoDate;
      parentTxnId: Uuid | null;
      reason: string | null;
      geo: GeoTag | null;
      withReceipt: boolean;
    },
  ): Promise<LedgerEntry> {
    const head = await tx.get<{ chain_index: number; entry_hash: string }>(
      'SELECT chain_index, entry_hash FROM ledger_entries WHERE loan_id = ? ORDER BY chain_index DESC LIMIT 1',
      [loan.id],
    );
    const occurredAt = toIsoTimestamp(this.clock());
    const hashable: HashableEntry = {
      orgId: ctx.orgId,
      branchId: loan.branch_id as Uuid,
      loanId: loan.id as Uuid,
      id: uuidv7(this.clock()),
      chainIndex: head ? head.chain_index + 1 : 0,
      kind: p.kind,
      direction: p.direction,
      amountMinor: p.amountMinor,
      principalMinor: p.principalMinor,
      interestMinor: p.interestMinor,
      mode: p.mode,
      valueDate: p.valueDate,
      occurredAt,
      parentTxnId: p.parentTxnId,
      reason: p.reason,
      receiptNo: p.withReceipt ? cleanLine(await this.nextReceiptNo(tx, ctx, p.valueDate), 40) : null,
      collectorId: ctx.userId,
      deviceId: ctx.deviceId,
      clientMutationId: uuidv7(this.clock()),
      prevHash: head ? head.entry_hash : GENESIS_HASH,
    };
    const entryHash = await computeEntryHash(hashable);
    const entry: LedgerEntry = { ...hashable, geo: p.geo, entryHash, serverSeq: null };

    await tx.run(
      `INSERT INTO ledger_entries (${ENTRY_COLUMNS}) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [
        entry.id, entry.orgId, entry.branchId, entry.loanId, entry.chainIndex, entry.kind, entry.direction,
        entry.amountMinor, entry.principalMinor, entry.interestMinor, entry.mode, entry.receiptNo, entry.valueDate,
        entry.occurredAt, entry.parentTxnId, entry.reason, entry.geo?.lat ?? null, entry.geo?.lng ?? null,
        entry.geo?.accuracyM ?? null, entry.collectorId, entry.deviceId, entry.clientMutationId, entry.prevHash,
        entry.entryHash, null,
      ],
    );
    await tx.run(
      `INSERT INTO sync_outbox (client_mutation_id, entity, entity_id, op, status, created_at, updated_at)
       VALUES (?, 'ledger_entry', ?, 'APPEND', 'PENDING', ?, ?)`,
      [entry.clientMutationId, entry.id, occurredAt, occurredAt],
    );
    await tx.run('INSERT INTO local_audit (at, actor_id, action, entity, entity_id, detail) VALUES (?, ?, ?, ?, ?, ?)', [
      occurredAt,
      ctx.userId,
      `ledger.${entry.kind.toLowerCase()}`,
      'loan',
      entry.loanId,
      JSON.stringify({ entry: entry.id, amount: entry.amountMinor, direction: entry.direction }),
    ]);
    return entry;
  }
}

/**
 * Split a collection into principal and interest in the loan's own ratio, so
 * flat-interest loans earn interest evenly across installments. Exact: the
 * two parts always sum to the amount.
 */
export function splitPayment(
  loan: Pick<LoanRow, 'principal_minor' | 'interest_minor'>,
  amount: Minor,
): { principal: Minor; interest: Minor } {
  if (loan.interest_minor === 0) return { principal: amount, interest: 0 as Minor };
  const total = loan.principal_minor + loan.interest_minor;
  const interest = mulDiv(amount, loan.interest_minor, total);
  return { principal: sub(amount, interest), interest };
}
