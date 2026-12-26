# CHANGELOG_AI

Newest first. One entry per AI working session. Each entry covers what changed, why, how it was verified,
and anything left open. Gemini review outcomes are recorded here too, prefixed **Review:**.

---

## 2026-12-26 (4) · Claude Code · Loan Desk: Sync now asks for permission, the app updates itself

**Asked:** screenshot of "Failed to execute 'getFile'" after Sync now, still on the previous version.

**Done** (E11–E12 in AUDIT_REPORT.md §8.2)
- Sync now asks for file permission when it has lapsed; a refusal is explained in plain words.
- The service worker no longer stores the old page as the new version; the app reloads itself on open or offers Update now.

**Verified:** typecheck; `npm test` 328/328; acceptance 124/124; e2e with a cached-host update test that fails on the old
service worker.

---

## 2026-12-26 (3) · Claude Code · Loan Desk: unlink clears, one book at a time, permission by itself

**Asked:** no trouble with reconnect and link; unlinking should clear all data, and a new sheet should then fill the app.
The developer confirmed all 240 loans show after linking the current file.

**Done** (E9–E10 in AUDIT_REPORT.md §8.2)
- Unlink clears the app after a question, offers to save waiting entries first, keeps one copy with Bring back / Delete.
- A different book replaces the loans instead of merging by number; a newer copy of the same book updates with no question.
- The first click after opening asks for file permission by itself. A moved or renamed file gets a clear message.

**Verified:** typecheck; `npm test` 328/328; acceptance 124/124; e2e with a new part using real browser file handles.
Not tested in Opera GX, the developer's browser.

---

## 2026-12-26 (2) · Claude Code · Loan Desk: fitted to the developer's real workbook

**Asked:** loans after 326 still missing; the developer sent the workbook and asked to fit the app to it.

**Found:** the app (previous version included) reads all 240 sheets, 101–340. It was holding an older copy of the file.

**Done** (E4–E8 in AUDIT_REPORT.md §8.2)
- Saves no longer erase notes or unreadable payment rows. Mistyped payment dates are put right when one date fits,
  and listed. Loans only in Excel no longer wait for a decision about another loan. The Loans page names the copy read.
- Header-less mobile in G2; area suggestions one slip apart, digits kept apart; average label outside the plot.
- Sheet reading about 9 times faster (no empty cells created while reading).

**Verified:** typecheck; `npm test` 327/327; acceptance 124/124; e2e; the real workbook replayed locally from an old
226-loan copy: 240 loans, no review needed, every balance equal to Excel's own. No borrower data committed.

---

## 2026-12-26 · Claude Code · Loan Desk: loan-number order, unread sheets, chart

**Asked:** loans in ascending number order by default; the workbook has 340 loans but nothing shows after 325; fix the graph.

**Done** (`apps/loan-desk`; findings E1–E3 in AUDIT_REPORT.md §8.2)
- Needs attention, Remind and Collect default to loan-number order (Loans already did). Collect no longer groups by
  area or moves paid loans to the bottom.
- Parser: header look-alikes, two-digit years, month names, header-less sheets. Unread loan sheets are named in a
  banner with reasons, kept across reloads.
- E2: a save could overwrite a user's own column (Work, Native, Date, Mobile, Address, Notes defaults). Fixed.
- Chart: axis fits the tallest bar, average label off the bars, empty days marked and dated.

**Verified:** typecheck; `npm test` 321/321; acceptance 124/124; e2e; a fake 240-sheet workbook imported on desktop and phone.

**Open:** why 326–340 are missing in the developer's own book is not confirmed (HANDOFF debt 36).

---

## 2026-12-21 · Claude Code · Loan Desk: phone layout pass, PIN keypad, payment-loss fix

**Asked:** the phone layout looked bad (screenshot of Needs attention with big gaps and wrapped actions); fix line
spacing and layout on every page; make PIN entry easy and open the app as soon as the PIN is entered.

**Done** (`apps/loan-desk`; findings D8–D10 in AUDIT_REPORT.md §8.1)
- Phone tiles (rendered when `PHONE` = `max-width: 820px` matches, re-rendered on change) for Needs attention and
  Loans; CSS grids for Reminders, Recent payments, audit log and the loan ledger; 2-column KPIs; phone-width chart;
  Home shows 12 overdue with "Show all N"; bottom-sheet dialogs (primary action on top) and menus.
- Lock screen: on-screen keypad with dots, opens on the last digit (`sec.len`), hardware keys work, shake and
  countdown on wrong tries; PIN dialogs use the numeric keyboard.
- D8 (High): a payment confirmed in a question could go into a loan object an Excel merge had already replaced,
  so it vanished after a "recorded" toast. All money paths re-read the live loan after each question.
- D9/D10: `[hidden]` now always hides (the area search never filtered); phone keyboard no longer closes menus.

**Verified:** typecheck pass; `npm test` 316/316; acceptance 124/124; Loan Desk e2e green 3 runs in a row with the
new deterministic merge-during-question step (which fails on the old code every run); ESLint clean; phone
screenshots at 412 and 360 px and desktop reviewed (fake data only).

---

## 2026-12-21 · Claude Code · Loan Desk: No. column, security sweep, phone layout

**Asked:** show the loan number as a serial-number column on the left; analyse the whole app for loopholes and
vulnerabilities; run all tests; fix the phone layout professionally; explain how to ship it to a client.

**Done** (`apps/loan-desk`; findings D1–D7 in AUDIT_REPORT.md §8)
- No. column first in Collect, Loans, Needs attention, Recent payments and Reminders (badge, 60 px desktop,
  spans both lines on phones).
- Storage: IndexedDB is the main store with a monotonic `rev`; localStorage is a second copy while it fits (the
  ~5 MB cap would have filled in about a year of daily collection). Banner only when both stores fail.
- Web Locks one-open-copy gate (two tabs used to overwrite each other's payments); frame-buster gate; `openOut`
  cuts `window.opener`; `checkXlsxBytes` reads the ZIP central directory (entries, ZIP64, 250 MB unpacked);
  clock-behind banner; never-paid reminder wording fixed in English and Tamil.
- Phone: sticky compact app bar with a short status chip, banners with full-width actions, two-column button
  grids, Collect filter as search / area + date / mode, reminder actions in one row, active pill in the nav.
- Bug found by the e2e: `#gate{display:flex}` beat `[hidden]`, so the empty gate covered the app; fixed.

**Verified:** `npm run typecheck` pass; `npm test` 316/316 (loan-desk 80); `npm run test:acceptance` 124/124;
Loan Desk e2e 24/24 twice (new guard steps: second tab, framed page, localStorage quota); ESLint 9 over the
bundled app and `src/core` clean; desktop and Pixel 7 screenshots reviewed (fake data only).

**Open:** data at rest is unencrypted (debt #34); the zip check trusts the central directory (debt #35).

---

## 2026-12-16 · Claude Code · Loan Desk upgrade: IST, offline queue, formula safety, brand and Collect redesign

**Asked:** continue upgrading the Loan Desk: a clickable brand mark and uniform icons; a "slice"-style dark
design with a strict Collect grid, a ⋯ menu and a settle dialog instead of per-row remark inputs and a Close
button; a one-row filter bar; IST dates; area normalisation; a safe disconnected-Excel mode; double-submit and
strict-amount guards; formula-injection escaping; PIN auto-lock at 15 min; XSS, WhatsApp, prototype-pollution
and file-validation audits; tests, lint, build and a visual check of all five views.

**Done** (`apps/loan-desk`; findings C1–C12 in AUDIT_REPORT.md §7)
- Core: `istISO`/`istClock` (Asia/Kolkata) replace device-local dates; `parseAmount`; new `areas.js` (clean,
  loose key, aliases, counts, variants); `pendingEntries`; `formulaSafe`/`fromFormulaSafe` on every text cell
  and CSV field; `checkXlsxFile` + `checkXlsxBytes` before parsing; null-prototype headers; settings `ui:2`
  migration (dark theme, lock 15 min, alias map).
- App: offline queue (header chip, banner, Collect strip "N pending sync", Reconnect & sync); per-loan in-flight
  lock and exact-repeat guard; Collect grid with pre-filled amount, Collect button and ⋯ menu (remark, custom
  amount, settle with summary, ledger); Area dropdown with counts and search; brand button resets to Today;
  Area names panel ("Merge as …", Undo); open menus survive background re-renders; reminder wording for
  never-paid loans; Mode column hidden on phones in Recent payments.
- Design: geometric VSM mark (also the PWA icons), Lucide icons at 1.75 px, obsidian dark theme by default,
  Inter self-hosted (OFL, `font-src 'self'`), tabular figures, emerald only for money collected.
- Kept on purpose: PBKDF2-SHA256 200k for the PIN (stronger than the single salted SHA-256 the brief named);
  Lucide paths inline because the page has no React (`lucide-react` does not apply).

**Verified:** `npm run typecheck` clean; `npm test` 315/315 (loan-desk 79: hardening 48 new, build 7);
`npm run test:acceptance` 124/124; e2e 24/24 (phone 16, desktop 8 incl. the ⋯ settle flow and brand reset),
green on three consecutive runs; one-off ESLint 9 `recommended` over `src/core` and the bundled app script
clean; screenshots of all five views on desktop and Pixel 7 with fake data, device time zone set to
Los Angeles (IST date shown correctly), no console errors.

**Pages (2026-12-16 → 12-21):** the "something is broken" report was GitHub's 404 "There isn't a GitHub Pages site
here": Pages had never been enabled, so nothing was ever published (`configure-pages`: "Get Pages site failed: Not
Found"). The workflow now builds with plain Node (no `npm ci`), deploys on push and uses the Node 24 action majors;
the developer enabled Pages; run 50738258617 (`2856295`) built and deployed green with no annotations. The build
was checked under the `/VSM-Finance-app/` subpath on a Pixel 7 profile: service worker scope, manifest icons,
Inter loaded, offline reload, no errors.

**Open:**
area aliases are per device (debt #31); Phases 4–5 of the 2026-12-11 brief were never received.

---

## 2026-12-11 · Claude Code · Loan Desk: financial integrity, Excel safety, Home and Collect (brief Phases 1–3)

**Asked:** a production-grade brief in five phases (audit; financial integrity and Excel safety; Home, Needs
Attention and Collect; …). The message was cut off in Phase 3 after "Collect … optional remark", so Phases 4–5
were never received.

**Done** (`apps/loan-desk`)
- Phase 1: `AUDIT_REPORT.md`, 13 findings (B1–B13); §6 records the fix and the test for each.
- Core split into pure, unit-tested ES modules (`src/core`): money (integer paise, `formatINR` en-IN),
  dates, model (payment records with id, mode, note, void; `calc`, guards, day stats), merge (3-way),
  integrity (reconcile), excel (parse and write, total row and formulas kept), state (v2 → v3 migration).
  The app is split into `src/app/NN-*.js`; `build.mjs` bundles both into one strict script with no eval.
- Never delete: Undo (10 s toast) / Void / Correct void with a reason; loan delete needs a reason and logs a snapshot.
  The append-only audit log is in IndexedDB with a CSV export.
- Excel: SHA-256 check before a write, a review dialog for conflicts, removed payments and deleted sheets; 20 rolling
  pre-write backups (IndexedDB plus an optional `backups/` folder); abort on error; read-back hash; no row cap.
- Home: hero (collected vs expected, N of M paid, progress, Today/Yesterday/pick date); 30-day SVG chart
  (compact ₹ axis, grid, average line, tooltips, table view, empty state); Needs Attention table (search,
  area chips, 4 sorts, severity tiers, multi-loan badge, WhatsApp/Collect/Open). Collect: area chips, Enter moves
  on, partial/EMI/Close, Cash/UPI/Bank, remark. Drawer for loan detail; in-app dialogs replace `confirm()`.

**Verified:** typecheck clean; `npm test` 266/266 (loan-desk project 30: core 18, excel 6, build 6); e2e 23/23
(phone 16 + desktop 7 with a simulated linked file: write with backup, merge with a concurrent Excel edit,
removal and name conflicts). The real workbook (scratchpad only, not committed): 36 loans, 725 payments, 0
skipped, reconcile clean, write-then-parse identical.

**Not done:** Phases 4–5 (not received). Publishing (needs the developer's OK). New debt #29–#30; #26 fixed.

**Follow-up (2026-12-15):** the developer turned on Pages and deployed. The live link is in both READMEs and HANDOFF. The agent cannot reach github.io; a local copy served under `/VSM-Finance-app/` at Pixel 7 size loads with no errors, and the service worker's scope is the subpath. The developer reports something broken on the live site; details pending.

---

## 2026-12-07 · Claude Code · Loan Desk: the standalone prototype, completed and installable

**Asked:** "just complete this app bro. ts not working out." The developer uploaded `loan-manager-android.html`
(their working single-file prototype) and asked for it to be finished rather than the React rebuild.

**Done** (`apps/loan-desk`)
- Split the 1 MB file into sources. ExcelJS now comes from npm (`exceljs@4.4.0`, byte-identical to the inlined copy).
- `build.mjs` computes the CSP script hashes from the exact output, so an edit can no longer blank the page.
- **Removed the embedded borrower list** (36 real names and phones). The repo is public; the app now starts empty
  with Import Excel, Restore backup, or Add loan.
- Installable PWA: manifest, icons, offline service worker (content-versioned), `navigator.storage.persist()`.
- Backup nudge on Home (none within 7 days); Excel download, share and backups record the time; Settings shows
  the last backup and whether storage is persistent.
- Phone layout: loan rows now show balance and status (they were hidden below 820 px).
- Tests: `test/build.test.ts` (4, in `npm test` as project `loan-desk`) and `test/e2e.cjs` (11 steps at 390 px).
- `.github/workflows/loan-desk-pages.yml`: manual deploy to GitHub Pages. Not run.

**Verified:** typecheck clean; `npm test` 240/240; e2e 11/11 (first run, add loan, passbook payment, one-tap
collect, backup nudge, Excel download, wipe and re-import, encrypted backup and restore, PIN wrong and right,
manifest, offline reload, no console or CSP errors). The real workbook exported from the original prototype
imports identically (36 loans, 725 payments, ₹7,08,000 lent, ₹2,39,200 collected). Checked in the scratchpad
only; nothing from it was committed. A scan of every new file for the 35 borrower names and phones found none.

**Not done:** publishing (needs the developer's OK). The React app is untouched. New debt #26–#28.

**Follow-up (same day):** on the developer's Mac, `npm ci` failed every time on `zip-stream-4.1.1.tgz` (ECONNRESET,
an ExcelJS dependency), so the build could not run. ExcelJS 4.4.0's browser build is now vendored in
`apps/loan-desk/vendor/` (MIT licence included, pinned by SHA-256 in the build test). The npm dependency is
dropped, which removes 194 packages from the lockfile, and the Loan Desk builds with plain Node and no install.
Tests 241/241, e2e 11/11.

---

## 2026-12-05 · Claude Code · Loan creation, borrower/loan sync, branch-transfer fix, loan screens

**Asked:** "it works. now we are working with the rest of the app." Built the core field flow end to end:
create a borrower and loan on the phone, sync it, list loans, collect, passbook, reverse.

**Added: data layer and sync** (commit 8b48d4e)
- `supabase/migrations/005_loans_upsert_transfer.sql`:
  - `repayment_method` enum and column;
  - `ledger_select` and `borrowers_select` follow the loan's current branch (fixes debt #2);
  - `sync_pull` deps carry a moved loan's older entries;
  - `sync_upsert(jsonb)` (INVOKER, ≤200 items, `row_version` optimistic concurrency, mutable columns only), with
    `app.find_mutation` / `app.record_mutation` (DEFINER, `search_path = ''`, membership checked first).
- Device migration 002 (`repayment_method`, outbox index); `LoanRepository` (planLoan, create in one tx with outbox
  UPSERT and audit, list most urgent first, get with schedule + passbook, borrower search, `suggestLoanNo`,
  `collectedOn`); role rules mirror RLS.
- `SyncManager`: upsert phase before the ledger push; ledger push only for loans the server has; a pull clash on
  `loan_no` renames the local unsynced loan (`loan.renumbered`) instead of failing every sync.
- Tests: `loanRepository.test.ts` (19), `serverUpsert.test.ts` (8), `loanSync.test.ts` (6).

**Added: UI**
- `router.tsx`: bottom tabs below 820 px, side rail above (inline SVG icons, no icon font); routes `/loans`,
  `/loans/new`, `/loans/$loanId`; `/` redirects to `/loans`.
- `LoansScreen`: due today / overdue / collected today, search by name, phone or number, not-synced marker.
- `NewLoanScreen`: new or existing borrower, all terms, first due date follows loan date and frequency until edited,
  live schedule preview from `planLoan`, errors mapped to fields from `LoanError.field`.
- `LoanScreen`: position, collect (pre-filled amount, Cash/UPI/Bank, overpayment second confirm), passbook with
  reversed rows struck through, inline reversal with reason, collapsible schedule with paid/part-paid state.
- `Session.loanContext()`; 125 keys in `en.json` and `ta.json`.

**Found while building**
- A loan-number clash on pull hit the UNIQUE constraint, so every sync on that phone failed. Fixed (renumbering).
- Browser check caught a stale "more than the outstanding balance" error left on screen after editing the amount
  past the overpayment prompt. Fixed (mutation reset on edit).

**Verified:** `npm run typecheck` clean. `npm test` **236/236**. `npm run test:acceptance` 124/124. Mutation test:
reverting the `ledger_select` change fails the transfer test. Playwright (390 px and 1100 px, en and ta) on
`vite dev` and on the production build via `vite preview`: create → collect → overpayment prompt → reverse → list →
search; no console errors, no horizontal overflow.

**Resolved debt:** #2 (branch transfer), #4 (repayment method), #5 (borrower/loan push and creation flow).
**New debt:** #22 (loan-number renaming notice), #23 (Tamil UI review), #24 ("collected today" is not a cash
reconciliation), #25 (bundle > 500 KB). **Open:** #3, #6, #16–#21; Gemini items 13–25.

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
