/**
 * Runs the real migrations in PGlite (PostgreSQL compiled to WASM) and attacks
 * them: tenant isolation, RBAC, append-only ledger, server-side hash chain.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  computeEntryHash, dateInZone, GENESIS_HASH, toIsoTimestamp, uuidv7,
  type HashableEntry, type IsoDate, type Minor, type Uuid,
} from '@vsm/shared';

const here = import.meta.dirname;
let db: PGlite;

const OWNER_A = uuidv7(); const MANAGER_A2 = uuidv7(); const AGENT_A1 = uuidv7(); const OWNER_B = uuidv7();
const DEV_OWNER_A = uuidv7(); const DEV_AGENT = uuidv7(); const DEV_OWNER_B = uuidv7(); const DEV_REVOKED = uuidv7();
let ORG_A: Uuid; let ORG_B: Uuid; let BR_A1: Uuid; let BR_A2: Uuid; let LOAN: Uuid; let BORROWER: Uuid;
const TODAY = dateInZone(Date.now());

async function as<T>(user: Uuid, fn: () => Promise<T>): Promise<T> {
  await db.query(`select set_config('request.jwt.claim.sub', $1, false)`, [user]);
  await db.exec('set role authenticated');
  try { return await fn(); } finally { await db.exec('reset role'); }
}

function sqlState(e: unknown): string | undefined {
  return (e as { code?: string }).code;
}

async function expectError(p: Promise<unknown>, code: string) {
  const err = await p.then(() => null, (e: unknown) => e);
  expect(err, `expected SQLSTATE ${code}`).not.toBeNull();
  expect(sqlState(err)).toBe(code);
  return err as Error & { detail?: string };
}

interface EntryOpts { chainIndex: number; prevHash: string; kind?: 'PAYMENT' | 'REVERSAL' | 'ADJUSTMENT';
  direction?: 'CREDIT' | 'DEBIT'; amount?: number; parent?: Uuid | null; reason?: string | null;
  collector?: Uuid; device?: Uuid; valueDate?: IsoDate; org?: Uuid; branch?: Uuid; loan?: Uuid }

async function buildEntry(o: EntryOpts) {
  const amount = (o.amount ?? 20000) as Minor;
  const kind = o.kind ?? 'PAYMENT';
  const e: HashableEntry = {
    orgId: o.org ?? ORG_A, branchId: o.branch ?? BR_A1, loanId: o.loan ?? LOAN, id: uuidv7(),
    chainIndex: o.chainIndex, kind, direction: o.direction ?? 'CREDIT',
    amountMinor: amount, principalMinor: amount, interestMinor: 0 as Minor,
    mode: kind === 'PAYMENT' ? 'CASH' : null, valueDate: o.valueDate ?? TODAY,
    occurredAt: toIsoTimestamp(), parentTxnId: o.parent ?? null, reason: o.reason ?? null,
    receiptNo: `R|${o.chainIndex}%`, collectorId: o.collector ?? AGENT_A1, deviceId: o.device ?? DEV_AGENT,
    clientMutationId: uuidv7(), prevHash: o.prevHash,
  };
  return { ...e, entryHash: await computeEntryHash(e) };
}

type Built = Awaited<ReturnType<typeof buildEntry>>;
function insertEntry(e: Built) {
  return db.query(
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

beforeAll(async () => {
  db = new PGlite();
  await db.exec(readFileSync(join(here, 'supabase-shim.sql'), 'utf8'));
  const migs = readdirSync(join(here, '..', 'migrations')).filter((f) => f.endsWith('.sql')).sort();
  expect(migs).toEqual(['001_initial_schema.sql', '002_rls_policies.sql', '003_audit_triggers.sql', '004_sync_rpc.sql', '005_loans_upsert_transfer.sql']);
  for (const f of migs) await db.exec(readFileSync(join(here, '..', 'migrations', f), 'utf8'));

  for (const u of [OWNER_A, MANAGER_A2, AGENT_A1, OWNER_B]) {
    await db.query('insert into auth.users (id) values ($1)', [u]);
  }
  ORG_A = await as(OWNER_A, async () =>
    (await db.query<{ id: Uuid }>(`select public.create_organization('VSM Finance','Madurai','MDU','Owner A') as id`)).rows[0]!.id);
  ORG_B = await as(OWNER_B, async () =>
    (await db.query<{ id: Uuid }>(`select public.create_organization('Other Co','Chennai','CHN','Owner B') as id`)).rows[0]!.id);

  await as(OWNER_A, async () => {
    BR_A1 = (await db.query<{ id: Uuid }>('select id from public.branches where org_id = $1', [ORG_A])).rows[0]!.id;
    BR_A2 = (await db.query<{ id: Uuid }>(
      `insert into public.branches (org_id, name, code, city) values ($1,'Tiruvarur','TVR','Tiruvarur') returning id`, [ORG_A])).rows[0]!.id;
    await db.query(`insert into public.memberships (org_id, user_id, role, branch_id, display_name)
      values ($1,$2,'BRANCH_MANAGER',$3,'Manager A2'), ($1,$4,'COLLECTION_AGENT',$5,'Agent A1')`,
      [ORG_A, MANAGER_A2, BR_A2, AGENT_A1, BR_A1]);
    await db.query(`insert into public.devices (id, org_id, user_id, label, platform) values ($1,$2,$3,'Owner phone','android')`,
      [DEV_OWNER_A, ORG_A, OWNER_A]);
    BORROWER = uuidv7();
    LOAN = uuidv7();
    const now = toIsoTimestamp();
    await db.query(`insert into public.borrowers (id, org_id, branch_id, display_name, occupation, created_by, device_id, created_at, updated_at)
      values ($1,$2,$3,'Muthu','Lining Works',$4,$5,$6,$6)`, [BORROWER, ORG_A, BR_A1, OWNER_A, DEV_OWNER_A, now]);
    await db.query(`insert into public.loans (id, org_id, branch_id, borrower_id, loan_no, frequency, principal_minor,
        installment_minor, installments_count, start_date, first_due_date, created_by, device_id, created_at, updated_at)
      values ($1,$2,$3,$4,'104','DAILY',2000000,20000,100,'2026-08-01','2026-08-01',$5,$6,$7,$7)`,
      [LOAN, ORG_A, BR_A1, BORROWER, OWNER_A, DEV_OWNER_A, now]);
  });
  await as(AGENT_A1, async () => {
    await db.query(`insert into public.devices (id, org_id, user_id, label, platform) values ($1,$2,$3,'Agent phone','android'),
      ($4,$2,$3,'Lost phone','android')`, [DEV_AGENT, ORG_A, AGENT_A1, DEV_REVOKED]);
  });
  await as(OWNER_A, () => db.query('update public.devices set revoked_at = now(), revoked_by = $2 where id = $1', [DEV_REVOKED, OWNER_A]));
  await as(OWNER_B, () => db.query(`insert into public.devices (id, org_id, user_id, label, platform) values ($1,$2,$3,'B','android')`,
    [DEV_OWNER_B, ORG_B, OWNER_B]));
});

describe('tenant isolation (RLS)', () => {
  it('another org sees nothing of org A', async () => {
    await as(OWNER_B, async () => {
      expect((await db.query('select * from public.loans')).rows).toHaveLength(0);
      expect((await db.query('select * from public.borrowers')).rows).toHaveLength(0);
      expect((await db.query('select * from public.orgs where id = $1', [ORG_A])).rows).toHaveLength(0);
      expect((await db.query('select * from public.memberships where org_id = $1', [ORG_A])).rows).toHaveLength(0);
    });
  });

  it('a manager of another branch cannot see branch A1 loans', async () => {
    await as(MANAGER_A2, async () => {
      expect((await db.query('select * from public.loans')).rows).toHaveLength(0);
      expect((await db.query('select id from public.branches')).rows).toEqual([{ id: BR_A2 }]);
    });
  });

  it('the agent sees their branch, the owner sees all branches', async () => {
    await as(AGENT_A1, async () => expect((await db.query('select * from public.loans')).rows).toHaveLength(1));
    await as(OWNER_A, async () => expect((await db.query('select * from public.branches')).rows).toHaveLength(2));
  });

  it('anon has no table access at all', async () => {
    await db.exec('set role anon');
    try { await expectError(db.query('select * from public.loans'), '42501'); } finally { await db.exec('reset role'); }
  });

  it('agents cannot create loans; managers cannot write other branches', async () => {
    const now = toIsoTimestamp();
    await as(AGENT_A1, () => expectError(db.query(`insert into public.borrowers (id, org_id, branch_id, display_name, created_by, device_id, created_at, updated_at)
      values ($1,$2,$3,'X',$4,$5,$6,$6)`, [uuidv7(), ORG_A, BR_A1, AGENT_A1, DEV_AGENT, now]), '42501'));
    await as(MANAGER_A2, async () => {
      const r = await db.query(`update public.loans set grace_days = 5 where id = $1`, [LOAN]);
      expect(r.affectedRows).toBe(0);
    });
  });

  it('a user cannot plant a membership in another org', async () => {
    await as(OWNER_B, () => expectError(db.query(`insert into public.memberships (org_id, user_id, role, branch_id, display_name)
      values ($1,$2,'OWNER',null,'evil')`, [ORG_A, OWNER_B]), '42501'));
  });

  it('a manager can only add collection agents, never owners', async () => {
    await as(MANAGER_A2, () => expectError(db.query(`insert into public.memberships (org_id, user_id, role, branch_id, display_name)
      values ($1,$2,'BRANCH_MANAGER',$3,'promo')`, [ORG_A, OWNER_B, BR_A2]), '42501'));
  });
});

describe('ledger hash chain and immutability', () => {
  const chain: Built[] = [];

  it('accepts entries whose hash the server re-derives identically', async () => {
    let prev = GENESIS_HASH;
    const seqs: number[] = [];
    for (let i = 0; i < 3; i++) {
      const e = await buildEntry({ chainIndex: i, prevHash: prev });
      const r = await as(AGENT_A1, () => insertEntry(e));
      seqs.push(Number((r.rows[0] as { server_seq: number }).server_seq));
      chain.push(e);
      prev = e.entryHash;
    }
    expect(seqs[1]! > seqs[0]! && seqs[2]! > seqs[1]!).toBe(true);
    const sqlHash = await db.query<{ h: string }>('select app.ledger_hash(l) as h from public.ledger_entries l where id = $1', [chain[0]!.id]);
    expect(sqlHash.rows[0]!.h).toBe(chain[0]!.entryHash);
  });

  it('rejects a forged hash (VSM02)', async () => {
    const e = await buildEntry({ chainIndex: 3, prevHash: chain[2]!.entryHash });
    await as(AGENT_A1, () => expectError(insertEntry({ ...e, amountMinor: 1 as Minor, principalMinor: 1 as Minor }), 'VSM02'));
  });

  it('rejects a stale chain position and tells the client where the head is (VSM01)', async () => {
    const e = await buildEntry({ chainIndex: 1, prevHash: chain[0]!.entryHash });
    const err = await as(AGENT_A1, () => expectError(insertEntry(e), 'VSM01'));
    expect(JSON.parse(err.detail ?? '{}')).toEqual({ expected_index: 3, expected_prev_hash: chain[2]!.entryHash });
  });

  it('is idempotent on client_mutation_id', async () => {
    const e = await buildEntry({ chainIndex: 3, prevHash: chain[2]!.entryHash });
    await as(AGENT_A1, () => insertEntry(e));
    chain.push(e);
    const replay = { ...(await buildEntry({ chainIndex: 4, prevHash: e.entryHash })), clientMutationId: e.clientMutationId };
    replay.entryHash = await computeEntryHash(replay);
    await as(AGENT_A1, () => expectError(insertEntry(replay), '23505'));
  });

  it('refuses UPDATE and DELETE from clients (no privilege) and from the database owner (VSM03)', async () => {
    await as(AGENT_A1, () => expectError(db.query('update public.ledger_entries set amount_minor = 1'), '42501'));
    await as(OWNER_A, () => expectError(db.query('delete from public.ledger_entries'), '42501'));
    await expectError(db.query('update public.ledger_entries set amount_minor = 1 where id = $1', [chain[0]!.id]), 'VSM03');
    await expectError(db.query('delete from public.ledger_entries where id = $1', [chain[0]!.id]), 'VSM03');
    await expectError(db.exec('truncate public.ledger_entries'), 'VSM03');
  });

  it('server-side verification walks the full chain', async () => {
    const r = await as(OWNER_A, () => db.query('select * from app.verify_loan_chain($1)', [LOAN]));
    expect(r.rows[0]).toMatchObject({ ok: true, length: 4 });
  });

  it('agents reverse their own same-day payment exactly once', async () => {
    const parent = chain[3]!;
    const bad = await buildEntry({ chainIndex: 4, prevHash: parent.entryHash, kind: 'REVERSAL', direction: 'DEBIT',
      amount: 19999, parent: parent.id, reason: 'wrong amount' });
    await as(AGENT_A1, () => expectError(insertEntry(bad), 'VSM04'));

    const rev = await buildEntry({ chainIndex: 4, prevHash: parent.entryHash, kind: 'REVERSAL', direction: 'DEBIT',
      parent: parent.id, reason: 'entered twice' });
    await as(AGENT_A1, () => insertEntry(rev));
    chain.push(rev);

    const again = await buildEntry({ chainIndex: 5, prevHash: rev.entryHash, kind: 'REVERSAL', direction: 'DEBIT',
      parent: parent.id, reason: 'entered twice' });
    await as(AGENT_A1, () => expectError(insertEntry(again), '23505'));
  });

  it('agents cannot post adjustments or reverse a back-dated entry', async () => {
    const head = chain.at(-1)!;
    const adj = await buildEntry({ chainIndex: 5, prevHash: head.entryHash, kind: 'ADJUSTMENT', direction: 'CREDIT',
      reason: 'waiver' });
    await as(AGENT_A1, () => expectError(insertEntry(adj), '42501'));

    const old = await buildEntry({ chainIndex: 5, prevHash: head.entryHash, valueDate: '2026-08-02' as IsoDate });
    await as(AGENT_A1, () => insertEntry(old));
    chain.push(old);
    const rev = await buildEntry({ chainIndex: 6, prevHash: old.entryHash, kind: 'REVERSAL', direction: 'DEBIT',
      parent: old.id, reason: 'agent tries late fix' });
    await as(AGENT_A1, () => expectError(insertEntry(rev), 'VSM05'));
  });

  it('owners can post adjustments', async () => {
    const head = chain.at(-1)!;
    const adj = await buildEntry({ chainIndex: 6, prevHash: head.entryHash, kind: 'ADJUSTMENT', direction: 'DEBIT',
      amount: 5000, reason: 'late fee', collector: OWNER_A, device: DEV_OWNER_A });
    await as(OWNER_A, () => insertEntry(adj));
    chain.push(adj);
  });

  it('a revoked device can no longer write', async () => {
    const head = chain.at(-1)!;
    const e = await buildEntry({ chainIndex: 7, prevHash: head.entryHash, device: DEV_REVOKED });
    await as(AGENT_A1, () => expectError(insertEntry(e), '42501'));
  });

  it('another tenant cannot append to org A loans, nor probe them through errors', async () => {
    const head = chain.at(-1)!;
    const e = await buildEntry({ chainIndex: 7, prevHash: head.entryHash, collector: OWNER_B, device: DEV_OWNER_B });
    await as(OWNER_B, () => expectError(insertEntry(e), '42501'));
    // A deliberately stale position must still answer 42501, not VSM01 + the head hash.
    const probe = await buildEntry({ chainIndex: 0, prevHash: GENESIS_HASH, collector: OWNER_B, device: DEV_OWNER_B });
    const err = await as(OWNER_B, () => expectError(insertEntry(probe), '42501'));
    expect(err.detail ?? '').not.toContain(head.entryHash);
    // Same for a loan id that does not exist anywhere: no existence oracle.
    const ghost = await buildEntry({ chainIndex: 0, prevHash: GENESIS_HASH, loan: uuidv7(), collector: OWNER_B, device: DEV_OWNER_B });
    await as(OWNER_B, () => expectError(insertEntry(ghost), '42501'));
  });

  it('payments are refused on a closed loan', async () => {
    await as(OWNER_A, () => db.query(`update public.loans set status = 'CLOSED', closed_at = now() where id = $1`, [LOAN]));
    const head = chain.at(-1)!;
    const e = await buildEntry({ chainIndex: 7, prevHash: head.entryHash });
    await as(AGENT_A1, () => expectError(insertEntry(e), 'VSM04'));
    await as(OWNER_A, () => db.query(`update public.loans set status = 'ACTIVE', closed_at = null where id = $1`, [LOAN]));
  });
});

describe('governance', () => {
  it('keeps at least one owner', async () => {
    await as(OWNER_A, () => expectError(
      db.query(`update public.memberships set active = false where user_id = $1 and org_id = $2`, [OWNER_A, ORG_A]), 'VSM04'));
  });

  it('records an immutable audit trail visible to owners only', async () => {
    const owner = await as(OWNER_A, () => db.query<{ table_name: string }>(
      'select distinct table_name from public.audit_log where org_id = $1 order by 1', [ORG_A]));
    expect(owner.rows.map((r) => r.table_name)).toEqual(['borrowers', 'branches', 'devices', 'loans', 'memberships', 'orgs']);
    const agent = await as(AGENT_A1, () => db.query('select * from public.audit_log'));
    expect(agent.rows).toHaveLength(0);
    await expectError(db.query('delete from public.audit_log'), 'VSM03');
  });

  it('bumps row_version and server_seq on loan edits', async () => {
    const before = (await db.query<{ row_version: number; server_seq: string }>('select row_version, server_seq from public.loans where id = $1', [LOAN])).rows[0]!;
    await as(OWNER_A, () => db.query('update public.loans set grace_days = 2 where id = $1', [LOAN]));
    const after = (await db.query<{ row_version: number; server_seq: string }>('select row_version, server_seq from public.loans where id = $1', [LOAN])).rows[0]!;
    expect(after.row_version).toBe(before.row_version + 1);
    expect(BigInt(after.server_seq) > BigInt(before.server_seq)).toBe(true);
  });
});
