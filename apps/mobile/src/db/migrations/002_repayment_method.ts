import type { Migration } from '../migrator';

/**
 * The repayment method is part of a loan's terms (it decides the schedule).
 * Mirrors server migration 005. Loans created before it were FLAT.
 * One statement per element (Android execSQL runs only the first).
 */
export const migration002: Migration = {
  version: 2,
  name: 'repayment_method',
  statements: [
    `ALTER TABLE loans ADD COLUMN repayment_method TEXT NOT NULL DEFAULT 'FLAT'
       CHECK (repayment_method IN ('FLAT', 'INTEREST_ONLY'))`,
    `CREATE INDEX outbox_entity ON sync_outbox (entity_id, status)`,
  ],
};
