/**
 * Append-only ledger and SHA-256 hash chain, on the real device schema.
 * The tamper tests play a rooted-phone attacker who can open the database
 * file directly and drop our triggers.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import {
  canonicalLedgerString, computeEntryHash, GENESIS_HASH, LEDGER_HASH_VERSION, uuidv7, verifyChain,
  type LedgerEntry, type Minor, type Uuid,
} from '@vsm/shared';
import { openLocalDevice, seedLoan, today, type LocalDevice } from '../support/localDevice';

const ORG = uuidv7();
const BRANCH = uuidv7();
const OWNER = uuidv7();
const DEVICE = uuidv7();

let dev: LocalDevice;
let loanId: Uuid;
const ctx = () => dev.ctx(OWNER, 'OWNER', ORG, DEVICE);
const pay = (amount: number) =>
  dev.ledger.recordPayment(ctx(), { loanId, amountMinor: amount as Minor, mode: 'CASH', valueDate: today() });

beforeEach(async () => {
  dev = await openLocalDevice();
  ({ loanId } = await seedLoan(dev, { orgId: ORG, branchId: BRANCH, createdBy: OWNER, deviceId: DEVICE }));
});

async function chainOf(n: number): Promise<LedgerEntry[]> {
  for (let i = 0; i < n; i++) await pay(10_000 + i);
  return dev.ledger.listByLoan(loanId);
}

describe('hash chain construction', () => {
  it('links every entry to the previous hash, starting from genesis', async () => {
    const list = await chainOf(12);
    expect(list[0]!.prevHash).toBe(GENESIS_HASH);
    for (let i = 1; i < list.length; i++) expect(list[i]!.prevHash).toBe(list[i - 1]!.entryHash);
    for (const e of list) expect(e.entryHash).toBe(await computeEntryHash(e));
    await expect(verifyChain(list)).resolves.toEqual({ ok: true, length: 12, head: list[11]!.entryHash });
  });

  it('hashes a versioned canonical string covering kind and direction', async () => {
    const [e] = await chainOf(1);
    const s = canonicalLedgerString(e!);
    expect(s.startsWith(`${LEDGER_HASH_VERSION}|`)).toBe(true);
    expect(s.split('|')).toHaveLength(21);
    expect(s).toContain('|PAYMENT|CREDIT|10000|');
  });
});

describe('append-only enforcement', () => {
  it('refuses UPDATE of any amount and DELETE of any entry', async () => {
    const [e] = await chainOf(1);
    await expect(dev.driver.run('UPDATE ledger_entries SET amount_minor = 1 WHERE id = ?', [e!.id])).rejects.toMatchObject({ code: 'VSM03' });
    await expect(dev.driver.run('UPDATE ledger_entries SET collector_id = ? WHERE id = ?', [uuidv7(), e!.id])).rejects.toMatchObject({ code: 'VSM03' });
    await expect(dev.driver.run('DELETE FROM ledger_entries WHERE id = ?', [e!.id])).rejects.toMatchObject({ code: 'VSM03' });
  });

  it('freezes an entry completely once the server has accepted it', async () => {
    const [e] = await chainOf(1);
    await dev.driver.run('UPDATE ledger_entries SET server_seq = 1, synced_at = ? WHERE id = ?', [new Date().toISOString(), e!.id]);
    await expect(dev.driver.run('UPDATE ledger_entries SET chain_index = 5 WHERE id = ?', [e!.id])).rejects.toMatchObject({ code: 'VSM03' });
  });

  it('corrects with a compensating REVERSAL instead of editing history', async () => {
    const list = await chainOf(3);
    const before = await dev.ledger.outstanding(loanId);
    const rev = await dev.ledger.reverse(ctx(), { parentId: list[1]!.id, reason: 'Collected from wrong borrower' });
    expect(rev).toMatchObject({ kind: 'REVERSAL', direction: 'DEBIT', amountMinor: list[1]!.amountMinor, parentTxnId: list[1]!.id, chainIndex: 3 });
    expect(await dev.ledger.outstanding(loanId)).toBe(before + list[1]!.amountMinor);
    const after = await dev.ledger.listByLoan(loanId);
    expect(after.slice(0, 3)).toEqual(list); // original rows byte-identical
    await expect(verifyChain(after)).resolves.toMatchObject({ ok: true, length: 4 });
    await expect(dev.ledger.reverse(ctx(), { parentId: list[1]!.id, reason: 'again' })).rejects.toMatchObject({ code: 'ALREADY_REVERSED' });
    await expect(dev.ledger.reverse(ctx(), { parentId: rev.id, reason: 'undo' })).rejects.toMatchObject({ code: 'CANNOT_REVERSE_REVERSAL' });
  });
});

describe('tamper detection', () => {
  it('changing one historical paisa (in memory) breaks the chain at exactly that entry', async () => {
    const list = await chainOf(20);
    for (const i of [0, 7, 19]) {
      const forged = list.map((e, j) => (j === i ? { ...e, amountMinor: (e.amountMinor + 1) as Minor, principalMinor: (e.principalMinor + 1) as Minor } : e));
      await expect(verifyChain(forged)).resolves.toEqual({ ok: false, brokenAt: i, reason: 'ENTRY_HASH_MISMATCH' });
    }
  });

  it('detects an on-disk edit by an attacker who drops the triggers', async () => {
    await chainOf(10);
    dev.raw.exec('DROP TRIGGER ledger_frozen');
    const target = (await dev.ledger.listByLoan(loanId))[4]!;
    dev.raw.prepare('UPDATE ledger_entries SET amount_minor = amount_minor + 1, principal_minor = principal_minor + 1 WHERE id = ?').run(target.id);
    await expect(dev.ledger.verifyLoanChain(loanId)).resolves.toEqual({ ok: false, brokenAt: 4, reason: 'ENTRY_HASH_MISMATCH' });
    const all = await dev.ledger.verifyAll();
    expect(all.broken.map((b) => b.loanId)).toEqual([loanId]);
  });

  it('re-hashing the forged entry only moves the break to the next link', async () => {
    await chainOf(10);
    dev.raw.exec('DROP TRIGGER ledger_frozen');
    const target = (await dev.ledger.listByLoan(loanId))[4]!;
    const forged = { ...target, amountMinor: 1 as Minor, principalMinor: 1 as Minor };
    const newHash = await computeEntryHash(forged);
    dev.raw.prepare('UPDATE ledger_entries SET amount_minor = 1, principal_minor = 1, entry_hash = ? WHERE id = ?').run(newHash, target.id);
    await expect(dev.ledger.verifyLoanChain(loanId)).resolves.toEqual({ ok: false, brokenAt: 5, reason: 'PREV_HASH_MISMATCH' });
  });

  it('detects a deleted entry as a gap', async () => {
    await chainOf(6);
    dev.raw.exec('DROP TRIGGER ledger_no_delete');
    const target = (await dev.ledger.listByLoan(loanId))[2]!;
    dev.raw.exec('PRAGMA foreign_keys = OFF');
    dev.raw.prepare('DELETE FROM ledger_entries WHERE id = ?').run(target.id);
    await expect(dev.ledger.verifyLoanChain(loanId)).resolves.toMatchObject({ ok: false, brokenAt: 2, reason: 'INDEX_GAP' });
  });
});
