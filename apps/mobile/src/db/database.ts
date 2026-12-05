import { Capacitor } from '@capacitor/core';
import { Directory, Filesystem } from '@capacitor/filesystem';
import type { DataKey } from '../security/vault';
import { createDriver, type SqlDriver } from './driver';
import { DB_NAME, openFastSqlBackend } from './fastSqlBackend';
import { migrate } from './migrator';
import { MIGRATIONS } from './migrations';
import { LedgerRepository } from './repositories/ledgerRepository';
import { LoanRepository } from './repositories/loanRepository';

export interface OpenDatabase {
  driver: SqlDriver;
  ledger: LedgerRepository;
  loans: LoanRepository;
  schemaVersion: number;
}

/**
 * Open the encrypted database with the vault's DEK and bring the schema up to
 * date. The key bytes are destroyed as soon as SQLCipher has them: after this
 * returns, only the native layer holds the key, until close().
 */
export async function openDatabase(key: DataKey): Promise<OpenDatabase> {
  let driver: SqlDriver | null = null;
  try {
    driver = createDriver(await openFastSqlBackend(key.hex()));
  } finally {
    key.destroy();
  }
  try {
    const schemaVersion = await migrate(driver, MIGRATIONS);
    const ledger = new LedgerRepository(driver);
    return { driver, ledger, loans: new LoanRepository(driver, ledger), schemaVersion };
  } catch (e) {
    await driver.close();
    throw e;
  }
}

/**
 * Remove the database files. Called after the vault has already destroyed
 * the key, so this is clean-up of ciphertext rather than the security step.
 */
export async function destroyDatabaseFiles(): Promise<void> {
  if (Capacitor.isNativePlatform()) {
    for (const suffix of ['.db', '.db-wal', '.db-shm', '.db-journal']) {
      try {
        await Filesystem.deleteFile({ path: DB_NAME + suffix, directory: Directory.Data });
      } catch {
        // Missing file: nothing to remove.
      }
    }
    return;
  }
  // Browser dev build: SQLite WASM keeps its files in the origin-private file system.
  const root = await navigator.storage?.getDirectory?.();
  if (!root) return;
  const names: string[] = [];
  for await (const name of (root as unknown as { keys(): AsyncIterable<string> }).keys()) names.push(name);
  for (const name of names) {
    if (name.includes(DB_NAME)) await root.removeEntry(name, { recursive: true }).catch(() => undefined);
  }
}
