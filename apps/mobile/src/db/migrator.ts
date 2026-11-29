import { sha256Hex, toIsoTimestamp } from '@vsm/shared';
import type { SqlDriver } from './driver';

export interface Migration {
  version: number;
  name: string;
  /** Each element is exactly one SQL statement. */
  statements: readonly string[];
}

export class MigrationError extends Error {
  override readonly name = 'MigrationError';
}

async function checksum(m: Migration): Promise<string> {
  return sha256Hex(`${m.version}|${m.name}|${m.statements.join('\n;\n')}`);
}

/**
 * Forward-only migration runner.
 *
 * Each migration runs in its own transaction together with its bookkeeping
 * row, so a crash mid-way leaves the database at the previous version. Applied
 * migrations are checksummed; if shipped code no longer matches what was
 * applied (edited migration, tampered DB) startup stops instead of guessing.
 */
export async function migrate(db: SqlDriver, migrations: readonly Migration[]): Promise<number> {
  const sorted = [...migrations].sort((a, b) => a.version - b.version);
  sorted.forEach((m, i) => {
    if (m.version !== i + 1) throw new MigrationError(`Migration versions must be 1..n without gaps (got ${m.version})`);
  });

  await db.run(`CREATE TABLE IF NOT EXISTS schema_migrations (
    version    INTEGER PRIMARY KEY,
    name       TEXT NOT NULL,
    checksum   TEXT NOT NULL,
    applied_at TEXT NOT NULL
  ) STRICT`);

  const applied = await db.all<{ version: number; name: string; checksum: string }>(
    'SELECT version, name, checksum FROM schema_migrations ORDER BY version',
  );

  for (const row of applied) {
    const m = sorted[row.version - 1];
    if (!m) {
      throw new MigrationError(
        `Database is at schema v${row.version}, newer than this app (v${sorted.length}). Update the app.`,
      );
    }
    if ((await checksum(m)) !== row.checksum) {
      throw new MigrationError(`Schema v${row.version} (${row.name}) does not match the applied checksum`);
    }
  }

  for (const m of sorted.slice(applied.length)) {
    const sum = await checksum(m);
    await db.transaction(async (tx) => {
      for (const stmt of m.statements) await tx.run(stmt);
      await tx.run('INSERT INTO schema_migrations (version, name, checksum, applied_at) VALUES (?, ?, ?, ?)', [
        m.version,
        m.name,
        sum,
        toIsoTimestamp(),
      ]);
    });
  }
  return sorted.length;
}
