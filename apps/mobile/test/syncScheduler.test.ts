import { describe, expect, it } from 'vitest';
import { toIsoTimestamp } from '@vsm/shared';
import type { SyncReport } from '../src/sync/syncManager';
import { SyncScheduler, type SchedulerEnv, type SyncRunner } from '../src/sync/syncScheduler';

function report(): SyncReport {
  const at = toIsoTimestamp(0);
  return {
    outcome: 'OK', startedAt: at, finishedAt: at, pushed: 0, duplicates: 0, conflicts: 0, rejected: 0,
    pulled: 0, rebased: 0, renumbered: 0, pending: 0, failed: 0, error: null, nextAttemptAt: null,
  };
}

/** A runner whose runs finish only when the test says so. */
class GatedRunner implements SyncRunner {
  calls: boolean[] = [];
  private gates: (() => void)[] = [];
  fail = false;
  sync(opts?: { force?: boolean }): Promise<SyncReport> {
    this.calls.push(opts?.force ?? false);
    return new Promise((resolve, reject) => {
      this.gates.push(() => (this.fail ? reject(new Error('boom')) : resolve(report())));
    });
  }
  releaseAll(): void {
    for (const g of this.gates.splice(0)) g();
  }
}

class ManualEnv implements SchedulerEnv {
  ticks = new Set<() => void>();
  online = new Set<() => void>();
  setInterval(fn: () => void): unknown {
    this.ticks.add(fn);
    return fn;
  }
  clearInterval(h: unknown): void {
    this.ticks.delete(h as () => void);
  }
  onOnline(fn: () => void): () => void {
    this.online.add(fn);
    return () => this.online.delete(fn);
  }
  tick(): void {
    for (const f of this.ticks) f();
  }
  goOnline(): void {
    for (const f of this.online) f();
  }
}

describe('SyncScheduler', () => {
  it('runs on start, on every tick (unforced) and when the device comes online (forced)', async () => {
    const runner = new GatedRunner();
    const env = new ManualEnv();
    const s = new SyncScheduler(runner, { env });
    s.start();
    env.tick();
    env.goOnline();
    expect(runner.calls).toEqual([false, false, true]);
    runner.releaseAll();
    await s.stop();
  });

  it('syncNow forces and resolves to the report; a failing runner resolves null, never rejects', async () => {
    const runner = new GatedRunner();
    const env = new ManualEnv();
    const s = new SyncScheduler(runner, { env });
    s.start();
    const p = s.syncNow();
    runner.releaseAll();
    expect((await p)?.outcome).toBe('OK');
    expect(runner.calls.at(-1)).toBe(true);

    runner.fail = true;
    const q = s.syncNow();
    runner.releaseAll();
    await expect(q).resolves.toBeNull();
  });

  it('stop() removes the timer and online listener, and later triggers do nothing', async () => {
    const runner = new GatedRunner();
    const env = new ManualEnv();
    const s = new SyncScheduler(runner, { env });
    s.start();
    runner.releaseAll();
    await s.stop();
    expect(env.ticks.size).toBe(0);
    expect(env.online.size).toBe(0);
    expect(await s.syncNow()).toBeNull();
    expect(runner.calls).toEqual([false]);
    expect(s.running).toBe(false);
  });

  it('stop() waits for the run in flight before the database may close', async () => {
    const runner = new GatedRunner();
    const s = new SyncScheduler(runner, { env: new ManualEnv(), stopGraceMs: 10_000 });
    s.start();
    let stopped = false;
    const stopping = s.stop().then(() => (stopped = true));
    await new Promise((r) => setTimeout(r, 20));
    expect(stopped).toBe(false);
    runner.releaseAll();
    await stopping;
    expect(stopped).toBe(true);
  });

  it('stop() gives up after the grace period so a slow network never blocks a lock', async () => {
    const runner = new GatedRunner();
    const s = new SyncScheduler(runner, { env: new ManualEnv(), stopGraceMs: 30 });
    s.start();
    const t0 = Date.now();
    await s.stop();
    expect(Date.now() - t0).toBeLessThan(1_000);
    runner.releaseAll();
  });

  it('start() twice does not double the timers', () => {
    const env = new ManualEnv();
    const s = new SyncScheduler(new GatedRunner(), { env });
    s.start();
    s.start();
    expect(env.ticks.size).toBe(1);
    expect(env.online.size).toBe(1);
  });
});
