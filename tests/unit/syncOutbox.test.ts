/**
 * Offline outbox → server contract.
 *
 * Two real phones (device migrations + ledger repository on node:sqlite) and
 * the real server (Supabase migrations in PGlite, under RLS). `pushOutbox`
 * below is the reference push loop the production SyncManager must follow:
 * send PENDING rows in outbox order; on VSM01 rebase the unsynced tail on the
 * server head and retry; treat "this client_mutation_id already exists with
 * this hash" as success (lost acknowledgement).
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { uuidv7, verifyChain, type LedgerEntry, type Minor, type Uuid } from '@vsm/shared';
import { openLocalDevice, seedLoan, today, type LocalDevice } from '../support/localDevice';
import { captureError, insertLedgerEntry, PgServer, sqlState, type Tenant } from '../support/pgServer';

let server: PgServer;
let tenant: Tenant;
let agentId: Uuid;
let agentDevice: Uuid;
const tmp = mkdtempSync(join(tmpdir(), 'vsm-outbox-'));

beforeAll(async () => {
  server = await PgServer.start();
  tenant = await server.createTenant('VSM Finance', 'MDU');
  ({ agentId, agentDevice } = await server.addAgent(tenant));
});
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

interface PushReport { sent: number; rebased: number; alreadyApplied: number }

async function pushOutbox(dev: LocalDevice, userId: Uuid): Promise<PushReport> {
  const report: PushReport = { sent: 0, rebased: 0, alreadyApplied: 0 };
  for (let guard = 0; guard < 1000; guard++) {
    const next = await dev.driver.get<{ seq: number; entity_id: string }>(
      `SELECT seq, entity_id FROM sync_outbox WHERE status = 'PENDING' AND entity = 'ledger_entry' ORDER BY seq LIMIT 1`,
    );
    if (!next) return report;
    const entry = (await dev.driver.get<{ loan_id: string }>('SELECT loan_id FROM ledger_entries WHERE id = ?', [next.entity_id]))!;
    const current = (await dev.ledger.listByLoan(entry.loan_id as Uuid)).find((e) => e.id === next.entity_id)!;

    const err = await captureError(server.as(userId, (db) => insertLedgerEntry(db, current)));
    if (err === null || (await alreadyOnServer(userId, current))) {
      if (err !== null) report.alreadyApplied++;
      else report.sent++;
      const seq = await server.as(userId, async (db) =>
        Number((await db.query<{ server_seq: string }>('select server_seq from public.ledger_entries where id = $1', [current.id])).rows[0]!.server_seq));
      await dev.driver.transaction(async (tx) => {
        await tx.run('UPDATE ledger_entries SET server_seq = ?, synced_at = ? WHERE id = ?', [seq, new Date().toISOString(), current.id]);
        await tx.run(`UPDATE sync_outbox SET status = 'DONE', updated_at = ? WHERE seq = ?`, [new Date().toISOString(), next.seq]);
      });
      continue;
    }
    if (sqlState(err) === 'VSM01') {
      const head = JSON.parse(err.detail ?? '{}') as { expected_index: number; expected_prev_hash: string };
      await dev.ledger.rebaseUnsynced(current.loanId, { nextIndex: head.expected_index, prevHash: head.expected_prev_hash });
      report.rebased++;
      continue;
    }
    throw err;
  }
  throw new Error('push did not converge');
}

async function alreadyOnServer(userId: Uuid, e: LedgerEntry): Promise<boolean> {
  return server.as(userId, async (db) => {
    const r = await db.query<{ entry_hash: string }>('select entry_hash from public.ledger_entries where client_mutation_id = $1', [e.clientMutationId]);
    return r.rows.length === 1;
  });
}

const serverChain = (loanId: Uuid) =>
  server.as(tenant.ownerId, async (db) =>
    (await db.query<{ chain_index: number; client_mutation_id: string; server_seq: string }>(
      'select chain_index, client_mutation_id, server_seq from public.ledger_entries where loan_id = $1 order by chain_index', [loanId])).rows);

const outboxStatus = (dev: LocalDevice) =>
  dev.driver.all<{ status: string; n: number }>('SELECT status, count(*) AS n FROM sync_outbox GROUP BY status ORDER BY status');

async function newLoan(...devices: LocalDevice[]): Promise<Uuid> {
  const ids = { borrowerId: uuidv7(), loanId: uuidv7() };
  await server.createLoan(tenant, ids);
  for (const d of devices) {
    await seedLoan(d, { orgId: tenant.orgId, branchId: tenant.branchId, createdBy: tenant.ownerId, deviceId: tenant.ownerDevice, ...ids });
  }
  return ids.loanId;
}

describe('offline queue persistence', () => {
  it('survives an app restart with entries and outbox rows intact and ordered', async () => {
    const path = join(tmp, 'agent.db');
    let dev = await openLocalDevice(path);
    const loanId = await newLoan(dev);
    const ctx = dev.ctx(agentId, 'COLLECTION_AGENT', tenant.orgId, agentDevice);
    const made: Uuid[] = [];
    for (const amt of [20_000, 20_000, 15_000]) {
      made.push((await dev.ledger.recordPayment(ctx, { loanId, amountMinor: amt as Minor, mode: 'CASH', valueDate: today() })).id);
    }
    await dev.close();

    dev = await openLocalDevice(path);
    const rows = await dev.driver.all<{ entity_id: string; status: string; op: string }>('SELECT entity_id, status, op FROM sync_outbox ORDER BY seq');
    expect(rows).toEqual(made.map((id) => ({ entity_id: id, status: 'PENDING', op: 'APPEND' })));
    await expect(verifyChain(await dev.ledger.listByLoan(loanId))).resolves.toMatchObject({ ok: true, length: 3 });
    await dev.close();
  });

  it('writes the outbox row in the same transaction as the entry (a refused payment leaves neither)', async () => {
    const dev = await openLocalDevice();
    const loanId = await newLoan(dev);
    const ctx = dev.ctx(agentId, 'COLLECTION_AGENT', tenant.orgId, agentDevice);
    await expect(dev.ledger.recordPayment(ctx, { loanId, amountMinor: 999_999_999 as Minor, mode: 'CASH', valueDate: today() }))
      .rejects.toMatchObject({ code: 'OVERPAYMENT' });
    const counts = await dev.driver.get<{ e: number; o: number }>(
      'SELECT (SELECT count(*) FROM ledger_entries) AS e, (SELECT count(*) FROM sync_outbox) AS o');
    expect(counts).toEqual({ e: 0, o: 0 });
    const dup = await dev.driver.run(
      `INSERT INTO sync_outbox (client_mutation_id, entity, entity_id, op, created_at, updated_at) VALUES ('x', 'ledger_entry', 'y', 'APPEND', '', '')`,
    ).then(() => dev.driver.run(
      `INSERT INTO sync_outbox (client_mutation_id, entity, entity_id, op, created_at, updated_at) VALUES ('x', 'ledger_entry', 'z', 'APPEND', '', '')`,
    )).then(() => null, (e: unknown) => e);
    expect(dup).toMatchObject({ code: 'CONSTRAINT' }); // one outbox row per mutation id
    await dev.close();
  });
});

describe('push and idempotency', () => {
  it('pushes device-hashed entries that the server accepts byte-for-byte, in order', async () => {
    const dev = await openLocalDevice();
    const loanId = await newLoan(dev);
    const ctx = dev.ctx(agentId, 'COLLECTION_AGENT', tenant.orgId, agentDevice);
    for (let i = 0; i < 5; i++) await dev.ledger.recordPayment(ctx, { loanId, amountMinor: 20_000 as Minor, mode: 'CASH', valueDate: today() });

    expect(await pushOutbox(dev, agentId)).toEqual({ sent: 5, rebased: 0, alreadyApplied: 0 });
    const chain = await serverChain(loanId);
    expect(chain.map((r) => r.chain_index)).toEqual([0, 1, 2, 3, 4]);
    const seqs = chain.map((r) => Number(r.server_seq));
    expect([...seqs].sort((a, b) => a - b)).toEqual(seqs); // commit order = server_seq order
    expect(await outboxStatus(dev)).toEqual([{ status: 'DONE', n: 5 }]);
    const ok = await server.as(tenant.ownerId, async (db) =>
      (await db.query<{ ok: boolean }>('select (app.verify_loan_chain($1)).ok as ok', [loanId])).rows[0]!.ok);
    expect(ok).toBe(true);
  });

  it('a retried push after a lost acknowledgement never duplicates the entry', async () => {
    const dev = await openLocalDevice();
    const loanId = await newLoan(dev);
    const ctx = dev.ctx(agentId, 'COLLECTION_AGENT', tenant.orgId, agentDevice);
    const e = await dev.ledger.recordPayment(ctx, { loanId, amountMinor: 20_000 as Minor, mode: 'UPI', valueDate: today() });

    // The server commits, but the response never reaches the phone.
    await server.as(agentId, (db) => insertLedgerEntry(db, e));
    // Raw replay is refused. The chain trigger fires before the unique index,
    // so a lost ack LOOKS LIKE a chain conflict (VSM01): the push loop must
    // check the mutation id before it rebases.
    const replay = await captureError(server.as(agentId, (db) => insertLedgerEntry(db, e)));
    expect(sqlState(replay)).toBe('VSM01');
    // …and the push loop reconciles it as already applied.
    expect(await pushOutbox(dev, agentId)).toEqual({ sent: 0, rebased: 0, alreadyApplied: 1 });
    expect(await serverChain(loanId)).toHaveLength(1);
    expect(await outboxStatus(dev)).toEqual([{ status: 'DONE', n: 1 }]);
  });

  it('a naive client that rebases an already-applied entry is still stopped by the mutation-id key', async () => {
    const dev = await openLocalDevice();
    const loanId = await newLoan(dev);
    const ctx = dev.ctx(agentId, 'COLLECTION_AGENT', tenant.orgId, agentDevice);
    const e = await dev.ledger.recordPayment(ctx, { loanId, amountMinor: 20_000 as Minor, mode: 'CASH', valueDate: today() });
    await server.as(agentId, (db) => insertLedgerEntry(db, e));
    const [moved] = await dev.ledger.rebaseUnsynced(loanId, { nextIndex: 1, prevHash: e.entryHash });
    const dup = await captureError(server.as(agentId, (db) => insertLedgerEntry(db, moved!)));
    expect(sqlState(dup)).toBe('23505');
    expect(await serverChain(loanId)).toHaveLength(1);
  });
});

describe('conflict resolution on reconnect', () => {
  it('two offline phones collect on the same loan; the second rebases and both chains converge', async () => {
    const agentPhone = await openLocalDevice();
    const ownerPhone = await openLocalDevice();
    const loanId = await newLoan(agentPhone, ownerPhone);
    const agentCtx = agentPhone.ctx(agentId, 'COLLECTION_AGENT', tenant.orgId, agentDevice);
    const ownerCtx = ownerPhone.ctx(tenant.ownerId, 'OWNER', tenant.orgId, tenant.ownerDevice);

    for (let i = 0; i < 3; i++) await agentPhone.ledger.recordPayment(agentCtx, { loanId, amountMinor: 20_000 as Minor, mode: 'CASH', valueDate: today() });
    const ownerBefore: LedgerEntry[] = [];
    for (let i = 0; i < 2; i++) {
      ownerBefore.push(await ownerPhone.ledger.recordPayment(ownerCtx, { loanId, amountMinor: 5_000 as Minor, mode: 'BANK', valueDate: today() }));
    }
    // Both phones built chain indexes 0.. from genesis: a fork.
    expect(ownerBefore[0]!.chainIndex).toBe(0);

    expect(await pushOutbox(agentPhone, agentId)).toEqual({ sent: 3, rebased: 0, alreadyApplied: 0 });
    const ownerPush = await pushOutbox(ownerPhone, tenant.ownerId);
    expect(ownerPush).toEqual({ sent: 2, rebased: 1, alreadyApplied: 0 });

    const chain = await serverChain(loanId);
    expect(chain.map((r) => r.chain_index)).toEqual([0, 1, 2, 3, 4]);
    expect(chain.slice(3).map((r) => r.client_mutation_id)).toEqual(ownerBefore.map((e) => e.clientMutationId));

    // Rebase moved only chain position and hashes; money, receipt and identity are unchanged.
    const ownerAfter = (await ownerPhone.ledger.listByLoan(loanId)).filter((e) => e.deviceId === tenant.ownerDevice);
    ownerAfter.forEach((e, i) => {
      const b = ownerBefore[i]!;
      expect({ id: e.id, amount: e.amountMinor, receipt: e.receiptNo, mutation: e.clientMutationId, at: e.occurredAt })
        .toEqual({ id: b.id, amount: b.amountMinor, receipt: b.receiptNo, mutation: b.clientMutationId, at: b.occurredAt });
      expect(e.chainIndex).toBe(3 + i);
      expect(e.serverSeq).not.toBeNull();
    });
    const ok = await server.as(tenant.ownerId, async (db) =>
      (await db.query<{ ok: boolean }>('select (app.verify_loan_chain($1)).ok as ok', [loanId])).rows[0]!.ok);
    expect(ok).toBe(true);
  });

  it('pull by watermark returns only entries committed after it', async () => {
    const dev = await openLocalDevice();
    const loanId = await newLoan(dev);
    const ctx = dev.ctx(agentId, 'COLLECTION_AGENT', tenant.orgId, agentDevice);
    await dev.ledger.recordPayment(ctx, { loanId, amountMinor: 1_000 as Minor, mode: 'CASH', valueDate: today() });
    await pushOutbox(dev, agentId);
    const watermark = Math.max(...(await serverChain(loanId)).map((r) => Number(r.server_seq)));
    await dev.ledger.recordPayment(ctx, { loanId, amountMinor: 2_000 as Minor, mode: 'CASH', valueDate: today() });
    await pushOutbox(dev, agentId);
    const pulled = await server.as(agentId, async (db) =>
      (await db.query<{ amount_minor: string }>(
        'select amount_minor from public.ledger_entries where server_seq > $1 and loan_id = $2 order by server_seq', [watermark, loanId])).rows);
    expect(pulled.map((r) => Number(r.amount_minor))).toEqual([2_000]);
  });
});
