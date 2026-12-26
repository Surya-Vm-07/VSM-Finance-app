# HANDOFF: VSM Finance Android SaaS

> Live state for the Claude Code ⇄ Gemini relay. Claude Code updates this at the end of every session.
> Paste this file into Gemini for review, or run `npm run handoff` and paste `HANDOFF_BUNDLE.md`,
> which adds live test, typecheck and git output.

| | |
|---|---|
| Last updated | 2026-12-26 |
| Branch | `claude/vsm-finance-android-saas-k7otdl` |
| Last reviewed base | `222d220` (handoff docs, loan engine, AI engine) |
| Tests | **328 / 328 passing** (21 files); acceptance 124 / 124; Loan Desk e2e all green (phone, desktop, guards), 3 consecutive runs |
| Typecheck | **clean** (strict, 5 tsconfig projects) |
| Build | `vite build` OK; main bundle ≈ 526 KB (162 KB gzipped) |

## 1. Current build phase and completion status

> **2026-12-07: shipping track changed.** The developer asked to finish the standalone prototype as the
> app they use now ("just complete this app"). It lives in `apps/loan-desk` (see its README): one offline
> page, installable on Android from Chrome, data on the phone, Excel compatible with the existing workbook.
> The React/SQLCipher/Supabase app below is untouched and paused until the developer picks it up again.
>
> - [x] Loan Desk: prototype completed and tested; ships with no borrower data (the repo is public)
> - [x] Imports the real workbook exactly (36 loans, 725 payments, totals identical; checked locally, data not committed)
> - [x] Installable (manifest, icons), opens offline (service worker), persistent-storage request, backup nudge
> - [x] Phone loan list shows balance and status (was hidden below 820 px)
> - [x] 2026-12-11 Phase 2 (financial integrity, Excel safety) and Phase 3 (Home, Needs Attention, Collect) of the
>   production brief; see `apps/loan-desk/AUDIT_REPORT.md` §6 for findings B1–B13 and how each was fixed
> - [ ] Phases 4–5 of that brief: the message was cut off after "Collect … optional remark"; waiting for the rest
> - [x] 2026-12-16 upgrade pass: IST business dates, area-name aliases, offline queue with "N pending sync",
>   strict amounts and double-submit guard, formula-injection escaping in .xlsx/.csv, file validation,
>   prototype-pollution guards, PIN auto-lock 15 min; new brand mark and dark UI, Collect grid with ⋯ menu and
>   settle dialog, one-row filter bar. Findings C1–C12 in `apps/loan-desk/AUDIT_REPORT.md` §7
> - [x] 2026-12-21 security and logic sweep (findings D1–D7 in AUDIT_REPORT.md §8): IndexedDB main store with
>   a save counter (localStorage cap), one-open-copy lock, frame guard, zip-bomb check, `opener` cut, clock-behind
>   banner; loan No. as its own left column; phone layout polish (sticky app bar, button grids, filter bar)
> - [x] 2026-12-21 phone pass (AUDIT_REPORT.md §8.1): list tiles on every page, bottom-sheet dialogs and menus,
>   PIN keypad that opens on the last digit; fixed D8 (payment lost when an Excel merge landed during a question),
>   D9 (area search never filtered), D10 (phone keyboard closed the area picker)
> - [x] 2026-12-26 import and order pass (AUDIT_REPORT.md §8.2, E1–E10): loan-number order by default, unread sheets
>   named in a banner, more header and date spellings, saves never touch a foreign column, chart scale fixed
> - [x] Published 2026-12-15 by the developer: https://surya-vm-07.github.io/VSM-Finance-app/ (deploy reported done; not reachable from the agent
>   sandbox, so unverified by the agent. Pages was never enabled until 2026-12-21; first green deploy
>   is run 50738258617 (`2856295`). The workflow now deploys on every push that touches `apps/loan-desk`)

**Phase:** Steps 1–2 done. Step 3 (loan engine + sync) done for ledger, borrower and loan rows. The core field
flow of Step 5 is usable in the browser preview: create a borrower and loan, list loans, collect, see the
passbook, reverse. No native (Step 6) work yet.

- [x] **Scaffolding**: npm workspaces, strict TS, Vite 8, Tailwind v4, Capacitor 8 config, CSP, self-hosted fonts, en/ta i18n
- [x] **SQLCipher & Keystore**:
  - [x] vault with PIN and biometric slots, lockout, auto-lock, wipe
  - [x] driver plus checksummed migrator, `PRAGMA cipher_version` guard
  - [ ] *Native path not yet run on a device (needs Step 6)*
- [x] **Postgres RLS**: schema, policies, hash-chain trigger, audit, `create_organization` RPC. Verified in PGlite; **not yet applied to a real Supabase project**
- [~] **Loan & Passbook Engine**
  - [x] Schedules (DAILY, WEEKLY, MONTHLY, BULLET × FLAT, INTEREST_ONLY), allocation waterfall, DPD/grace status, passbook
  - [x] `repayment_method` column on `loans` (device migration 002, server migration 005)
  - [x] `LoanRepository`: plan, create (borrower + loan + outbox + audit in one tx), list, get, search, `collectedOn`
- [~] **Outbox Delta Sync**
  - [x] Device outbox, rebase, server conflict/hash/sequence rules
  - [x] Server RPCs `sync_push` (idempotent by `client_mutation_id`, per-entry status) and `sync_pull` (watermark pages + parent closure), migration 004
  - [x] Production `SyncManager`: push batches, adopt server positions, pull/apply with full chain re-verification, watermark, exponential backoff, coalesced runs
  - [x] `SyncScheduler` wired into `Session`: on unlock, every 60 s, forced on `online` and "Sync now"; stopped before the database closes
  - [x] Security screen sync card (status, refused count, Sync now), en + ta
  - [x] Ledger and borrower visibility follow the loan's current branch; pull sends the moved loan's history as deps (005)
  - [x] Borrower/loan UPSERT push: `sync_upsert` (005) with `row_version` concurrency; loan-number clash on pull renames the local unsynced loan
  - [ ] UI to resolve FAILED outbox rows (debt #16)
- [~] **AI Risk/Nudge/Copilot**
  - [x] `riskScorer`, `nudgeGenerator` (en/ta/tanglish), copilot SQL guard and tenant scoping
  - [ ] LLM call path for the copilot (server endpoint), `excelMapper`
- [ ] **Excel import/export**: ExcelJS, dynamic import, compatible with the prototype's one-sheet-per-loan layout
- [~] **UI screens (Step 5)**
  - [x] Navigation: bottom tabs below 820 px, side rail above; `/` → `/loans`
  - [x] Loans list: due today / overdue / collected today, search, most urgent first, not-synced marker
  - [x] New loan: new or existing borrower, terms, live schedule preview, field-level errors
  - [x] Loan detail: position, collect (amount pre-filled, Cash/UPI/Bank, overpayment confirm), passbook, reversal with reason, schedule
  - [ ] Route/dashboard for agents, copilot, team, borrower edit, loan close, FAILED-row resolution (debt #16)
- [ ] **Android Capacitor Native (Step 6)**:
  - `android/` project
  - `MainActivity.kt` with FLAG_SECURE, edge-to-edge and a toggle plugin
  - manifest `allowBackup=false` plus `dataExtractionRules`
  - `network_security_config`, R8
  - `net.zetetic:sqlcipher-android:4.20.0`
- [x] **Tests** (2026-12-26): `npm test` 328 in 21 files (loan-desk 92 of them) plus `npm run test:acceptance` 124 in 8 files; Loan Desk e2e 24 steps (two green runs). Browser flow checked with Playwright on dev and production preview. Android E2E plan written (TEST_PLAN.md §3), not executed

## 2. Repository tree and key file map

`apps/loan-desk/`: the standalone Loan Desk. `src/core/*.js` pure modules (money, dates (IST), areas,
model, merge, integrity, excel, state); `src/app/NN-*.js` app parts concatenated by `build.mjs`; shell.html,
sw.js, manifest, icons; `vendor/` (ExcelJS 4.4.0, Inter woff2); tests `test/core.test.ts`, `test/excel.test.ts`,
`test/hardening.test.ts`, `test/build.test.ts`, `test/e2e.cjs`;
`AUDIT_REPORT.md`. `.github/workflows/loan-desk-pages.yml`: manual deploy.

```
CLAUDE.md                     Agent operating rules, invariants, mandatory workflow
HANDOFF.md                    This file: live state + Gemini review packet
ARCHITECTURE.md               Diagrams: sync, collection/passbook state, AI pipeline, bridge
SECURITY.md                   Threat model T1–T13 + verification checklist with status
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
  src/app/router.tsx         TanStack code routes (hash history), unlocked layout, bottom tabs / side rail
  src/app/theme.ts           Light/dark theme preference
  src/cloud/supabase.ts      Supabase client; session persisted in SecureStore; PKCE
  src/cloud/identity.ts      Identity load/save, membership resolve, create org RPC, device registration
  src/db/driver.ts           SqlDriver: single FIFO queue, transactions, tx watchdog, SqlError (VSMxx)
  src/db/fastSqlBackend.ts   fast-sql connection (SQLCipher native / WASM web), cipher_version guard, timeout
  src/db/migrator.ts         Forward-only checksummed migrations
  src/db/migrations/001_local_schema.ts  Device schema + append-only triggers
  src/db/migrations/002_repayment_method.ts  loans.repayment_method + outbox (entity, entity_id) index
  src/db/sqliteWasmCompat.ts  Web-only runtime shim: sqlite3Worker1Promiser.v2 when the bundle lacks it
  src/db/database.ts         openDatabase(key) → driver + ledger + loans repos; destroyDatabaseFiles()
  src/db/repositories/loanRepository.ts  planLoan, LoanRepository (create/list/get/search/suggestLoanNo/collectedOn),
                             role rules mirroring RLS, outbox UPSERT coalesced per row
  src/db/repositories/ledgerRepository.ts  recordPayment/reverse/adjust, outstanding, verify, rebaseUnsynced,
                             applyServerEntries (adopt + insert + rebase + full-chain verify, one tx)
  src/sync/protocol.ts       Wire types; entryToWire/wireToEntry; parsePushResults/parsePullPage (strict validation)
  src/sync/transport.ts      SyncTransport interface; SupabaseTransport (rpc sync_push / sync_upsert / sync_pull); TransportError
  src/sync/syncManager.ts    Upsert → push → pull rounds, backoff, watermark, loan-number yield, reports (kv sync.*)
  src/sync/syncScheduler.ts  When to sync: unlock, 60 s interval, online event, Sync now; bounded stop()
  src/security/crypto.ts     WebCrypto: random, PBKDF2 KEK, AES-GCM seal/open, wipe
  src/security/lockoutPolicy.ts  5/10/15 policy, clock-rollback-safe remaining time, weak PIN rules
  src/security/vault.ts      DEK provisioning, PIN + biometric slots, lockout, change PIN, wipe
  src/security/autoLock.ts   Lock after 2 min in background
  src/platform/secureStore.ts  AndroidKeystoreStore / WebDevStore / MemoryStore
  src/platform/device.ts     Stable device id + label
  src/components/            ui.tsx (Button, TextField, Banner, Card, Toggle), PinPad, AuthLayout
  src/screens/               SignIn, CreateOrg, SetupPin, Lock, Security & integrity,
                             Loans (list), NewLoan, Loan (detail: collect, passbook, reverse, schedule), loanUi helpers
  src/i18n/                  en.json, ta.json, i18n.tsx (typed keys, provider)
  src/styles/app.css         Tailwind v4 theme tokens (light/dark), fonts, touch sizes
  test/                      ledgerRepository, loanRepository, vault, i18n, syncScheduler tests; nodeSqliteBackend.ts test engine

supabase/
  migrations/001_initial_schema.sql  Tables, enums, checks, uniques, FKs
  migrations/002_rls_policies.sql    Grants, helper fns, RLS policies, create_organization RPC
  migrations/003_audit_triggers.sql  server_seq, touch, append-only, ledger hash/chain trigger, verify, audit
  migrations/004_sync_rpc.sql        sync_push (idempotent, per-entry status), sync_pull (pages + deps), JSON builders
  migrations/005_loans_upsert_transfer.sql  repayment_method; ledger/borrower RLS via loan branch; history deps; sync_upsert
  tests/supabase-shim.sql            auth schema + roles so migrations run in PGlite
  tests/db.test.ts                   RLS/RBAC/integrity attack suite

tests/                               Cross-package acceptance suites (vitest project "acceptance")
  support/localDevice.ts   Real device migrations + LedgerRepository on node:sqlite (memory or file)
  support/pgServer.ts      Real Supabase migrations in PGlite; as(user), tenants, agents, loans, entry insert
  support/pgTransport.ts   SyncTransport over the real RPCs in PGlite; faults: offline, lose-push-ack; tamperPull
  integration/syncManager.test.ts  13 end-to-end sync cases (device node:sqlite ↔ server PGlite)
  integration/serverUpsert.test.ts 8 sync_upsert / branch-transfer RLS cases
  integration/loanSync.test.ts     6 phone → server → phone loan cases (lost ack, number clash, revoked device, transfer)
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
| `loans` | id, org_id, branch_id, borrower_id, loan_no, frequency, repayment_method, principal_minor, interest_minor, installment_minor, installments_count, start_date, first_due_date, grace_days, skip_sundays, status, row_version, dirty, server_seq | `repayment_method` FLAT \| INTEREST_ONLY (002) |
| `ledger_entries` | 25 cols: identity, chain_index, kind, direction, amount/principal/interest_minor, mode, receipt_no, value_date, occurred_at, parent_txn_id, reason, geo_*, collector_id, device_id, client_mutation_id, prev_hash, entry_hash, server_seq, synced_at | unique (loan_id, chain_index); one REVERSAL per parent; triggers `ledger_no_delete`, `ledger_frozen` |
| `sync_outbox` | seq PK autoinc, client_mutation_id UNIQUE, entity ∈ {borrower, loan, ledger_entry}, entity_id, op ∈ {UPSERT, APPEND}, status ∈ {PENDING, INFLIGHT, DONE, FAILED}, attempts, next_attempt_at, last_error | written in the same tx as the entry |
| `sync_state` | scope PK, watermark | pull cursor per scope |
| `local_audit` | id, at, actor_id, action, entity, entity_id, detail | no UPDATE (trigger) |
| `schema_migrations` | version, name, checksum, applied_at | created by the migrator |

### 3.2 Server (Postgres; `supabase/migrations`)

- **public:** `orgs`, `branches`, `memberships` (role, branch_id is null exactly when role = OWNER), `devices` (revoked_at), `borrowers`, `loans`, `ledger_entries`, `audit_log`.
- **app:** `org_sync_counters`, `sync_mutations` (written by `sync_upsert` through `app.record_mutation`; read by `app.find_mutation`, both SECURITY DEFINER, `search_path = ''`, membership checked first).
- **005:** `loans.repayment_method`; `ledger_select` and `borrowers_select` follow the loan's *current* branch.
- **Ledger insert trigger** `a10_verify_chain`:
  - Authorisation runs first. Any failure is 42501 with no detail.
  - Then it locks the loan row and runs, in order: branch match, chain (VSM01), hash (VSM02), PAYMENT only on an ACTIVE loan, and REVERSAL mirrors its parent (VSM04/VSM05).
  - Finally it sets `received_at` and `server_seq`.
- **RPC:** `public.create_organization(p_name, p_branch_name, p_branch_code, p_display_name) → uuid`, max 5 owned orgs.
- **Function:** `app.verify_loan_chain(loan uuid) → (ok, …)`.
- **RPC:** `public.sync_push(p_entries jsonb) → jsonb` and `public.sync_pull(p_org, p_after, p_limit) → jsonb` (004, SECURITY INVOKER, so RLS and the ledger trigger apply unchanged). Contract in §3.3.

### 3.3 Sync contract (migration 004)

```jsonc
// PUSH  rpc sync_push(p_entries: WireEntry[≤200]) → PushResult[] (same length and order)
// WireEntry = ledger row minus server_seq / received_at (both server-owned, stripped if sent):
{
  "id": "uuidv7", "org_id": "uuid", "branch_id": "uuid", "loan_id": "uuid",
  "chain_index": 4, "kind": "PAYMENT|REVERSAL|ADJUSTMENT", "direction": "CREDIT|DEBIT",
  "amount_minor": 20000, "principal_minor": 16667, "interest_minor": 3333,
  "mode": "CASH|UPI|BANK|null", "receipt_no": "A1B2-20261205-003|null",
  "value_date": "2026-12-05", "occurred_at": "2026-12-05T04:30:00.000Z",
  "parent_txn_id": "uuid|null", "reason": "text|null",
  "gps_lat": null, "gps_lng": null, "gps_accuracy_m": null,
  "collector_id": "auth.uid()", "device_id": "registered, not revoked",
  "client_mutation_id": "uuidv7 (idempotency key)", "prev_hash": "64 hex", "entry_hash": "64 hex"
}
// PushResult.status, checked in this order per entry:
//   SKIPPED    an earlier entry of the same loan in this batch failed (not attempted)
//   DUPLICATE  (org_id, client_mutation_id) already stored with the same id → stored position
//              {chain_index, prev_hash, entry_hash, server_seq}. Lost-ack replays land here, NOT VSM01.
//   REJECTED   same client_mutation_id on a different id → VSM04
//   APPLIED    inserted → {chain_index, prev_hash, entry_hash, server_seq}
//   CONFLICT   VSM01 → expected {expected_index, expected_prev_hash}
//   REJECTED   any other SQLSTATE → {code, message}; 42501 always carries message "forbidden" only
//
// PULL  rpc sync_pull(p_org, p_after, p_limit=500 clamped 1..1000) → 42501 if not a member
{
  "rows":  [{ "entity": "branch|borrower|loan|ledger_entry", "seq": 812, "data": { /* snake_case row */ } }],
  "deps":  [{ "entity": "branch|borrower|loan", "data": { } }],  // parents beyond this page; no watermark effect
  "max_seq": 812,          // new watermark; == p_after when the page is empty
  "has_more": true         // page was full
}
// Device apply order: deps + rows as branches → borrowers → loans → ledger (per loan:
// adopt own unsynced, insert foreign, rebase tail, verifyChain). Page + watermark commit in one tx.
// Device rejects: foreign org_id, max_seq < p_after, bad hash, broken link → INTEGRITY, nothing committed.
```

### 3.4 Borrower/loan upsert contract (migration 005)

```jsonc
// rpc sync_upsert(p_items: WireUpsert[≤200]) → UpsertResult[] (same length and order), SECURITY INVOKER
{ "client_mutation_id": "uuidv7", "entity": "borrower|loan", "base_version": null /* insert */ | 3, "data": { /* snake_case row */ } }
// base_version null → INSERT with row_version 1.
// base_version n   → can_manage_branch() else 42501; UPDATE mutable columns only WHERE row_version = n.
//   borrowers: display_name, occupation, native_place, address, phone, notes, deleted_at, updated_at
//   loans:     grace_days, assigned_agent_id, status, closed_at, updated_at   (terms are immutable)
// Results: APPLIED | DUPLICATE {row_version, server_seq} · CONFLICT {server: row} · REJECTED {code, message}
//          (42501 → message "forbidden" only)
// Device order per round: upserts → ledger push (only loans with server_seq) → pull.
// Pull clash on (org_id, loan_no) with a local unsynced loan → local one renamed "<no>-<4hex>", audited
// "loan.renumbered", outbox row re-queued.
```

### 3.5 Plugin / IPC interfaces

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
2. *(Resolved in 8b48d4e: branch transfer. Ledger and borrower RLS follow the loan's current branch; `sync_pull` sends the moved loan's older entries as deps. Proven end to end in `loanSync.test.ts`.)* **Cost to watch:** `ledger_select` now runs a correlated `exists` on `loans` per row; indexed by the PK, but measure on a real Supabase project.
3. **Watermark does not reset when access changes.** A user added to a branch (or promoted) keeps their watermark, so rows older than it in the newly visible branch never arrive. Fix: store the membership fingerprint (role + branch) next to the watermark in `sync_state` and restart from 0 when it changes; pulls are idempotent. *(Resolved: the old #3 "rebase without pull leaves an index gap"; `applyServerEntries` fills it.)*
4. *(Resolved: `repayment_method` persisted on both sides, device 002 / server 005.)*
5. *(Resolved: `LoanRepository`, `sync_upsert`, and the new-loan / loan / passbook screens.)* Still missing: editing a borrower, closing or writing off a loan, and an agent's route view.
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
16. **FAILED outbox rows have no resolution UI.** A REJECTED entry (revoked device, closed loan, bad reason) blocks only its loan's later pushes. The Security screen shows the count; a manager flow to reverse/re-key it is not built. Note that a FAILED row's loan still pulls, so other devices' entries keep arriving and the local unsynced tail is re-chained after them.
17. **A lock during a slow sync waits up to 5 s** (`STOP_GRACE_MS`) for the run in flight, then closes the database. `close()` queues behind an open transaction, so a batch or page being applied commits whole; the run then fails at its next step and is retried after unlock. Decrypted rows of the in-flight page stay in JS memory until garbage-collected.
18. **`sync_pull` 42501 (membership revoked) is classed as OFFLINE** and retried with backoff forever. It should be its own outcome that tells the user they were removed and stops retrying.
19. **The pull-only path is tested through the private `pullPhase`** (one test). A public `pullOnly()` is not needed by the app, so it was not added.
20. **Pulled entries are not signed.** The device detects corruption and any change to an entry it already holds, but a malicious server (or MITM past TLS) could forge a self-consistent chain for entries the phone never held. Fix: per-device Ed25519/ECDSA signature on each entry from a Keystore key, registered with the device; server and peers verify. Needs a `vsm-ledger-v2` format (invariant 3).
22. **Loan-number clash renames the local loan.** If two devices create the same loan number offline, the one that syncs second becomes `<no>-<4hex>` (audited). Receipts already printed with the old number stay valid (they carry receipt numbers, not loan numbers), but the agent should be told. No UI notice yet beyond the new number in the list.
23. **Tamil UI strings (125 new keys) need native-speaker review**, like the reminder text (#10).
24. **"Collected today" counts what this device holds.** For an owner it includes everything pulled; an agent's phone only sees its branch. It is not a cash-in-hand reconciliation; that needs a day-close flow.
25. **Main bundle passed 500 KB** (526 KB, 162 KB gzipped). Split the loan screens and the sync engine into lazy chunks before Step 6.
26. ~~Loan Desk keeps money as rupee floats.~~ **Fixed 2026-12-11:** integer paise end to end (`src/core/money.js`); rupees only at the Excel cell boundary.
27. **Loan Desk data is single-device.** No sync: the Excel file or a backup is the way to move or share the book. Two phones collecting on the same loans will diverge.
28. **Loan Desk "days missed" counts days since the last payment** (Sundays skipped if set), not a schedule. That is the prototype's model, which suits open-ended daily collection.
29. **Loan Desk `backups/` folder needs Chrome or Edge on a computer.** On Android the 20 rolling pre-write backups live only in the app's IndexedDB (downloadable). A browser cannot do a manual temp-then-rename; the atomic replace is Chrome's swap-file `createWritable` stream.
31. **Loan Desk area aliases are per device.** They live in settings (and in encrypted backups), not in the
    workbook, so a second device or a fresh import starts without them until "Merge as …" is pressed again.
32. **Loan Desk Tamil UI.** The Loan Desk is English only; the `en.json`/`ta.json` parity rule applies to
    `apps/mobile`, not to this page.
33. ~~**Loan Desk Pages site returns GitHub's 404**~~ **Fixed 2026-12-21:** first deploy green (run 50738258617). "There isn't a GitHub Pages site here" (developer screenshot,
    2026-12-16): no deployment has succeeded. The workflow now builds with plain Node (no `npm ci`), runs
    `configure-pages` for a clear error, and deploys on push. The first run failed at `configure-pages`
    ("Get Pages site failed: Not Found", read from the check-run annotations); the developer then switched Pages
    on (`has_pages: true`, 2026-12-21). Actions bumped to their Node 24 majors. The agent can read run results
    through `commits/{sha}/check-runs` but cannot fetch github.io, so the live page itself is checked by the developer.
34. **Loan Desk data at rest is not encrypted.** The PIN is a screen lock; IndexedDB and localStorage hold
    plain JSON. Anyone with the unlocked browser profile (or a rooted phone) can read the book. Encrypting
    under the PIN would make a forgotten PIN lose the data; decide with the developer before doing it.
35. **Loan Desk zip check trusts the central directory.** A forged directory can understate unpacked sizes;
    the 20 MB file cap bounds it. A streaming inflate limit would need patching JSZip inside ExcelJS.
36. ~~**Loan Desk: loans 326–340 missing in the developer's app**~~ **Explained 2026-12-26:** the developer sent the
    current workbook (240 sheets, 101–340; not committed). The app, the previous version included, reads all 240.
    The app was holding an older copy. It now shows which copy it read and where that copy ends.
37. **Loan Desk Excel save takes about 5 s for a 240-sheet book** (longest freeze about 0.8 s, measured in headless
    Chromium on the sandbox). It loads, writes and re-reads the whole file to verify it. A Web Worker would remove
    the freezes; it needs `worker-src blob:` in the CSP.
30. **Loan Desk "expected today"** is Σ min(usual installment, balance at the start of the day) over active loans, 0 on Sunday when Sundays are skipped. It is an estimate from payment habit, not a contracted schedule (see #28).
21. **`npm audit`: 1 high in `tar@7` (dev only, through `@capacitor/cli@8`, which requires `tar ^7`).** The advisories cover malicious archives; the CLI only unpacks its own bundled Android templates, and nothing from `tar` ships in the app. The fix needs `tar ≥ 8.0.2`, so either Capacitor 9 (a major upgrade against the stack pin) or an untested `overrides` entry. Decide in Step 6, when `cap add android` first runs. (`minimatch` low was fixed by `npm audit fix`.)

## 5. Gemini review request block

Copy everything between the lines into Gemini.

---

**Role:** You are Principal Architect, Security Auditor and UX Reviewer for VSM Finance. It is an
offline-first Android micro-finance collection app (React 19 + Capacitor 8 + SQLCipher on the device,
Supabase Postgres with RLS on the server). Review the change below. Answer each numbered item with
**Verdict (OK / Change / Block)**, the reason, and the concrete fix. Do not restate the context.

**Change under review:** `ed989a5..HEAD` on `claude/vsm-finance-android-saas-k7otdl` (loan creation, borrower/loan sync, branch-transfer fix, loan screens). Items 13–17 from the previous change (`222d220..e738626`, sync engine) are still unanswered and stay below.

```text
 apps/mobile/src/app/router.tsx | 82 +++-
 apps/mobile/src/app/session.ts | 9 +
 apps/mobile/src/db/database.ts | 5 +-
 .../src/db/migrations/002_repayment_method.ts | 16 +
 apps/mobile/src/db/migrations/index.ts | 3 +-
 apps/mobile/src/db/repositories/loanRepository.ts | 387 +++++++++++++++++++
 apps/mobile/src/i18n/en.json | 127 +++++-
 apps/mobile/src/i18n/ta.json | 127 +++++-
 apps/mobile/src/screens/LoanScreen.tsx | 353 +++++++++++++++++
 apps/mobile/src/screens/LoansScreen.tsx | 143 +++++++
 apps/mobile/src/screens/NewLoanScreen.tsx | 427 +++++++++++++++++++++
 apps/mobile/src/screens/loanUi.tsx | 102 +++++
 apps/mobile/src/sync/protocol.ts | 36 ++
 apps/mobile/src/sync/syncManager.ts | 106 ++++-
 apps/mobile/src/sync/transport.ts | 12 +-
 apps/mobile/test/ledgerRepository.test.ts | 6 +-
 apps/mobile/test/loanRepository.test.ts | 179 +++++++++
 apps/mobile/test/syncScheduler.test.ts | 2 +-
 supabase/migrations/005_loans_upsert_transfer.sql | 282 ++++++++++++++
 supabase/tests/db.test.ts | 2 +-
 tests/integration/loanSync.test.ts | 176 +++++++++
 tests/integration/serverUpsert.test.ts | 185 +++++++++
 tests/integration/syncManager.test.ts | 6 +-
 tests/support/localDevice.ts | 6 +-
 tests/support/pgTransport.ts | 15 +-
 25 files changed, 2763 insertions(+), 31 deletions(-)
```
*(Docs excluded; `npm run handoff` prints the live stat.)*

**Architecture questions**
1. **Lost-ack handling: decided, confirm.** Built as server-side idempotency: `sync_push` looks up `(org_id, client_mutation_id)` *before* the insert and returns `DUPLICATE` with the stored position; a reused key on a different id is `REJECTED VSM04`. A mutation test (lookup disabled) makes the lost-ack test fail. Confirm, or name the case this misses.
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

**Sync attack items (new in this change)**
13. **`sync_push` is SECURITY INVOKER and loops with per-entry `exception` blocks.** Break it: a batch that mixes orgs, an entry whose `loan_id` is in another tenant, a `client_mutation_id` lookup that leaks existence across branches (RLS-hidden duplicate → falls through to insert → which error?), a 200-entry batch of savepoints (cost).
14. **`sync_pull` deps closure.** Can `deps` return a parent row the caller cannot see? (It is INVOKER, so RLS should filter; check `dep_branches` for agents whose branch differs from a borrower's.) Is `has_more = (count = limit)` safe when the last page is exactly full?
15. **Device apply trust boundary.** `applyServerEntries` re-hashes every pulled entry, checks the link and re-verifies the whole loan chain before commit. Anything the server can still forge that the device accepts (loan/borrower field values, `row_version` games, a `deps` row for another org)?
16. **Branch transfer (debt #2).** Approve the proposed `ledger_select` rewrite through `loans.branch_id`, or propose another. Cost of the correlated subquery on the hot path?
17. **Backoff and outcomes.** 5 s × 2ⁿ ≤ 15 min ±20 %, reset on success; a forced sync ignores backoff. Is "forced on every `online` event" a thundering-herd risk for 500 agents at 9 am? Should 42501 on pull be terminal (debt #18)?

**Loan creation and borrower/loan sync (new in this change)**
18. **`sync_upsert` (SECURITY INVOKER, per-item exception blocks).** Break it: update a loan's terms through `data`
    (only mutable columns should move), replay another tenant's `client_mutation_id`, update with a forged
    `base_version`, insert a loan whose `borrower_id` is in another branch or org, a borrower `deleted_at` used to
    hide a borrower who still has an active loan.
19. **`app.find_mutation` / `app.record_mutation` are SECURITY DEFINER.** Both set `search_path = ''` and check
    membership first; `find_mutation` filters on `user_id = auth.uid()`. Confirm nothing leaks whether another
    user's mutation id exists.
20. **History deps after transfer.** When a loan is in the page, `sync_pull` adds its ledger entries with
    `server_seq <= p_after` to `deps`. Cost for a loan with 1,000 entries pulled on every page that touches it?
    Should deps be limited to loans the caller could not see before (needs debt #3's fingerprint)?
21. **Loan-number clash policy (debt #22).** The second device's loan is renamed `<no>-<4hex>`. Alternatives:
    server-issued numbers (needs connectivity at creation), per-device prefixes (`A-0001`). Pick one.
22. **Role checks on the device mirror RLS** (agents cannot lend; managers only in their branch; agents reverse only
    their own same-day entries). The server is the authority; is a mismatch ever dangerous rather than just a
    rejected push?

**UX review items**
11. Risk reasons are codes (`DAYS_PAST_DUE`, …). Propose agent-facing en/ta wording for each.
12. Reminder templates (en/ta/tanglish, friendly/firm/final) in `nudgeGenerator.ts`. Check tone, legality (no threats or harassment, per RBI recovery-agent guidance) and Tamil grammar.
23. **Collect flow.** Amount pre-filled with the overdue amount or the next installment; one mode tap; the confirm
    button reads "Record ₹120 by UPI"; overpayment asks a second time. Too few taps for a cash business (mis-taps), or
    too many for 80 stops a day?
24. **Reversal.** Inline under the entry, reason ≥ 3 characters, original stays struck through. Should agents need a
    manager's approval instead of a same-day self-reversal?
25. **Loans list order.** Overdue (most days late first), then grace, then on-track, then closed. Is "due today"
    the better first group for an agent's morning?

**Loan Desk Phases 2–3 (new, 2026-12-11; `apps/loan-desk`, see its AUDIT_REPORT.md)**
26. **Three-way Excel merge** (`src/core/merge.js`). Payments merge as `date|paise` multisets against the last
    synced base. Break it: two equal payments on one day where Excel removes one, a sheet renamed (not deleted),
    a loan number changed in Excel, a payment edited (removal plus addition) on both sides.
27. **Write pipeline** (`src/app/20-excel.js` `pushXl`): hash check → build and parse-back verify → backup →
    mtime/size re-check → `createWritable` → read-back hash. Is the window between the re-check and `close()`
    acceptable, given a browser has no file lock?
28. **Reconciliation** (`src/core/integrity.js`). Are any checks missing for a daily-collection book (for example a
    payment after the loan was closed, or a principal changed after payments)?
29. **Collect and Home UX.** Undo toast 10 s; overpay asks (Cancel / Record anyway / Record the balance and close);
    a second payment on the same day asks. "Expected today" is the habit-based estimate in debt #30. Is that the
    right number to call a "target"?


**Loan Desk upgrade pass (new, 2026-12-16; `apps/loan-desk`, AUDIT_REPORT.md §7)**
30. **Offline queue vs write-lock.** When the linked file cannot be written, entries are saved locally and
    counted (`pendingEntries` in `src/core/merge.js`); writing resumes through the normal hash-checked pipeline.
    Recording locks only if browser storage is blocked too. Is queueing the safer choice for a single-device
    book, or should a lapsed link block recording?
31. **Formula escaping** (`formulaSafe` / `fromFormulaSafe` in `src/core/excel.js`). Leading `'` on
    `= + - @ \t \r` and full-width forms; stripped on import. Any bypass (leading spaces, DDE `|`, other Unicode
    look-alikes), or a real name that loses its first character on round trip?
32. **Area aliases** (`src/core/areas.js`). The loose key folds th→t, dh→d, zh→l, ee→i, oo→u, w→v and
    doubled letters. Could it merge two genuinely different Tamil Nadu villages? Only suggestions are made;
    nothing merges without a tap.
33. **PIN.** PBKDF2-SHA256 200k, 16-byte salt, 4–8 digits, 30 s doubling lockout to 15 min, auto-lock 15 min.
    A 4-digit PIN is brute-forceable offline from the stored hash by anyone holding the unlocked device's
    storage. Is that acceptable for a desk lock, or should data at rest be encrypted under the PIN?
34. **Collect UX.** Amount pre-filled with min(usual, balance); Enter records and moves on; settle behind ⋯
    with a summary. Should the pre-fill be the amount needed to catch up instead, for loans that are behind?

**Loan Desk security sweep (new, 2026-12-21; AUDIT_REPORT.md §8)**
35. **Storage** (`src/app/10-base.js` `save`/`loadSaved`). IndexedDB main copy plus localStorage while it fits,
    newest `rev` wins on load, banner only when both fail. Any ordering hole between the sync localStorage
    write and the queued IndexedDB write if the tab is killed mid-save?
36. **One open copy** (`90-boot.js` `oneCopy`). Web Locks `ifAvailable`, `storage`-event fallback. Is blocking the
    second copy (instead of read-only mode) the right call for a collector who opens the PWA twice?
37. **Zip check** (`src/core/excel.js` `checkXlsxBytes`). 20,000 entries, 250 MB unpacked, no ZIP64. Limits sane?
38. **Stale objects across awaits (D8).** Fixed by re-reading by id after each question. Is there a structural fix
    (commitSync mutating loans in place, or a version counter that refuses writes started before a merge)?
39. **PIN length stored** (`sec.len`) so the keypad opens on the last digit. It tells an attacker the length;
    acceptable for a screen lock?
42. **Unlink clears the app** (`src/app/20-excel.js` `clearBook`, `undoClear`; developer's request). One plain copy
    stays in IndexedDB until deleted or replaced; the audit log is never cleared. Is `sameBook`'s 50% rule safe?
41. **Date repair** (`src/core/dates.js` `repairDate`, `excel.js` `payRows`). It changes a payment date, never an
    amount, only when exactly one date fits, and lists it. Is that the right line, or should each need a tap?
40. **Header aliases and positional sheets** (`src/core/excel.js` `headKey`, `looksPositional`, `writeLoan`). Can any
    layout still be misread as a loan, or have a user's own column overwritten on save?
---
