/**
 * Production SyncManager against the real server RPCs (PGlite, RLS on) and
 * real device databases (node:sqlite). Faults are injected at the transport.
 */
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { uuidv7, verifyChain, type Minor, type Uuid } from '@vsm/shared';
import { BACKOFF_BASE_MS, BACKOFF_MAX_MS, SyncManager, type SyncReport } from '../../apps/mobile/src/sync/syncManager';
import { openLocalDevice, seedLoan, today, type LocalDevice } from '../support/localDevice';
import { PgServer, type Tenant } from '../support/pgServer';
import { PgTransport } from '../support/pgTransport';

let server: PgServer;
let tenant: Tenant;
let agentId: Uuid;
let agentDevice: Uuid;

beforeAll(async () => {
  server = await PgServer.start();
  tenant = await server.createTenant('VSM Finance', 'MDU');
  ({ agentId, agentDevice } = await server.addAgent(tenant));
});

interface Phone {
  dev: LocalDevice;
  transport: PgTransport;
  sync: SyncManager;
  clock: { t: number };
  pay(loanId: Uuid, amount?: number): Promise<unknown>;
}

async function phone(user: Uuid, device: Uuid, role: 'OWNER' | 'COLLECTION_AGENT', opts: { batchSize?: number; pageSize?: number } = {}): Promise<Phone> {
  const dev = await openLocalDevice();
  const transport = new PgTransport(server, user);
  const clock = { t: Date.now() };
  const sync = new SyncManager(dev.driver, dev.ledger, transport, {
    orgId: tenant.orgId, now: () => clock.t, random: () => 0.5, ...opts,
  });
  const ctx = dev.ctx(user, role, tenant.orgId, device);
  return {
    dev, transport, sync, clock,
    pay: (loanId, amount = 20_000) => dev.ledger.recordPayment(ctx, { loanId, amountMinor: amount as Minor, mode: 'CASH', valueDate: today() }),
  };
}

async function newLoan(...phones: Phone[]): Promise<Uuid> {
  const ids = { borrowerId: uuidv7(), loanId: uuidv7() };
  await server.createLoan(tenant, ids);
  const seq = await server.as(tenant.ownerId, async (db) =>
    Number((await db.query<{ s: string }>('select server_seq as s from public.loans where id = $1', [ids.loanId])).rows[0]!.s));
  for (const p of phones) {
    await seedLoan(p.dev, { orgId: tenant.orgId, branchId: tenant.branchId, createdBy: tenant.ownerId, deviceId: tenant.ownerDevice, ...ids });
    // As if pulled: the phone knows the server holds this loan.
    await p.dev.driver.run('UPDATE loans SET server_seq = ?, dirty = 0 WHERE id = ?', [seq, ids.loanId]);
  }
  return ids.loanId;
}

const serverChain = (loanId: Uuid) =>
  server.as(tenant.ownerId, async (db) =>
    (await db.query<{ id: string; entry_hash: string }>(
      'select id, entry_hash from public.ledger_entries where loan_id = $1 order by chain_index', [loanId])).rows);

const localChain = async (p: Phone, loanId: Uuid) =>
  (await p.dev.ledger.listByLoan(loanId)).map((e) => ({ id: e.id, entry_hash: e.entryHash, synced: e.serverSeq !== null }));

const outbox = (p: Phone) =>
  p.dev.driver.all<{ status: string; n: number }>('SELECT status, count(*) AS n FROM sync_outbox GROUP BY status ORDER BY status');

const ok = (r: SyncReport) => expect(r, r.error ?? '').toMatchObject({ outcome: 'OK', error: null });

describe('push and pull', () => {
  let agent: Phone;
  beforeEach(async () => { agent = await phone(agentId, agentDevice, 'COLLECTION_AGENT'); });

  it('pushes the outbox, marks it DONE and stores server positions', async () => {
    const loan = await newLoan(agent);
    for (let i = 0; i < 5; i++) await agent.pay(loan);
    const r = await agent.sync.sync();
    ok(r);
    expect(r).toMatchObject({ pushed: 5, duplicates: 0, conflicts: 0, pending: 0, failed: 0 });
    expect(await outbox(agent)).toEqual([{ status: 'DONE', n: 5 }]);
    const local = await localChain(agent, loan);
    expect(local.every((e) => e.synced)).toBe(true);
    expect(local.map(({ id, entry_hash }) => ({ id, entry_hash }))).toEqual(await serverChain(loan));
  });

  it('pushes in batches', async () => {
    const small = await phone(agentId, agentDevice, 'COLLECTION_AGENT', { batchSize: 2 });
    const loan = await newLoan(small);
    for (let i = 0; i < 7; i++) await small.pay(loan, 1_000);
    ok(await small.sync.sync());
    expect(small.transport.pushCalls).toBe(4);
    expect(await serverChain(loan)).toHaveLength(7);
  });

  it('coalesces concurrent sync calls into one run', async () => {
    const loan = await newLoan(agent);
    await agent.pay(loan);
    const [a, b] = await Promise.all([agent.sync.sync(), agent.sync.sync()]);
    expect(a).toBe(b);
    expect(agent.transport.pushCalls).toBe(1);
  });

  it('bootstraps a brand-new phone from the server, parents before children, in tiny pages', async () => {
    const loan = await newLoan(agent);
    for (let i = 0; i < 4; i++) await agent.pay(loan, 5_000);
    ok(await agent.sync.sync());
    // Edit the loan after its entries: its server_seq is now beyond them.
    await server.as(tenant.ownerId, (db) => db.query('update public.loans set grace_days = 5 where id = $1', [loan]));

    const fresh = await phone(agentId, agentDevice, 'COLLECTION_AGENT', { pageSize: 2 });
    const r = await fresh.sync.sync();
    ok(r);
    expect(fresh.transport.pullCalls).toBeGreaterThan(3);
    const l = await fresh.dev.driver.get<{ grace_days: number; dirty: number }>('SELECT grace_days, dirty FROM loans WHERE id = ?', [loan]);
    expect(l).toEqual({ grace_days: 5, dirty: 0 });
    expect((await localChain(fresh, loan)).map(({ id, entry_hash }) => ({ id, entry_hash }))).toEqual(await serverChain(loan));
    await expect(fresh.dev.ledger.verifyLoanChain(loan)).resolves.toMatchObject({ ok: true, length: 4 });
    expect(await fresh.dev.driver.get('SELECT count(*) AS n FROM branches WHERE id = ?', [tenant.branchId])).toEqual({ n: 1 });
  });

  it('only pulls what RLS lets the agent see', async () => {
    const other = await server.as(tenant.ownerId, async (db) =>
      (await db.query<{ id: Uuid }>(`insert into public.branches (org_id, name, code) values ($1, 'Far', 'FAR') returning id`, [tenant.orgId])).rows[0]!.id);
    const fresh = await phone(agentId, agentDevice, 'COLLECTION_AGENT');
    ok(await fresh.sync.sync());
    expect(await fresh.dev.driver.get('SELECT count(*) AS n FROM branches WHERE id = ?', [other])).toEqual({ n: 0 });
    const owner = await phone(tenant.ownerId, tenant.ownerDevice, 'OWNER');
    ok(await owner.sync.sync());
    expect(await owner.dev.driver.get('SELECT count(*) AS n FROM branches WHERE id = ?', [other])).toEqual({ n: 1 });
  });

  it('refuses to pull for an org the user does not belong to', async () => {
    const rival = await server.createTenant('Rival', 'RVL');
    const raw = await server.as(rival.ownerId, (db) => db.query('select public.sync_pull($1, 0, 10)', [tenant.orgId])).then(
      () => null, (e: unknown) => (e as { code?: string }).code);
    expect(raw).toBe('42501');
  });
});

describe('failures', () => {
  it('lost acknowledgement: the retry is recognised as a duplicate, never re-chained or doubled', async () => {
    const agent = await phone(agentId, agentDevice, 'COLLECTION_AGENT');
    const loan = await newLoan(agent);
    for (let i = 0; i < 3; i++) await agent.pay(loan);
    agent.transport.fault = 'lose-push-ack';
    const lost = await agent.sync.sync();
    expect(lost.outcome).toBe('OFFLINE');
    expect(await serverChain(loan)).toHaveLength(3); // the server did commit

    agent.transport.fault = 'none';
    const retry = await agent.sync.sync({ force: true });
    ok(retry);
    expect(retry).toMatchObject({ pushed: 0, duplicates: 3, conflicts: 0 });
    expect(await serverChain(loan)).toHaveLength(3);
    expect(await outbox(agent)).toEqual([{ status: 'DONE', n: 3 }]);
  });

  it('lost acknowledgement, then another phone writes: pull adopts our entries at the server positions', async () => {
    const agent = await phone(agentId, agentDevice, 'COLLECTION_AGENT');
    const owner = await phone(tenant.ownerId, tenant.ownerDevice, 'OWNER');
    const loan = await newLoan(agent, owner);
    await agent.pay(loan);
    agent.transport.fault = 'lose-push-ack';
    await agent.sync.sync();
    agent.transport.fault = 'none';
    await owner.pay(loan, 7_000);
    ok(await owner.sync.sync());
    await agent.pay(loan, 3_000); // a new unsynced entry after the lost one

    // Pull alone (as after an app restart mid-sync): adopt + re-chain the new tail.
    const r = { pulled: 0, rebased: 0, renumbered: 0 } as SyncReport;
    await (agent.sync as unknown as { pullPhase(r: SyncReport): Promise<void> }).pullPhase(r);
    const chain = await agent.dev.ledger.listByLoan(loan);
    expect(chain.map((e) => [e.amountMinor, e.serverSeq !== null])).toEqual([[20_000, true], [7_000, true], [3_000, false]]);
    await expect(verifyChain(chain)).resolves.toMatchObject({ ok: true });
    expect(await agent.dev.driver.all(`SELECT status FROM sync_outbox ORDER BY seq`)).toEqual([{ status: 'DONE' }, { status: 'PENDING' }]);

    ok(await agent.sync.sync({ force: true }));
    expect((await localChain(agent, loan)).map(({ id, entry_hash }) => ({ id, entry_hash }))).toEqual(await serverChain(loan));
  });

  it('offline: backs off exponentially with a cap, defers unforced runs, resets on success', async () => {
    const agent = await phone(agentId, agentDevice, 'COLLECTION_AGENT');
    const loan = await newLoan(agent);
    await agent.pay(loan);
    agent.transport.fault = 'offline';
    const delays: number[] = [];
    for (let i = 0; i < 12; i++) {
      const r = await agent.sync.sync({ force: true });
      expect(r.outcome).toBe('OFFLINE');
      delays.push(r.nextAttemptAt! - agent.clock.t);
    }
    expect(delays.slice(0, 4)).toEqual([BACKOFF_BASE_MS, BACKOFF_BASE_MS * 2, BACKOFF_BASE_MS * 4, BACKOFF_BASE_MS * 8]);
    expect(delays.at(-1)).toBe(BACKOFF_MAX_MS);

    agent.transport.fault = 'none';
    const calls = agent.transport.pushCalls;
    expect((await agent.sync.sync()).outcome).toBe('DEFERRED');
    expect(agent.transport.pushCalls).toBe(calls);
    agent.clock.t += BACKOFF_MAX_MS + 1;
    ok(await agent.sync.sync());
    agent.transport.fault = 'offline';
    expect((await agent.sync.sync({ force: true })).nextAttemptAt! - agent.clock.t).toBe(BACKOFF_BASE_MS);
  });

  it('a refused entry is parked as FAILED and blocks only its own loan', async () => {
    const lostPhone = uuidv7();
    await server.as(agentId, (db) =>
      db.query(`insert into public.devices (id, org_id, user_id, label, platform) values ($1, $2, $3, 'Old phone', 'android')`,
        [lostPhone, tenant.orgId, agentId]));
    await server.as(tenant.ownerId, (db) =>
      db.query('update public.devices set revoked_at = now(), revoked_by = $2 where id = $1', [lostPhone, tenant.ownerId]));

    const revoked = await phone(agentId, lostPhone, 'COLLECTION_AGENT');
    const loanA = await newLoan(revoked);
    await revoked.pay(loanA);
    await revoked.pay(loanA);
    const r = await revoked.sync.sync();
    expect(r).toMatchObject({ outcome: 'OK', rejected: 1, pushed: 0, failed: 1, pending: 1 });
    const rows = await revoked.dev.driver.all<{ status: string; last_error: string | null }>('SELECT status, last_error FROM sync_outbox ORDER BY seq');
    expect(rows[0]).toEqual({ status: 'FAILED', last_error: '42501: forbidden' });
    expect(rows[1]!.status).toBe('PENDING');
    // The blocked loan is not retried on the next run.
    const calls = revoked.transport.pushCalls;
    await revoked.sync.sync({ force: true });
    expect(revoked.transport.pushCalls).toBe(calls);
  });
});

describe('convergence', () => {
  it('two phones collect offline on one loan; both end with the identical, verified chain', async () => {
    const agent = await phone(agentId, agentDevice, 'COLLECTION_AGENT');
    const owner = await phone(tenant.ownerId, tenant.ownerDevice, 'OWNER');
    const loan = await newLoan(agent, owner);
    for (let i = 0; i < 3; i++) await agent.pay(loan, 20_000);
    for (let i = 0; i < 2; i++) await owner.pay(loan, 5_000);

    ok(await agent.sync.sync());
    const r = await owner.sync.sync();
    ok(r);
    expect(r).toMatchObject({ conflicts: 1, pushed: 2, rebased: 2 });
    ok(await agent.sync.sync());

    const expected = await serverChain(loan);
    expect(expected).toHaveLength(5);
    for (const p of [agent, owner]) {
      const chain = await localChain(p, loan);
      expect(chain.map(({ id, entry_hash }) => ({ id, entry_hash }))).toEqual(expected);
      expect(chain.every((e) => e.synced)).toBe(true);
      await expect(p.dev.ledger.verifyAll()).resolves.toMatchObject({ broken: [] });
      expect(await p.dev.ledger.outstanding(loan)).toBe(2_000_000 - 70_000);
    }
  });
});

describe('integrity', () => {
  it('rejects a tampered pulled entry and commits nothing from that page', async () => {
    const agent = await phone(agentId, agentDevice, 'COLLECTION_AGENT');
    const loan = await newLoan(agent);
    await agent.pay(loan);
    ok(await agent.sync.sync());

    const victim = await phone(agentId, agentDevice, 'COLLECTION_AGENT');
    victim.transport.tamperPull = (raw) => {
      for (const it of raw['rows'] as { entity: string; data: Record<string, unknown> }[]) {
        if (it.entity === 'ledger_entry') it.data['amount_minor'] = 1;
      }
    };
    const r = await victim.sync.sync();
    expect(r.outcome).toBe('INTEGRITY');
    expect(r.error).toMatch(/hash/);
    expect(await victim.dev.driver.get('SELECT count(*) AS n FROM ledger_entries')).toEqual({ n: 0 });
    expect(await victim.dev.driver.get('SELECT count(*) AS n FROM loans')).toEqual({ n: 0 });
    expect(await victim.dev.driver.get('SELECT count(*) AS n FROM sync_state')).toEqual({ n: 0 });
  });

  it('rejects rows of another organisation and malformed payloads', async () => {
    const victim = await phone(agentId, agentDevice, 'COLLECTION_AGENT');
    victim.transport.tamperPull = (raw) => {
      (raw['rows'] as unknown[]).push({ entity: 'branch', seq: 1, data: { id: uuidv7(), org_id: uuidv7(), name: 'x', code: 'X', city: null, server_seq: 1 } });
    };
    expect((await victim.sync.sync()).outcome).toBe('INTEGRITY');
    victim.transport.tamperPull = (raw) => { raw['max_seq'] = 'lots'; };
    expect((await victim.sync.sync({ force: true })).error).toMatch(/invalid max_seq/);
  });
});
