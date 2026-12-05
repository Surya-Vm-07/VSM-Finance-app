# HANDOFF: VSM Finance Android SaaS

> Live state for the Claude Code ⇄ Gemini relay. Claude Code updates this at the end of every session.
> Paste this file into Gemini for review, or run `npm run handoff` and paste `HANDOFF_BUNDLE.md`,
> which adds live test, typecheck and git output.

| | |
|---|---|
| Last updated | 2026-12-05 |
| Branch | `claude/vsm-finance-android-saas-k7otdl` |
| Last reviewed base | `222d220` (handoff docs, loan engine, AI engine) |
| Tests | **203 / 203 passing** (14 files, ~7 s); acceptance project 110 / 110 |
| Typecheck | **clean** (strict, 5 tsconfig projects) |
| Build | `vite build` OK; main bundle ≈ 466 KB (145 KB gzipped) |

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
  - [x] Server RPCs `sync_push` (idempotent by `client_mutation_id`, per-entry status) and `sync_pull` (watermark pages + parent closure), migration 004
  - [x] Production `SyncManager`: push batches, adopt server positions, pull/apply with full chain re-verification, watermark, exponential backoff, coalesced runs
  - [x] `SyncScheduler` wired into `Session`: on unlock, every 60 s, forced on `online` and "Sync now"; stopped before the database closes
  - [x] Security screen sync card (status, refused count, Sync now), en + ta
  - [ ] Ledger visibility after branch transfer (debt #2): blocks sync for transferred loans
  - [ ] Borrower/loan UPSERT push (`app.sync_mutations`); no producer exists yet (debt #5)
  - [ ] UI to resolve FAILED outbox rows (debt #16)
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
- [x] **Tests**: 203 across 4 Vitest projects. Android E2E plan written (TEST_PLAN.md §3), not executed

## 2. Repository tree and key file map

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
  src/app/router.tsx         TanStack code routes (hash history), unlocked layout
  src/app/theme.ts           Light/dark theme preference
  src/cloud/supabase.ts      Supabase client; session persisted in SecureStore; PKCE
  src/cloud/identity.ts      Identity load/save, membership resolve, create org RPC, device registration
  src/db/driver.ts           SqlDriver: single FIFO queue, transactions, tx watchdog, SqlError (VSMxx)
  src/db/fastSqlBackend.ts   fast-sql connection (SQLCipher native / WASM web), cipher_version guard, timeout
  src/db/migrator.ts         Forward-only checksummed migrations
  src/db/migrations/001_local_schema.ts  Device schema + append-only triggers
  src/db/database.ts         openDatabase(key) → driver + ledger repo; destroyDatabaseFiles()
  src/db/repositories/ledgerRepository.ts  recordPayment/reverse/adjust, outstanding, verify, rebaseUnsynced,
                             applyServerEntries (adopt + insert + rebase + full-chain verify, one tx)
  src/sync/protocol.ts       Wire types; entryToWire/wireToEntry; parsePushResults/parsePullPage (strict validation)
  src/sync/transport.ts      SyncTransport interface; SupabaseTransport (rpc sync_push / sync_pull); TransportError
  src/sync/syncManager.ts    Push → pull rounds, backoff, watermark, reports (kv sync.*)
  src/sync/syncScheduler.ts  When to sync: unlock, 60 s interval, online event, Sync now; bounded stop()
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
  test/                      ledgerRepository, vault, i18n, syncScheduler tests; nodeSqliteBackend.ts test engine

supabase/
  migrations/001_initial_schema.sql  Tables, enums, checks, uniques, FKs
  migrations/002_rls_policies.sql    Grants, helper fns, RLS policies, create_organization RPC
  migrations/003_audit_triggers.sql  server_seq, touch, append-only, ledger hash/chain trigger, verify, audit
  migrations/004_sync_rpc.sql        sync_push (idempotent, per-entry status), sync_pull (pages + deps), JSON builders
  tests/supabase-shim.sql            auth schema + roles so migrations run in PGlite
  tests/db.test.ts                   RLS/RBAC/integrity attack suite

tests/                               Cross-package acceptance suites (vitest project "acceptance")
  support/localDevice.ts   Real device migrations + LedgerRepository on node:sqlite (memory or file)
  support/pgServer.ts      Real Supabase migrations in PGlite; as(user), tenants, agents, loans, entry insert
  support/pgTransport.ts   SyncTransport over the real RPCs in PGlite; faults: offline, lose-push-ack; tamperPull
  integration/syncManager.test.ts  13 end-to-end sync cases (device node:sqlite ↔ server PGlite)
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
- **app:** `org_sync_counters`, `sync_mutations` (not yet written by any code path; reserved for borrower/loan UPSERT).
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
2. **Branch transfer breaks sync for the moved loan (HIGH).** `ledger_select` is keyed on the ledger row's own `branch_id`, which is immutable. After a loan moves branch, the new branch's agents see the loan and its new entries but not its history, so the pulled chain starts mid-way, the link check fails and every sync ends `INTEGRITY`. Fix: key ledger visibility on the loan's current branch (`exists (select 1 from loans l where l.id = loan_id and app.can_see_branch(l.org_id, l.branch_id))`), plus an RLS test. *(Resolved: the old #2 "no production SyncManager".)*
3. **Watermark does not reset when access changes.** A user added to a branch (or promoted) keeps their watermark, so rows older than it in the newly visible branch never arrive. Fix: store the membership fingerprint (role + branch) next to the watermark in `sync_state` and restart from 0 when it changes; pulls are idempotent. *(Resolved: the old #3 "rebase without pull leaves an index gap"; `applyServerEntries` fills it.)*
4. **Repayment method is not persisted.** `loanEngine` supports FLAT and INTEREST_ONLY, but the `loans` table has no `repayment_method` column on either side. Migration 004 is needed (device migration 002 plus server 004), defaulting to FLAT.
5. **No loan/borrower repositories, creation flow or UI.** Tests seed loans with direct SQL. Consequence for sync: borrower/loan rows are pulled but never pushed; the outbox's `UPSERT` op and `app.sync_mutations` have no producer.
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
21. **`npm audit`: 1 high in `tar@7` (dev only, through `@capacitor/cli@8`, which requires `tar ^7`).** The advisories cover malicious archives; the CLI only unpacks its own bundled Android templates, and nothing from `tar` ships in the app. The fix needs `tar ≥ 8.0.2`, so either Capacitor 9 (a major upgrade against the stack pin) or an untested `overrides` entry. Decide in Step 6, when `cap add android` first runs. (`minimatch` low was fixed by `npm audit fix`.)

## 5. Gemini review request block

Copy everything between the lines into Gemini.

---

**Role:** You are Principal Architect, Security Auditor and UX Reviewer for VSM Finance. It is an
offline-first Android micro-finance collection app (React 19 + Capacitor 8 + SQLCipher on the device,
Supabase Postgres with RLS on the server). Review the change below. Answer each numbered item with
**Verdict (OK / Change / Block)**, the reason, and the concrete fix. Do not restate the context.

**Change under review:** `222d220..HEAD` on `claude/vsm-finance-android-saas-k7otdl` (production sync engine)

```text
 ARCHITECTURE.md                                    |  49 +--
 CHANGELOG_AI.md                                    |  41 +++
 HANDOFF.md                                         | 133 +++++---
 SECURITY.md                                        |   5 +-
 TEST_PLAN.md                                       |  19 +-
 apps/mobile/src/app/App.tsx                        |  11 +
 apps/mobile/src/app/session.ts                     |  68 +++-
 .../mobile/src/db/repositories/ledgerRepository.ts | 189 +++++++++--
 apps/mobile/src/i18n/en.json                       |  10 +
 apps/mobile/src/i18n/ta.json                       |  10 +
 apps/mobile/src/screens/SecurityScreen.tsx         |  57 ++++
 apps/mobile/src/sync/protocol.ts                   | 231 +++++++++++++
 apps/mobile/src/sync/syncManager.ts                | 370 +++++++++++++++++++++
 apps/mobile/src/sync/syncScheduler.ts              | 110 ++++++
 apps/mobile/src/sync/transport.ts                  |  31 ++
 apps/mobile/test/syncScheduler.test.ts             | 126 +++++++
 supabase/migrations/004_sync_rpc.sql               | 232 +++++++++++++
 supabase/tests/db.test.ts                          |   2 +-
 tests/integration/syncManager.test.ts              | 283 ++++++++++++++++
 tests/support/pgTransport.ts                       |  40 +++
 20 files changed, 1911 insertions(+), 106 deletions(-)
```
*(HANDOFF.md's own line count is from just before this block was filled in; `npm run handoff` prints the live stat.)*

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

**UX review items**
11. Risk reasons are codes (`DAYS_PAST_DUE`, …). Propose agent-facing en/ta wording for each.
12. Reminder templates (en/ta/tanglish, friendly/firm/final) in `nudgeGenerator.ts`. Check tone, legality (no threats or harassment, per RBI recovery-agent guidance) and Tamil grammar.

---
