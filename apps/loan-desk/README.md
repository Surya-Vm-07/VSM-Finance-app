# Loan Desk

The VSM Finance daily-collection app as one offline web page you install on Android from Chrome.
Loans, payments, the Collect list, WhatsApp reminders and receipts, Excel import and export, a PIN
lock, and encrypted backups.

## Where the data lives

Only on the phone, in the browser storage of the installed app. Nothing is sent anywhere, and the
published site holds the app only. Because the phone is the only copy:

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

## Excel safety (Chrome or Edge on a computer, linked file)

1. Before a write, the file's SHA-256 is compared with the last one seen. If Excel changed it, the
   app pulls and merges first. New payments on either side merge on their own; a field changed on
   both sides, a payment removed in Excel, or a deleted sheet waits for your decision.
2. The new workbook is built and parsed back to check it matches the app.
3. A backup of the current file is kept (last 20 in the app; also in a `backups/` folder you choose,
   named `VSM_Finance_YYYY-MM-DD_HH-mm-ss.xlsx`).
4. The file is written through Chrome's swap-file stream (replaced on close, aborted on any error),
   then read back and hash-checked.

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
merge, integrity, Excel round trip with ExcelJS) and checks the build: the CSP hashes match the
scripts, no borrower data is shipped, every offline file is cached and the manifest is installable.

The e2e covers a 390 px phone (16 steps) and a desktop with a simulated linked file (7 steps: link,
write with backup, merge with a concurrent Excel edit, removal and name conflicts).

## Files

| Path | What it is |
|---|---|
| `src/shell.html` | Markup and styles. The CSP's `script-src` is filled in at build time. |
| `src/core/*.js` | Pure ES modules with unit tests: `money`, `dates`, `model` (loans, payments, `calc`, guards), `merge` (3-way Excel sync), `integrity` (reconcile), `excel` (parse and write; ExcelJS is passed in), `state` (load and migrate v2 → v3). |
| `src/app/NN-*.js` | The app, in order: base (storage, IndexedDB, audit, toast, dialogs), excel (link, sync, review, write pipeline), money (record, undo, void, correct), whatsapp, screens, drawer, security (PIN, encrypted backup, CSV), boot (events). It starts empty; borrowers come from Excel, a backup, or by hand. |
| `src/sw.js` | Offline cache. The version is derived from the built content. |
| `src/manifest.webmanifest`, `icons/` | Install metadata and icons. Regenerate the icons with `node scripts/icons.cjs`. |
| `build.mjs` | Bundles the core modules and app parts into one strict script (no eval), inlines ExcelJS, computes the CSP hashes, and writes `dist/`. Needs only Node: no `npm install`. |
| `vendor/` | ExcelJS 4.4.0 browser build (MIT, licence alongside), checked by hash in the build test. |

Never edit `dist/index.html` by hand. A changed script with a stale hash shows a blank page.

## Excel layout (same as the existing workbook)

Each loan is a sheet:

- **Row 1** holds the headers: `No, Name, Work, Native, Amount, Date`, plus optional `Mobile, Address, Notes`.
- **Row 2** holds the values.
- **Rows 5 and down** hold the payments, with the date in column B and the amount in column C.

Exports keep this layout, including the `SUM` formulas.

## Publishing

Live at **<https://surya-vm-07.github.io/VSM-Finance-app/>**.

`.github/workflows/loan-desk-pages.yml` deploys `dist/` to GitHub Pages. It only runs when started
by hand (Actions → **Loan Desk → GitHub Pages** → Run workflow) and should be run again after each change.
Pages is set to **Settings → Pages → Source: GitHub Actions**.
