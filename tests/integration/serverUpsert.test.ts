/**
 * Migration 005 against the real migrations in PGlite: sync_upsert
 * (idempotent borrower/loan writes with optimistic versions), repayment
 * method, and ledger visibility after a branch transfer.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { toIsoTimestamp, uuidv7, type Uuid } from '@vsm/shared';
import { PgServer, type Tenant } from '../support/pgServer';

type Result = Record<string, unknown> & { status: string };

let server: PgServer;
let a: Tenant;

function borrowerRow(t: Tenant, id: Uuid, by: Uuid, device: Uuid, name = 'Muthu') {
  const now = toIsoTimestamp();
  return {
    id, org_id: t.orgId, branch_id: t.branchId, display_name: name, occupation: null, native_place: null,
    address: null, phone: '919876543210', notes: null, created_by: by, device_id: device,
    created_at: now, updated_at: now, deleted_at: null,
  };
}

function loanRow(t: Tenant, id: Uuid, borrowerId: Uuid, by: Uuid, device: Uuid, over: Record<string, unknown> = {}) {
  const now = toIsoTimestamp();
  return {
    id, org_id: t.orgId, branch_id: t.branchId, borrower_id: borrowerId, loan_no: `L${id.slice(-6)}`,
    frequency: 'DAILY', repayment_method: 'INTEREST_ONLY', principal_minor: 1_000_000, interest_minor: 120_000,
    installment_minor: 12_000, installments_count: 100, start_date: '2026-12-01', first_due_date: '2026-12-02',
    grace_days: 0, skip_sundays: true, status: 'ACTIVE', assigned_agent_id: null, closed_at: null,
    created_by: by, device_id: device, created_at: now, updated_at: now, ...over,
  };
}

async function upsert(user: Uuid, items: unknown[]): Promise<Result[]> {
  return server.as(user, async (db) =>
    (await db.query<{ r: Result[] }>('select public.sync_upsert($1::jsonb) as r', [JSON.stringify(items)])).rows[0]!.r);
}

const item = (entity: 'borrower' | 'loan', data: object, base: number | null = null, cmid: Uuid = uuidv7()) =>
  ({ client_mutation_id: cmid, entity, base_version: base, data });

beforeEach(async () => {
  server = await PgServer.start();
  a = await server.createTenant('Alpha Finance', 'ALP');
});

describe('sync_upsert', () => {
  it('inserts a borrower and a loan, stores the repayment method, starts at version 1', async () => {
    const b = uuidv7();
    const l = uuidv7();
    const r = await upsert(a.ownerId, [
      item('borrower', borrowerRow(a, b, a.ownerId, a.ownerDevice)),
      item('loan', loanRow(a, l, b, a.ownerId, a.ownerDevice)),
    ]);
    expect(r.map((x) => x.status)).toEqual(['APPLIED', 'APPLIED']);
    expect(r.map((x) => x.row_version)).toEqual([1, 1]);
    expect(Number(r[1]!.server_seq)).toBeGreaterThan(Number(r[0]!.server_seq));
    const row = await server.as(a.ownerId, async (db) =>
      (await db.query<{ repayment_method: string }>('select repayment_method from public.loans where id = $1', [l])).rows[0]);
    expect(row?.repayment_method).toBe('INTEREST_ONLY');
  });

  it('a replayed mutation (lost acknowledgement) is DUPLICATE with the original result, never a second write', async () => {
    const b = uuidv7();
    const it1 = item('borrower', borrowerRow(a, b, a.ownerId, a.ownerDevice));
    const [first] = await upsert(a.ownerId, [it1]);
    const [again] = await upsert(a.ownerId, [it1]);
    expect(again!.status).toBe('DUPLICATE');
    expect(again!.server_seq).toEqual(first!.server_seq);
    const n = await server.as(a.ownerId, async (db) =>
      (await db.query<{ n: number }>('select count(*)::int as n from public.borrowers where id = $1', [b])).rows[0]!.n);
    expect(n).toBe(1);
  });

  it('a collection agent cannot create borrowers or loans', async () => {
    const { agentId, agentDevice } = await server.addAgent(a);
    const [r] = await upsert(agentId, [item('borrower', borrowerRow(a, uuidv7(), agentId, agentDevice))]);
    expect(r).toMatchObject({ status: 'REJECTED', code: '42501', message: 'forbidden' });
  });

  it('updates need the current version; a stale one is a CONFLICT carrying the server row', async () => {
    const b = uuidv7();
    await upsert(a.ownerId, [item('borrower', borrowerRow(a, b, a.ownerId, a.ownerDevice))]);
    const [ok] = await upsert(a.ownerId, [item('borrower', borrowerRow(a, b, a.ownerId, a.ownerDevice, 'Muthu K'), 1)]);
    expect(ok).toMatchObject({ status: 'APPLIED', row_version: 2 });
    const [stale] = await upsert(a.ownerId, [item('borrower', borrowerRow(a, b, a.ownerId, a.ownerDevice, 'Other'), 1)]);
    expect(stale!.status).toBe('CONFLICT');
    expect((stale!.server as { display_name: string; row_version: number })).toMatchObject({ display_name: 'Muthu K', row_version: 2 });
  });

  it('loan terms are fixed after insert: an update only touches the mutable columns', async () => {
    const b = uuidv7();
    const l = uuidv7();
    await upsert(a.ownerId, [
      item('borrower', borrowerRow(a, b, a.ownerId, a.ownerDevice)),
      item('loan', loanRow(a, l, b, a.ownerId, a.ownerDevice)),
    ]);
    const [r] = await upsert(a.ownerId, [
      item('loan', loanRow(a, l, b, a.ownerId, a.ownerDevice, { principal_minor: 1, grace_days: 3 }), 1),
    ]);
    expect(r!.status).toBe('APPLIED');
    const row = await server.as(a.ownerId, async (db) =>
      (await db.query<{ principal_minor: string; grace_days: number }>(
        'select principal_minor, grace_days from public.loans where id = $1', [l])).rows[0]!);
    expect(Number(row.principal_minor)).toBe(1_000_000);
    expect(row.grace_days).toBe(3);
  });

  it('another tenant can neither replay our mutation id nor update our rows', async () => {
    const b = uuidv7();
    const cmid = uuidv7();
    await upsert(a.ownerId, [item('borrower', borrowerRow(a, b, a.ownerId, a.ownerDevice), null, cmid)]);
    const z = await server.createTenant('Zeta Finance', 'ZET');
    // Same mutation id, aimed at A's org: no DUPLICATE leak of A's result.
    const [replay] = await upsert(z.ownerId, [item('borrower', borrowerRow(a, b, z.ownerId, z.ownerDevice), null, cmid)]);
    expect(replay!.status).toBe('REJECTED');
    expect(replay!.server_seq).toBeUndefined();
    const [upd] = await upsert(z.ownerId, [item('borrower', borrowerRow(a, b, z.ownerId, z.ownerDevice, 'Hacked'), 1)]);
    expect(upd).toMatchObject({ status: 'REJECTED', code: '42501', message: 'forbidden' });
  });

  it('a malformed item is refused on its own; the rest of the batch still applies', async () => {
    const b = uuidv7();
    const r = await upsert(a.ownerId, [
      { client_mutation_id: 'not-a-uuid', entity: 'borrower', base_version: null, data: {} },
      { client_mutation_id: uuidv7(), entity: 'branch', base_version: null, data: {} },
      item('borrower', borrowerRow(a, b, a.ownerId, a.ownerDevice)),
    ]);
    expect(r.map((x) => x.status)).toEqual(['REJECTED', 'REJECTED', 'APPLIED']);
  });
});

describe('branch transfer', () => {
  it("the new branch sees the loan's whole history, and a pull past it carries the history in deps", async () => {
    const b = uuidv7();
    const l = uuidv7();
    await upsert(a.ownerId, [
      item('borrower', borrowerRow(a, b, a.ownerId, a.ownerDevice)),
      item('loan', loanRow(a, l, b, a.ownerId, a.ownerDevice)),
    ]);
    // Second branch with its own agent.
    const b2 = uuidv7();
    const agent2 = await server.createUser();
    await server.as(a.ownerId, async (db) => {
      await db.query(`insert into public.branches (id, org_id, name, code) values ($1, $2, 'East', 'EST')`, [b2, a.orgId]);
      await db.query(`insert into public.memberships (org_id, user_id, role, branch_id, display_name)
                      values ($1, $2, 'COLLECTION_AGENT', $3, 'Agent East')`, [a.orgId, agent2, b2]);
    });
    // Two entries written while the loan is in the first branch (owner collects).
    const { openLocalDevice, seedLoan, today } = await import('../support/localDevice');
    const dev = await openLocalDevice();
    await seedLoan(dev, { orgId: a.orgId, branchId: a.branchId, borrowerId: b, loanId: l, createdBy: a.ownerId,
      deviceId: a.ownerDevice, principalMinor: 1_000_000, interestMinor: 120_000, installmentMinor: 12_000 });
    const ctx = { orgId: a.orgId, userId: a.ownerId, role: 'OWNER' as const, deviceId: a.ownerDevice, timeZone: 'Asia/Kolkata' };
    const { insertLedgerEntry } = await import('../support/pgServer');
    for (const amount of [12_000, 12_000]) {
      const e = await dev.ledger.recordPayment(ctx, { loanId: l, amountMinor: amount as never, mode: 'CASH', valueDate: today() });
      await server.as(a.ownerId, (db) => insertLedgerEntry(db, e));
    }
    await dev.close();
    // Newer activity in the East branch moves agent 2's watermark past that hidden history.
    await upsert(a.ownerId, [item('borrower', { ...borrowerRow(a, uuidv7(), a.ownerId, a.ownerDevice, 'Selvi'), branch_id: b2 })]);

    // Agent 2 has synced everything visible to it; its watermark is the org's current head.
    const pull = (after: number) => server.as(agent2, async (db) =>
      (await db.query<{ p: { rows: { entity: string }[]; deps: { entity: string; data: { chain_index?: number } }[]; max_seq: number } }>(
        'select public.sync_pull($1, $2, 500) as p', [a.orgId, after])).rows[0]!.p);
    const before = await pull(0);
    expect(before.rows.some((r) => r.entity === 'ledger_entry')).toBe(false);
    const watermark = Number(before.max_seq);

    await server.as(a.ownerId, (db) => db.query('update public.loans set branch_id = $1 where id = $2', [b2, l]));

    const visible = await server.as(agent2, async (db) =>
      (await db.query<{ n: number }>('select count(*)::int as n from public.ledger_entries where loan_id = $1', [l])).rows[0]!.n);
    expect(visible).toBe(2);

    const after = await pull(watermark);
    expect(after.rows.map((r) => r.entity)).toEqual(['loan']);
    const history = after.deps.filter((d) => d.entity === 'ledger_entry').map((d) => d.data.chain_index);
    expect(history).toEqual([0, 1]);
    expect(after.deps.some((d) => d.entity === 'borrower')).toBe(true);
  });
});
