# CLAUDE.md: operating rules for agents in this repository

VSM Finance is an offline-first, multi-tenant micro-finance **daily-collection** app for Android.
Field agents collect cash and UPI payments door to door. Every rupee is recorded on the phone in an
encrypted, hash-chained ledger and synced to a multi-tenant Postgres backend.

Two AIs work on this repo:
- **Claude Code** builds and tests.
- **Gemini** reviews as Principal Architect, Security Auditor and UX Reviewer.

The developer relays between them through `HANDOFF.md`. Treat it as the source of truth for project state.

## Stack (pinned; do not upgrade majors without a reason in CHANGELOG_AI.md)

| Layer | Choice |
|---|---|
| UI | React 19, TypeScript ~5.9 strict, Vite 8, Tailwind v4 (`@tailwindcss/vite`), TanStack Router + Query |
| Shell | Capacitor 8, Android API 36, `androidScheme: 'https'` |
| Device DB | SQLCipher through `@capgo/capacitor-fast-sql` (Android); SQLite WASM in the browser for dev only (**unencrypted**, labelled in UI) |
| Device keys | `@capgo/capacitor-native-biometric` → Android Keystore (StrongBox when present) |
| Backend | Supabase / PostgreSQL 15+, RLS on every table, SQL in `supabase/migrations` |
| Shared logic | `packages/shared` (money, dates, ids, ledger hash, loan engine) |
| AI | `packages/ai-engine` (risk scorer, nudge generator, copilot SQL guardrail) |
| Tests | Vitest 5 projects: `shared`, `mobile`, `supabase` (PGlite), `acceptance` (`tests/`) |

## Commands

```bash
npm install
```

```bash
npm run typecheck && npm test
```

```bash
npm run test:acceptance
```

```bash
npm run dev
```

```bash
npm run handoff
```

`npm run handoff` writes `HANDOFF_BUNDLE.md` (gitignored) for the reviewer.

## Non-negotiable engineering invariants

1. **Money is integer paise.** Use the branded `Minor` type and the helpers in `packages/shared/src/money.ts`:
   `add`, `sub`, `mulDiv`, `allocate`, `parseMajor`, `formatMinor`.
   - Never do arithmetic on JS floats.
   - Never multiply rupees by 100.
   - Splits use `allocate` or the cumulative `mulDiv` method, so the parts always sum exactly.
   - `decimal.js` is not a dependency and must not be added for currency.
2. **The ledger is append-only.**
   - Corrections are new `REVERSAL` or `ADJUSTMENT` entries. Never `UPDATE` or `DELETE` a ledger row.
   - Triggers refuse both on the device (`VSM03`) and on the server, for every role, the owner included.
   - The only exception is a not-yet-synced row on the device: `chain_index`, `prev_hash`, `entry_hash`, `server_seq` and `synced_at` may move during rebase.
3. **The hash chain format is frozen.**
   - `vsm-ledger-v1` (21 fields) is byte-identical in `packages/shared/src/ledger.ts` and `app.ledger_canonical()` in SQL.
   - Changing either side means a new version string, a migration and tests on both sides.
4. **Every query is tenant-scoped.**
   - Server: RLS by `org_id` plus branch, with roles OWNER, BRANCH_MANAGER and COLLECTION_AGENT. No table is left without a policy.
   - Device: repositories always filter by `ctx.orgId`.
   - Copilot SQL runs only through `scopeCopilotSql`.
   - SECURITY DEFINER functions set `search_path = ''` and **authorise before** they read or return anything (see the cross-tenant leak fix in CHANGELOG_AI.md).
5. **Never weaken device security:**
   - SQLCipher, enforced by checking `PRAGMA cipher_version`
   - the Keystore-wrapped data key
   - PBKDF2 600k for the PIN slot
   - the lockout policy: 5 failures → 30 s, 10 → 5 min, 15 → wipe
   - auto-lock after 2 minutes
   - `FLAG_SECURE`, `allowBackup="false"` and `network_security_config` (Step 6)
   - the strict CSP in `apps/mobile/index.html`: no inline script, no `unsafe-eval`, no remote fonts
   - no `dangerouslySetInnerHTML`
6. **Zero placeholders.**
   - No `TODO`, stub, mock or fake data in shipped code.
   - If something cannot be finished, it does not ship. It goes in HANDOFF.md → Known bugs and debt.
7. **Untrusted input is cleaned at the boundary.** Use `cleanLine` and `cleanMultiline` for text, `normalisePhone` for phone numbers and `neutraliseFormula` for Excel export. Model output (copilot SQL) counts as untrusted input.

## Conventions

- **SQL error codes.**
  - VSM01: chain conflict (detail JSON gives the expected index and head).
  - VSM02: hash mismatch.
  - VSM03: append-only violation.
  - VSM04: invalid entry.
  - VSM05: forbidden.
  - 42501: RLS or authorisation failure. It must never carry tenant data in detail.
- **Dates and times.**
  - Business dates are `IsoDate` strings, computed with UTC arithmetic and never via local `Date`.
  - Instants are ms-precision `IsoTimestamp` values ending in `Z`.
  - The org's time zone defaults to Asia/Kolkata.
- **IDs** are UUIDv7.
- **Device SQL** goes through `SqlDriver`. Inside `transaction(fn)`, use only the `tx` executor it passes in. Using the root driver inside a transaction deadlocks, and a 15 s watchdog then throws `TX_MISUSE`.
- **Android migrations**: `execSQL` runs one statement at a time, so a migration is an array of statements. Migrations are forward-only and checksummed.
- **i18n**: every user-facing string has a key in both `en.json` and `ta.json`. The compiler enforces parity.
- **Tests**:
  - Attack the code: tamper, race, cross-tenant probe.
  - The node:sqlite and PGlite backends run the real migrations. Never mock the database.

## Mandatory session workflow

1. **Start**: read `HANDOFF.md` (state, debt, open review items) and the newest entry in `CHANGELOG_AI.md`. If Gemini review findings were pasted in, triage them first.
2. **Work**: smallest vertical slice, tests first or alongside. Keep the scope to the task. Log any scope change.
3. **Before calling anything complete**, run:
   ```bash
   npm run typecheck && npm test
   ```
   Both must pass. Report failures as failures, with output.
4. **End of session, before stopping**:
   - Update `HANDOFF.md`: status checklist, file map, schema and contracts, known bugs, and the Gemini review block.
   - Append an entry to `CHANGELOG_AI.md`.
   - Run `npm run handoff` to refresh the bundle.
5. **Git**: commit on the session's assigned feature branch. Never push to `main` or open a PR unless the developer asks.
