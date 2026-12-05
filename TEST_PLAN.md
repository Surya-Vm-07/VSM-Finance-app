# Test plan

Rule: tests run against **real engines**. Local migrations run on `node:sqlite` (the same SQLite dialect
and triggers as SQLCipher), and the server migrations run in **PGlite** (PostgreSQL in WASM). The database
is never mocked. Every security claim has a test that tries to break it.

```bash
npm run typecheck && npm test
```

```bash
npm run test:acceptance
```

## 1. Inventory (236 tests, all passing at the time of writing)

| Project | File | Tests | Covers |
|---|---|---|---|
| shared | `packages/shared/test/money.test.ts` | 20 | parse/format paise, `mulDiv` rounding, `allocate`, overflow guards |
| shared | `packages/shared/test/time.test.ts` | 6 | IsoDate math, month clamping, Sunday counting, loose date parsing |
| shared | `packages/shared/test/ledger.test.ts` | 8 | canonical string, escaping, chain verification |
| mobile | `apps/mobile/test/ledgerRepository.test.ts` | 14 | migrations, chain, 25-way concurrency, RBAC, reversals, rebase |
| mobile | `apps/mobile/test/loanRepository.test.ts` | 19 | planLoan exactness and refusals, create atomicity (no orphan borrower), input cleaning, role rules, cross-org probes, list order, `collectedOn` ignores reversed and foreign money |
| mobile | `apps/mobile/test/vault.test.ts` | 14 | key slots, lockout, wipe, biometric invalidation |
| mobile | `apps/mobile/test/i18n.test.ts` | 3 | en/ta key parity, placeholder parity |
| mobile | `apps/mobile/test/syncScheduler.test.ts` | 6 | when sync runs (unlock, tick, online, Sync now); stop() waits, bounded by grace |
| supabase | `supabase/tests/db.test.ts` | 22 | RLS, RBAC, hash re-derivation, VSM01–05, audit, cross-tenant probe |
| acceptance | `tests/unit/loanEngine.test.ts` | 21 | schedules, drift, DPD/grace, allocation, passbook vs repository |
| acceptance | `tests/unit/ledgerHashChain.test.ts` | 9 | append-only, compensating reversal, tamper detection |
| acceptance | `tests/unit/syncOutbox.test.ts` | 7 | outbox persistence and atomicity, idempotency, conflict rebase, watermark |
| acceptance | `tests/integration/syncManager.test.ts` | 13 | production SyncManager against the real RPCs: push, pull, lost ack, backoff, refusal, convergence, tamper |
| acceptance | `tests/integration/serverUpsert.test.ts` | 8 | `sync_upsert`: insert, DUPLICATE replay, agent refused, stale version → CONFLICT, terms immutable, cross-tenant replay, malformed items isolated, branch-transfer visibility + history deps |
| acceptance | `tests/integration/loanSync.test.ts` | 6 | phone → server → fresh phone (identical position and chain), lost ack, loan-number clash renumbering, revoked device, agent cannot lend, transfer then collect in the new branch |
| acceptance | `tests/unit/aiEngine.test.ts` | 49 | risk ranking, nudges and PII, copilot guard (40 injection cases), scoped execution |
| acceptance | `tests/security/rlsAndAuth.test.ts` | 11 | lockout escalation, tenant isolation (server and device), VSM02, append-only |

### Browser flow (manual script, not in CI)
Playwright against `vite dev` and `vite preview` at 390 px and 1100 px, en and ta: first-run sign-in → PIN →
New loan (preview line checked) → create → collect ₹120 by UPI → ₹50,000 asks for overpayment confirmation →
reverse with a reason → list → search miss. Pass criteria: every step, zero console errors or warnings, no
horizontal overflow. Turning this into a committed e2e suite is open.

## 2. Unit and integration cases

### Loan engine (`tests/unit/loanEngine.test.ts`)
- 300 seeded random loans (100–1200 installments): Σprincipal = P, Σinterest = I, and Σ = P+I exactly; amounts differ by at most 1 paisa.
- A float-trap control proves naive rupee math drifts while the engine stays exact.
- Daily: no Sunday dues when skipping; 100 collection days span 116 calendar days.
- Weekly: 104 weeks. Monthly: 31 Jan → 28 Feb → 31 Mar, and 29 Feb in leap years (anchored, no slide).
- Interest-only: principal only in the last installment. Bullet: exactly one installment.
- Fixed installment (prototype card): the last installment absorbs the remainder; installments that are too large or too small are rejected.
- Allocation:
  - interest before principal;
  - oldest installment first;
  - conservation of money across 200 random payment sets;
  - penalties first, waivers counted, reversed payments ignored.
- DPD:
  - due today is not late;
  - status moves CURRENT → GRACE → OVERDUE across a Sunday;
  - a partial payment keeps the arrears;
  - payments after `asOf` are ignored;
  - a reversal re-opens arrears;
  - overpayment closes the loan and becomes an advance.
- Passbook: 150 entries with exact running balance and `reversed` flags; the final balance equals `LedgerRepository.outstanding()` and `loanPosition().outstandingMinor`.

### Ledger hash chain (`tests/unit/ledgerHashChain.test.ts`)
- Genesis linkage. Every hash is recomputed. The canonical string is v1 with 21 fields and includes kind and direction.
- UPDATE of amount or collector → VSM03; DELETE → VSM03; a synced row is fully frozen.
- REVERSAL: the original rows stay byte-identical, the balance is restored, there is one reversal per parent, and a reversal cannot be reversed.
- Tamper:
  - +1 paisa in memory at index 0, 7 or 19 → `ENTRY_HASH_MISMATCH` at exactly that index.
  - On-disk edit after dropping the triggers → detected.
  - Re-hashing the forged row → `PREV_HASH_MISMATCH` at the next link.
  - A deleted row → `INDEX_GAP`.

### Sync outbox (`tests/unit/syncOutbox.test.ts`)
- File-backed DB: close and reopen keeps the outbox order and the chain.
- A refused payment leaves neither an entry nor an outbox row. `client_mutation_id` is unique in the outbox.
- Push: the server accepts the device hashes; `server_seq` follows commit order; `app.verify_loan_chain` returns ok.
- Lost acknowledgement: the replay gets VSM01, the loop reconciles it as already applied, and no duplicate appears. A naive rebase-and-resend gets 23505.
- Two phones fork offline: the second rebases once, both converge, and the entry content is unchanged.
- Watermark pull returns only newer rows.

### Sync engine (`tests/integration/syncManager.test.ts`; device node:sqlite ↔ server PGlite through `PgTransport`)
- Push marks the outbox DONE and stores the server's index, hashes and `server_seq`; batches of N; concurrent `sync()` calls share one run.
- A fresh phone bootstraps a whole org in pages of 2 after a loan was edited after its entries (the `deps` closure keeps every FK satisfied).
- An agent pulls only rows RLS shows them; a pull for a foreign org is 42501.
- **Lost ack:** the retry comes back `DUPLICATE`, nothing is re-chained or doubled. Mutation-tested: disabling the server lookup fails this test.
- Lost ack, then another phone writes first: the pull adopts our entries at the server positions and re-chains.
- Offline: backoff 5 s → 10 s → 20 s → 40 s … capped at 15 min; unforced runs are DEFERRED; success resets.
- A revoked device's entry becomes FAILED `42501: forbidden` and blocks only its own loan.
- Two phones collect offline on one loan: both end with the identical, verified chain.
- A pulled entry with one altered amount → INTEGRITY, nothing from that page commits, watermark unchanged.
- Rows of another org, and a malformed `max_seq`, → INTEGRITY.

### AI engine (`tests/unit/aiEngine.test.ts`)
- The risk order of six archetypes is fixed and stable under shuffling. Reasons sum to the score, the score stays within 0–100, and caps are respected. Closed loans rank last; ties break by loan id.
- Features derived from the loan engine give the exact score.
- Nudges:
  - the exact English text;
  - Tamil script with `நாட்களாக`;
  - Tanglish;
  - tone chosen by band and DPD;
  - phone, Aadhaar, PAN, e-mail, URL, markup and bidi characters stripped;
  - fallback names;
  - zero amount refused;
  - wa.me link encoding.
- Copilot: 6 accepted queries (including `;` and `--` inside string literals) and 32 rejected attack strings, each with its exact reason code. Execution on a two-tenant database shows org A never sees org B's rows; the org id is bound, never interpolated.

### Security (`tests/security/rlsAndAuth.test.ts`)
- Lockout table for 15 failures. Clock rollback. The correct PIN is refused while locked. A wipe destroys both slots. A deleted counter is not refunded.
- RLS:
  - tenant B reads only its own rows from 7 tables;
  - a foreign insert gets a flat 42501 with no head hash;
  - a foreign UPDATE affects 0 rows;
  - B cannot insert itself as A's owner;
  - an agent cannot post an ADJUSTMENT or collect in another name;
  - a forged hash gets VSM02;
  - the database admin cannot edit the ledger.
- Device: the repository returns LOAN_NOT_FOUND for another org's loan.

## 3. Android E2E plan (Step 6; runs on a physical device and an API 36 emulator)

| ID | Case | Pass criterion |
|---|---|---|
| A1 | Fresh install → sign in → create org → set PIN + biometric | Lands unlocked; Security screen shows "SQLCipher" and "hardware-backed" |
| A2 | `adb pull` the DB | `sqlite3` reports "file is not a database" |
| A3 | Screenshot / screen record / recent apps | Black frame / blank thumbnail (FLAG_SECURE) |
| A4 | `adb backup` | Archive contains no app data |
| A5 | mitmproxy with a user CA | TLS failure; no request bodies captured |
| A6 | 5, 10 and 15 wrong PINs | 30 s, 5 min, then wipe and back to sign-in |
| A7 | New fingerprint enrolled | Biometric unlock refused, slot removed, PIN still works |
| A8 | Background 2 min 5 s | PIN required on return |
| A9 | Airplane mode: collect 20 payments, kill the app, relaunch, reconnect | All 20 on the server, chain verified, outbox empty |
| A10 | Two phones collect on the same loan offline | Both sets on the server, chain verified on both after pull |
| A11 | Tamil UI and TalkBack across all screens | No truncation; every control has a label; touch targets ≥ 48 dp |
| A12 | Cold start time on a low-end device (2 GB RAM) | Under 2.5 s to the lock screen |

## 4. Gaps (tracked in HANDOFF.md)
- Sync after a branch transfer is not tested because it fails today (HANDOFF debt #2). Add the test with the RLS fix.
- No test for watermark reset on membership change (debt #3); the feature does not exist yet.
- The browser smoke flow (sign-in → PIN → lock → unlock → Verify) is run by hand with Playwright, on **both** `vite dev` and `vite preview`; it is not in CI. A dev-only startup bug slipped through because only `preview` was checked.
- No UI tests for the Step 5 screens (they don't exist yet). Plan: Playwright against `vite preview` with the production CSP, reusing the Step 2 e2e harness.
- There is no Excel import/export yet, so no tests for it.
