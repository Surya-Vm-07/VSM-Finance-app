# CHANGELOG_AI

Newest first. One entry per AI working session. Each entry covers what changed, why, how it was verified,
and anything left open. Gemini review outcomes are recorded here too, prefixed **Review:**.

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
