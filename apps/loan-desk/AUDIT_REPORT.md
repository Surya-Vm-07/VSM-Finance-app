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
