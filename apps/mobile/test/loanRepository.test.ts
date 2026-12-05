import { beforeEach, describe, expect, it } from 'vitest';
import { addDays, dateInZone, uuidv7, type IsoDate, type Minor, type Uuid } from '@vsm/shared';
import { migrate } from '../src/db/migrator';
import { MIGRATIONS } from '../src/db/migrations';
import { LedgerRepository } from '../src/db/repositories/ledgerRepository';
import {
  LoanError,
  LoanRepository,
  planLoan,
  type CreateLoanInput,
  type LoanContext,
  type LoanTermsInput,
} from '../src/db/repositories/loanRepository';
import type { SqlDriver } from '../src/db/driver';
import { openNodeSqlite } from './nodeSqliteBackend';

const ORG = uuidv7();
const OTHER_ORG = uuidv7();
const MAIN = uuidv7();
const EAST = uuidv7();
const DEVICE = uuidv7();
const TZ = 'Asia/Kolkata';
const today = (): IsoDate => dateInZone(Date.now(), TZ);

const ctx = (role: LoanContext['role'], branchId: Uuid | null = null, orgId: Uuid = ORG): LoanContext =>
  ({ orgId, userId: uuidv7(), deviceId: DEVICE, role, timeZone: TZ, branchId });
const owner = ctx('OWNER');

let db: SqlDriver;
let ledger: LedgerRepository;
let loans: LoanRepository;

const terms = (over: Partial<LoanTermsInput> = {}): LoanTermsInput => ({
  frequency: 'DAILY', method: 'FLAT', principalMinor: 1_000_000 as Minor, interestMinor: 200_000 as Minor,
  installmentsCount: 100, startDate: today(), firstDueDate: addDays(today(), 1), graceDays: 2, skipSundays: true,
  ...over,
});

const input = (over: Partial<CreateLoanInput> = {}): CreateLoanInput => ({
  branchId: MAIN, loanNo: `L${Math.floor(Math.random() * 1e6)}`,
  borrower: { new: { displayName: '  Muthu‮ Kumar ', phone: '98765 43210', occupation: 'Tailor' } },
  terms: terms(), ...over,
});

const count = async (table: string) => (await db.get<{ n: number }>(`SELECT count(*) AS n FROM ${table}`))!.n;

beforeEach(async () => {
  db = openNodeSqlite().driver;
  await migrate(db, MIGRATIONS);
  ledger = new LedgerRepository(db);
  loans = new LoanRepository(db, ledger);
  const branches: [Uuid, Uuid, string, string][] = [[MAIN, ORG, 'Main', 'MAIN'], [EAST, ORG, 'East', 'EST'], [uuidv7(), OTHER_ORG, 'X', 'X']];
  for (const [id, org, name, code] of branches) {
    await db.run('INSERT INTO branches (id, org_id, name, code) VALUES (?, ?, ?, ?)', [id, org, name, code]);
  }
});

describe('planLoan', () => {
  it('FLAT with no fixed installment: even split rounded up, the last absorbs the rest, total exact', () => {
    const { installmentMinor, schedule } = planLoan(terms({ principalMinor: 1_000_001 as Minor, interestMinor: 0 as Minor, installmentsCount: 3 }));
    expect(installmentMinor).toBe(333_334);
    expect(schedule.map((s) => s.amountMinor)).toEqual([333_334, 333_334, 333_333]);
  });

  it('INTEREST_ONLY: principal falls due on the last installment', () => {
    const { schedule } = planLoan(terms({ method: 'INTEREST_ONLY', installmentsCount: 4, frequency: 'MONTHLY' }));
    expect(schedule.map((s) => s.principalMinor)).toEqual([0, 0, 0, 1_000_000]);
    expect(schedule.reduce((a, s) => a + s.amountMinor, 0)).toBe(1_200_000);
  });

  it.each([
    ['principal', { principalMinor: 0 as Minor }],
    ['interest', { interestMinor: -1 as Minor }],
    ['installments', { installmentsCount: 0 }],
    ['installments', { frequency: 'BULLET' as const, installmentsCount: 3 }],
    ['graceDays', { graceDays: 61 }],
    ['firstDueDate', { firstDueDate: addDays(today(), -1) }],
    ['principal', { principalMinor: 0.5 as Minor }],
  ])('refuses bad %s', (field, over) => {
    let err: unknown;
    try { planLoan(terms(over)); } catch (e) { err = e; }
    expect(err).toBeInstanceOf(LoanError);
    expect((err as LoanError).field).toBe(field);
  });
});

describe('LoanRepository.create', () => {
  it('writes borrower + loan + two outbox UPSERTs + audit in one go, with cleaned input', async () => {
    const rec = await loans.create(owner, input());
    expect(rec).toMatchObject({ borrowerName: 'Muthu Kumar', borrowerPhone: '919876543210', status: 'ACTIVE', synced: false });
    const outbox = await db.all<{ entity: string; op: string }>('SELECT entity, op FROM sync_outbox ORDER BY seq');
    expect(outbox).toEqual([{ entity: 'borrower', op: 'UPSERT' }, { entity: 'loan', op: 'UPSERT' }]);
    expect(await count('local_audit')).toBe(1);
  });

  it('an invalid loan leaves nothing behind (no orphan borrower, no outbox row)', async () => {
    await expect(loans.create(owner, input({ terms: terms({ installmentsCount: 0 }) }))).rejects.toBeInstanceOf(LoanError);
    await expect(loans.create(owner, input({ loanNo: 'bad no!' }))).rejects.toMatchObject({ field: 'loanNo' });
    await expect(loans.create(owner, input({ borrower: { new: { displayName: 'A', phone: '123' } } })))
      .rejects.toMatchObject({ field: 'phone' });
    expect(await count('borrowers')).toBe(0);
    expect(await count('loans')).toBe(0);
    expect(await count('sync_outbox')).toBe(0);
  });

  it('a duplicate loan number is refused and rolls back the new borrower', async () => {
    await loans.create(owner, input({ loanNo: 'L0001' }));
    await expect(loans.create(owner, input({ loanNo: 'L0001' }))).rejects.toMatchObject({ code: 'LOAN_NO_TAKEN' });
    expect(await count('borrowers')).toBe(1);
  });

  it('agents cannot lend; managers only in their own branch', async () => {
    await expect(loans.create(ctx('COLLECTION_AGENT', MAIN), input())).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(loans.create(ctx('BRANCH_MANAGER', EAST), input({ branchId: MAIN }))).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(loans.create(ctx('BRANCH_MANAGER', EAST), input({ branchId: EAST }))).resolves.toMatchObject({ branchId: EAST });
    expect(await loans.lendingBranches(ctx('BRANCH_MANAGER', EAST))).toEqual([{ id: EAST, name: 'East', code: 'EST' }]);
    expect(await loans.lendingBranches(ctx('COLLECTION_AGENT', MAIN))).toEqual([]);
  });

  it('cannot use a borrower or branch of another org', async () => {
    const theirs = await loans.create(owner, input());
    const otherOwner = ctx('OWNER', null, OTHER_ORG);
    await expect(loans.create(otherOwner, input({ borrower: { id: theirs.borrowerId } }))).rejects.toMatchObject({ code: 'BRANCH_NOT_FOUND' });
    const otherBranch = (await db.get<{ id: Uuid }>('SELECT id FROM branches WHERE org_id = ?', [OTHER_ORG]))!.id;
    await expect(loans.create(otherOwner, input({ branchId: otherBranch, borrower: { id: theirs.borrowerId } })))
      .rejects.toMatchObject({ code: 'BORROWER_NOT_FOUND' });
    await expect(loans.get(otherOwner, theirs.id)).rejects.toMatchObject({ code: 'LOAN_NOT_FOUND' });
    expect(await loans.list(otherOwner)).toEqual([]);
  });

  it('a second loan for an existing borrower reuses them', async () => {
    const first = await loans.create(owner, input());
    const second = await loans.create(owner, input({ borrower: { id: first.borrowerId } }));
    expect(second.borrowerId).toBe(first.borrowerId);
    expect(await count('borrowers')).toBe(1);
    expect((await loans.searchBorrowers(owner, 'muthu')).map((b) => b.id)).toEqual([first.borrowerId]);
    expect(await loans.searchBorrowers(owner, '%')).toEqual([]);
  });

  it('suggests the next loan number', async () => {
    expect(await loans.suggestLoanNo(owner)).toBe('L0001');
    await loans.create(owner, input({ loanNo: 'L0041' }));
    expect(await loans.suggestLoanNo(owner)).toBe('L0042');
  });
});

describe('positions', () => {
  it('a new loan is CURRENT; after collections the position and passbook agree with the ledger', async () => {
    const rec = await loans.create(owner, input({ terms: terms({ firstDueDate: today() }) }));
    const pay = (n: number) => ledger.recordPayment(owner, { loanId: rec.id, amountMinor: n as Minor, mode: 'CASH', valueDate: today() });
    await pay(12_000);
    await pay(5_000);
    const d = await loans.get(owner, rec.id);
    expect(d.position.paidMinor).toBe(17_000);
    expect(d.position.outstandingMinor).toBe(await ledger.outstanding(rec.id));
    expect(d.passbook.at(-1)!.balanceMinor).toBe(d.position.outstandingMinor);
    expect(d.position.status).toBe('CURRENT');
  });

  it('list puts overdue loans first, most days late first', async () => {
    const late = await loans.create(owner, input({ terms: terms({ startDate: addDays(today(), -10), firstDueDate: addDays(today(), -9), graceDays: 0 }) }));
    const later = await loans.create(owner, input({ terms: terms({ startDate: addDays(today(), -30), firstDueDate: addDays(today(), -29), graceDays: 0 }) }));
    const fresh = await loans.create(owner, input());
    const list = await loans.list(owner);
    expect(list.map((l) => l.id)).toEqual([later.id, late.id, fresh.id]);
    expect(list[0]!.position.status).toBe('OVERDUE');
  });
});

describe('collectedOn', () => {
  it("counts today's payments in force: a reversed payment and another org's money do not count", async () => {
    const rec = await loans.create(owner, input());
    const p1 = await ledger.recordPayment(owner, { loanId: rec.id, amountMinor: 12_000 as Minor, mode: 'CASH', valueDate: today() });
    await ledger.recordPayment(owner, { loanId: rec.id, amountMinor: 3_000 as Minor, mode: 'UPI', valueDate: today() });
    await ledger.reverse(owner, { parentId: p1.id, reason: 'wrong loan' });
    expect(await loans.collectedOn(owner, today())).toEqual({ count: 1, totalMinor: 3_000 });
    expect(await loans.collectedOn(ctx('OWNER', null, OTHER_ORG), today())).toEqual({ count: 0, totalMinor: 0 });
  });
});
