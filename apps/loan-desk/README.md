# Loan Desk

The VSM Finance daily-collection app as one offline web page you install on Android from Chrome.
Loans, payments, the Collect list, WhatsApp reminders and receipts, Excel import and export, a PIN
lock, and encrypted backups.

## Where the data lives

Only on the phone, in the browser storage of the installed app. Nothing is sent anywhere, and the
published site holds the app only. IndexedDB holds the main copy (with a save counter, so the newest
copy wins on load); localStorage keeps a second copy while it fits in its ~5 MB. If neither can be
written, a red banner says so and asks for a backup. Because the phone is the only copy:

- The home screen asks for a backup until you have made one in the last 7 days.
- **Share Excel** sends your workbook to WhatsApp, Drive or e-mail.
- **Encrypted backup** writes a passphrase-protected file (AES-GCM, PBKDF2-SHA256 310k).
- The app asks Chrome for persistent storage. Settings shows whether it was granted.

## Money and history rules

- Amounts are integer paise inside the app (`src/core/money.js`) and are shown with one `formatINR`
  (en-IN grouping: ₹7,08,000; compact ₹2.5L on the chart axis).
- A payment is never deleted. Undo (10 s toast), Void and Correct mark the old entry void with a
  reason and keep it in the history. Deleting a loan needs a reason and leaves a snapshot in the log.
- Every change goes into an append-only audit log in IndexedDB (Excel tab → Audit log, CSV export).
- A data check runs on load and before every export: Lent − Collected = Outstanding, no negative or
  NaN amounts, no bad or future dates, no duplicate loan numbers, overpayments and same-day repeats
  flagged. Recording a payment above the balance, or a second one the same day, asks first.
- Amounts are parsed strictly (`parseAmount`): empty, zero, negative, non-numeric and more than two
  decimals are refused. A Collect row is disabled while its write is in flight, and an exact repeat
  click (same action, loan and amount) within 700 ms is ignored.
- "Today" is the date in India (Asia/Kolkata), whatever the device's time zone: `istISO` in
  `src/core/dates.js`. Backups and log stamps use IST too.

## Collect and areas

On a phone (≤ 820 px) every list is a two-line tile: loan No. on the left, name over status, amount
over actions. Home shows the first 12 overdue loans with "Show all"; menus and dialogs open as bottom
sheets so the keyboard cannot close them.


- One row per loan in a fixed grid: loan No. (its own left column, as in Loans, Needs attention, Recent
  payments and Reminders), borrower and area, balance and status, amount, actions. The amount
  is pre-filled with the usual installment; Enter or **Collect** records it and moves to the next row.
- The **⋯** menu holds Add remark, Custom amount, **Close / settle loan** and View ledger. Settling shows
  the loan amount, collected so far, the last payment and the remaining balance before anything is recorded.
- One filter row: search, an Area dropdown with counts and its own search, Cash | UPI | Bank, and the date.
- Area names are cleaned for display (trimmed, spaces collapsed, case and common spelling variants such as
  Thiruvarur / Tiruvarur grouped). Excel tab → **Area names** lists the variants; "Merge as …" saves an
  alias in settings. The workbook itself is never rewritten for this.

## Security

- Optional PIN (4–8 digits), stored only as a salted PBKDF2-SHA256 hash (200k iterations); 5 wrong tries
  lock it for a while. The lock screen is an on-screen keypad that opens on the last digit (the PIN's
  length is stored with the hash; a PIN set before that needs the arrow key once). Auto-lock after 15 minutes idle by default (Excel tab → Security; 1–30 min or never).
  Home suggests setting one until you do or tap Not now.
- Text written to `.xlsx` or `.csv` that starts with `= + - @`, a tab or a carriage return is prefixed
  with `'` so Excel shows it as text instead of running it as a formula; the prefix is removed on import.
- A picked file must be `.xlsx` (not `.xls`, `.xlsm`, `.xlsb` or `.csv`), at most 20 MB, and start with the
  ZIP signature before ExcelJS sees it. Header names and restored settings cannot set `__proto__`.
- Every value shown in the page is escaped; WhatsApp links use `encodeURIComponent` and a digits-only number.
- The CSP allows only the hashed inline scripts and self-hosted fonts (Inter, OFL, in `vendor/fonts`).
- One open copy at a time (Web Locks): a second tab or window shows "Already open" instead of the app,
  because two copies would overwrite each other's payments.
- The app refuses to run inside a frame (clickjacking), and links it opens get no `window.opener`.
- Before ExcelJS unpacks a workbook, its ZIP directory is read: more than 20,000 parts, ZIP64, or more
  than 250 MB unpacked is refused (zip bomb).
- If the phone's clock is behind the newest saved entry by more than 10 minutes, a banner says so,
  so entries are not back-dated by accident.
- The PIN locks the screen. It does not encrypt what the browser stores; use the encrypted backup for
  copies that leave the phone.

## Excel safety (Chrome or Edge on a computer, linked file)

1. Before a write, the file's SHA-256 is compared with the last one seen. If Excel changed it, the
   app pulls and merges first. New payments on either side merge on their own; a field changed on
   both sides, a payment removed in Excel, or a deleted sheet waits for your decision.
2. The new workbook is built and parsed back to check it matches the app.
3. A backup of the current file is kept (last 20 in the app; also in a `backups/` folder you choose,
   named `VSM_Finance_YYYY-MM-DD_HH-mm-ss.xlsx`).
4. The file is written through Chrome's swap-file stream (replaced on close, aborted on any error),
   then read back and hash-checked.

**Offline queue.** If a file was linked but the app cannot write to it (permission lapsed, file moved,
another device), entries are still saved on the device at once and counted as "N pending sync" in the
header, in a banner and on the Collect strip. **Reconnect & sync to Excel** re-links and writes them in
one go, through the steps above. Recording is locked only if the browser cannot store data either.

**One book at a time.** Linking or uploading a newer copy of the same book updates the app. A different book
(other borrowers under the same loan numbers) replaces the app's loans, after a question; two books are never merged.
**Unlink and clear** empties the app and leaves the Excel file alone, offering to save waiting entries first. The last
cleared book is kept on the device: **Bring back** or **Delete copy** in the Excel tab.

**Permission.** Browsers drop a site's file permission when it closes, and only a click may ask for it again. The first
click after opening the app asks by itself, once. **Sync now** asks too if it is needed.

**Updates.** The app checks for a new version each time it is opened and shows it at once; if you are already using the
page it offers **Update now** instead.

Sheets, styles and formulas are kept: the payment total stays where the book has it (`C106`,
`SUM(C5:C104)`) and `D5` keeps `SUM(E2-C106)`. The total row only moves down when a loan has more
payments than rows. On Android there is no live link: use Import, then Share or Download.

## Commands

```bash
node apps/loan-desk/scripts/serve.mjs
```

Serves an existing build. To build and serve in one go, use the npm script below; it needs no `npm install`.

```bash
npm run serve -w @vsm/loan-desk
```

Builds and serves the app on http://localhost:4300.

```bash
npm run e2e -w @vsm/loan-desk
```

Runs the phone and desktop end-to-end checks in headless Chromium. It needs Playwright.

`npx vitest run --project loan-desk` runs the unit tests for the core modules (money, dates, model,
merge, integrity, Excel round trip with ExcelJS; IST dates, strict amounts, area names, formula
injection, file checks and the offline-queue count in `hardening.test.ts`) and checks the build: the CSP hashes match the
scripts, no borrower data is shipped, every offline file is cached and the manifest is installable.

The e2e covers a 390 px phone (16 steps) and a desktop with a simulated linked file (8 steps: link,
write with backup, merge with a concurrent Excel edit, removal and name conflicts, the ⋯ settle flow
and the brand button resetting to Today).

## Files

| Path | What it is |
|---|---|
| `src/shell.html` | Markup and styles. The CSP's `script-src` is filled in at build time. |
| `src/core/*.js` | Pure ES modules with unit tests: `money`, `dates` (IST), `areas` (area-name cleaning and aliases), `model` (loans, payments, `calc`, guards), `merge` (3-way Excel sync), `integrity` (reconcile), `excel` (parse and write; ExcelJS is passed in), `state` (load and migrate v2 → v3). |
| `src/app/NN-*.js` | The app, in order: base (storage, IndexedDB, audit, toast, dialogs), excel (link, sync, review, write pipeline), money (record, undo, void, correct), whatsapp, screens, drawer, security (PIN, encrypted backup, CSV), boot (events). It starts empty; borrowers come from Excel, a backup, or by hand. |
| `src/sw.js` | Offline cache. The version is derived from the built content. |
| `src/manifest.webmanifest`, `icons/` | Install metadata and icons. Regenerate the icons with `node scripts/icons.cjs`. |
| `build.mjs` | Bundles the core modules and app parts into one strict script (no eval), inlines ExcelJS, computes the CSP hashes, and writes `dist/`. Needs only Node: no `npm install`. |
| `vendor/` | ExcelJS 4.4.0 browser build (MIT, licence alongside), checked by hash in the build test; Inter variable font (latin and latin-ext woff2, OFL) from @fontsource-variable/inter 5.2.8. |

Never edit `dist/index.html` by hand. A changed script with a stale hash shows a blank page.

## Excel layout (same as the existing workbook)

Each loan is a sheet:

- **Row 1** holds the headers: `No, Name, Work, Native, Amount, Date`, plus optional `Mobile, Address, Notes`.
  Common spellings are read too (`S.No`, `Customer Name`, `Area`, `Loan Amount`, `Phone No`); an exact name wins
  over a look-alike. A sheet named like a loan number with nothing in A1:F1 is read by position.
  A 10-digit mobile in G2 is read even with no heading.
- **Row 2** holds the values. Dates may be Excel dates or typed: `24/12/2026`, `24-12-26`, `24 Dec 2026`.
- **Rows 5 and down** hold the payments, with the date in column B and the amount in column C.

A loan sheet that cannot be read is named in a red banner; **Why** gives the reason. Lists are in loan-number order
by default. The app never writes into a column that has another heading.
A mistyped payment date (`14/13/2026`, `0612/2026`, `08/12/2027`) is read as the one date that fits between the rows
around it and listed under **Check**; if more than one date fits, the row is reported as not counted. Notes such as
`84 Days | Done` and rows the app cannot read are kept when it saves. The Loans page shows which copy of the file was
read, when that file was saved, and its last loan number.

Exports keep this layout, including the `SUM` formulas.

## Publishing

Live at **<https://surya-vm-07.github.io/VSM-Finance-app/>**.

`.github/workflows/loan-desk-pages.yml` deploys `dist/` to GitHub Pages on every push that touches
`apps/loan-desk/`, and by hand (Actions → **Loan Desk → GitHub Pages** → Run workflow). It builds with
plain Node, no `npm install`.

One-time setup, or the site shows GitHub's "There isn't a GitHub Pages site here" 404:
**Settings → Pages → Build and deployment → Source: GitHub Actions**. If the deploy job then fails with
a branch-protection message, open **Settings → Environments → github-pages** and allow the branch you
deploy from.
