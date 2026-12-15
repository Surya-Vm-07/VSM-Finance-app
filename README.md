# VSM Finance

Offline-first, multi-tenant micro-finance collection app for Android
(React 19 + TypeScript + Vite + Tailwind v4 + Capacitor 8, Supabase/PostgreSQL backend,
SQLCipher on device).

> **Use the app now:** the Loan Desk, the offline collection app in use today, is at
> **<https://surya-vm-07.github.io/VSM-Finance-app/>**. Open it in Chrome on Android and choose **Add to Home screen**. Loans stay on the
> phone; the site holds only the app. Details: [apps/loan-desk/README.md](apps/loan-desk/README.md).

> **Build status:** Steps 1–2 of 6 are complete (scaffolding, database & security layer), plus the pure
> loan engine and AI engine. Sync manager, Excel, collection screens and the Android project follow.
> Live state: [HANDOFF.md](HANDOFF.md) · rules for agents: [CLAUDE.md](CLAUDE.md) ·
> [ARCHITECTURE.md](ARCHITECTURE.md) · [SECURITY.md](SECURITY.md) · [TEST_PLAN.md](TEST_PLAN.md)

## Layout

```
apps/mobile/        React app + Capacitor shell
  src/db/           SQLCipher driver, migrations, hash-chained ledger repository
  src/security/     Vault (Keystore + PIN slots), lockout policy, auto-lock
  src/platform/     Android Keystore / biometric secure store, device identity
  src/cloud/        Supabase client (session in Keystore), identity & onboarding
  src/screens/      Sign-in, create org, PIN setup, lock, security & integrity
packages/shared/    Integer money, dates, UUIDv7, ledger hash chain (shared with SQL), loan engine
packages/ai-engine/ Risk scorer, reminder generator (en/ta/tanglish), copilot SQL guardrail
supabase/
  migrations/       001 schema · 002 RLS · 003 integrity/audit triggers
  tests/            Migrations run in PGlite (real Postgres in WASM) and attacked
tests/              Cross-package acceptance suites (device DB + PGlite server + engines)
scripts/            generate-handoff.sh → HANDOFF_BUNDLE.md for external review
```

## Run it

```bash
npm install
```

```bash
npm test
```

```bash
npm run typecheck
```

```bash
npm run dev
```

`npm run dev` opens the app in a desktop browser at http://localhost:5173. Without
Supabase settings it runs in **single-device mode**. The browser preview is labelled
"not hardware-encrypted": real encryption needs the Android build (SQLCipher + Keystore).

To connect a backend, copy `apps/mobile/.env.example` to `apps/mobile/.env` and fill in
your project URL and anon key, then apply the migrations to your Supabase project:

```bash
npx supabase link --project-ref <your-project-ref>
```

```bash
npx supabase db push
```

## Security model (implemented)

| Layer | Control |
|---|---|
| Data at rest | SQLCipher (AES-256) with a random 256-bit key; open refuses to continue if `PRAGMA cipher_version` is empty |
| Key storage | Two slots: biometric (Keystore key, Class 3, invalidated on new enrolment) and PIN (PBKDF2-SHA256 600k → AES-GCM, then wrapped again by Keystore) |
| Brute force | 5 wrong PINs → 30 s, 10 → 5 min, 15 → keys destroyed, DB deleted, cloud re-auth. The attempt is counted *before* verification |
| Auto-lock | On cold start and after 2 min in background; DB closed and query cache purged on lock |
| Ledger | Append-only on device and server (triggers refuse UPDATE/DELETE/TRUNCATE for every role). Corrections are REVERSAL/ADJUSTMENT entries |
| Integrity | Per-loan SHA-256 hash chain over every immutable field; the server re-derives each hash on insert and rejects mismatches |
| Tenancy | RLS on every table by `org_id` + branch; RBAC for OWNER / BRANCH_MANAGER / COLLECTION_AGENT; revoked devices cannot write |
| Web | Strict CSP (no inline script, no eval), fonts self-hosted, no `dangerouslySetInnerHTML` |

Ledger hash input (`vsm-ledger-v1`), identical in `packages/shared/src/ledger.ts` and
`app.ledger_canonical()`:

```
v1 | org | branch | loan | id | chain_index | kind | direction | amount | principal | interest |
mode | value_date | occurred_at | parent | reason | receipt_no | collector | device | mutation_id | prev_hash
```

This is a superset of `org|loan|amount|timestamp|prev_hash`: without `kind` and `direction` in the
hash, a payment could be relabelled as a reversal and still verify.
