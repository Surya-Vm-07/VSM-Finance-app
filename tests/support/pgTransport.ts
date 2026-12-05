/**
 * SyncTransport that calls the real `public.sync_push` / `public.sync_pull`
 * functions in PGlite as a given user (RLS applies), plus fault injection:
 * drop the response after the server committed (lost acknowledgement), fail
 * before sending (offline), or tamper with what the "server" returns.
 */
import type { Uuid } from '@vsm/shared';
import {
  parsePullPage, parsePushResults, parseUpsertResults,
  type PullPage, type PushResult, type UpsertResult, type WireEntry, type WireUpsert,
} from '../../apps/mobile/src/sync/protocol';
import { TransportError, type SyncTransport } from '../../apps/mobile/src/sync/transport';
import type { PgServer } from './pgServer';

export type Fault = 'none' | 'offline' | 'lose-push-ack';

export class PgTransport implements SyncTransport {
  fault: Fault = 'none';
  pushCalls = 0;
  pullCalls = 0;
  upsertCalls = 0;
  /** Mutates the raw pull JSON before the device parses it. */
  tamperPull: ((raw: Record<string, unknown>) => void) | null = null;

  constructor(private readonly server: PgServer, private readonly userId: Uuid) {}

  async push(entries: readonly WireEntry[]): Promise<PushResult[]> {
    this.pushCalls++;
    if (this.fault === 'offline') throw new TransportError('network unreachable');
    const raw = await this.server.as(this.userId, async (db) =>
      (await db.query<{ r: unknown }>('select public.sync_push($1::jsonb) as r', [JSON.stringify(entries)])).rows[0]!.r);
    if (this.fault === 'lose-push-ack') throw new TransportError('connection reset after send');
    return parsePushResults(raw, entries);
  }

  async upsert(items: readonly WireUpsert[]): Promise<UpsertResult[]> {
    this.upsertCalls++;
    if (this.fault === 'offline') throw new TransportError('network unreachable');
    const raw = await this.server.as(this.userId, async (db) =>
      (await db.query<{ r: unknown }>('select public.sync_upsert($1::jsonb) as r', [JSON.stringify(items)])).rows[0]!.r);
    if (this.fault === 'lose-push-ack') throw new TransportError('connection reset after send');
    return parseUpsertResults(raw, items);
  }

  async pull(orgId: Uuid, after: number, limit: number): Promise<PullPage> {
    this.pullCalls++;
    if (this.fault === 'offline') throw new TransportError('network unreachable');
    const raw = await this.server.as(this.userId, async (db) =>
      (await db.query<{ r: Record<string, unknown> }>('select public.sync_pull($1, $2, $3) as r', [orgId, after, limit])).rows[0]!.r);
    this.tamperPull?.(raw);
    return parsePullPage(raw, after);
  }
}
