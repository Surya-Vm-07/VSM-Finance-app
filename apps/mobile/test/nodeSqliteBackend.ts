/**
 * Test backend on Node's built-in SQLite (node:sqlite). Same SQL dialect and
 * trigger semantics as the device, so migrations and ledger rules are
 * exercised for real, not mocked.
 */
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { createDriver, type RawBackend, type SqlDriver, type SqlRow } from '../src/db/driver';

export function openNodeSqlite(path = ':memory:'): { driver: SqlDriver; raw: DatabaseSync } {
  const db = new DatabaseSync(path);
  db.exec('PRAGMA foreign_keys = ON');
  const backend: RawBackend = {
    engine: 'node:sqlite',
    encrypted: false,
    async run(sql, params) {
      const r = db.prepare(sql).run(...(params as SQLInputValue[]));
      return { changes: Number(r.changes) };
    },
    async all(sql, params) {
      return db.prepare(sql).all(...(params as SQLInputValue[])) as SqlRow[];
    },
    async begin() {
      db.exec('BEGIN IMMEDIATE');
    },
    async commit() {
      db.exec('COMMIT');
    },
    async rollback() {
      db.exec('ROLLBACK');
    },
    async close() {
      db.close();
    },
  };
  return { driver: createDriver(backend), raw: db };
}
