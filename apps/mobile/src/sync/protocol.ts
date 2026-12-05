/**
 * Wire format between the device and `public.sync_push` / `public.sync_pull`
 * (supabase/migrations/004_sync_rpc.sql). Column names are snake_case, exactly
 * as in SQL. Everything that arrives from the network is validated here
 * before it reaches the database.
 */
import {
  isHash, isIsoDate, isIsoTimestamp, isUuid,
  type Direction, type IsoDate, type IsoTimestamp, type LedgerEntry, type LedgerKind, type Minor, type PaymentMode, type Uuid,
} from '@vsm/shared';

export interface WireEntry {
  id: string;
  org_id: string;
  branch_id: string;
  loan_id: string;
  chain_index: number;
  kind: LedgerKind;
  direction: Direction;
  amount_minor: number;
  principal_minor: number;
  interest_minor: number;
  mode: PaymentMode | null;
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
  server_seq?: number | null;
}

export type PushStatus = 'APPLIED' | 'DUPLICATE' | 'CONFLICT' | 'SKIPPED' | 'REJECTED';

export type PushResult =
  | { id: Uuid; status: 'APPLIED' | 'DUPLICATE'; chainIndex: number; prevHash: string; entryHash: string; serverSeq: number }
  | { id: Uuid; status: 'CONFLICT'; expectedIndex: number; expectedPrevHash: string }
  | { id: Uuid; status: 'SKIPPED' }
  | { id: Uuid; status: 'REJECTED'; code: string; message: string };

export interface WireBranch { id: string; org_id: string; name: string; code: string; city: string | null; server_seq: number }

export interface WireBorrower {
  id: string; org_id: string; branch_id: string; display_name: string; occupation: string | null;
  native_place: string | null; address: string | null; phone: string | null; notes: string | null;
  created_by: string; device_id: string; created_at: string; updated_at: string; deleted_at: string | null;
  row_version: number; server_seq: number;
}

export interface WireLoan {
  id: string; org_id: string; branch_id: string; borrower_id: string; loan_no: string; frequency: string;
  repayment_method: string;
  principal_minor: number; interest_minor: number; installment_minor: number; installments_count: number;
  start_date: string; first_due_date: string; grace_days: number; skip_sundays: boolean; status: string;
  assigned_agent_id: string | null; closed_at: string | null; created_by: string; device_id: string;
  created_at: string; updated_at: string; row_version: number; server_seq: number;
}

export type PullItem =
  | { entity: 'branch'; data: WireBranch }
  | { entity: 'borrower'; data: WireBorrower }
  | { entity: 'loan'; data: WireLoan }
  | { entity: 'ledger_entry'; data: WireEntry };

export interface PullPage {
  /** Rows with server_seq above the watermark, oldest first. */
  rows: PullItem[];
  /** Parents of `rows` beyond the watermark's reach; applied first, never advance it. */
  deps: PullItem[];
  maxSeq: number;
  hasMore: boolean;
}

export class ProtocolError extends Error {
  override readonly name = 'ProtocolError';
}

const fail = (what: string): never => {
  throw new ProtocolError(`Server sent an invalid ${what}`);
};
const obj = (v: unknown, what: string): Record<string, unknown> =>
  v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : fail(what);
const int = (v: unknown, what: string): number => {
  const n = typeof v === 'string' && /^-?\d+$/.test(v) ? Number(v) : v;
  return typeof n === 'number' && Number.isSafeInteger(n) ? n : fail(what);
};
const str = (v: unknown, what: string): string => (typeof v === 'string' ? v : fail(what));
const optStr = (v: unknown, what: string): string | null => (v === null || v === undefined ? null : str(v, what));
const optNum = (v: unknown, what: string): number | null =>
  v === null || v === undefined ? null : typeof v === 'number' && Number.isFinite(v) ? v : fail(what);
const uuid = (v: unknown, what: string): Uuid => (isUuid(v) ? v : fail(what));
const optUuid = (v: unknown, what: string): Uuid | null => (v === null || v === undefined ? null : uuid(v, what));
const hash = (v: unknown, what: string): string => (isHash(v) ? v : fail(what));
const oneOf = <T extends string>(v: unknown, allowed: readonly T[], what: string): T =>
  typeof v === 'string' && (allowed as readonly string[]).includes(v) ? (v as T) : fail(what);

export function entryToWire(e: LedgerEntry): WireEntry {
  return {
    id: e.id, org_id: e.orgId, branch_id: e.branchId, loan_id: e.loanId, chain_index: e.chainIndex,
    kind: e.kind, direction: e.direction, amount_minor: e.amountMinor, principal_minor: e.principalMinor,
    interest_minor: e.interestMinor, mode: e.mode, receipt_no: e.receiptNo, value_date: e.valueDate,
    occurred_at: e.occurredAt, parent_txn_id: e.parentTxnId, reason: e.reason,
    gps_lat: e.geo?.lat ?? null, gps_lng: e.geo?.lng ?? null, gps_accuracy_m: e.geo?.accuracyM ?? null,
    collector_id: e.collectorId, device_id: e.deviceId, client_mutation_id: e.clientMutationId,
    prev_hash: e.prevHash, entry_hash: e.entryHash,
  };
}

export function wireToEntry(v: unknown): LedgerEntry {
  const w = obj(v, 'ledger entry');
  const valueDate = str(w['value_date'], 'value_date');
  const occurredAt = str(w['occurred_at'], 'occurred_at');
  if (!isIsoDate(valueDate)) fail('value_date');
  if (!isIsoTimestamp(occurredAt)) fail('occurred_at');
  const lat = optNum(w['gps_lat'], 'gps_lat');
  const lng = optNum(w['gps_lng'], 'gps_lng');
  return {
    id: uuid(w['id'], 'id'),
    orgId: uuid(w['org_id'], 'org_id'),
    branchId: uuid(w['branch_id'], 'branch_id'),
    loanId: uuid(w['loan_id'], 'loan_id'),
    chainIndex: int(w['chain_index'], 'chain_index'),
    kind: oneOf(w['kind'], ['PAYMENT', 'REVERSAL', 'ADJUSTMENT'] as const, 'kind'),
    direction: oneOf(w['direction'], ['CREDIT', 'DEBIT'] as const, 'direction'),
    amountMinor: int(w['amount_minor'], 'amount_minor') as Minor,
    principalMinor: int(w['principal_minor'], 'principal_minor') as Minor,
    interestMinor: int(w['interest_minor'], 'interest_minor') as Minor,
    mode: w['mode'] === null || w['mode'] === undefined ? null : oneOf(w['mode'], ['CASH', 'UPI', 'BANK'] as const, 'mode'),
    receiptNo: optStr(w['receipt_no'], 'receipt_no'),
    valueDate: valueDate as IsoDate,
    occurredAt: occurredAt as IsoTimestamp,
    parentTxnId: optUuid(w['parent_txn_id'], 'parent_txn_id'),
    reason: optStr(w['reason'], 'reason'),
    geo: lat !== null && lng !== null ? { lat, lng, accuracyM: optNum(w['gps_accuracy_m'], 'gps_accuracy_m') ?? 0 } : null,
    collectorId: uuid(w['collector_id'], 'collector_id'),
    deviceId: uuid(w['device_id'], 'device_id'),
    clientMutationId: uuid(w['client_mutation_id'], 'client_mutation_id'),
    prevHash: hash(w['prev_hash'], 'prev_hash'),
    entryHash: hash(w['entry_hash'], 'entry_hash'),
    serverSeq: int(w['server_seq'], 'server_seq'),
  };
}

// ---------------------------------------------------------------- upsert (005)

/** One borrower/loan write. base_version null = insert; n = update of a row the server holds at version n. */
export interface WireUpsert {
  client_mutation_id: string;
  entity: 'borrower' | 'loan';
  base_version: number | null;
  data: Record<string, unknown>;
}

export type UpsertResult =
  | { clientMutationId: Uuid; status: 'APPLIED' | 'DUPLICATE'; rowVersion: number; serverSeq: number }
  | { clientMutationId: Uuid; status: 'CONFLICT' }
  | { clientMutationId: Uuid; status: 'REJECTED'; code: string; message: string };

export function parseUpsertResults(v: unknown, sent: readonly WireUpsert[]): UpsertResult[] {
  if (!Array.isArray(v) || v.length !== sent.length) fail('upsert response');
  return (v as unknown[]).map((raw, i): UpsertResult => {
    const r = obj(raw, 'upsert result');
    const clientMutationId = uuid(r['client_mutation_id'], 'upsert result id');
    if (clientMutationId !== sent[i]!.client_mutation_id) fail('upsert result order');
    const status = oneOf(r['status'], ['APPLIED', 'DUPLICATE', 'CONFLICT', 'REJECTED'] as const, 'upsert status');
    switch (status) {
      case 'APPLIED':
      case 'DUPLICATE':
        return { clientMutationId, status, rowVersion: int(r['row_version'], 'row_version'), serverSeq: int(r['server_seq'], 'server_seq') };
      case 'CONFLICT':
        return { clientMutationId, status };
      case 'REJECTED':
        return { clientMutationId, status, code: str(r['code'], 'code').slice(0, 10), message: str(r['message'] ?? '', 'message').slice(0, 300) };
    }
  });
}

export function parsePushResults(v: unknown, sent: readonly WireEntry[]): PushResult[] {
  if (!Array.isArray(v) || v.length !== sent.length) fail('push response');
  return (v as unknown[]).map((raw, i): PushResult => {
    const r = obj(raw, 'push result');
    const id = uuid(r['id'], 'push result id');
    if (id !== sent[i]!.id) fail('push result order');
    const status = oneOf(r['status'], ['APPLIED', 'DUPLICATE', 'CONFLICT', 'SKIPPED', 'REJECTED'] as const, 'push status');
    switch (status) {
      case 'APPLIED':
      case 'DUPLICATE':
        return {
          id, status,
          chainIndex: int(r['chain_index'], 'chain_index'),
          prevHash: hash(r['prev_hash'], 'prev_hash'),
          entryHash: hash(r['entry_hash'], 'entry_hash'),
          serverSeq: int(r['server_seq'], 'server_seq'),
        };
      case 'CONFLICT': {
        const x = obj(r['expected'], 'conflict detail');
        return { id, status, expectedIndex: int(x['expected_index'], 'expected_index'), expectedPrevHash: hash(x['expected_prev_hash'], 'expected_prev_hash') };
      }
      case 'SKIPPED':
        return { id, status };
      case 'REJECTED':
        return { id, status, code: str(r['code'], 'code').slice(0, 10), message: str(r['message'] ?? '', 'message').slice(0, 300) };
    }
  });
}

function parseItem(raw: unknown): PullItem {
  const it = obj(raw, 'pull item');
  const d = obj(it['data'], 'pull data');
  switch (it['entity']) {
    case 'branch':
      return { entity: 'branch', data: {
        id: uuid(d['id'], 'branch id'), org_id: uuid(d['org_id'], 'org_id'), name: str(d['name'], 'name'),
        code: str(d['code'], 'code'), city: optStr(d['city'], 'city'), server_seq: int(d['server_seq'], 'server_seq') } };
    case 'borrower':
      return { entity: 'borrower', data: {
        id: uuid(d['id'], 'borrower id'), org_id: uuid(d['org_id'], 'org_id'), branch_id: uuid(d['branch_id'], 'branch_id'),
        display_name: str(d['display_name'], 'display_name'), occupation: optStr(d['occupation'], 'occupation'),
        native_place: optStr(d['native_place'], 'native_place'), address: optStr(d['address'], 'address'),
        phone: optStr(d['phone'], 'phone'), notes: optStr(d['notes'], 'notes'), created_by: uuid(d['created_by'], 'created_by'),
        device_id: uuid(d['device_id'], 'device_id'), created_at: str(d['created_at'], 'created_at'),
        updated_at: str(d['updated_at'], 'updated_at'), deleted_at: optStr(d['deleted_at'], 'deleted_at'),
        row_version: int(d['row_version'], 'row_version'), server_seq: int(d['server_seq'], 'server_seq') } };
    case 'loan':
      return { entity: 'loan', data: {
        id: uuid(d['id'], 'loan id'), org_id: uuid(d['org_id'], 'org_id'), branch_id: uuid(d['branch_id'], 'branch_id'),
        borrower_id: uuid(d['borrower_id'], 'borrower_id'), loan_no: str(d['loan_no'], 'loan_no'),
        frequency: oneOf(d['frequency'], ['DAILY', 'WEEKLY', 'MONTHLY', 'BULLET'] as const, 'frequency'),
        repayment_method: oneOf(d['repayment_method'], ['FLAT', 'INTEREST_ONLY'] as const, 'repayment_method'),
        principal_minor: int(d['principal_minor'], 'principal_minor'), interest_minor: int(d['interest_minor'], 'interest_minor'),
        installment_minor: int(d['installment_minor'], 'installment_minor'),
        installments_count: int(d['installments_count'], 'installments_count'),
        start_date: str(d['start_date'], 'start_date'), first_due_date: str(d['first_due_date'], 'first_due_date'),
        grace_days: int(d['grace_days'], 'grace_days'),
        skip_sundays: typeof d['skip_sundays'] === 'boolean' ? (d['skip_sundays'] as boolean) : fail('skip_sundays'),
        status: oneOf(d['status'], ['ACTIVE', 'CLOSED', 'WRITTEN_OFF', 'CANCELLED'] as const, 'status'),
        assigned_agent_id: optUuid(d['assigned_agent_id'], 'assigned_agent_id'), closed_at: optStr(d['closed_at'], 'closed_at'),
        created_by: uuid(d['created_by'], 'created_by'), device_id: uuid(d['device_id'], 'device_id'),
        created_at: str(d['created_at'], 'created_at'), updated_at: str(d['updated_at'], 'updated_at'),
        row_version: int(d['row_version'], 'row_version'), server_seq: int(d['server_seq'], 'server_seq') } };
    case 'ledger_entry': {
      const e = wireToEntry(d);
      return { entity: 'ledger_entry', data: { ...entryToWire(e), server_seq: e.serverSeq } };
    }
    default:
      return fail('pull entity');
  }
}

export function parsePullPage(v: unknown, after: number): PullPage {
  const p = obj(v, 'pull page');
  if (!Array.isArray(p['rows']) || !Array.isArray(p['deps'])) fail('pull page');
  const rows = (p['rows'] as unknown[]).map(parseItem);
  const deps = (p['deps'] as unknown[]).map(parseItem);
  const maxSeq = int(p['max_seq'], 'max_seq');
  if (maxSeq < after) fail('watermark (went backwards)');
  const hasMore = p['has_more'];
  if (typeof hasMore !== 'boolean') return fail('has_more');
  return { rows, deps, maxSeq, hasMore };
}
