# HANDOFF: VSM Finance Android SaaS

> Live state for the Claude Code ⇄ Gemini relay. Claude Code updates this at the end of every session.
> Paste this file into Gemini for review, or run `npm run handoff` and paste `HANDOFF_BUNDLE.md`,
> which adds live test, typecheck and git output.

| | |
|---|---|
| Last updated | 2026-12-05 |
| Branch | `claude/vsm-finance-android-saas-k7otdl` |
| Last reviewed base | `f52a497` (Steps 1–2) |
| Tests | **184 / 184 passing** (12 files, ~6 s) |
| Typecheck | **clean** (strict, 5 tsconfig projects) |
| Build | `vite build` OK; main bundle ≈ 442 KB (139 KB gzipped), measured at f52a497 |

## 1. Current build phase and completion status

**Phase:** Steps 1–2 done. The pure parts of Step 3 (loan engine) and Step 4 (AI engine) are done.
No new UI or native work since f52a497.

- [x] **Scaffolding**: npm workspaces, strict TS, Vite 8, Tailwind v4, Capacitor 8 config, CSP, self-hosted fonts, en/ta i18n
- [x] **SQLCipher & Keystore**:
  - [x] vault with PIN and biometric slots, lockout, auto-lock, wipe
  - [x] driver plus checksummed migrator, `PRAGMA cipher_version` guard
  - [ ] *Native path not yet run on a device (needs Step 6)*
- [x] **Postgres RLS**: schema, policies, hash-chain trigger, audit, `create_organization` RPC. Verified in PGlite; **not yet applied to a real Supabase project**
- [~] **Loan & Passbook Engine**
  - [x] Schedules (DAILY, WEEKLY, MONTHLY, BULLET × FLAT, INTEREST_ONLY), allocation waterfall, DPD/grace status, passbook
  - [ ] `repayment_method` column on `loans` (device and server migration 004)
  - [ ] Loan/borrower repositories and creation flow
- [~] **Outbox Delta Sync**
  - [x] Device outbox, rebase, server conflict/hash/sequence rules
  - [x] Push/pull contract proven in `tests/unit/syncOutbox.test.ts`
  - [ ] Production `SyncManager` (push loop, retry with backoff, pull/apply, watermark), plus a push RPC that writes `app.sync_mutations`
- [~] **AI Risk/Nudge/Copilot**
  - [x] `riskScorer`, `nudgeGenerator` (en/ta/tanglish), copilot SQL guard and tenant scoping
  - [ ] LLM call path for the copilot (server endpoint), `excelMapper`
- [ ] **Excel import/export**: ExcelJS, dynamic import, compatible with the prototype's one-sheet-per-loan layout
- [ ] **UI screens (Step 5)**: route/dashboard, loans, passbook, collect drawer, new loan, copilot, team; bottom tabs below 820 px, 240 px rail above
- [ ] **Android Capacitor Native (Step 6)**:
  - `android/` project
  - `MainActivity.kt` with FLAG_SECURE, edge-to-edge and a toggle plugin
  - manifest `allowBackup=false` plus `dataExtractionRules`
  - `network_security_config`, R8
  - `net.zetetic:sqlcipher-android:4.20.0`
- [x] **Tests**: 184 across 4 Vitest projects. Android E2E plan written (TEST_PLAN.md §3), not executed

## 2. Repository tree and key file map

```
CLAUDE.md                     Agent operating rules, invariants, mandatory workflow
HANDOFF.md                    This file: live state + Gemini review packet
ARCHITECTURE.md               Diagrams: sync, collection/passbook state, AI pipeline, bridge
SECURITY.md                   Threat model T1–T12 + verification checklist with status
TEST_PLAN.md                  Test inventory, cases, Android E2E plan
CHANGELOG_AI.md               Per-session log of what each AI changed and why
README.md                     Overview, run commands, security summary
scripts/generate-handoff.sh   Builds HANDOFF_BUNDLE.md (git state + tsc + test summary + this file)
package.json                  Workspaces; scripts: dev, build, typecheck, test, test:acceptance, handoff, cap:sync
tsconfig.base.json            Strict compiler settings shared by every project
vitest.config.ts              Projects: shared, mobile, supabase (PGlite), acceptance (tests/)

packages/shared/src/
  money.ts        Minor (paise) brand; add/sub/mulDiv/allocate; parseMajor; formatMinor/formatRs
  time.ts         IsoDate/IsoTimestamp; UTC date math; addMonths clamp; Sunday-aware day counts; Excel dates
  ids.ts          UUIDv7 (monotonic), Uuid brand
  domain.ts       Roles, loan/ledger enums, entity interfaces, outstandingEffect()
  ledger.ts       vsm-ledger-v1 canonical string, SHA-256 entry hash, verifyChain()
  text.ts         cleanLine/cleanMultiline (control+bidi strip, NFC), normalisePhone, neutraliseFormula
  loanEngine.ts   buildSchedule, dueDates, allocatePayments, effectiveEntries, loanPosition (DPD), buildPassbook
  index.ts        Barrel export
packages/shared/test/          money, time, ledger unit tests

packages/ai-engine/src/
  riskScorer.ts      Deterministic 0–100 score with reasons; rankByRisk; featuresFrom(loan engine)
  nudgeGenerator.ts  en/ta/tanglish reminder templates; redactPii, safeName, safeLoanNo; whatsappLink
  copilotGuard.ts    Lexer-based SQL allowlist (guardCopilotSql) + org-scoped CTE wrapper (scopeCopilotSql)
  index.ts           Barrel export

apps/mobile/
  index.html                 Production CSP (meta), root element
  vite.config.ts             fast-sql web promiser fix, fixed sqlite wasm asset names, COOP/COEP, dev CSP relax
  capacitor.config.ts        appId app.vsmfinance.loandesk, https scheme, WebView debugging off
  src/main.tsx               Providers: I18n → Session → App
  src/app/session.ts         Session state machine (sign-in, org, PIN setup, lock/unlock, wipe, local bootstrap)
  src/app/SessionContext.tsx React bindings (useSession, usePhase, useUnlocked)
  src/app/App.tsx            Phase gate; Router + QueryClient only when unlocked; cache clear on lock
  src/app/router.tsx         TanStack code routes (hash history), unlocked layout
  src/app/theme.ts           Light/dark theme preference
  src/cloud/supabase.ts      Supabase client; session persisted in SecureStore; PKCE
  src/cloud/identity.ts      Identity load/save, membership resolve, create org RPC, device registration
  src/db/driver.ts           SqlDriver: single FIFO queue, transactions, tx watchdog, SqlError (VSMxx)
  src/db/fastSqlBackend.ts   fast-sql connection (SQLCipher native / WASM web), cipher_version guard, timeout
  src/db/migrator.ts         Forward-only checksummed migrations
  src/db/migrations/001_local_schema.ts  Device schema + append-only triggers
  src/db/database.ts         openDatabase(key) → driver + ledger repo; destroyDatabaseFiles()
  src/db/repositories/ledgerRepository.ts  recordPayment/reverse/adjust, outstanding, verify, rebaseUnsynced
  src/security/crypto.ts     WebCrypto: random, PBKDF2 KEK, AES-GCM seal/open, wipe
  src/security/lockoutPolicy.ts  5/10/15 policy, clock-rollback-safe remaining time, weak PIN rules
  src/security/vault.ts      DEK provisioning, PIN + biometric slots, lockout, change PIN, wipe
  src/security/autoLock.ts   Lock after 2 min in background
  src/platform/secureStore.ts  AndroidKeystoreStore / WebDevStore / MemoryStore
  src/platform/device.ts     Stable device id + label
  src/components/            ui.tsx (Button, TextField, Banner, Card, Toggle), PinPad, AuthLayout
  src/screens/               SignIn, CreateOrg, SetupPin, Lock, Security & integrity
  src/i18n/                  en.json, ta.json, i18n.tsx (typed keys, provider)
  src/styles/app.css         Tailwind v4 theme tokens (light/dark), fonts, touch sizes
  test/                      ledgerRepository, vault, i18n tests; nodeSqliteBackend.ts test engine

supabase/
  migrations/001_initial_schema.sql  Tables, enums, checks, uniques, FKs
  migrations/002_rls_policies.sql    Grants, helper fns, RLS policies, create_organization RPC
  migrations/003_audit_triggers.sql  server_seq, touch, append-only, ledger hash/chain trigger, verify, audit
  tests/supabase-shim.sql            auth schema + roles so migrations run in PGlite
  tests/db.test.ts                   RLS/RBAC/integrity attack suite

tests/                               Cross-package acceptance suites (vitest project "acceptance")
  support/localDevice.ts   Real device migrations + LedgerRepository on node:sqlite (memory or file)
  support/pgServer.ts      Real Supabase migrations in PGlite; as(user), tenants, agents, loans, entry insert
  unit/loanEngine.test.ts  unit/ledgerHashChain.test.ts  unit/syncOutbox.test.ts  unit/aiEngine.test.ts
  security/rlsAndAuth.test.ts
```

## 3. Active database schema and API contracts

### 3.1 Device (SQLCipher; `apps/mobile/src/db/migrations/001_local_schema.ts`, STRICT tables)

| Table | Key columns | Notes |
|---|---|---|
| `kv` | key PK, value | receipt counters (`receipt_seq:<date>`), `identity.org_id` |
| `branches` | id, org_id, name, code, city, server_seq | |
| `borrowers` | id, org_id, branch_id, display_name, occupation, native_place, address, phone, notes, row_version, server_seq | |
| `loans` | id, org_id, branch_id, borrower_id, loan_no, frequency, principal_minor, interest_minor, installment_minor, installments_count, start_date, first_due_date, grace_days, skip_sundays, status | `repayment_method` missing (debt #4) |
| `ledger_entries` | 25 cols: identity, chain_index, kind, direction, amount/principal/interest_minor, mode, receipt_no, value_date, occurred_at, parent_txn_id, reason, geo_*, collector_id, device_id, client_mutation_id, prev_hash, entry_hash, server_seq, synced_at | unique (loan_id, chain_index); one REVERSAL per parent; triggers `ledger_no_delete`, `ledger_frozen` |
| `sync_outbox` | seq PK autoinc, client_mutation_id UNIQUE, entity ∈ {borrower, loan, ledger_entry}, entity_id, op ∈ {UPSERT, APPEND}, status ∈ {PENDING, INFLIGHT, DONE, FAILED}, attempts, next_attempt_at, last_error | written in the same tx as the entry |
| `sync_state` | scope PK, watermark | pull cursor per scope |
| `local_audit` | id, at, actor_id, action, entity, entity_id, detail | no UPDATE (trigger) |
| `schema_migrations` | version, name, checksum, applied_at | created by the migrator |

### 3.2 Server (Postgres; `supabase/migrations`)

- **public:** `orgs`, `branches`, `memberships` (role, branch_id is null exactly when role = OWNER), `devices` (revoked_at), `borrowers`, `loans`, `ledger_entries`, `audit_log`.
- **app:** `org_sync_counters`, `sync_mutations` (not yet written by any code path).
- **Ledger insert trigger** `a10_verify_chain`:
  - Authorisation runs first. Any failure is 42501 with no detail.
  - Then it locks the loan row and runs, in order: branch match, chain (VSM01), hash (VSM02), PAYMENT only on an ACTIVE loan, and REVERSAL mirrors its parent (VSM04/VSM05).
  - Finally it sets `received_at` and `server_seq`.
- **RPC:** `public.create_organization(p_name, p_branch_name, p_branch_code, p_display_name) → uuid`, max 5 owned orgs.
- **Function:** `app.verify_loan_chain(loan uuid) → (ok, …)`.

### 3.3 Sync payload contract (push = one row per outbox item)

```jsonc
// POST target today: INSERT into public.ledger_entries as the signed-in user (RLS applies).
// Planned: RPC public.sync_push(mutations jsonb[]) that also records app.sync_mutations.
{
  "id": "uuidv7", "org_id": "uuid", "branch_id": "uuid", "loan_id": "uuid",
  "chain_index": 4, "kind": "PAYMENT|REVERSAL|ADJUSTMENT", "direction": "CREDIT|DEBIT",
  "amount_minor": 20000, "principal_minor": 16667, "interest_minor": 3333,
  "mode": "CASH|UPI|BANK|null", "receipt_no": "A1B2-20261205-003|null",
  "value_date": "2026-12-05", "occurred_at": "2026-12-05T04:30:00.000Z",
  "parent_txn_id": "uuid|null", "reason": "text|null",
  "collector_id": "auth.uid()", "device_id": "registered, not revoked",
  "client_mutation_id": "uuidv7 (idempotency key)", "prev_hash": "64 hex", "entry_hash": "64 hex"
}
// Errors: VSM01 {expected_index, expected_prev_hash} → check mutation id, else rebase + retry
//         23505 on client_mutation_id → already applied · VSM02/VSM04/VSM05/42501 → FAILED
// Pull:   SELECT * FROM <table> WHERE server_seq > :watermark ORDER BY server_seq LIMIT n
```

### 3.4 Plugin / IPC interfaces

- `SqlDriver`: `run`, `all`, `get`, `transaction(fn(tx))`, `close`, `encrypted`, `engine`. Backed by fast-sql's HTTP bridge on 127.0.0.1, using a random port and token.
- `SecureStore`:
  - `get`, `set`, `remove`
  - `setBiometric`, `getBiometric(prompt)`, `removeBiometric`
  - `availability()`, `hardwareBacked`
- `Vault`:
  - `status`, `provision(pin, {biometric, prompt})`
  - `unlockWithPin` → `PinUnlockResult`; `unlockWithBiometric` → `BiometricUnlockResult`
  - `changePin`, `setBiometric`, `wipe`
- AI: `scoreRisk(RiskFeatures)`, `rankByRisk`, `generateNudge(NudgeInput, band)`, `guardCopilotSql(sql)`, `scopeCopilotSql(sql, orgId, 'sqlite'|'postgres')`.

## 4. Known bugs, technical debt and edge cases

Nothing in shipped code is stubbed or mocked. The items below are **missing** or **need review**.

1. **The native Android path has never run.** SQLCipher, Keystore/StrongBox and biometric invalidation are code only. There is no `android/` folder. FLAG_SECURE, allowBackup=false, network_security_config and R8 are not built.
2. **No production SyncManager.**
   - The only push loop is the reference in `tests/unit/syncOutbox.test.ts`.
   - `app.sync_mutations` is never written.
   - Mandatory rule for the implementer: **a lost acknowledgement surfaces as VSM01, not 23505**, because the chain trigger runs before the unique index. Look up `client_mutation_id` *before* rebasing, or the client will rebase an entry the server already holds (the 23505 backstop then blocks the duplicate).
3. **Rebase without pull leaves a local index gap.** After a rebase, the device chain starts at the server's `expected_index` while the earlier server entries are not yet pulled. Until pull/apply exists, the Security screen's "Verify" would report `INDEX_GAP` for that loan. Pull must land together with push.
4. **Repayment method is not persisted.** `loanEngine` supports FLAT and INTEREST_ONLY, but the `loans` table has no `repayment_method` column on either side. Migration 004 is needed (device migration 002 plus server 004), defaulting to FLAT.
5. **No loan/borrower repositories, creation flow or UI.** Tests seed loans with direct SQL.
6. **Receipt numbers can collide across devices.** The format is `<last 4 hex of device id>-<yyyymmdd>-<NNN>`. Two devices whose ids share the last 4 hex digits (1 in 65,536 per pair) produce identical receipt numbers on the same day. The server has no unique constraint on `receipt_no`. Options: a 6–8 hex tag, or a server-issued short device code.
7. **Copilot ordering.** The user query runs inside a `copilot_q` CTE with an outer `LIMIT`. SQLite keeps the inner `ORDER BY` in practice, but SQL does not guarantee it (Postgres). The server path should re-apply ordering or sort client-side.
8. **Copilot LLM endpoint and `excelMapper` are not built.** The guard is ready for model output.
9. **Risk weights are hand-set**, not calibrated on repayment data: DPD 42, overdue 20, missed 15, recency 15, reversals 8 (3 points each). They need calibration on real portfolios.
10. **Tamil and Tanglish reminder text needs native-speaker review** before borrowers see it.
11. **Branch transfer.** Ledger rows keep their original `branch_id` (immutable), so branch-level reports must join through `loans.branch_id`.
12. **The web dev build is unencrypted** (SQLite WASM in OPFS). It is labelled in the UI and must never hold production data.
13. **Build size.** A duplicate hashed `sqlite3-*.wasm` (865 KB) is emitted next to the fixed-name copy.
14. **No real Supabase project yet.** The policies are verified in PGlite with an auth shim, not against GoTrue-issued JWTs.
15. Node prints an `ExperimentalWarning` for `node:sqlite` in tests. This is harmless.

## 5. Gemini review request block

Copy everything between the lines into Gemini.

---

**Role:** You are Principal Architect, Security Auditor and UX Reviewer for VSM Finance. It is an
offline-first Android micro-finance collection app (React 19 + Capacitor 8 + SQLCipher on the device,
Supabase Postgres with RLS on the server). Review the change below. Answer each numbered item with
**Verdict (OK / Change / Block)**, the reason, and the concrete fix. Do not restate the context.

**Change under review:** `f52a497..HEAD` on `claude/vsm-finance-android-saas-k7otdl`

```text
 .gitignore                               |   3 +
 ARCHITECTURE.md                          | 159 ++++++++++++++++++++++++
 CHANGELOG_AI.md                          |  74 +++++++++++
 CLAUDE.md                                | 118 ++++++++++++++++++
 HANDOFF.md                               | 269 ++++++++++++++++++++++++++++++++++++++++
 SECURITY.md                              |  59 +++++++++
 TEST_PLAN.md                             | 119 ++++++++++++++++++
 package-lock.json                        |  11 ++
 package.json                             |   4 +-
 packages/ai-engine/package.json          |  17 +++
 packages/ai-engine/src/copilotGuard.ts   | 272 +++++++++++++++++++++++++++++++++++++++++
 packages/ai-engine/src/index.ts          |   3 +
 packages/ai-engine/src/nudgeGenerator.ts | 120 ++++++++++++++++++
 packages/ai-engine/src/riskScorer.ts     | 145 ++++++++++++++++++++++
 packages/ai-engine/tsconfig.json         |   7 ++
 packages/shared/src/index.ts             |   1 +
 packages/shared/src/loanEngine.ts        | 340 +++++++++++++++++++++++++++++++++++++++++++++++++++
 scripts/generate-handoff.sh              |  73 +++++++++++
 tests/security/rlsAndAuth.test.ts        | 179 +++++++++++++++++++++++++++
 tests/support/localDevice.ts             |  74 +++++++++++
 tests/support/pgServer.ts                | 108 ++++++++++++++++
 tests/tsconfig.json                      |   7 ++
 tests/unit/aiEngine.test.ts              | 224 +++++++++++++++++++++++++++++++++
 tests/unit/ledgerHashChain.test.ts       | 117 ++++++++++++++++++
 tests/unit/loanEngine.test.ts            | 291 +++++++++++++++++++++++++++++++++++++++++++
 tests/unit/syncOutbox.test.ts            | 231 ++++++++++++++++++++++++++++++++++
 vitest.config.ts                         |  11 ++
 27 files changed, 3035 insertions(+), 1 deletion(-)
```
*(HANDOFF.md's own line count is from just before this block was filled in; `npm run handoff` prints the live stat.)*

**Architecture questions**
1. **Lost-ack handling.** The server's chain trigger fires before the `client_mutation_id` unique index, so a lost-ack replay returns VSM01. Should the push RPC check `app.sync_mutations` / `client_mutation_id` *first* and return the original result (true idempotency), instead of relying on the client to look it up? (See debt #2.)
2. **Sync granularity.** Per-loan hash chains with device-side rebase, or a server-assigned chain index? Rebase keeps offline receipts valid but rewrites unsynced hashes. Is that acceptable for audit, given that content and `client_mutation_id` never change?
3. **Payment waterfall.** Charges, then oldest installment, then interest before principal. Is this right for Indian daily-collection MFIs and RBI fair-practice expectations, or should penalties be paid *last*?
4. **DPD definition.** Calendar days since the oldest unpaid due date; due today counts as 0; Sundays count as calendar days even when skipped for collection. Should DPD count collection days instead?
5. **Repayment method.** FLAT and INTEREST_ONLY only. Do we need REDUCING-balance EMI now? It can be done exactly with BigInt rationals.

**Security verification items**
6. **`copilotGuard.ts` lexer.** Try to bypass it: string-literal desync, Unicode identifiers, `::` casts, nested CTE shadowing, `json_each`/table-valued functions, window functions, `LIKE` ReDoS, huge cross-joins (DoS; there is no cost limit yet).
7. **`redactPii` / `safeName`.** Check for missed Indian identifiers (voter ID, bank IFSC+account, UPI VPA `name@bank`, which today looks like an e-mail and *is* redacted) and for false positives on amounts.
8. **Receipt-number collision (debt #6).** Pick a fix.
9. **Certificate pinning for Supabase.** Pin or not, given Supabase's certificate rotation? Recommend an approach for Step 6.
10. **Root/attestation.** Is Play Integrity worth requiring for collection agents, given the offline-first constraint?

**UX review items**
11. Risk reasons are codes (`DAYS_PAST_DUE`, …). Propose agent-facing en/ta wording for each.
12. Reminder templates (en/ta/tanglish, friendly/firm/final) in `nudgeGenerator.ts`. Check tone, legality (no threats or harassment, per RBI recovery-agent guidance) and Tamil grammar.

---
