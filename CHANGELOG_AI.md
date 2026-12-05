# CHANGELOG_AI

Newest first. One entry per AI working session. Each entry covers what changed, why, how it was verified,
and anything left open. Gemini review outcomes are recorded here too, prefixed **Review:**.

---

## 2026-12-05 · Claude Code · Production sync engine (push, pull, retry), wired into the app

**Asked:** "proceed": build the real sync engine on my defaults while Gemini's answers are pending.
Defaults taken: **Q1 → server-side idempotency** (the RPC checks `client_mutation_id` first); **Q3 → keep the
charges-first waterfall** (no engine change).

**Added**
- `supabase/migrations/004_sync_rpc.sql`:
  - `sync_push(jsonb)`: ≤200 entries; per-entry APPLIED / DUPLICATE / CONFLICT / SKIPPED / REJECTED; idempotency lookup before insert; server-owned columns stripped; 42501 reported as "forbidden" only.
  - `sync_pull(org, after, limit)`: watermark pages across branches, borrowers, loans and ledger, plus a `deps` closure for parents beyond the page.
  - Both SECURITY INVOKER (RLS and the ledger trigger apply unchanged); execute granted to `authenticated` only.
- Device `ledgerRepository`: `applyServerEntries` (park unsynced tail, adopt own entries at server positions,
  insert foreign entries with hash + link checks, rebase the tail, verify the whole loan chain, all in one tx),
  two-pass `rebaseTx`, `getByIds`, `SyncIntegrityError`.
- `apps/mobile/src/sync/`: `protocol.ts` (strict wire validation), `transport.ts` (`SupabaseTransport`),
  `syncManager.ts` (rounds, backoff 5 s × 2ⁿ ≤ 15 min ±20 %, watermark, reports), `syncScheduler.ts`
  (unlock, 60 s, `online`, Sync now; bounded `stop()`).
- `Session`: starts sync after unlock for cloud identities, stops it before every DB close (lock, wipe); double-lock guard.
- Security screen: sync card (status line, refused count, Sync now). 10 new keys in `en.json` and `ta.json`.
- `App`: sync reports invalidate status queries always, data queries only when rows moved.
- Tests: `tests/integration/syncManager.test.ts` (13, real migrations on both ends via `tests/support/pgTransport.ts`
  with offline / lost-ack / tamper faults) and `apps/mobile/test/syncScheduler.test.ts` (6).

**Found while building**
- **Branch transfer breaks sync (new debt #2, HIGH).** `ledger_select` keys on the entry's own immutable `branch_id`,
  so the new branch sees a loan without its history and the device's link check stops every sync with INTEGRITY.
- **Watermark must reset on access change (debt #3).**
- **Pulled entries are unsigned (debt #20).** Re-hashing catches corruption and edits to held entries, not a forged
  self-consistent chain. Recorded as threat T13 with its limit stated.
- The full-chain check first lived in the manager; moved into `applyServerEntries` so push adoptions are verified too.
- `driver.close()` queues behind an open transaction, so a lock mid-sync never leaves a half-applied page.

**Verified:** `npm run typecheck` clean. `npm test` **203/203** (184 + 13 + 6). `npm run test:acceptance` 110/110.
`vite build` OK (466 KB, 145 KB gzipped). Mutation test: replacing the idempotency lookup with `where false` makes the
lost-ack test fail; restored, byte-identical.

**Resolved debt:** old #2 (no production SyncManager), old #3 (index gap after rebase without pull).
**Open:** debt #2, #3, #5 (borrower/loan push), #16 (FAILED-row UI), #17, #18, #19, #20; Gemini items 13–17.

**Follow-up (same day):** `npm audit fix` bumped `minimatch` 11.0.9 → 11.0.10 (low). The high `tar@7` advisory stays; it is pinned by `@capacitor/cli@8` (debt #21). Tests 203/203.

**Bug fix (reported by the developer, `npm run dev` on macOS):** the browser preview died after PIN setup with
`sqlite3Worker1Promiser.v2 is not a function`. The fast-sql promiser patch in `vite.config.ts` only ever ran in
`vite build`: in dev, (1) esbuild pre-bundled `@capgo/capacitor-fast-sql`, skipping plugin transforms, and (2) the
module id carries `?v=<hash>`, which the file regex rejected. Fixed both (exclude from `optimizeDeps`; regex accepts a
query). Earlier e2e runs used `vite preview`, so dev mode was never exercised. Verified in headless Chromium on both
`vite dev` and `vite preview`: local sign-in → PIN setup → Security screen → lock → unlock → Verify, zero console errors.

**Bug fix, round 2 (the developer still saw the error on macOS / Opera GX after the config fix):** a fix that depends
on Vite's transform pipeline and cache state is fragile. Added `apps/mobile/src/db/sqliteWasmCompat.ts`, loaded only on
the browser target before `FastSQL.connect`: it gives the exported promiser a `.v2` pointing at itself, at runtime, so
it works pre-bundled or not, in any cache state. `@sqlite.org/sqlite-wasm` is now an explicit dependency (pinned to the
version fast-sql pins). Proven with the Vite plugin **and** the `optimizeDeps` exclude both removed.
Also found: a first run that crashed after the PIN was saved never ran first-open setup (org kv, local `Main` branch),
because setup ran only when `firstRun`. `bootstrapLocalData` now runs on every open and is a no-op once
`identity.org_id` exists; a resumed setup is audited as `vault.provisioned.resumed`. Verified the developer's exact
path in one persistent Chromium profile: broken build → set PIN → crash; fixed build → reload → PIN → Security → Verify.

---

## 2026-12-05 · Claude Code · Handoff ecosystem, loan engine, AI engine, acceptance suites

**Asked:** set up the Claude ⇄ Gemini handoff (`CLAUDE.md`, `HANDOFF.md`, `ARCHITECTURE.md`, `SECURITY.md`,
`TEST_PLAN.md`, `scripts/generate-handoff.sh`) and runnable Vitest suites in `tests/` for the loan engine, hash chain,
sync outbox, AI engine and RLS/auth.

**Scope decision:** the requested `loanEngine` and `aiEngine` suites test modules that did not exist yet.
Skipped or `todo` tests would break the zero-placeholder rule, so I built the **pure** modules they test.
No UI, DB schema or native changes were made.

**Added**
- `packages/shared/src/loanEngine.ts`:
  - schedules for DAILY, WEEKLY, MONTHLY and BULLET, each FLAT or INTEREST_ONLY; fixed-installment cards; cumulative interest split
  - waterfall allocation, `loanPosition` (DPD, grace, overdue, next due, status) and `buildPassbook`
- `packages/ai-engine` (`@vsm/ai-engine`):
  - `riskScorer`: deterministic and explainable
  - `nudgeGenerator`: en/ta/tanglish, with PII redaction
  - `copilotGuard`: lexer allowlist and org-scoped CTE wrapper
- `tests/` acceptance project (97 tests) with `support/localDevice.ts` (real device migrations on node:sqlite) and
  `support/pgServer.ts` (real Supabase migrations in PGlite).
- Docs: `CLAUDE.md`, `HANDOFF.md`, `ARCHITECTURE.md`, `SECURITY.md`, `TEST_PLAN.md`, this file.
- `scripts/generate-handoff.sh` and `npm run handoff`, which write `HANDOFF_BUNDLE.md` (gitignored).
- npm scripts `test:acceptance` and `handoff`. Typecheck now covers `packages/ai-engine` and `tests/`.

**Found while testing**
- **The lost-ack replay surfaces as VSM01, not a unique violation.** The chain trigger runs before the unique index.
  A client that rebases on every VSM01 would re-send an already-applied entry; the `(org_id, client_mutation_id)`
  unique key stops the duplicate, as a test proves. The rule is documented in HANDOFF debt #2 and raised for review (Q1).
- **The first risk weights let two reversals outrank eight overdue installments.** I rebalanced them: DPD 42, reversals 8 (3 points each).
- **A closed loan with stale DPD beat a perfect payer on tie-break.** Closed loans now rank last.
- **Receipt-number collisions** are possible across devices sharing the last 4 hex digits of their id (debt #6). Not fixed; it is a review item.

**Verified:** `npm run typecheck` is clean. `npm test` passes 184/184: 87 existing tests plus 97 new.

**Open:** see HANDOFF.md §4 (15 items) and the review questions in §5.

---

## 2026-11-29 · Claude Code · Steps 1–2: scaffolding, database and security layer (`f52a497`)

**Added**
- Monorepo (`apps/mobile`, `packages/shared`, `supabase/`).
- Strict TS, Vite 8, Tailwind v4, Capacitor 8 config, CSP, self-hosted fonts, en/ta i18n.
- Server:
  - migrations 001–003 (schema; RLS and RBAC; hash-chain, audit and append-only triggers)
  - the `create_organization` RPC
  - 22 PGlite attack tests
- Device:
  - SQLCipher driver with the cipher_version guard
  - checksummed migrator, append-only local schema
  - ledger repository (hash chain, receipts, outbox, rebase)
  - vault (PIN plus biometric slots, lockout, wipe), auto-lock
  - sign-in, org, PIN and lock screens, and the Security screen

**Fixed during the session**
- **Cross-tenant leak.** The ledger BEFORE trigger ran before RLS and returned the chain head to another tenant. It now authorises first and returns a flat 42501.
- **Driver error types.** The driver wrapped domain errors, losing their codes.
- **Concurrent calls.** The driver rejected calls made while a transaction was open; they now queue, with a watchdog.
- **PinPad.** It could double-submit under StrictMode.
- **sqlite-wasm `.v2` API mismatch.** Patched with a Vite transform.
- **Hashed wasm and OPFS proxy names** broke the browser DB; the names are now fixed.
- **`frame-ancestors`** was ignored in the meta CSP; removed.

**Verified:**
- 87/87 tests and a clean typecheck.
- A 17-check headless browser run on the production build with the production CSP.
- WCAG AA contrast passes for all tokens.
