/**
 * Offline-first sync: push the outbox, pull everything newer than the
 * watermark, repeat while chain conflicts remain.
 *
 *  push  PENDING ledger entries in chain order, ≤ batchSize per call.
 *        APPLIED / DUPLICATE → adopt the server position, outbox DONE.
 *        CONFLICT            → leave pending; the pull that follows brings the
 *                              other devices' entries and re-chains our tail.
 *        REJECTED            → outbox FAILED; that loan stops pushing until a
 *                              person resolves it (later entries would only
 *                              conflict behind it).
 *  pull  pages of branches, borrowers, loans and ledger entries in server_seq
 *        order. Every pulled entry is hash-checked, linked to its predecessor
 *        and the loan's whole chain re-verified before the page commits.
 *
 * Transport failures back off exponentially (5 s × 2ⁿ, ≤ 15 min, ±20 % jitter).
 * Integrity failures stop the sync and are reported; they are never merged.
 */
import { toIsoTimestamp, type IsoTimestamp, type LedgerEntry, type Uuid } from '@vsm/shared';
import type { SqlDriver, SqlExecutor } from '../db/driver';
import { SyncIntegrityError, type LedgerRepository, type ServerPosition } from '../db/repositories/ledgerRepository';
import {
  entryToWire, ProtocolError, wireToEntry,
  type PullPage, type WireBorrower, type WireBranch, type WireEntry, type WireLoan, type WireUpsert,
} from './protocol';
import { TransportError, type SyncTransport } from './transport';

export interface SyncOptions {
  orgId: Uuid;
  /** Entries per push call (server maximum 200). */
  batchSize?: number;
  /** Rows per pull page (server maximum 1000). */
  pageSize?: number;
  /** Push → pull rounds per sync while conflicts remain. */
  maxRounds?: number;
  now?: () => number;
  random?: () => number;
}

export type SyncOutcome = 'OK' | 'DEFERRED' | 'OFFLINE' | 'INTEGRITY' | 'ERROR';

export interface SyncReport {
  outcome: SyncOutcome;
  startedAt: IsoTimestamp;
  finishedAt: IsoTimestamp;
  pushed: number;
  duplicates: number;
  conflicts: number;
  rejected: number;
  pulled: number;
  rebased: number;
  /** Local loans renumbered because the server already used their number. */
  renumbered: number;
  /** Outbox rows still waiting / refused after this run. */
  pending: number;
  failed: number;
  error: string | null;
  /** Epoch ms before which an unforced sync will not contact the server. */
  nextAttemptAt: number | null;
}

export const BACKOFF_BASE_MS = 5_000;
export const BACKOFF_MAX_MS = 15 * 60_000;
const KV_FAILURES = 'sync.failures';
const KV_NEXT = 'sync.next_attempt_at';
const KV_LAST = 'sync.last_report';

type Listener = (r: SyncReport) => void;

export class SyncManager {
  private readonly orgId: Uuid;
  private readonly batchSize: number;
  private readonly pageSize: number;
  private readonly maxRounds: number;
  private readonly now: () => number;
  private readonly random: () => number;
  private running: Promise<SyncReport> | null = null;
  private listeners = new Set<Listener>();

  constructor(
    private readonly db: SqlDriver,
    private readonly ledger: LedgerRepository,
    private readonly transport: SyncTransport,
    opts: SyncOptions,
  ) {
    this.orgId = opts.orgId;
    this.batchSize = Math.min(Math.max(opts.batchSize ?? 100, 1), 200);
    this.pageSize = Math.min(Math.max(opts.pageSize ?? 500, 1), 1000);
    this.maxRounds = Math.max(opts.maxRounds ?? 4, 1);
    this.now = opts.now ?? Date.now;
    this.random = opts.random ?? Math.random;
  }

  onReport(l: Listener): () => void {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  }

  /** One sync at a time: concurrent callers share the run in progress. */
  sync(opts: { force?: boolean } = {}): Promise<SyncReport> {
    this.running ??= this.run(opts.force ?? false).finally(() => {
      this.running = null;
    });
    return this.running;
  }

  async lastReport(): Promise<SyncReport | null> {
    const row = await this.db.get<{ value: string }>('SELECT value FROM kv WHERE key = ?', [KV_LAST]);
    return row ? (JSON.parse(row.value) as SyncReport) : null;
  }

  private async run(force: boolean): Promise<SyncReport> {
    const r: SyncReport = {
      outcome: 'OK', startedAt: toIsoTimestamp(this.now()), finishedAt: toIsoTimestamp(this.now()),
      pushed: 0, duplicates: 0, conflicts: 0, rejected: 0, pulled: 0, rebased: 0, renumbered: 0, pending: 0, failed: 0,
      error: null, nextAttemptAt: null,
    };
    const next = Number((await this.kv(KV_NEXT)) ?? 0);
    if (!force && next > this.now()) {
      r.outcome = 'DEFERRED';
      r.nextAttemptAt = next;
      return this.finish(r, false);
    }
    try {
      for (let round = 0; round < this.maxRounds; round++) {
        const conflicted = await this.pushPhase(r);
        await this.pullPhase(r);
        if (!conflicted) break;
      }
      await this.setKv(KV_FAILURES, '0');
      await this.setKv(KV_NEXT, '0');
    } catch (e) {
      r.error = e instanceof Error ? e.message : String(e);
      r.outcome =
        e instanceof TransportError ? 'OFFLINE'
        : e instanceof SyncIntegrityError || e instanceof ProtocolError ? 'INTEGRITY'
        : 'ERROR';
      r.nextAttemptAt = await this.scheduleRetry();
    }
    return this.finish(r, true);
  }

  private async finish(r: SyncReport, persist: boolean): Promise<SyncReport> {
    try {
      const counts = await this.db.get<{ pending: number; failed: number }>(
        `SELECT coalesce(sum(status = 'PENDING'), 0) AS pending, coalesce(sum(status = 'FAILED'), 0) AS failed FROM sync_outbox`,
      );
      r.pending = counts?.pending ?? 0;
      r.failed = counts?.failed ?? 0;
      r.finishedAt = toIsoTimestamp(this.now());
      if (persist) await this.setKv(KV_LAST, JSON.stringify(r));
    } catch (e) {
      // The database closed under us (app locked mid-sync): report what we have.
      r.error ??= e instanceof Error ? e.message : String(e);
      if (r.outcome === 'OK') r.outcome = 'ERROR';
    }
    for (const l of this.listeners) l(r);
    return r;
  }

  private async scheduleRetry(): Promise<number | null> {
    try {
      const failures = Number((await this.kv(KV_FAILURES)) ?? 0) + 1;
      const delay = Math.min(BACKOFF_MAX_MS, BACKOFF_BASE_MS * 2 ** Math.min(failures - 1, 20));
      const at = this.now() + Math.round(delay * (0.8 + 0.4 * this.random()));
      await this.setKv(KV_FAILURES, String(failures));
      await this.setKv(KV_NEXT, String(at));
      return at;
    } catch {
      return null;
    }
  }

  // ------------------------------------------------------------------ push

  /**
   * Borrower and loan rows created on this device, oldest first (a borrower
   * is always enqueued before their loan). Runs before the ledger push: the
   * server needs the loan before it can accept the loan's entries.
   */
  private async upsertPhase(r: SyncReport): Promise<void> {
    for (let guard = 0; guard < 10_000; guard++) {
      const pending = await this.db.all<{ seq: number; cmid: string; entity: 'borrower' | 'loan'; entity_id: string }>(
        `SELECT o.seq, o.client_mutation_id AS cmid, o.entity, o.entity_id FROM sync_outbox o
          WHERE o.status = 'PENDING' AND o.op = 'UPSERT'
            AND o.entity_id IN (SELECT id FROM borrowers WHERE org_id = ? UNION ALL SELECT id FROM loans WHERE org_id = ?)
          ORDER BY o.seq LIMIT ?`,
        [this.orgId, this.orgId, this.batchSize],
      );
      if (pending.length === 0) return;
      const items: WireUpsert[] = [];
      for (const p of pending) {
        const row = await this.db.get<Record<string, unknown>>(
          p.entity === 'borrower' ? 'SELECT * FROM borrowers WHERE id = ?' : 'SELECT * FROM loans WHERE id = ?', [p.entity_id]);
        if (!row) throw new SyncIntegrityError(`Outbox refers to a missing ${p.entity}`);
        const { dirty: _d, server_seq: serverSeq, row_version: rowVersion, ...data } = row;
        if (p.entity === 'loan') data['skip_sundays'] = data['skip_sundays'] === 1;
        items.push({
          client_mutation_id: p.cmid,
          entity: p.entity,
          base_version: serverSeq === null ? null : Number(rowVersion),
          data,
        });
      }
      const results = await this.transport.upsert(items);
      const at = toIsoTimestamp(this.now());
      await this.db.transaction(async (tx) => {
        for (const [i, res] of results.entries()) {
          const p = pending[i]!;
          const table = p.entity === 'borrower' ? 'borrowers' : 'loans';
          if (res.status === 'APPLIED' || res.status === 'DUPLICATE') {
            if (res.status === 'APPLIED') r.pushed++;
            else r.duplicates++;
            await tx.run(`UPDATE ${table} SET row_version = ?, server_seq = ?, dirty = 0 WHERE id = ?`,
              [res.rowVersion, res.serverSeq, p.entity_id]);
            await tx.run(`UPDATE sync_outbox SET status = 'DONE', last_error = NULL, updated_at = ? WHERE seq = ?`, [at, p.seq]);
          } else {
            r.rejected++;
            const err = res.status === 'REJECTED' ? `${res.code}: ${res.message}` : 'CONFLICT: changed on the server';
            await tx.run(
              `UPDATE sync_outbox SET status = 'FAILED', attempts = attempts + 1, last_error = ?, updated_at = ? WHERE seq = ?`,
              [err.slice(0, 300), at, p.seq]);
          }
        }
      });
    }
  }

  /** Returns true when at least one loan hit a chain conflict. */
  private async pushPhase(r: SyncReport): Promise<boolean> {
    await this.upsertPhase(r);
    const skip = new Set<string>(
      (
        await this.db.all<{ loan_id: string }>(
          `SELECT DISTINCT e.loan_id FROM sync_outbox o JOIN ledger_entries e ON e.id = o.entity_id
            WHERE o.status = 'FAILED' AND o.entity = 'ledger_entry'`,
        )
      ).map((x) => x.loan_id),
    );
    let conflicted = false;
    for (let guard = 0; guard < 10_000; guard++) {
      const ready = (
        await this.db.all<{ id: string; loan_id: string }>(
          `SELECT o.entity_id AS id, e.loan_id FROM sync_outbox o
             JOIN ledger_entries e ON e.id = o.entity_id
             JOIN loans l ON l.id = e.loan_id
            WHERE o.status = 'PENDING' AND o.entity = 'ledger_entry' AND e.org_id = ?
              AND l.server_seq IS NOT NULL
            ORDER BY o.seq`,
          [this.orgId],
        )
      ).filter((x) => !skip.has(x.loan_id));
      if (ready.length === 0) return conflicted;
      const batch = await this.ledger.getByIds(ready.slice(0, this.batchSize).map((x) => x.id));
      const wire = batch.map(entryToWire);
      const results = await this.transport.push(wire);

      const adopt = new Map<Uuid, ServerPosition[]>();
      const rejected: { id: Uuid; error: string }[] = [];
      batch.forEach((e, i) => {
        const res = results[i]!;
        switch (res.status) {
          case 'APPLIED':
          case 'DUPLICATE': {
            if (res.status === 'APPLIED') r.pushed++;
            else r.duplicates++;
            const list = adopt.get(e.loanId) ?? [];
            list.push({ id: e.id, chainIndex: res.chainIndex, prevHash: res.prevHash, entryHash: res.entryHash, serverSeq: res.serverSeq });
            adopt.set(e.loanId, list);
            break;
          }
          case 'CONFLICT':
            r.conflicts++;
            conflicted = true;
            skip.add(e.loanId);
            break;
          case 'SKIPPED':
            skip.add(e.loanId);
            break;
          case 'REJECTED':
            r.rejected++;
            rejected.push({ id: e.id, error: `${res.code}: ${res.message}` });
            skip.add(e.loanId);
            break;
        }
      });
      const at = toIsoTimestamp(this.now());
      await this.db.transaction(async (tx) => {
        for (const [loanId, positions] of adopt) {
          r.rebased += (await this.ledger.applyServerEntries(tx, loanId, { adopt: positions, insert: [] }, at)).rebased;
        }
        for (const x of rejected) {
          await tx.run(
            `UPDATE sync_outbox SET status = 'FAILED', attempts = attempts + 1, last_error = ?, updated_at = ? WHERE entity_id = ?`,
            [x.error.slice(0, 300), at, x.id],
          );
        }
      });
    }
    throw new Error('Push did not converge');
  }

  // ------------------------------------------------------------------ pull

  private async pullPhase(r: SyncReport): Promise<void> {
    const scope = `org:${this.orgId}`;
    let after =
      (await this.db.get<{ watermark: number }>('SELECT watermark FROM sync_state WHERE scope = ?', [scope]))?.watermark ?? 0;
    for (let guard = 0; guard < 100_000; guard++) {
      const page = await this.transport.pull(this.orgId, after, this.pageSize);
      const at = toIsoTimestamp(this.now());
      await this.db.transaction(async (tx) => {
        r.rebased += await this.applyPage(tx, page, at, r);
        await tx.run(
          `INSERT INTO sync_state (scope, watermark, updated_at) VALUES (?, ?, ?)
           ON CONFLICT (scope) DO UPDATE SET watermark = excluded.watermark, updated_at = excluded.updated_at`,
          [scope, page.maxSeq, at],
        );
      });
      r.pulled += page.rows.length;
      after = page.maxSeq;
      if (!page.hasMore) return;
    }
    throw new Error('Pull did not converge');
  }

  /** Apply one page atomically; returns how many local entries were re-chained. */
  /**
   * Loan numbers are unique per org and the server's copy wins. When a pulled
   * loan carries a number that this phone gave to a loan the server has never
   * accepted (two phones numbered loans offline), the local loan is renumbered
   * `<number>-<id tag>`, audited, and queued to upload again under the new
   * number. Its borrower, terms and payments are untouched.
   */
  private async yieldLoanNo(tx: SqlExecutor, l: WireLoan, at: IsoTimestamp): Promise<number> {
    const clash = await tx.get<{ id: string; loan_no: string; server_seq: number | null }>(
      'SELECT id, loan_no, server_seq FROM loans WHERE org_id = ? AND loan_no = ? AND id <> ?', [l.org_id, l.loan_no, l.id]);
    if (!clash) return 0;
    if (clash.server_seq !== null) throw new SyncIntegrityError(`Server sent loan number ${l.loan_no} for two loans`);
    const tag = clash.id.replaceAll('-', '').slice(-4).toUpperCase();
    const renamed = `${clash.loan_no.slice(0, 15)}-${tag}`;
    await tx.run('UPDATE loans SET loan_no = ?, updated_at = ?, dirty = 1 WHERE id = ?', [renamed, at, clash.id]);
    await tx.run(
      `UPDATE sync_outbox SET status = 'PENDING', last_error = NULL, updated_at = ?
        WHERE entity_id = ? AND op = 'UPSERT' AND status IN ('PENDING', 'FAILED')`, [at, clash.id]);
    await tx.run('INSERT INTO local_audit (at, actor_id, action, entity, entity_id, detail) VALUES (?, ?, ?, ?, ?, ?)', [
      at, null, 'loan.renumbered', 'loan', clash.id, JSON.stringify({ from: clash.loan_no, to: renamed, reason: 'number taken on server' })]);
    return 1;
  }

  private async applyPage(tx: SqlExecutor, page: PullPage, at: IsoTimestamp, r: SyncReport): Promise<number> {
    const items = [...page.deps, ...page.rows];
    for (const it of items) {
      if (it.data.org_id !== this.orgId) throw new ProtocolError('Server sent a row of another organisation');
    }
    const branches: WireBranch[] = [];
    const borrowers: WireBorrower[] = [];
    const loans: WireLoan[] = [];
    const entries: WireEntry[] = [];
    for (const it of items) {
      if (it.entity === 'branch') branches.push(it.data);
      else if (it.entity === 'borrower') borrowers.push(it.data);
      else if (it.entity === 'loan') loans.push(it.data);
      else entries.push(it.data);
    }

    for (const b of branches) {
      await tx.run(
        `INSERT INTO branches (id, org_id, name, code, city, server_seq) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (id) DO UPDATE SET name = excluded.name, code = excluded.code, city = excluded.city,
           server_seq = excluded.server_seq`,
        [b.id, b.org_id, b.name, b.code, b.city, b.server_seq],
      );
    }
    for (const b of borrowers) {
      await tx.run(
        `INSERT INTO borrowers (id, org_id, branch_id, display_name, occupation, native_place, address, phone, notes,
           created_by, device_id, created_at, updated_at, deleted_at, row_version, server_seq, dirty)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)
         ON CONFLICT (id) DO UPDATE SET branch_id = excluded.branch_id, display_name = excluded.display_name,
           occupation = excluded.occupation, native_place = excluded.native_place, address = excluded.address,
           phone = excluded.phone, notes = excluded.notes, updated_at = excluded.updated_at,
           deleted_at = excluded.deleted_at, row_version = excluded.row_version, server_seq = excluded.server_seq, dirty = 0
         WHERE excluded.row_version >= borrowers.row_version`,
        [b.id, b.org_id, b.branch_id, b.display_name, b.occupation, b.native_place, b.address, b.phone, b.notes,
          b.created_by, b.device_id, b.created_at, b.updated_at, b.deleted_at, b.row_version, b.server_seq],
      );
    }
    for (const l of loans) {
      r.renumbered += await this.yieldLoanNo(tx, l, at);
      await tx.run(
        `INSERT INTO loans (id, org_id, branch_id, borrower_id, loan_no, frequency, repayment_method, principal_minor,
           interest_minor, installment_minor, installments_count, start_date, first_due_date, grace_days, skip_sundays,
           status, assigned_agent_id, closed_at, created_by, device_id, created_at, updated_at, row_version, server_seq, dirty)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)
         ON CONFLICT (id) DO UPDATE SET branch_id = excluded.branch_id, borrower_id = excluded.borrower_id,
           loan_no = excluded.loan_no, frequency = excluded.frequency, repayment_method = excluded.repayment_method,
           principal_minor = excluded.principal_minor,
           interest_minor = excluded.interest_minor, installment_minor = excluded.installment_minor,
           installments_count = excluded.installments_count, start_date = excluded.start_date,
           first_due_date = excluded.first_due_date, grace_days = excluded.grace_days,
           skip_sundays = excluded.skip_sundays, status = excluded.status,
           assigned_agent_id = excluded.assigned_agent_id, closed_at = excluded.closed_at,
           updated_at = excluded.updated_at, row_version = excluded.row_version, server_seq = excluded.server_seq, dirty = 0
         WHERE excluded.row_version >= loans.row_version`,
        [l.id, l.org_id, l.branch_id, l.borrower_id, l.loan_no, l.frequency, l.repayment_method, l.principal_minor, l.interest_minor,
          l.installment_minor, l.installments_count, l.start_date, l.first_due_date, l.grace_days, l.skip_sundays ? 1 : 0,
          l.status, l.assigned_agent_id, l.closed_at, l.created_by, l.device_id, l.created_at, l.updated_at,
          l.row_version, l.server_seq],
      );
    }

    // Ledger: group by loan, keep server_seq order (= chain order within a loan).
    const byLoan = new Map<Uuid, LedgerEntry[]>();
    for (const w of entries) {
      const e = wireToEntry(w);
      const list = byLoan.get(e.loanId) ?? [];
      list.push(e);
      byLoan.set(e.loanId, list);
    }
    let rebased = 0;
    for (const [loanId, entries] of byLoan) {
      const adopt: ServerPosition[] = [];
      const insert: LedgerEntry[] = [];
      for (const e of entries) {
        const local = await tx.get<{ server_seq: number | null; entry_hash: string }>(
          'SELECT server_seq, entry_hash FROM ledger_entries WHERE id = ?',
          [e.id],
        );
        if (!local) insert.push(e);
        else if (local.server_seq === null) {
          // Ours, accepted by the server, acknowledgement lost.
          adopt.push({ id: e.id, chainIndex: e.chainIndex, prevHash: e.prevHash, entryHash: e.entryHash, serverSeq: e.serverSeq! });
        } else if (local.entry_hash !== e.entryHash) {
          throw new SyncIntegrityError(`Entry ${e.id} differs between device and server`);
        }
      }
      if (adopt.length === 0 && insert.length === 0) continue;
      rebased += (await this.ledger.applyServerEntries(tx, loanId, { adopt, insert }, at)).rebased;
    }
    return rebased;
  }

  private async kv(key: string): Promise<string | null> {
    return (await this.db.get<{ value: string }>('SELECT value FROM kv WHERE key = ?', [key]))?.value ?? null;
  }

  private async setKv(key: string, value: string): Promise<void> {
    await this.db.run('INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value', [
      key,
      value,
    ]);
  }
}
