/**
 * The Supabase backend, minus Supabase: the real SQL migrations running in
 * PGlite (PostgreSQL compiled to WASM) with a shim for `auth.uid()` and the
 * Supabase roles. Statements run as a given user under RLS via `as()`.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { toIsoTimestamp, uuidv7, type LedgerEntry, type Uuid } from '@vsm/shared';

const SUPABASE = join(import.meta.dirname, '..', '..', 'supabase');

export interface Tenant {
  orgId: Uuid;
  branchId: Uuid;
  ownerId: Uuid;
  ownerDevice: Uuid;
}

export class PgServer {
  private constructor(readonly db: PGlite) {}

  static async start(): Promise<PgServer> {
    const db = new PGlite();
    await db.exec(readFileSync(join(SUPABASE, 'tests', 'supabase-shim.sql'), 'utf8'));
    const migs = readdirSync(join(SUPABASE, 'migrations')).filter((f) => f.endsWith('.sql')).sort();
    for (const f of migs) await db.exec(readFileSync(join(SUPABASE, 'migrations', f), 'utf8'));
    return new PgServer(db);
  }

  /** Run `fn` as an authenticated user (RLS applies). */
  async as<T>(user: Uuid, fn: (db: PGlite) => Promise<T>): Promise<T> {
    await this.db.query(`select set_config('request.jwt.claim.sub', $1, false)`, [user]);
    await this.db.exec('set role authenticated');
    try {
      return await fn(this.db);
    } finally {
      await this.db.exec('reset role');
    }
  }

  async createUser(): Promise<Uuid> {
    const id = uuidv7();
    await this.db.query('insert into auth.users (id) values ($1)', [id]);
    return id;
  }

  async createTenant(name: string, code: string): Promise<Tenant> {
    const ownerId = await this.createUser();
    const ownerDevice = uuidv7();
    return this.as(ownerId, async (db) => {
      const orgId = (await db.query<{ id: Uuid }>(`select public.create_organization($1, 'Main', $2, 'Owner') as id`, [name, code]))
        .rows[0]!.id;
      const branchId = (await db.query<{ id: Uuid }>('select id from public.branches where org_id = $1', [orgId])).rows[0]!.id;
      await db.query(`insert into public.devices (id, org_id, user_id, label, platform) values ($1, $2, $3, 'Owner phone', 'android')`,
        [ownerDevice, orgId, ownerId]);
      return { orgId, branchId, ownerId, ownerDevice };
    });
  }

  /** Add a collection agent with a registered phone to the tenant's branch. */
  async addAgent(t: Tenant): Promise<{ agentId: Uuid; agentDevice: Uuid }> {
    const agentId = await this.createUser();
    const agentDevice = uuidv7();
    await this.as(t.ownerId, (db) =>
      db.query(`insert into public.memberships (org_id, user_id, role, branch_id, display_name)
                values ($1, $2, 'COLLECTION_AGENT', $3, 'Agent')`, [t.orgId, agentId, t.branchId]));
    await this.as(agentId, (db) =>
      db.query(`insert into public.devices (id, org_id, user_id, label, platform) values ($1, $2, $3, 'Agent phone', 'android')`,
        [agentDevice, t.orgId, agentId]));
    return { agentId, agentDevice };
  }

  /** Create the same borrower + loan ids the device uses. */
  async createLoan(t: Tenant, ids: { borrowerId: Uuid; loanId: Uuid }, principalMinor = 2_000_000): Promise<void> {
    const now = toIsoTimestamp();
    await this.as(t.ownerId, async (db) => {
      await db.query(`insert into public.borrowers (id, org_id, branch_id, display_name, created_by, device_id, created_at, updated_at)
                      values ($1, $2, $3, 'Muthu', $4, $5, $6, $6)`, [ids.borrowerId, t.orgId, t.branchId, t.ownerId, t.ownerDevice, now]);
      await db.query(`insert into public.loans (id, org_id, branch_id, borrower_id, loan_no, frequency, principal_minor,
                        installment_minor, installments_count, start_date, first_due_date, created_by, device_id, created_at, updated_at)
                      values ($1, $2, $3, $4, $5, 'DAILY', $6, 20000, 100, '2026-08-01', '2026-08-01', $7, $8, $9, $9)`,
        [ids.loanId, t.orgId, t.branchId, ids.borrowerId, ids.loanId.slice(-6), principalMinor, t.ownerId, t.ownerDevice, now]);
    });
  }
}

/** Insert one device-built ledger entry exactly as the device hashed it. */
export function insertLedgerEntry(db: PGlite, e: LedgerEntry) {
  return db.query<{ server_seq: string }>(
    `insert into public.ledger_entries (id, org_id, branch_id, loan_id, chain_index, kind, direction,
       amount_minor, principal_minor, interest_minor, mode, receipt_no, value_date, occurred_at,
       parent_txn_id, reason, collector_id, device_id, client_mutation_id, prev_hash, entry_hash)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21)
     returning server_seq`,
    [e.id, e.orgId, e.branchId, e.loanId, e.chainIndex, e.kind, e.direction, e.amountMinor, e.principalMinor,
      e.interestMinor, e.mode, e.receiptNo, e.valueDate, e.occurredAt, e.parentTxnId, e.reason,
      e.collectorId, e.deviceId, e.clientMutationId, e.prevHash, e.entryHash],
  );
}

export function sqlState(e: unknown): string | undefined {
  return (e as { code?: string } | null)?.code;
}

export async function captureError(p: Promise<unknown>): Promise<(Error & { code?: string; detail?: string }) | null> {
  return p.then(() => null, (e: unknown) => e as Error & { code?: string; detail?: string });
}
