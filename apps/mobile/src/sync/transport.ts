import type { SupabaseClient } from '@supabase/supabase-js';
import type { Uuid } from '@vsm/shared';
import { parsePullPage, parsePushResults, type PullPage, type PushResult, type WireEntry } from './protocol';

/** The two calls the sync engine needs from a server. */
export interface SyncTransport {
  push(entries: readonly WireEntry[]): Promise<PushResult[]>;
  pull(orgId: Uuid, after: number, limit: number): Promise<PullPage>;
}

/** The request did not complete (offline, timeout, 5xx, expired session). Retried with backoff. */
export class TransportError extends Error {
  override readonly name = 'TransportError';
}

/** Calls the 004_sync_rpc functions through PostgREST as the signed-in user. */
export class SupabaseTransport implements SyncTransport {
  constructor(private readonly sb: SupabaseClient) {}

  async push(entries: readonly WireEntry[]): Promise<PushResult[]> {
    const { data, error } = await this.sb.rpc('sync_push', { p_entries: entries });
    if (error) throw new TransportError(`push failed: ${error.code ?? ''} ${error.message}`.trim());
    return parsePushResults(data, entries);
  }

  async pull(orgId: Uuid, after: number, limit: number): Promise<PullPage> {
    const { data, error } = await this.sb.rpc('sync_pull', { p_org: orgId, p_after: after, p_limit: limit });
    if (error) throw new TransportError(`pull failed: ${error.code ?? ''} ${error.message}`.trim());
    return parsePullPage(data, after);
  }
}
