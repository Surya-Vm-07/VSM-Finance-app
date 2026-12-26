# Loan Desk audit: 2026-12-11

Scope: `apps/loan-desk` at `d01f2e0`. Every finding below was checked against the code; file
references are to `src/app.js` before this upgrade. Section 6 records how each finding was resolved.

## 1. What the app is

| Layer | Today |
|---|---|
| Stack | One static page with no framework. Vanilla JS that renders HTML strings, and a single delegated click handler (`data-a` actions). |
| Build | `build.mjs` inlines vendored ExcelJS 4.4.0 and `app.js`, computes the CSP script hashes, and emits a PWA (manifest plus service worker). |
| State | One object `S` (`v:2`), JSON in `localStorage['loandesk_v2']`. IndexedDB holds the linked file handle, the last workbook bytes and 5 snapshots. |
| Money | Rupees as JS floats (`principal: 1000.0`, `pays: [[date, 100.0]]`), rounded with `r2()` after each sum. |
| Excel in | `parseLoans`: one sheet per loan. Row 1 has headers (No, Name, Work, Native, Amount, Date, [Mobile, Address, Notes]), row 2 has values, rows 5 and down have payments (B = date, C = amount). |
| Excel out | `writeSheet` patches the original workbook. Styles and the `SUM` formulas in `D5` and the total row are kept, cached results are updated, and `fullCalcOnLoad` is set. |
| Live link | File System Access API (Chrome and Edge on a computer only). It polls every 3 s, pulls on a new mtime or size, and pushes 700 ms after an edit. Android and Safari use upload and download/share instead. |
| Merge | 3-way: `base` (the last Excel state), `local` (the app) and `incoming` (Excel). Payments are merged as a multiset of `date|amount`. |
| Balances | `calc()`: paid = Σ payments, out = max(principal − paid, 0), "usual" = the most frequent payment amount, "missed" = days since the last payment (Sundays optional). |
| ₹ format | `money()` uses `Intl.NumberFormat('en-IN')`, so lakh grouping is correct, but there are three other inline formats (`fd`, `fs`, chart titles). |
| WhatsApp | `wa.me/<cc+number>?text=` through `window.open`. The number is validated (`[6-9]\d{9}` for +91). |

## 2. Bugs and data-loss risks (ranked)

| # | Severity | Finding | Where |
|---|---|---|---|
| B1 | **High** | **Deleting or renaming a sheet in Excel silently deletes the loan in the app**, payments included, if it had no unsaved app edits. The next push then makes that permanent. The only signal is a 3-second toast. | `applyIncoming`: `if(B&&!isDirty(L)){rep.removed++;return}` |
| B2 | **High** | **Editing or removing a payment rewrites history.** `savepay` overwrites the row in place and `undo`/`delpay` splice it out. The one-line audit entry is the only trace, and that log is capped (B5). | `l.pays[+d.i]=[dt,r2(a)]`, `l.pays.splice(i,1)` |
| B3 | **High** | **Concurrent edits: Excel silently wins field conflicts.** If the same loan field changed in both Excel and the app, `mergeLoan` takes Excel's value with no prompt. | `else if(L[f]===B[f]\|\|N[f]!==B[f])m[f]=N[f]` |
| B4 | **High** | **Pre-write backups are sparse.** A snapshot of the workbook is kept only if the last one is over 10 minutes old, with at most 5. A burst of edits overwrites the file with no restorable copy in between. | `Date.now()-snaps[...].t>6e5`, `.slice(-5)` |
| B5 | Medium | **History is truncated silently** on every load: audit to the last 150 entries, reminder log to 400, payments per loan to 5,000. | `cleanState` |
| B6 | Medium | **Import truncates long loans.** Payment rows are read only up to row 1,500; anything below is dropped and the next push writes the shorter list back. | `parseLoans` |
| B7 | Medium | **Overpayment is invisible.** `out = max(principal − paid, 0)` and `closed = paid ≥ principal`, so ₹500 overpaid shows as "Closed ₹0". Portfolio totals then break `Lent − Collected = Outstanding` with no warning. | `calc` |
| B8 | Medium | **No duplicate-payment guard.** Tapping Add twice records two payments. | `addPay`, `quickpay` |
| B9 | Medium | **External-change detection is mtime + size only, and the merge is silent.** No content hash, and no prompt when Excel changed under unsaved app edits. | `pushXl`, `tick` |
| B10 | Low | Float money. Safe at whole rupees, but paise sums such as 333.33 × 3 rely on `r2` everywhere; one missed call drifts. | `r2`, `calc` |
| B11 | Low | No integrity check: NaN dates, negative amounts or duplicate loan numbers from a hand-edited backup pass `cleanState` only partly (the amount must be > 0, but no cross-checks). | `cleanState` |
| B12 | Low | Writes are not atomic at the OS level from a browser. Chrome's `createWritable()` writes a swap file and swaps it in on `close()`, which is effectively temp-then-rename, but on a failure the stream is not `abort()`ed. | `pushXl` |
| B13 | Low | "Last receipt" crashes on a loan with no payments if the button is enabled by a stale render (`c.rows[c.rows.length-1].a`). | `A.receipt` |

## 3. UI and UX flaws

- **Home:** there is no target. "Collected today ₹0" has no "expected" to compare against. The 30-day chart has no axis, gridlines, average or empty state, and its tooltips are native `<title>` only. "Needs attention" is a loose card list with no search, area filter, severity or sort.
- **Multi-loan borrowers** (the real book has three borrowers with 2 or 3 active loans each) are only visible inside the detail view ("Also has…").
- **Collect:** no area or route filter, no payment mode, no remark, no "full installment" or "close loan" shortcuts, and no undo except a destructive "Undo" (B2).
- **Visual system:** neon WhatsApp green (`#1a9d4f` fill on every row), emoji-glyph nav icons (◧ ＋ ☰ ✉ ⚙), three date formats, status shown by colour alone. The "Excel" tab is really Settings.
- **Phone:** payment tables use `white-space:nowrap` and scroll sideways, and the toast sits over the bottom nav. Confirmations use native `confirm()`, which is blocking and unstyled.

## 4. What a browser app can and cannot do (sets the design)

- **Atomic replace:** `FileSystemWritableFileStream` writes a swap file and atomically replaces the target on `close()`. A browser cannot do a manual temp-then-rename. We use that stream, `abort()` it on any error, and re-read and hash-verify after the write.
- **Timestamped backups in `backups/`:** a page can write next to the workbook only in a folder the user grants once (Chrome or Edge on a computer). Elsewhere, Android included, the 20 rolling backups live in the app (IndexedDB) and can be downloaded.
- **Android:** there is no live file link on any Android browser. The workbook moves by Import, then Share or Download.
- **Chart library:** Recharts needs React, which the app does not use. Chart.js would add about 200 KB and a canvas. The chart is drawn as SVG by hand: no dependency, crisp at any DPI, keyboard and screen-reader friendly.

## 5. Execution plan

| Phase | Content | Status |
|---|---|---|
| 1 | This audit | done |
| 2 | Paise integers end to end and one `formatINR`; payments become records (id, mode, note, void with reason) and are never deleted; a persistent append-only audit log in IndexedDB; Undo toast (10 s, which voids); a reconciliation engine on load and before export; overpayment and duplicate guards; Excel: hash and mtime check, a conflict dialog instead of silent merges (B3, B9), removals confirmed (B1), 20 rolling pre-write backups (IndexedDB plus an optional `backups/` folder), abort on failure, unlimited payment rows (B6). Core logic moved into pure modules with unit tests. | done |
| 3 | Home: hero with collected vs expected and a date switcher; 30-day SVG chart (compact ₹ axis, gridlines, average line, tooltips, empty state); Needs Attention table (search, area chips, sorts, severity tiers, multi-loan badge, row actions); Collect: area filter, keyboard flow, partial, installment or close, mode, remark; visual refresh | done |
| 4–5 | **Not received.** The brief was cut off after "Collect … optional remark". | waiting |

## 6. Resolution (Phases 2 and 3)

| # | Fix | Test |
|---|---|---|
| B1 | A sheet missing from Excel goes to review ("Deleted in Excel"). Only "Use Excel's version" deletes the loan, and the audit log keeps a JSON snapshot of it. | `core.test.ts` merge; e2e desk |
| B2 | Payments are records with an id. Undo, Void and Correct void the old entry with a reason and keep it in the history; nothing is spliced out. | `core.test.ts`; e2e phone (undo, correct) |
| B3 | A field changed on both sides is a conflict for review: Keep the app's version, Use Excel's version, or Decide later. | `core.test.ts`; e2e desk (name changed in both places) |
| B4 | Every write is preceded by a backup: the last 20 in IndexedDB, plus `backups/VSM_Finance_YYYY-MM-DD_HH-mm-ss.xlsx` in a folder the user grants (Chrome and Edge on a computer). | e2e desk (backup listed after a write) |
| B5 | The audit log is an append-only IndexedDB store with no cap; CSV export of the full log. Per-loan payment and loan limits are now sanity bounds (20,000 and 5,000) rather than silent trims at normal sizes. | e2e phone (audit log) |
| B6 | The parser reads every row down to the total row, wherever it is; a book with 2,000 payments moves the total to row 2006 and keeps `SUM`. | `excel.test.ts` |
| B7 | `calc` reports `over`; reconciliation flags OVERPAID; a payment above the balance asks: Cancel, Record anyway, or Record the balance and close. | `core.test.ts`; e2e phone (overpay) |
| B8 | A second payment on the same loan and day asks before it is recorded. | `core.test.ts`; e2e phone (collect) |
| B9 | The file's SHA-256 is compared before each write; a change pulls and merges first. Size and mtime are re-checked just before the write, and the file is read back and hashed after it. | e2e desk (Excel edit while the app writes) |
| B10 | Money is integer paise end to end (`core/money.js`); one `formatINR` with en-IN grouping. | `core.test.ts` money |
| B11 | `reconcile` runs on load and before export: duplicate ids and numbers, bad amounts and dates, future dates, before-start payments, same-day duplicates, overpaid, Excel balance mismatch, and Lent − Collected = Outstanding. Export with errors needs "Export anyway". | `core.test.ts` integrity; e2e phone (data check) |
| B12 | The writable stream is `abort()`ed on any error, so the swap file never replaces the workbook. | code review (`20-excel.js` `pushXl`) |
| B13 | The receipt action returns when the loan has no payment day. | code review (`90-boot.js`) |

Checked against the developer's real workbook in a scratch folder (never committed): 36 loans,
725 payments, 0 skipped rows, reconcile clean, and write-then-parse identical. Lent ₹7,08,000,
collected ₹2,39,200, outstanding ₹4,68,800.

## 7. Upgrade pass (2026-12-16): logic, security and UI

Findings from the follow-up brief, and the fix and test for each.

| # | Finding | Fix | Test |
|---|---|---|---|
| C1 | "Today" came from the device clock, so a phone set to another zone (or the `toISOString().slice(0,10)` pattern) got the wrong business day between 00:00 and 05:30 IST. | `istISO` / `istClock` (Intl `Asia/Kolkata`, fixed +05:30 fallback) for today, date defaults, days missed, stamps and backup names. | `hardening.test.ts` IST (day boundaries, a year hour by hour against Intl); screenshots run with the device in Los Angeles |
| C2 | The same area appeared several times (`Sholai`, `sholai`, `  sholai `, Thiruvarur/Tiruvarur), splitting filters and counts. | `src/core/areas.js`: clean, case-fold and transliteration key; display uses the most common spelling; an alias map in settings (never written to Excel); Excel tab → Area names lists variants with "Merge as …" and Undo. | `hardening.test.ts` areas |
| C3 | Formula injection: a name like `=cmd\|…` or `+…` written to `.xlsx` or the CSV log runs as a formula in Excel. | `formulaSafe` prefixes `'` on `= + - @ \t \r` (and full-width forms) for every text cell and CSV field; `fromFormulaSafe` strips it on import, so names round-trip. | `hardening.test.ts` formula injection, xlsx round trip |
| C4 | Any file went to ExcelJS: `.xls`, `.csv`, HTML renamed `.xlsx`, very large files. | `checkXlsxFile` (extension, MIME, size ≤ 20 MB) then `checkXlsxBytes` (ZIP signature) before parsing, for upload, pull and the pre-write read. | `hardening.test.ts` file checks |
| C5 | Prototype pollution: a header cell or a restored settings key named `__proto__` reached plain objects. | Null-prototype maps for headers and aliases; `__proto__`/`prototype`/`constructor` keys rejected; the reminder template uses an own-property lookup. | `hardening.test.ts` `__proto__` header, restored backup |
| C6 | Double submit: two quick taps could record a payment twice. | Per-loan in-flight lock (row disabled while writing) and an exact-repeat guard (same action, loan and amount within 700 ms); same-day duplicates still ask. | e2e phone (collect, undo, overpay) |
| C7 | Loose amounts: `''` fell back to the EMI; `1e3`, `-5` and `12.345` were accepted. | `parseAmount`: digits with up to 2 decimals and > 0 only; over-balance asks. | `hardening.test.ts` strict amounts |
| C8 | When the linked Excel file could not be written, entries were saved locally with no visible signal. | Offline queue: the header chip, a banner and the Collect strip show "N pending sync" (`pendingEntries`); one button re-links and writes. Recording locks only if browser storage is also blocked. | `hardening.test.ts` offline queue |
| C9 | PIN off by default, auto-lock 5 min. | Auto-lock default 15 min (migrated once), choices up to 30; Home suggests a PIN. Kept PBKDF2-SHA256 200k with a 16-byte salt: stronger than one round of salted SHA-256. | e2e phone (PIN) |
| C10 | A background re-render (an Excel write landing) closed a ⋯ or Area menu the user had just opened. | `render()` remembers the open menu's button and reopens it on the new one (area search text kept). | e2e desk (⋯ settle), 3 consecutive green runs |
| C11 | Reminders for a never-paid loan read "your last payment was on not yet". | That clause becomes "no payment has been made yet". | code review |
| C12 | The Recent payments table cut off the amount column at 390 px. | The Mode column hides below 820 px. | e2e phone screenshot |

UI: a new geometric mark and a clickable brand button (resets every filter and goes to Today); Lucide
icons at 1.75 px stroke; dark obsidian theme (light and auto still available) with Inter self-hosted and
tabular figures; emerald only for money collected, red only for critical overdue and destructive actions;
the Collect grid, ⋯ menu and settle dialog described in the README. A one-off ESLint 9
(`eslint:recommended`) run over `src/core` and the bundled app script is clean; the deliberate control-
character strippers carry an inline disable with the reason.

## 8. Security and logic sweep (2026-12-21)

A full pass over the shipped bundle: every `innerHTML` sink, storage, file intake, navigation and
time handling. XSS: none found. Every user value goes through `esc` (`& < > " '`), toasts use
`textContent`, loan numbers are limited to `[A-Za-z0-9_-]{1,20}`, and the CSP blocks inline script
anyway. Other findings:

| # | Severity | Finding | Fix | Test |
|---|---|---|---|---|
| D1 | Critical | localStorage (~5 MB) was the only store. At about 145 bytes a payment, 100 loans collected daily fill it in about a year, and after that every save failed. | IndexedDB is the main store, with a save counter (`rev`); localStorage is a second copy while it fits; the newest copy wins on load. The "not saving" banner appears only when both fail. | e2e guard: localStorage throws QuotaExceeded, loan and payment survive a reload |
| D2 | High | Two open tabs or windows each saved their own copy; the last save silently dropped the other's payments. | Web Locks single-copy guard ("Already open" screen); a `storage`-event fallback stops a copy when another one saves. | e2e guard: second page shows the gate, the first keeps working |
| D3 | Medium | Zip bomb: a small `.xlsx` whose parts unpack to gigabytes would freeze or crash the tab inside JSZip. | `checkXlsxBytes` reads the ZIP central directory first: EOCD present, ≤ 20,000 entries, no ZIP64, total unpacked ≤ 250 MB. | `hardening.test.ts` zip checks (real workbook passes; truncated, 260 MB, 0xffffffff, too many entries and a cut directory fail) |
| D4 | Low | Clickjacking: another site could frame the app and trick taps. | Frame-buster gate (the CSP `frame-ancestors` cannot be set from a meta tag). | e2e guard: framed page shows "Open Loan Desk directly" |
| D5 | Low | WhatsApp and phone links opened with a live `window.opener`. | `openOut` nulls the opener. | code review |
| D6 | Low | A phone clock set back would record payments on an earlier day without warning. | Banner when the newest saved entry is more than 10 minutes in the future. | code review |
| D7 | Low | The never-paid reminder read "your no payment has been made yet"; the Tamil one said "paid on not yet". | Both templates swap the whole clause. | phone screenshot |

Known limits, not fixed: the PIN is a screen lock and browser storage is not encrypted at rest (a
rooted phone or someone with the unlocked browser profile can read it); JSZip still trusts the sizes
in the central directory, so a forged directory can understate them (the 20 MB file cap bounds the
damage); one device only, with no sync between phones.

Phone layout: sticky compact app bar with a short status chip, banners with full-width actions,
two-column button grids, the Collect filter as search / area + date / mode, reminder actions as one
row, and an active pill in the bottom nav.

### 8.1 Follow-up (same day): phone pass

| # | Severity | Finding | Fix | Test |
|---|---|---|---|---|
| D8 | High | A payment confirmed in a question ("Already paid on this day", overpay, quick Collect, custom amount, settle) went into the loan object read before the question. If an Excel merge landed meanwhile, that object had been replaced: the app said "recorded" and the payment vanished. Void, correct and delete had the same stale reference. | Every path re-reads the live loan (and payment) by id after the question and re-checks it. | e2e desk: the question is held open past an Excel poll; fails on the old code every run, passes on the new |
| D9 | Medium | The area picker's search never hid anything: `#menu button{display:flex}` beat the `hidden` attribute (the lock's Unlock key had the same problem). | Global `[hidden]{display:none!important}`. | e2e phone: typing "deepa" leaves one area |
| D10 | Medium | On a phone, opening the keyboard resizes and scrolls the page, and either event closed the area picker at once. | Menus are bottom sheets on phones; only a real width change or a scroll with a floating menu closes them. | e2e phone (same step) |

Phone layout: list tiles for Needs attention, Loans and Reminders; two-line rows for Recent payments, the audit
log and the loan ledger; two-column KPIs; a narrower chart drawing so axis text stays readable; Home caps the
attention list at 12 with "Show all"; dialogs and menus as bottom sheets; PIN keypad that opens on the last digit.

### 8.2 Import and order pass (2026-12-26)

| # | Severity | Finding | Fix | Test |
|---|---|---|---|---|
| E1 | High | A sheet the parser could not read was dropped, with only a collapsed note in the Excel tab that was lost on reload. | Red banner naming the sheets, a Why dialog, kept across reloads. More header spellings, typed dates and header-less sheets are read. | `excel.test.ts`, `core.test.ts` |
| E2 | High | Saving a loan wrote Work, Native, Date, Mobile, Address and Notes to their usual columns even when the sheet used that column for something else, overwriting it. | A field goes to its header, else its usual column if free, else the next free column. | `excel.test.ts` ("an exact header beats a look-alike") |
| E3 | Low | The 30-day chart rounded its axis to about twice the tallest bar, drew the average label over bars and showed quiet days as blank space. | Tighter steps, label at the right, dots on empty days, "None since <date>". | Screenshots, desktop and phone |
| E4 | High | Saving a loan cleared every payment row the app could not read, so a mistyped payment or a "Done" note was erased from the workbook. | Those rows are lifted out and put back below the payments. | `excel.test.ts` ("never erases notes") |
| E5 | High | Payments with a mistyped date were left out, so the borrower's balance was too high; a mistyped future year counted, but broke "last paid" and overdue days. | The date is put right only when one date fits between its neighbours, and every change is listed. | `core.test.ts` (`repairDate`), `excel.test.ts` |
| E6 | Medium | One change that needed a decision held back every other change from Excel, new loans included, without saying so. | Loans that exist only in Excel come in at once. | `core.test.ts`, e2e desk |
| E7 | Medium | The app never said which copy of the workbook it had read, so an old copy looked like missing loans. | File name, saved time and loan range on the Loans and Excel pages. | e2e desk |
| E8 | Low | Area suggestions ignored digits, so "Street 1" and "Street 2" were offered as one place. | Digits are part of the comparison. | `hardening.test.ts` |
| E9 | High | Linking a different workbook merged it with the loans already in the app by sheet number, so one borrower's payments could land on another's loan and be written to the file. | `sameBook` compares borrowers and loans; a different book replaces the app's loans after a question. | `core.test.ts`, e2e books |
| E10 | Medium | A file could be linked or unlinked while a read or save of the previous one was still running. | Switching waits until the running read or save has ended. | Review; e2e books covers the switch, not the timing |
| E11 | Medium | A new version could store the old page: the service worker filled its cache through the browser's HTTP cache, which GitHub Pages allows for 10 minutes. | The files are fetched with `cache: 'reload'`; an untouched page reloads itself, a page in use shows **Update now**. | e2e update |
| E12 | Medium | "Sync now" read the file without asking for a lapsed permission and showed the browser's raw error. | It asks first; a refusal says what to press. | e2e books |
