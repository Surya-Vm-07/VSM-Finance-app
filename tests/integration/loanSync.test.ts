/**
 * Loans created ON the phone, synced through the real RPCs (PGlite, RLS on):
 * borrower/loan upsert before ledger push, idempotency, refusal isolation,
 * and a branch transfer end to end.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { addDays, uuidv7, verifyChain, type Minor, type Uuid } from '@vsm/shared';
import { SyncManager, type SyncReport } from '../../apps/mobile/src/sync/syncManager';
import type { CreateLoanInput, LoanContext } from '../../apps/mobile/src/db/repositories/loanRepository';
import { openLocalDevice, today, TZ, type LocalDevice } from '../support/localDevice';
import { PgServer, type Tenant } from '../support/pgServer';
import { PgTransport } from '../support/pgTransport';

let server: PgServer;
let t: Tenant;

interface Phone { dev: LocalDevice; transport: PgTransport; sync: SyncManager; ctx: LoanContext }

async function phone(user: Uuid, device: Uuid, role: LoanContext['role'], branchId: Uuid | null): Promise<Phone> {
  const dev = await openLocalDevice();
  const transport = new PgTransport(server, user);
  const sync = new SyncManager(dev.driver, dev.ledger, transport, { orgId: t.orgId, random: () => 0.5 });
  const ctx: LoanContext = { orgId: t.orgId, userId: user, deviceId: device, role, timeZone: TZ, branchId };
  return { dev, transport, sync, ctx };
}

const ok = (r: SyncReport) => expect(r, r.error ?? '').toMatchObject({ outcome: 'OK', error: null });

const loanInput = (branchId: Uuid, over: Partial<CreateLoanInput> = {}): CreateLoanInput => ({
  branchId, loanNo: `L${Math.floor(Math.random() * 1e6)}`,
  borrower: { new: { displayName: 'Selvi', phone: '9876543210' } },
  terms: { frequency: 'DAILY', method: 'INTEREST_ONLY', principalMinor: 500_000 as Minor, interestMinor: 50_000 as Minor,
    installmentsCount: 50, startDate: today(), firstDueDate: today(), graceDays: 1, skipSundays: true },
  ...over,
});

const pay = (p: Phone, loanId: Uuid, amount = 1_000) =>
  p.dev.ledger.recordPayment(p.ctx, { loanId, amountMinor: amount as Minor, mode: 'UPI', valueDate: today() });

let owner: Phone;
beforeEach(async () => {
  server = await PgServer.start();
  t = await server.createTenant('VSM Finance', 'MDU');
  owner = await phone(t.ownerId, t.ownerDevice, 'OWNER', null);
  // The owner's phone learns its branch from the server, as after sign-in.
  ok(await owner.sync.sync());
});

describe('loans created on the phone', () => {
  it('borrower, loan and payments reach the server; a fresh phone rebuilds the identical loan and chain', async () => {
    const loan = await owner.dev.loans.create(owner.ctx, loanInput(t.branchId));
    await pay(owner, loan.id);
    await pay(owner, loan.id, 2_500);
    const r = await owner.sync.sync();
    ok(r);
    expect(r).toMatchObject({ pushed: 4, pending: 0, failed: 0 });
    expect((await owner.dev.loans.get(owner.ctx, loan.id)).synced).toBe(true);

    const fresh = await phone(t.ownerId, t.ownerDevice, 'OWNER', null);
    ok(await fresh.sync.sync());
    const a = await owner.dev.loans.get(owner.ctx, loan.id);
    const b = await fresh.dev.loans.get(fresh.ctx, loan.id);
    expect(b.method).toBe('INTEREST_ONLY');
    expect(b.position).toEqual(a.position);
    expect(b.entries.map((e) => e.entryHash)).toEqual(a.entries.map((e) => e.entryHash));
    expect((await verifyChain(b.entries)).ok).toBe(true);
  });

  it('a lost acknowledgement on the upsert is DUPLICATE on retry; nothing is written twice', async () => {
    await owner.dev.loans.create(owner.ctx, loanInput(t.branchId));
    owner.transport.fault = 'lose-push-ack';
    expect((await owner.sync.sync()).outcome).toBe('OFFLINE');
    owner.transport.fault = 'none';
    const r = await owner.sync.sync({ force: true });
    ok(r);
    expect(r).toMatchObject({ duplicates: 2, pushed: 0, failed: 0 });
    const n = await server.as(t.ownerId, async (db) =>
      (await db.query<{ n: number }>('select count(*)::int as n from public.loans')).rows[0]!.n);
    expect(n).toBe(1);
  });

  it('two phones used the same loan number offline: the server keeps the first, the other is renumbered and syncs', async () => {
    const other = await phone(t.ownerId, t.ownerDevice, 'OWNER', null);
    ok(await other.sync.sync());
    await other.dev.loans.create(other.ctx, loanInput(t.branchId, { loanNo: 'L9999' }));
    ok(await other.sync.sync());

    const clash = await owner.dev.loans.create(owner.ctx, loanInput(t.branchId, { loanNo: 'L9999' }));
    const fine = await owner.dev.loans.create(owner.ctx, loanInput(t.branchId));
    await pay(owner, clash.id);
    await pay(owner, fine.id);

    // Run 1: the server refuses the clash (23505) and it holds back its payment; the other loan syncs.
    // The pull then brings the server's L9999 and renumbers ours.
    const r1 = await owner.sync.sync();
    ok(r1);
    expect(r1).toMatchObject({ rejected: 1, renumbered: 1, failed: 0, pending: 2 });
    expect((await owner.dev.loans.get(owner.ctx, fine.id)).entries[0]!.serverSeq).not.toBeNull();
    const renamed = await owner.dev.loans.get(owner.ctx, clash.id);
    expect(renamed.loanNo).toBe(`L9999-${clash.id.replaceAll('-', '').slice(-4).toUpperCase()}`);
    expect(renamed.synced).toBe(false);
    const audit = await owner.dev.driver.get<{ detail: string }>(`SELECT detail FROM local_audit WHERE action = 'loan.renumbered'`);
    expect(JSON.parse(audit!.detail)).toMatchObject({ from: 'L9999', to: renamed.loanNo });

    // Run 2: the renumbered loan and its payment go up.
    const r2 = await owner.sync.sync();
    ok(r2);
    expect(r2).toMatchObject({ pushed: 2, pending: 0, failed: 0 });
    const numbers = await server.as(t.ownerId, async (db) =>
      (await db.query<{ loan_no: string }>('select loan_no from public.loans order by loan_no')).rows.map((x) => x.loan_no));
    expect(numbers).toContain('L9999');
    expect(numbers).toContain(renamed.loanNo);
  });

  it('a loan the server refuses for good keeps its payments on the phone', async () => {
    // Revoke this phone: every write is refused with 42501.
    await server.as(t.ownerId, (db) =>
      db.query('update public.devices set revoked_at = now(), revoked_by = $2 where id = $1', [t.ownerDevice, t.ownerId]));
    const loan = await owner.dev.loans.create(owner.ctx, loanInput(t.branchId));
    await pay(owner, loan.id);
    const r = await owner.sync.sync();
    ok(r);
    expect(r).toMatchObject({ rejected: 2, failed: 2, pending: 1 });
    const pushCalls = owner.transport.pushCalls;
    await owner.sync.sync({ force: true });
    expect(owner.transport.pushCalls).toBe(pushCalls); // the payment is never sent for a loan the server lacks
  });

  it('a collection agent cannot create loans on the phone, and the server would refuse them anyway', async () => {
    const { agentId, agentDevice } = await server.addAgent(t);
    const agent = await phone(agentId, agentDevice, 'COLLECTION_AGENT', t.branchId);
    await expect(agent.dev.loans.create(agent.ctx, loanInput(t.branchId))).rejects.toMatchObject({ code: 'FORBIDDEN' });
  });
});

describe('branch transfer', () => {
  it("an agent in the new branch receives the loan with its whole history, verified", async () => {
    const loan = await owner.dev.loans.create(owner.ctx, loanInput(t.branchId, { terms: {
      frequency: 'DAILY', method: 'FLAT', principalMinor: 300_000 as Minor, interestMinor: 0 as Minor, installmentsCount: 30,
      startDate: addDays(today(), -5), firstDueDate: addDays(today(), -4), graceDays: 0, skipSundays: false } }));
    await pay(owner, loan.id, 10_000);
    await pay(owner, loan.id, 10_000);
    ok(await owner.sync.sync());

    // East branch with its own agent, who has synced (and so has a watermark) before the transfer.
    const east = uuidv7();
    const agentId = await server.createUser();
    const agentDevice = uuidv7();
    await server.as(t.ownerId, async (db) => {
      await db.query(`insert into public.branches (id, org_id, name, code) values ($1, $2, 'East', 'EST')`, [east, t.orgId]);
      await db.query(`insert into public.memberships (org_id, user_id, role, branch_id, display_name)
                      values ($1, $2, 'COLLECTION_AGENT', $3, 'Agent East')`, [t.orgId, agentId, east]);
    });
    await server.as(agentId, (db) => db.query(
      `insert into public.devices (id, org_id, user_id, label, platform) values ($1, $2, $3, 'East phone', 'android')`,
      [agentDevice, t.orgId, agentId]));
    const agent = await phone(agentId, agentDevice, 'COLLECTION_AGENT', east);
    ok(await agent.sync.sync());
    expect(await agent.dev.loans.list(agent.ctx)).toEqual([]);

    await server.as(t.ownerId, (db) => db.query('update public.loans set branch_id = $1 where id = $2', [east, loan.id]));

    ok(await agent.sync.sync());
    const got = await agent.dev.loans.get(agent.ctx, loan.id);
    expect(got.branchId).toBe(east);
    expect(got.entries).toHaveLength(2);
    expect((await verifyChain(got.entries)).ok).toBe(true);
    expect(got.position).toEqual((await owner.dev.loans.get(owner.ctx, loan.id)).position);

    // The agent collects in the new branch and it syncs.
    await agent.dev.ledger.recordPayment(agent.ctx, { loanId: loan.id, amountMinor: 10_000 as Minor, mode: 'CASH', valueDate: today() });
    const r = await agent.sync.sync();
    ok(r);
    expect(r.pushed).toBe(1);
  });
});
