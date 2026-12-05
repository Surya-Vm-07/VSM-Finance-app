import { beforeEach, describe, expect, it } from 'vitest';
import { dateInZone, GENESIS_HASH, uuidv7, verifyChain, type IsoDate, type Minor, type Uuid } from '@vsm/shared';
import { migrate, MigrationError } from '../src/db/migrator';
import { MIGRATIONS } from '../src/db/migrations';
import { LedgerError, LedgerRepository, splitPayment, type LedgerContext } from '../src/db/repositories/ledgerRepository';
import type { SqlDriver } from '../src/db/driver';
import { openNodeSqlite } from './nodeSqliteBackend';

const ORG = uuidv7();
const BRANCH = uuidv7();
const OWNER = uuidv7();
const AGENT = uuidv7();
const DEVICE = uuidv7();
const TZ = 'Asia/Kolkata';
const today = () => dateInZone(Date.now(), TZ);

const ownerCtx: LedgerContext = { orgId: ORG, userId: OWNER, deviceId: DEVICE, role: 'OWNER', timeZone: TZ };
const agentCtx: LedgerContext = { orgId: ORG, userId: AGENT, deviceId: DEVICE, role: 'COLLECTION_AGENT', timeZone: TZ };

let db: SqlDriver;
let repo: LedgerRepository;

async function seedLoan(principal = 2000000, interest = 0): Promise<Uuid> {
  const borrower = uuidv7();
  const loan = uuidv7();
  const now = new Date().toISOString();
  await db.run(
    `INSERT INTO borrowers (id, org_id, branch_id, display_name, created_by, device_id, created_at, updated_at)
     VALUES (?, ?, ?, 'Muthu', ?, ?, ?, ?)`,
    [borrower, ORG, BRANCH, OWNER, DEVICE, now, now],
  );
  await db.run(
    `INSERT INTO loans (id, org_id, branch_id, borrower_id, loan_no, frequency, principal_minor, interest_minor,
       installment_minor, installments_count, start_date, first_due_date, created_by, device_id, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, 'DAILY', ?, ?, 20000, 100, '2026-08-01', '2026-08-01', ?, ?, ?, ?)`,
    [loan, ORG, BRANCH, borrower, String(Math.floor(Math.random() * 1e6)), principal, interest, OWNER, DEVICE, now, now],
  );
  return loan;
}

const pay = (loanId: Uuid, amount: number, ctx = agentCtx, valueDate: IsoDate = today()) =>
  repo.recordPayment(ctx, { loanId, amountMinor: amount as Minor, mode: 'CASH', valueDate });

beforeEach(async () => {
  db = openNodeSqlite().driver;
  await migrate(db, MIGRATIONS);
  repo = new LedgerRepository(db);
});

describe('migrations', () => {
  it('apply once and are idempotent', async () => {
    await expect(migrate(db, MIGRATIONS)).resolves.toBe(MIGRATIONS.length);
    const rows = await db.all<{ version: number }>('SELECT version FROM schema_migrations ORDER BY version');
    expect(rows).toEqual(MIGRATIONS.map((m) => ({ version: m.version })));
  });

  it('refuse to run when an applied migration was altered', async () => {
    const tampered = [{ ...MIGRATIONS[0]!, statements: [...MIGRATIONS[0]!.statements, 'SELECT 1'] }];
    await expect(migrate(db, tampered)).rejects.toBeInstanceOf(MigrationError);
  });

  it('refuse to downgrade', async () => {
    await expect(migrate(db, [])).rejects.toThrow(/newer than this app/);
  });
});

describe('ledger repository', () => {
  it('builds a verifiable hash chain with receipts and outbox rows', async () => {
    const loan = await seedLoan();
    const a = await pay(loan, 20000);
    const b = await pay(loan, 20000);
    expect(a.chainIndex).toBe(0);
    expect(a.prevHash).toBe(GENESIS_HASH);
    expect(b.prevHash).toBe(a.entryHash);
    expect(a.receiptNo).toMatch(/^[0-9A-F]{4}-\d{8}-001$/);
    expect(b.receiptNo).toMatch(/-002$/);
    await expect(repo.verifyLoanChain(loan)).resolves.toMatchObject({ ok: true, length: 2 });
    const outbox = await db.all<{ entity_id: string; status: string }>('SELECT entity_id, status FROM sync_outbox ORDER BY seq');
    expect(outbox).toEqual([{ entity_id: a.id, status: 'PENDING' }, { entity_id: b.id, status: 'PENDING' }]);
    await expect(repo.outstanding(loan)).resolves.toBe(2000000 - 40000);
  });

  it('serialises concurrent taps so the chain never forks', async () => {
    const loan = await seedLoan();
    await Promise.all(Array.from({ length: 25 }, () => pay(loan, 100)));
    const list = await repo.listByLoan(loan);
    expect(list.map((e) => e.chainIndex)).toEqual(Array.from({ length: 25 }, (_, i) => i));
    await expect(verifyChain(list)).resolves.toMatchObject({ ok: true, length: 25 });
  });

  it('refuses overpayment unless confirmed, and future dates', async () => {
    const loan = await seedLoan(10000);
    await expect(pay(loan, 10001)).rejects.toMatchObject({ code: 'OVERPAYMENT' });
    await expect(
      repo.recordPayment(agentCtx, { loanId: loan, amountMinor: 10001 as Minor, mode: 'UPI', valueDate: today(), allowOverpayment: true }),
    ).resolves.toMatchObject({ amountMinor: 10001 });
    const future = dateInZone(Date.now() + 3 * 86_400_000, TZ);
    await expect(pay(loan, 1, agentCtx, future)).rejects.toMatchObject({ code: 'FUTURE_DATE' });
  });

  it('corrects mistakes only by reversal, exactly once', async () => {
    const loan = await seedLoan();
    const p = await pay(loan, 50000);
    await expect(repo.reverse(agentCtx, { parentId: p.id, reason: '' })).rejects.toMatchObject({ code: 'REASON_REQUIRED' });
    const r = await repo.reverse(agentCtx, { parentId: p.id, reason: 'Entered twice' });
    expect(r).toMatchObject({ kind: 'REVERSAL', direction: 'DEBIT', amountMinor: 50000, parentTxnId: p.id, chainIndex: 1 });
    await expect(repo.reverse(agentCtx, { parentId: p.id, reason: 'again' })).rejects.toMatchObject({ code: 'ALREADY_REVERSED' });
    await expect(repo.reverse(ownerCtx, { parentId: r.id, reason: 'undo undo' })).rejects.toMatchObject({ code: 'CANNOT_REVERSE_REVERSAL' });
    await expect(repo.outstanding(loan)).resolves.toBe(2000000);
  });

  it('mirrors server RBAC offline', async () => {
    const loan = await seedLoan();
    const ownersEntry = await pay(loan, 100, ownerCtx);
    await expect(repo.reverse(agentCtx, { parentId: ownersEntry.id, reason: 'not mine' })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(
      repo.adjust(agentCtx, { loanId: loan, direction: 'CREDIT', amountMinor: 100 as Minor, valueDate: today(), reason: 'waiver' }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    const adj = await repo.adjust(ownerCtx, { loanId: loan, direction: 'DEBIT', amountMinor: 5000 as Minor, valueDate: today(), reason: 'Late fee' });
    expect(adj.kind).toBe('ADJUSTMENT');
    await expect(repo.outstanding(loan)).resolves.toBe(2000000 - 100 + 5000);
  });

  it('rejects payments on closed loans', async () => {
    const loan = await seedLoan();
    await db.run(`UPDATE loans SET status = 'CLOSED' WHERE id = ?`, [loan]);
    await expect(pay(loan, 100)).rejects.toBeInstanceOf(LedgerError);
  });

  it('splits flat-interest collections exactly', () => {
    expect(splitPayment({ principal_minor: 1000000, interest_minor: 200000 }, 12000 as Minor)).toEqual({ principal: 10000, interest: 2000 });
    const s = splitPayment({ principal_minor: 1000000, interest_minor: 333333 }, 777 as Minor);
    expect(s.principal + s.interest).toBe(777);
  });
});

describe('append-only enforcement in SQLite', () => {
  it('blocks DELETE and any edit of a financial column', async () => {
    const loan = await seedLoan();
    const p = await pay(loan, 20000);
    await expect(db.run('DELETE FROM ledger_entries WHERE id = ?', [p.id])).rejects.toMatchObject({ code: 'VSM03' });
    await expect(db.run('UPDATE ledger_entries SET amount_minor = 1 WHERE id = ?', [p.id])).rejects.toMatchObject({ code: 'VSM03' });
    await expect(db.run('UPDATE ledger_entries SET value_date = ? WHERE id = ?', ['2026-01-01', p.id])).rejects.toMatchObject({ code: 'VSM03' });
    await expect(db.run('UPDATE ledger_entries SET reason = ? WHERE id = ?', ['edited', p.id])).rejects.toMatchObject({ code: 'VSM03' });
  });

  it('freezes the row completely once the server has accepted it', async () => {
    const loan = await seedLoan();
    const p = await pay(loan, 20000);
    await db.run('UPDATE ledger_entries SET server_seq = 42, synced_at = ? WHERE id = ?', [new Date().toISOString(), p.id]);
    await expect(db.run('UPDATE ledger_entries SET entry_hash = ? WHERE id = ?', ['f'.repeat(64), p.id])).rejects.toMatchObject({ code: 'VSM03' });
    await expect(db.run('UPDATE ledger_entries SET server_seq = 43 WHERE id = ?', [p.id])).rejects.toMatchObject({ code: 'VSM03' });
  });

  it('detects tampering done below the app (e.g. a rooted device editing the file)', async () => {
    const loan = await seedLoan();
    await pay(loan, 20000);
    const p2 = await pay(loan, 20000);
    await pay(loan, 20000);
    // Simulate an attacker who bypasses triggers entirely.
    const { driver, raw } = openNodeSqlite();
    await migrate(driver, MIGRATIONS);
    const r2 = new LedgerRepository(driver);
    await seedLoanOn(driver, loan);
    const rows = await repo.listByLoan(loan);
    raw.exec('DROP TRIGGER ledger_frozen');
    for (const e of rows) {
      raw.prepare(`INSERT INTO ledger_entries (id, org_id, branch_id, loan_id, chain_index, kind, direction, amount_minor,
        principal_minor, interest_minor, mode, receipt_no, value_date, occurred_at, collector_id, device_id,
        client_mutation_id, prev_hash, entry_hash) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
        e.id, e.orgId, e.branchId, e.loanId, e.chainIndex, e.kind, e.direction, e.amountMinor, e.principalMinor,
        e.interestMinor, e.mode, e.receiptNo, e.valueDate, e.occurredAt, e.collectorId, e.deviceId, e.clientMutationId,
        e.prevHash, e.entryHash);
    }
    raw.prepare('UPDATE ledger_entries SET amount_minor = 1, principal_minor = 1 WHERE id = ?').run(p2.id);
    const res = await r2.verifyAll();
    expect(res.broken).toHaveLength(1);
    expect(res.broken[0]!.result).toMatchObject({ ok: false, brokenAt: 1, reason: 'ENTRY_HASH_MISMATCH' });
  });
});

async function seedLoanOn(driver: SqlDriver, loanId: Uuid) {
  const borrower = uuidv7();
  const now = new Date().toISOString();
  await driver.run(`INSERT INTO borrowers (id, org_id, branch_id, display_name, created_by, device_id, created_at, updated_at)
    VALUES (?, ?, ?, 'Copy', ?, ?, ?, ?)`, [borrower, ORG, BRANCH, OWNER, DEVICE, now, now]);
  await driver.run(`INSERT INTO loans (id, org_id, branch_id, borrower_id, loan_no, frequency, principal_minor,
    installment_minor, installments_count, start_date, first_due_date, created_by, device_id, created_at, updated_at)
    VALUES (?, ?, ?, ?, 'X1', 'DAILY', 2000000, 20000, 100, '2026-08-01', '2026-08-01', ?, ?, ?, ?)`,
  [loanId, ORG, BRANCH, borrower, OWNER, DEVICE, now, now]);
  return loanId;
}

describe('rebase of unsynced entries after another device synced first', () => {
  it('moves only the unsynced tail and keeps the chain valid', async () => {
    const loan = await seedLoan();
    const synced = await pay(loan, 100);
    await db.run('UPDATE ledger_entries SET server_seq = 1 WHERE id = ?', [synced.id]);
    const mine1 = await pay(loan, 200);
    const mine2 = await pay(loan, 300);

    // Another device appended index 1 and 2 on the server. Make room, as the sync engine will.
    const moved = await repo.rebaseUnsynced(loan, { nextIndex: 3, prevHash: 'a'.repeat(64) });
    expect(moved.map((e) => [e.id, e.chainIndex])).toEqual([[mine1.id, 3], [mine2.id, 4]]);
    expect(moved[0]!.prevHash).toBe('a'.repeat(64));
    expect(moved[1]!.prevHash).toBe(moved[0]!.entryHash);
    const stored = await repo.listByLoan(loan);
    expect(stored.find((e) => e.id === mine2.id)?.entryHash).toBe(moved[1]!.entryHash);
    // The amounts were not touched.
    expect(stored.map((e) => e.amountMinor)).toEqual([100, 200, 300]);
  });
});
