/**
 * Storage-engine-neutral SQL interface used by every repository.
 *
 * The app has exactly one SQLite connection. On a single connection any
 * statement issued while a transaction is open silently becomes part of that
 * transaction, so all access is funnelled through one FIFO queue: a
 * transaction holds the queue until it commits or rolls back.
 */
export type SqlValue = string | number | null | Uint8Array;
export type SqlParams = readonly SqlValue[];
export type SqlRow = Record<string, SqlValue>;

export interface SqlExecutor {
  run(sql: string, params?: SqlParams): Promise<{ changes: number }>;
  all<T extends object = SqlRow>(sql: string, params?: SqlParams): Promise<T[]>;
  get<T extends object = SqlRow>(sql: string, params?: SqlParams): Promise<T | undefined>;
}

export interface SqlDriver extends SqlExecutor {
  /** Run `fn` atomically. Inside `fn`, use only the `tx` executor it receives. */
  transaction<T>(fn: (tx: SqlExecutor) => Promise<T>): Promise<T>;
  close(): Promise<void>;
  /** True only when the file on disk is SQLCipher-encrypted. */
  readonly encrypted: boolean;
  readonly engine: string;
}

/** Minimal primitive operations a concrete engine provides. */
export interface RawBackend {
  run(sql: string, params: SqlParams): Promise<{ changes: number }>;
  all(sql: string, params: SqlParams): Promise<SqlRow[]>;
  begin(): Promise<void>;
  commit(): Promise<void>;
  rollback(): Promise<void>;
  close(): Promise<void>;
  readonly encrypted: boolean;
  readonly engine: string;
}

export class SqlError extends Error {
  override readonly name = 'SqlError';
  constructor(message: string, readonly code: string | null, options?: { cause?: unknown }) {
    super(message, options);
  }

  /** Our triggers prefix messages with a VSM SQLSTATE-like code, e.g. "VSM03: …". */
  static from(e: unknown): SqlError {
    if (e instanceof SqlError) return e;
    const msg = e instanceof Error ? e.message : String(e);
    const m = /\b(VSM\d{2})\b/.exec(msg);
    const constraint = /UNIQUE constraint failed|constraint failed/i.test(msg) ? 'CONSTRAINT' : null;
    return new SqlError(msg, m?.[1] ?? constraint, { cause: e });
  }
}

class Queue {
  private tail: Promise<unknown> = Promise.resolve();

  run<T>(task: () => Promise<T>): Promise<T> {
    const next = this.tail.then(task, task);
    this.tail = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }
}

const TX_WATCHDOG_MS = 15_000;

export function createDriver(raw: RawBackend): SqlDriver {
  const queue = new Queue();
  let inTx = false;
  let closed = false;

  const guard = () => {
    if (closed) throw new SqlError('Database is closed', 'CLOSED');
  };

  const direct: SqlExecutor = {
    async run(sql, params = []) {
      try {
        return await raw.run(sql, params);
      } catch (e) {
        throw SqlError.from(e);
      }
    },
    async all<T extends object>(sql: string, params: SqlParams = []) {
      try {
        return (await raw.all(sql, params)) as T[];
      } catch (e) {
        throw SqlError.from(e);
      }
    },
    async get<T extends object>(sql: string, params: SqlParams = []): Promise<T | undefined> {
      const rows: T[] = await direct.all<T>(sql, params);
      return rows[0];
    },
  };

  // Concurrent callers simply wait their turn. The only failure mode is code
  // inside a transaction callback using the root driver instead of `tx`: that
  // call would wait for its own transaction forever. The watchdog turns that
  // silent deadlock into a loud error.
  const queued = <T>(fn: () => Promise<T>) => {
    guard();
    const enqueuedDuringTx = inTx;
    const work = queue.run(fn);
    if (!enqueuedDuringTx) return work;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new SqlError('Statement waited 15s behind an open transaction; use the tx executor', 'TX_MISUSE')),
        TX_WATCHDOG_MS,
      );
      work.then(
        (v) => { clearTimeout(timer); resolve(v); },
        (e: unknown) => { clearTimeout(timer); reject(e instanceof Error ? e : new Error(String(e))); },
      );
    });
  };

  return {
    encrypted: raw.encrypted,
    engine: raw.engine,
    run: (sql, params) => queued(() => direct.run(sql, params)),
    all: <T extends object>(sql: string, params?: SqlParams) => queued(() => direct.all<T>(sql, params)),
    get: <T extends object>(sql: string, params?: SqlParams) => queued(() => direct.get<T>(sql, params)),
    transaction<T>(fn: (tx: SqlExecutor) => Promise<T>) {
      return queued(async () => {
        inTx = true;
        let txOpen = true;
        const tx: SqlExecutor = {
          run: (s, p) => (txOpen ? direct.run(s, p) : Promise.reject(new SqlError('Transaction finished', 'TX_DONE'))),
          all: <R extends object>(s: string, p?: SqlParams) =>
            txOpen ? direct.all<R>(s, p) : Promise.reject(new SqlError('Transaction finished', 'TX_DONE')),
          get: <R extends object>(s: string, p?: SqlParams) =>
            txOpen ? direct.get<R>(s, p) : Promise.reject(new SqlError('Transaction finished', 'TX_DONE')),
        };
        try {
          await raw.begin().catch((e: unknown) => { throw SqlError.from(e); });
          const result = await fn(tx);
          await raw.commit().catch((e: unknown) => { throw SqlError.from(e); });
          return result;
        } catch (e) {
          try {
            await raw.rollback();
          } catch {
            // Rollback after a failed BEGIN/COMMIT can itself fail; the original error matters.
          }
          // SQL failures are already SqlError (wrapped in `direct`); domain errors
          // thrown by the callback must reach the caller with their own type.
          throw e;
        } finally {
          txOpen = false;
          inTx = false;
        }
      });
    },
    async close() {
      if (closed) return;
      await queue.run(async () => {
        closed = true;
        await raw.close();
      });
    },
  };
}
