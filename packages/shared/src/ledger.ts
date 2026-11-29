/**
 * Tamper-evident ledger hash chain.
 *
 * Every loan has its own chain. Entry n stores prev_hash = entry_hash(n-1)
 * (GENESIS_HASH for n = 0) and
 *
 *   entry_hash = hex(SHA-256(canonical(entry)))
 *
 * The canonical string below is reproduced byte-for-byte by the PostgreSQL
 * function `app.ledger_canonical()` (supabase/migrations/003_audit_triggers.sql),
 * so the server re-derives and rejects any entry whose hash does not match.
 * Change either side only together with LEDGER_HASH_VERSION.
 */
import type { LedgerEntry } from './domain';

export const LEDGER_HASH_VERSION = 'vsm-ledger-v1';
export const GENESIS_HASH = '0'.repeat(64);
const HASH_RE = /^[0-9a-f]{64}$/;

export type HashableEntry = Pick<
  LedgerEntry,
  | 'orgId'
  | 'branchId'
  | 'loanId'
  | 'id'
  | 'chainIndex'
  | 'kind'
  | 'direction'
  | 'amountMinor'
  | 'principalMinor'
  | 'interestMinor'
  | 'mode'
  | 'valueDate'
  | 'occurredAt'
  | 'parentTxnId'
  | 'reason'
  | 'receiptNo'
  | 'collectorId'
  | 'deviceId'
  | 'clientMutationId'
  | 'prevHash'
>;

/** Free-text fields are percent-escaped so a '|' inside them cannot shift fields. */
export function escapeField(s: string | null): string {
  if (s === null) return '';
  return s.replaceAll('%', '%25').replaceAll('|', '%7C');
}

export function canonicalLedgerString(e: HashableEntry): string {
  return [
    LEDGER_HASH_VERSION,
    e.orgId,
    e.branchId,
    e.loanId,
    e.id,
    String(e.chainIndex),
    e.kind,
    e.direction,
    String(e.amountMinor),
    String(e.principalMinor),
    String(e.interestMinor),
    e.mode ?? '',
    e.valueDate,
    e.occurredAt,
    e.parentTxnId ?? '',
    escapeField(e.reason),
    escapeField(e.receiptNo),
    e.collectorId,
    e.deviceId,
    e.clientMutationId,
    e.prevHash,
  ].join('|');
}

export async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

export function computeEntryHash(e: HashableEntry): Promise<string> {
  return sha256Hex(canonicalLedgerString(e));
}

export function isHash(s: unknown): s is string {
  return typeof s === 'string' && HASH_RE.test(s);
}

export type ChainVerification =
  | { ok: true; length: number; head: string }
  | { ok: false; brokenAt: number; reason: 'INDEX_GAP' | 'PREV_HASH_MISMATCH' | 'ENTRY_HASH_MISMATCH' };

/** Verify a full chain (entries sorted by chainIndex ascending). */
export async function verifyChain(
  entries: readonly (HashableEntry & { entryHash: string })[],
): Promise<ChainVerification> {
  let prev = GENESIS_HASH;
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i]!;
    if (e.chainIndex !== i) return { ok: false, brokenAt: i, reason: 'INDEX_GAP' };
    if (e.prevHash !== prev) return { ok: false, brokenAt: i, reason: 'PREV_HASH_MISMATCH' };
    const h = await computeEntryHash(e);
    if (h !== e.entryHash) return { ok: false, brokenAt: i, reason: 'ENTRY_HASH_MISMATCH' };
    prev = e.entryHash;
  }
  return { ok: true, length: entries.length, head: prev };
}
