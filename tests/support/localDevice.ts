/**
 * A field agent's phone, minus the phone: the real local migrations and
 * ledger repository on Node's built-in SQLite (same dialect and triggers as
 * SQLCipher on device). Optionally file-backed to test persistence.
 */
import { DatabaseSync } from 'node:sqlite';
import { dateInZone, uuidv7, type IsoDate, type Role, type Uuid } from '@vsm/shared';
import type { SqlDriver } from '../../apps/mobile/src/db/driver';
import { migrate } from '../../apps/mobile/src/db/migrator';
import { MIGRATIONS } from '../../apps/mobile/src/db/migrations';
import { LedgerRepository, type LedgerContext } from '../../apps/mobile/src/db/repositories/ledgerRepository';
import { LoanRepository } from '../../apps/mobile/src/db/repositories/loanRepository';
import { openNodeSqlite } from '../../apps/mobile/test/nodeSqliteBackend';

export const TZ = 'Asia/Kolkata';
export const today = (): IsoDate => dateInZone(Date.now(), TZ);

export interface LocalDevice {
  driver: SqlDriver;
  raw: DatabaseSync;
  ledger: LedgerRepository;
  loans: LoanRepository;
  ctx(userId: Uuid, role: Role, orgId: Uuid, deviceId: Uuid): LedgerContext;
  close(): Promise<void>;
}

export async function openLocalDevice(path = ':memory:'): Promise<LocalDevice> {
  const { driver, raw } = openNodeSqlite(path);
  await migrate(driver, MIGRATIONS);
  const ledger = new LedgerRepository(driver);
  return {
    driver,
    raw,
    ledger,
    loans: new LoanRepository(driver, ledger),
    ctx: (userId, role, orgId, deviceId) => ({ orgId, userId, deviceId, role, timeZone: TZ }),
    close: () => driver.close(),
  };
}

export interface LoanSeed {
  orgId: Uuid;
  branchId: Uuid;
  borrowerId?: Uuid;
  loanId?: Uuid;
  loanNo?: string;
  createdBy: Uuid;
  deviceId: Uuid;
  principalMinor?: number;
  interestMinor?: number;
  installmentMinor?: number;
  installmentsCount?: number;
  firstDueDate?: IsoDate;
  borrowerName?: string;
}

/** Insert a borrower and a DAILY loan; returns their ids. */
export async function seedLoan(dev: LocalDevice, s: LoanSeed): Promise<{ borrowerId: Uuid; loanId: Uuid }> {
  const borrowerId = s.borrowerId ?? uuidv7();
  const loanId = s.loanId ?? uuidv7();
  const now = new Date().toISOString();
  await dev.driver.run(
    `INSERT INTO borrowers (id, org_id, branch_id, display_name, created_by, device_id, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [borrowerId, s.orgId, s.branchId, s.borrowerName ?? 'Muthu', s.createdBy, s.deviceId, now, now],
  );
  await dev.driver.run(
    `INSERT INTO loans (id, org_id, branch_id, borrower_id, loan_no, frequency, principal_minor, interest_minor,
       installment_minor, installments_count, start_date, first_due_date, created_by, device_id, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, 'DAILY', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      loanId, s.orgId, s.branchId, borrowerId, s.loanNo ?? loanId.slice(-6), s.principalMinor ?? 2_000_000,
      s.interestMinor ?? 0, s.installmentMinor ?? 20_000, s.installmentsCount ?? 100,
      s.firstDueDate ?? '2026-08-01', s.firstDueDate ?? '2026-08-01', s.createdBy, s.deviceId, now, now,
    ],
  );
  return { borrowerId, loanId };
}
