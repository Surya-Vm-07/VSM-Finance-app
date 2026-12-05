/**
 * Security acceptance: PIN lockout escalation on the real Vault, and
 * multi-tenant isolation on the real Postgres policies (PGlite) and on the
 * device repository.
 */
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { computeEntryHash, GENESIS_HASH, toIsoTimestamp, uuidv7, type LedgerEntry, type Minor, type Uuid } from '@vsm/shared';
import { MemoryStore } from '../../apps/mobile/src/platform/secureStore';
import { NO_LOCKOUT, onFailure, remainingLockMs, WIPE_AT } from '../../apps/mobile/src/security/lockoutPolicy';
import { Vault } from '../../apps/mobile/src/security/vault';
import { openLocalDevice, seedLoan, today } from '../support/localDevice';
import { captureError, insertLedgerEntry, PgServer, sqlState, type Tenant } from '../support/pgServer';

const PIN = '480913';
const PROMPT = { title: 'Unlock', cancel: 'Use PIN' };

describe('PIN lockout escalation', () => {
  it('follows the policy table exactly: 4 free, 30 s × 5, 5 min × 5, wipe at 15', () => {
    let s = NO_LOCKOUT;
    const seen: string[] = [];
    for (let i = 1; i <= WIPE_AT; i++) {
      const r = onFailure(s, 1_000);
      s = r.next;
      seen.push(r.outcome.kind === 'delay' ? `${r.outcome.ms}` : r.outcome.kind);
    }
    expect(seen).toEqual([
      'retry', 'retry', 'retry', 'retry',
      '30000', '30000', '30000', '30000', '30000',
      '300000', '300000', '300000', '300000', '300000',
      'wipe',
    ]);
  });

  it('cannot be shortened by winding the clock back', () => {
    const s = { failures: 10, lockedAt: 5_000_000, lockedUntil: 5_300_000 };
    expect(remainingLockMs(s, 5_100_000)).toBe(200_000);
    expect(remainingLockMs(s, 0)).toBe(300_000);
    expect(remainingLockMs(s, 5_300_001)).toBe(0);
  });

  describe('on the real vault', () => {
    let now: number;
    let wipes: number;
    let store: MemoryStore;
    let vault: Vault;
    beforeEach(async () => {
      now = Date.UTC(2026, 11, 5, 9, 0, 0);
      wipes = 0;
      store = new MemoryStore();
      vault = new Vault(store, { iterations: 1000, now: () => now, onWipe: async () => { wipes++; } });
      await vault.provision(PIN, { biometric: true, prompt: PROMPT });
    });

    it('refuses even the correct PIN while locked, then accepts after the delay', async () => {
      for (let i = 0; i < 5; i++) await vault.unlockWithPin('111112');
      expect(await vault.unlockWithPin(PIN)).toMatchObject({ ok: false, reason: 'LOCKED' });
      now += 29_000;
      expect(await vault.unlockWithPin(PIN)).toMatchObject({ ok: false, reason: 'LOCKED' });
      now += 1_001;
      expect((await vault.unlockWithPin(PIN)).ok).toBe(true);
    });

    it('destroys both key slots on the 15th wrong PIN and stays wiped', async () => {
      for (let i = 0; i < WIPE_AT; i++) {
        now += 10 * 60_000;
        await vault.unlockWithPin('111112');
      }
      expect(wipes).toBe(1);
      expect(store.bio.size).toBe(0);
      expect((await vault.status()).state).toBe('WIPED');
      expect(await vault.unlockWithPin(PIN)).toEqual({ ok: false, reason: 'WIPED' });
      expect(await vault.unlockWithBiometric(PROMPT)).toMatchObject({ ok: false });
    });

    it('does not refund attempts when the counter record is deleted', async () => {
      await vault.unlockWithPin('111112');
      store.values.delete('vault.lockout');
      expect((await vault.status()).failures).toBe(10);
    });
  });
});

describe('multi-tenant isolation (server RLS)', () => {
  let server: PgServer;
  let a: Tenant;
  let b: Tenant;
  let agent: { agentId: Uuid; agentDevice: Uuid };
  const loanA = { borrowerId: uuidv7(), loanId: uuidv7() };
  let headA: LedgerEntry;

  async function entryFor(t: Tenant, loanId: Uuid, collector: Uuid, device: Uuid, chainIndex: number, prevHash: string,
    over: Partial<LedgerEntry> = {}): Promise<LedgerEntry> {
    const e = {
      id: uuidv7(), orgId: t.orgId, branchId: t.branchId, loanId, chainIndex, kind: 'PAYMENT', direction: 'CREDIT',
      amountMinor: 20_000 as Minor, principalMinor: 20_000 as Minor, interestMinor: 0 as Minor, mode: 'CASH', receiptNo: null,
      valueDate: today(), occurredAt: toIsoTimestamp(), parentTxnId: null, reason: null, geo: null, collectorId: collector,
      deviceId: device, clientMutationId: uuidv7(), prevHash, entryHash: '', serverSeq: null, ...over,
    } as LedgerEntry;
    return { ...e, entryHash: await computeEntryHash(e) };
  }

  beforeAll(async () => {
    server = await PgServer.start();
    a = await server.createTenant('VSM Finance', 'MDU');
    b = await server.createTenant('Rival Finance', 'CHN');
    agent = await server.addAgent(a);
    await server.createLoan(a, loanA);
    headA = await entryFor(a, loanA.loanId, agent.agentId, agent.agentDevice, 0, GENESIS_HASH);
    await server.as(agent.agentId, (db) => insertLedgerEntry(db, headA));
  });

  it('another tenant reads nothing: loans, borrowers, ledger, members, devices, audit', async () => {
    await server.as(b.ownerId, async (db) => {
      for (const t of ['loans', 'borrowers', 'ledger_entries', 'memberships', 'devices', 'branches', 'orgs']) {
        const rows = (await db.query<{ org_id?: string; id: string }>(`select * from public.${t}`)).rows;
        expect(rows.every((r) => (r.org_id ?? r.id) === b.orgId), t).toBe(true);
      }
      expect((await db.query('select * from public.ledger_entries where loan_id = $1', [loanA.loanId])).rows).toHaveLength(0);
    });
  });

  it('another tenant cannot write into, update, or probe a foreign chain', async () => {
    // Writing B's entry onto A's loan: flat 42501 with no chain-head hint.
    const probe = await entryFor(a, loanA.loanId, b.ownerId, b.ownerDevice, 0, GENESIS_HASH);
    const err = await captureError(server.as(b.ownerId, (db) => insertLedgerEntry(db, probe)));
    expect(sqlState(err)).toBe('42501');
    expect(err?.detail ?? '').not.toContain(headA.entryHash);
    const upd = await server.as(b.ownerId, (db) =>
      db.query(`update public.loans set status = 'CLOSED' where id = $1`, [loanA.loanId]));
    expect(upd.affectedRows ?? 0).toBe(0);
    const cross = await captureError(server.as(b.ownerId, (db) =>
      db.query(`insert into public.memberships (org_id, user_id, role, branch_id, display_name) values ($1, $2, 'OWNER', null, 'x')`,
        [a.orgId, b.ownerId])));
    expect(sqlState(cross)).toBe('42501');
  });

  it('an agent cannot post an ADJUSTMENT or collect in another name', async () => {
    const adj = await entryFor(a, loanA.loanId, agent.agentId, agent.agentDevice, 1, headA.entryHash,
      { kind: 'ADJUSTMENT', direction: 'CREDIT', mode: null, reason: 'waiver' });
    expect(sqlState(await captureError(server.as(agent.agentId, (db) => insertLedgerEntry(db, adj))))).toBe('42501');
    const forged = await entryFor(a, loanA.loanId, a.ownerId, agent.agentDevice, 1, headA.entryHash);
    expect(sqlState(await captureError(server.as(agent.agentId, (db) => insertLedgerEntry(db, forged))))).toBe('42501');
  });

  it('a server-recomputed hash mismatch is refused (VSM02)', async () => {
    const e = await entryFor(a, loanA.loanId, agent.agentId, agent.agentDevice, 1, headA.entryHash);
    const bad = { ...e, amountMinor: 20_001 as Minor, principalMinor: 20_001 as Minor };
    expect(sqlState(await captureError(server.as(agent.agentId, (db) => insertLedgerEntry(db, bad))))).toBe('VSM02');
  });

  it('nobody, not even the owner, can edit or delete posted ledger rows', async () => {
    for (const sql of [
      'update public.ledger_entries set amount_minor = 1 where id = $1',
      'delete from public.ledger_entries where id = $1',
    ]) {
      const e = await captureError(server.as(a.ownerId, (db) => db.query(sql, [headA.id])));
      expect(['42501', 'VSM03']).toContain(sqlState(e));
    }
    const asAdmin = await captureError(server.db.query('update public.ledger_entries set amount_minor = 1 where id = $1', [headA.id]));
    expect(sqlState(asAdmin)).toBe('VSM03');
  });
});

describe('multi-tenant isolation (device)', () => {
  it('the device repository never resolves another org’s loan', async () => {
    const dev = await openLocalDevice();
    const orgA = uuidv7();
    const orgB = uuidv7();
    const user = uuidv7();
    const device = uuidv7();
    const { loanId } = await seedLoan(dev, { orgId: orgB, branchId: uuidv7(), createdBy: user, deviceId: device });
    const ctxA = dev.ctx(user, 'OWNER', orgA, device);
    await expect(dev.ledger.recordPayment(ctxA, { loanId, amountMinor: 100 as Minor, mode: 'CASH', valueDate: today() }))
      .rejects.toMatchObject({ code: 'LOAN_NOT_FOUND' });
    await expect(dev.ledger.adjust(ctxA, { loanId, direction: 'CREDIT', amountMinor: 100 as Minor, valueDate: today(), reason: 'Festival waiver' }))
      .rejects.toMatchObject({ code: 'LOAN_NOT_FOUND' });
    await dev.close();
  });
});
