/**
 * Decides WHEN the sync engine runs while the vault is unlocked:
 *   - once, right after unlock;
 *   - every `intervalMs` (default 60 s), honouring the manager's backoff;
 *   - forced, when the device comes back online;
 *   - forced, when a person taps "Sync now".
 *
 * stop() is called before the database closes (lock, wipe). It stops new
 * runs and waits for the run in flight, bounded by `stopGraceMs`, so a lock
 * never hangs on a slow network. The driver's close() queues behind any open
 * transaction, so a batch or page being applied still commits whole; a run
 * still in flight after that fails at its next step on the closed driver.
 * Network calls happen outside transactions, so nothing is half-applied.
 */
import type { SyncReport } from './syncManager';

export interface SyncRunner {
  sync(opts?: { force?: boolean }): Promise<SyncReport>;
}

export interface SchedulerEnv {
  setInterval(fn: () => void, ms: number): unknown;
  clearInterval(handle: unknown): void;
  /** Subscribe to "connectivity restored"; returns the unsubscribe. */
  onOnline(fn: () => void): () => void;
}

export interface SchedulerOptions {
  intervalMs?: number;
  stopGraceMs?: number;
  env?: SchedulerEnv;
}

export const SYNC_INTERVAL_MS = 60_000;
export const STOP_GRACE_MS = 5_000;

export function browserSchedulerEnv(): SchedulerEnv {
  return {
    setInterval: (fn, ms) => globalThis.setInterval(fn, ms),
    clearInterval: (h) => globalThis.clearInterval(h as ReturnType<typeof setInterval>),
    onOnline: (fn) => {
      if (typeof window === 'undefined') return () => undefined;
      window.addEventListener('online', fn);
      return () => window.removeEventListener('online', fn);
    },
  };
}

export class SyncScheduler {
  private readonly intervalMs: number;
  private readonly stopGraceMs: number;
  private readonly env: SchedulerEnv;
  private timer: unknown = null;
  private offOnline: (() => void) | null = null;
  private inFlight: Promise<SyncReport | null> | null = null;
  private stopped = true;

  constructor(private readonly runner: SyncRunner, opts: SchedulerOptions = {}) {
    this.intervalMs = Math.max(opts.intervalMs ?? SYNC_INTERVAL_MS, 1_000);
    this.stopGraceMs = Math.max(opts.stopGraceMs ?? STOP_GRACE_MS, 0);
    this.env = opts.env ?? browserSchedulerEnv();
  }

  get running(): boolean {
    return !this.stopped;
  }

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    this.timer = this.env.setInterval(() => void this.trigger(false), this.intervalMs);
    this.offOnline = this.env.onOnline(() => void this.trigger(true));
    void this.trigger(false);
  }

  /** Run now. Resolves to null when the scheduler is stopped. Never rejects. */
  syncNow(): Promise<SyncReport | null> {
    return this.trigger(true);
  }

  async stop(): Promise<void> {
    if (this.stopped) return;
    this.stopped = true;
    if (this.timer !== null) this.env.clearInterval(this.timer);
    this.timer = null;
    this.offOnline?.();
    this.offOnline = null;
    const flight = this.inFlight;
    if (!flight) return;
    let grace: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      flight,
      new Promise<void>((resolve) => {
        grace = setTimeout(resolve, this.stopGraceMs);
      }),
    ]);
    clearTimeout(grace);
  }

  private trigger(force: boolean): Promise<SyncReport | null> {
    if (this.stopped) return Promise.resolve(null);
    // SyncManager coalesces concurrent calls; we only track the latest promise.
    const p = this.runner.sync({ force }).catch(() => null);
    const tracked = p.finally(() => {
      if (this.inFlight === tracked) this.inFlight = null;
    });
    this.inFlight = tracked;
    return tracked;
  }
}
