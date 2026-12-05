import { Capacitor } from '@capacitor/core';
import { FastSQL, type SQLConnection, type SQLValue } from '@capgo/capacitor-fast-sql';
import type { RawBackend, SqlParams, SqlRow } from './driver';

export const DB_NAME = 'vsm_ledger';
const CONNECT_TIMEOUT_MS = 20_000;

/**
 * Some engine failures (e.g. a WASM load error inside a worker) never reject
 * the connect promise. Bound it so the app reaches its error screen instead
 * of an endless spinner.
 */
function withTimeout<T>(p: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), ms);
    p.then(
      (v) => { clearTimeout(timer); resolve(v); },
      (e: unknown) => { clearTimeout(timer); reject(e instanceof Error ? e : new Error(String(e))); },
    );
  });
}

/**
 * SQLCipher-encrypted SQLite through @capgo/capacitor-fast-sql.
 *
 * On Android the plugin opens `<filesDir>/vsm_ledger.db` with
 * net.zetetic:sqlcipher-android using `key` as the passphrase, enables WAL
 * and the recommended pragmas (foreign_keys = ON, busy_timeout, NORMAL sync).
 * In a desktop browser (dev only) it falls back to SQLite WASM in OPFS, which
 * is NOT encrypted; `encrypted` reports that honestly so the UI can warn.
 */
export async function openFastSqlBackend(key: string): Promise<RawBackend> {
  const native = Capacitor.isNativePlatform();
  if (!native) (await import('./sqliteWasmCompat')).ensurePromiserV2();
  const conn: SQLConnection = await withTimeout(
    FastSQL.connect({
      database: DB_NAME,
      encrypted: native,
      ...(native ? { encryptionKey: key } : {}),
      walMode: true,
      performancePresets: true,
    }),
    CONNECT_TIMEOUT_MS,
    'The secure database did not open in time',
  );

  if (native) {
    // Prove the file really is SQLCipher before any data is written: a plain
    // SQLite build answers this pragma with no rows.
    const rows = await conn.query('PRAGMA cipher_version');
    const version = rows[0] ? Object.values(rows[0])[0] : null;
    if (typeof version !== 'string' || version.length === 0) {
      await FastSQL.disconnect(DB_NAME);
      throw new Error('SQLCipher is not active; refusing to store financial data unencrypted');
    }
  }
  await conn.execute('PRAGMA foreign_keys = ON');
  await conn.execute('PRAGMA secure_delete = ON');

  const toParams = (p: SqlParams) => p as SQLValue[];

  return {
    engine: native ? 'sqlcipher' : 'sqlite-wasm',
    encrypted: native,
    async run(sql, params) {
      const r = await conn.run(sql, toParams(params));
      return { changes: r.rowsAffected };
    },
    async all(sql, params) {
      return (await conn.query(sql, toParams(params))) as SqlRow[];
    },
    begin: () => conn.beginTransaction(),
    commit: () => conn.commit(),
    rollback: () => conn.rollback(),
    close: () => FastSQL.disconnect(DB_NAME),
  };
}
