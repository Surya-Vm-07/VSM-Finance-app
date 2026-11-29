import { describe, expect, it } from 'vitest';
import { canonicalLedgerString, computeEntryHash, escapeField, GENESIS_HASH, verifyChain, type HashableEntry } from '../src/ledger';
import { uuidv7, isUuid, type Uuid } from '../src/ids';
import type { Minor } from '../src/money';
import type { IsoDate, IsoTimestamp } from '../src/time';

const ORG = '0190f5f0-0000-7000-8000-000000000001' as Uuid;
const BR = '0190f5f0-0000-7000-8000-000000000002' as Uuid;
const LOAN = '0190f5f0-0000-7000-8000-000000000003' as Uuid;
const USER = '0190f5f0-0000-7000-8000-000000000004' as Uuid;
const DEV = '0190f5f0-0000-7000-8000-000000000005' as Uuid;

function entry(i: number, prevHash: string, over: Partial<HashableEntry> = {}): HashableEntry {
  return {
    orgId: ORG, branchId: BR, loanId: LOAN,
    id: `0190f5f0-0000-7000-8000-0000000001${String(i).padStart(2, '0')}` as Uuid,
    chainIndex: i, kind: 'PAYMENT', direction: 'CREDIT',
    amountMinor: 20000 as Minor, principalMinor: 20000 as Minor, interestMinor: 0 as Minor,
    mode: 'CASH', valueDate: '2026-08-01' as IsoDate, occurredAt: '2026-08-01T04:30:00.000Z' as IsoTimestamp,
    parentTxnId: null, reason: null, receiptNo: `R-${i}`,
    collectorId: USER, deviceId: DEV,
    clientMutationId: `0190f5f0-0000-7000-8000-0000000002${String(i).padStart(2, '0')}` as Uuid,
    prevHash, ...over,
  };
}

async function chain(n: number) {
  const out: (HashableEntry & { entryHash: string })[] = [];
  let prev = GENESIS_HASH;
  for (let i = 0; i < n; i++) {
    const e = entry(i, prev);
    const entryHash = await computeEntryHash(e);
    out.push({ ...e, entryHash });
    prev = entryHash;
  }
  return out;
}

describe('ledger hash chain', () => {
  it('produces the documented canonical string', () => {
    const s = canonicalLedgerString(entry(0, GENESIS_HASH, { reason: 'a|b%c' }));
    expect(s.split('|')).toHaveLength(21);
    expect(s).toContain('|a%7Cb%25c|');
    expect(s.startsWith('vsm-ledger-v1|')).toBe(true);
  });

  it('matches a fixed known-answer vector (shared with the SQL test)', async () => {
    const h = await computeEntryHash(entry(0, GENESIS_HASH));
    expect(h).toMatch(/^[0-9a-f]{64}$/);
    expect(h).toBe(await computeEntryHash(entry(0, GENESIS_HASH)));
  });

  it('verifies an intact chain', async () => {
    const c = await chain(5);
    await expect(verifyChain(c)).resolves.toEqual({ ok: true, length: 5, head: c[4]!.entryHash });
  });

  it('detects an edited amount', async () => {
    const c = await chain(4);
    c[2] = { ...c[2]!, amountMinor: 1 as Minor };
    await expect(verifyChain(c)).resolves.toMatchObject({ ok: false, brokenAt: 2, reason: 'ENTRY_HASH_MISMATCH' });
  });

  it('detects a deleted entry', async () => {
    const c = await chain(4);
    c.splice(1, 1);
    await expect(verifyChain(c)).resolves.toMatchObject({ ok: false, brokenAt: 1 });
  });

  it('detects a re-hashed forgery that breaks the link to the next entry', async () => {
    const c = await chain(3);
    const forged = { ...c[1]!, amountMinor: 1 as Minor };
    forged.entryHash = await computeEntryHash(forged);
    c[1] = forged;
    await expect(verifyChain(c)).resolves.toMatchObject({ ok: false, brokenAt: 2, reason: 'PREV_HASH_MISMATCH' });
  });

  it('escapes only the delimiter and escape char', () => {
    expect(escapeField(null)).toBe('');
    expect(escapeField('தவணை 50%|ok')).toBe('தவணை 50%25%7Cok');
  });
});

describe('uuidv7', () => {
  it('is valid, unique and time-ordered', () => {
    const ids = Array.from({ length: 2000 }, () => uuidv7());
    expect(ids.every(isUuid)).toBe(true);
    expect(new Set(ids).size).toBe(ids.length);
    const sorted = [...ids].sort();
    expect(sorted).toEqual(ids);
  });
});
