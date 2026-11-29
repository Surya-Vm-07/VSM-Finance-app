import type { Migration } from '../migrator';

/**
 * On-device schema (SQLCipher). Mirrors the server tables the device needs,
 * plus sync bookkeeping. Every element is ONE statement: Android's execSQL
 * runs only the first statement of a multi-statement string.
 *
 * The ledger is append-only here too. The only permitted UPDATE is the sync
 * engine re-basing a not-yet-synced entry (new chain position + re-computed
 * hash) and stamping server_seq once the server accepts it. Every financial
 * column is frozen from the moment of insert.
 */
export const migration001: Migration = {
  version: 1,
  name: 'local_schema',
  statements: [
    `CREATE TABLE kv (
       key   TEXT PRIMARY KEY,
       value TEXT NOT NULL
     ) STRICT`,

    `CREATE TABLE branches (
       id         TEXT PRIMARY KEY,
       org_id     TEXT NOT NULL,
       name       TEXT NOT NULL,
       code       TEXT NOT NULL,
       city       TEXT,
       server_seq INTEGER
     ) STRICT`,

    `CREATE TABLE borrowers (
       id            TEXT PRIMARY KEY,
       org_id        TEXT NOT NULL,
       branch_id     TEXT NOT NULL,
       display_name  TEXT NOT NULL CHECK (length(display_name) BETWEEN 1 AND 120),
       occupation    TEXT,
       native_place  TEXT,
       address       TEXT,
       phone         TEXT CHECK (phone IS NULL OR (phone GLOB '[0-9]*' AND length(phone) BETWEEN 11 AND 15)),
       notes         TEXT,
       created_by    TEXT NOT NULL,
       device_id     TEXT NOT NULL,
       created_at    TEXT NOT NULL,
       updated_at    TEXT NOT NULL,
       deleted_at    TEXT,
       row_version   INTEGER NOT NULL DEFAULT 1,
       server_seq    INTEGER,
       dirty         INTEGER NOT NULL DEFAULT 1 CHECK (dirty IN (0, 1))
     ) STRICT`,

    `CREATE TABLE loans (
       id                 TEXT PRIMARY KEY,
       org_id             TEXT NOT NULL,
       branch_id          TEXT NOT NULL,
       borrower_id        TEXT NOT NULL REFERENCES borrowers (id),
       loan_no            TEXT NOT NULL,
       frequency          TEXT NOT NULL CHECK (frequency IN ('DAILY', 'WEEKLY', 'MONTHLY', 'BULLET')),
       principal_minor    INTEGER NOT NULL CHECK (principal_minor > 0),
       interest_minor     INTEGER NOT NULL DEFAULT 0 CHECK (interest_minor >= 0),
       installment_minor  INTEGER NOT NULL CHECK (installment_minor > 0),
       installments_count INTEGER NOT NULL CHECK (installments_count BETWEEN 1 AND 3660),
       start_date         TEXT NOT NULL,
       first_due_date     TEXT NOT NULL,
       grace_days         INTEGER NOT NULL DEFAULT 0 CHECK (grace_days BETWEEN 0 AND 60),
       skip_sundays       INTEGER NOT NULL DEFAULT 1 CHECK (skip_sundays IN (0, 1)),
       status             TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'CLOSED', 'WRITTEN_OFF', 'CANCELLED')),
       assigned_agent_id  TEXT,
       closed_at          TEXT,
       created_by         TEXT NOT NULL,
       device_id          TEXT NOT NULL,
       created_at         TEXT NOT NULL,
       updated_at         TEXT NOT NULL,
       row_version        INTEGER NOT NULL DEFAULT 1,
       server_seq         INTEGER,
       dirty              INTEGER NOT NULL DEFAULT 1 CHECK (dirty IN (0, 1)),
       UNIQUE (org_id, loan_no),
       CHECK (first_due_date >= start_date)
     ) STRICT`,

    `CREATE TABLE ledger_entries (
       id                 TEXT PRIMARY KEY,
       org_id             TEXT NOT NULL,
       branch_id          TEXT NOT NULL,
       loan_id            TEXT NOT NULL REFERENCES loans (id),
       chain_index        INTEGER NOT NULL CHECK (chain_index >= 0),
       kind               TEXT NOT NULL CHECK (kind IN ('PAYMENT', 'REVERSAL', 'ADJUSTMENT')),
       direction          TEXT NOT NULL CHECK (direction IN ('CREDIT', 'DEBIT')),
       amount_minor       INTEGER NOT NULL CHECK (amount_minor > 0 AND amount_minor <= 1000000000000),
       principal_minor    INTEGER NOT NULL CHECK (principal_minor >= 0),
       interest_minor     INTEGER NOT NULL CHECK (interest_minor >= 0),
       mode               TEXT CHECK (mode IS NULL OR mode IN ('CASH', 'UPI', 'BANK')),
       receipt_no         TEXT,
       value_date         TEXT NOT NULL,
       occurred_at        TEXT NOT NULL,
       parent_txn_id      TEXT REFERENCES ledger_entries (id),
       reason             TEXT,
       gps_lat            REAL,
       gps_lng            REAL,
       gps_accuracy_m     REAL,
       collector_id       TEXT NOT NULL,
       device_id          TEXT NOT NULL,
       client_mutation_id TEXT NOT NULL UNIQUE,
       prev_hash          TEXT NOT NULL CHECK (length(prev_hash) = 64),
       entry_hash         TEXT NOT NULL UNIQUE CHECK (length(entry_hash) = 64),
       server_seq         INTEGER,
       synced_at          TEXT,
       CHECK (principal_minor + interest_minor = amount_minor),
       CHECK (kind <> 'PAYMENT' OR (direction = 'CREDIT' AND mode IS NOT NULL AND parent_txn_id IS NULL)),
       CHECK (kind <> 'REVERSAL' OR (parent_txn_id IS NOT NULL AND length(reason) >= 3)),
       CHECK (kind <> 'ADJUSTMENT' OR length(reason) >= 3),
       CHECK ((gps_lat IS NULL) = (gps_lng IS NULL))
     ) STRICT`,

    `CREATE UNIQUE INDEX ledger_loan_chain ON ledger_entries (loan_id, chain_index)`,
    `CREATE UNIQUE INDEX ledger_one_reversal ON ledger_entries (parent_txn_id) WHERE kind = 'REVERSAL'`,
    `CREATE INDEX ledger_value_date ON ledger_entries (value_date)`,
    `CREATE INDEX ledger_unsynced ON ledger_entries (loan_id, chain_index) WHERE server_seq IS NULL`,
    `CREATE INDEX loans_status ON loans (status, branch_id)`,
    `CREATE INDEX loans_borrower ON loans (borrower_id)`,
    `CREATE INDEX borrowers_name ON borrowers (display_name COLLATE NOCASE)`,

    `CREATE TRIGGER ledger_no_delete BEFORE DELETE ON ledger_entries
     BEGIN
       SELECT RAISE(ABORT, 'VSM03: ledger_entries is append-only');
     END`,

    `CREATE TRIGGER ledger_frozen BEFORE UPDATE ON ledger_entries
     WHEN OLD.server_seq IS NOT NULL
       OR NEW.id IS NOT OLD.id
       OR NEW.org_id IS NOT OLD.org_id
       OR NEW.branch_id IS NOT OLD.branch_id
       OR NEW.loan_id IS NOT OLD.loan_id
       OR NEW.kind IS NOT OLD.kind
       OR NEW.direction IS NOT OLD.direction
       OR NEW.amount_minor IS NOT OLD.amount_minor
       OR NEW.principal_minor IS NOT OLD.principal_minor
       OR NEW.interest_minor IS NOT OLD.interest_minor
       OR NEW.mode IS NOT OLD.mode
       OR NEW.receipt_no IS NOT OLD.receipt_no
       OR NEW.value_date IS NOT OLD.value_date
       OR NEW.occurred_at IS NOT OLD.occurred_at
       OR NEW.parent_txn_id IS NOT OLD.parent_txn_id
       OR NEW.reason IS NOT OLD.reason
       OR NEW.gps_lat IS NOT OLD.gps_lat
       OR NEW.gps_lng IS NOT OLD.gps_lng
       OR NEW.gps_accuracy_m IS NOT OLD.gps_accuracy_m
       OR NEW.collector_id IS NOT OLD.collector_id
       OR NEW.device_id IS NOT OLD.device_id
       OR NEW.client_mutation_id IS NOT OLD.client_mutation_id
     BEGIN
       SELECT RAISE(ABORT, 'VSM03: ledger_entries is append-only');
     END`,

    `CREATE TABLE sync_outbox (
       seq                INTEGER PRIMARY KEY AUTOINCREMENT,
       client_mutation_id TEXT NOT NULL UNIQUE,
       entity             TEXT NOT NULL CHECK (entity IN ('borrower', 'loan', 'ledger_entry')),
       entity_id          TEXT NOT NULL,
       op                 TEXT NOT NULL CHECK (op IN ('UPSERT', 'APPEND')),
       status             TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'INFLIGHT', 'DONE', 'FAILED')),
       attempts           INTEGER NOT NULL DEFAULT 0,
       next_attempt_at    TEXT,
       last_error         TEXT,
       created_at         TEXT NOT NULL,
       updated_at         TEXT NOT NULL
     ) STRICT`,
    `CREATE INDEX outbox_ready ON sync_outbox (status, next_attempt_at, seq)`,

    `CREATE TABLE sync_state (
       scope      TEXT PRIMARY KEY,
       watermark  INTEGER NOT NULL DEFAULT 0,
       updated_at TEXT NOT NULL
     ) STRICT`,

    `CREATE TABLE local_audit (
       id        INTEGER PRIMARY KEY AUTOINCREMENT,
       at        TEXT NOT NULL,
       actor_id  TEXT,
       action    TEXT NOT NULL,
       entity    TEXT,
       entity_id TEXT,
       detail    TEXT
     ) STRICT`,

    `CREATE TRIGGER local_audit_no_update BEFORE UPDATE ON local_audit
     BEGIN
       SELECT RAISE(ABORT, 'VSM03: local_audit is append-only');
     END`,
  ],
};
