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

Runs the phone-size end-to-end check in headless Chromium. It needs Playwright.

`npx vitest run --project loan-desk` checks the build: the CSP hashes match the scripts, no borrower
data is shipped, every offline file is cached and the manifest is installable.

## Files

| Path | What it is |
|---|---|
| `src/shell.html` | Markup and styles. The CSP's `script-src` is filled in at build time. |
| `src/app.js` | The whole app. It starts empty; borrowers come from Excel, a backup, or by hand. |
| `src/sw.js` | Offline cache. The version is derived from the built content. |
| `src/manifest.webmanifest`, `icons/` | Install metadata and icons. Regenerate the icons with `node scripts/icons.cjs`. |
| `build.mjs` | Inlines ExcelJS and the app, computes the CSP hashes, and writes `dist/`. Needs only Node: no `npm install`. |
| `vendor/` | ExcelJS 4.4.0 browser build (MIT, licence alongside), checked by hash in the build test. |

Never edit `dist/index.html` by hand. A changed script with a stale hash shows a blank page.

## Excel layout (same as the existing workbook)

Each loan is a sheet:

- **Row 1** holds the headers: `No, Name, Work, Native, Amount, Date`, plus optional `Mobile, Address, Notes`.
- **Row 2** holds the values.
- **Rows 5 and down** hold the payments, with the date in column B and the amount in column C.

Exports keep this layout, including the `SUM` formulas.

## Publishing

`.github/workflows/loan-desk-pages.yml` deploys `dist/` to GitHub Pages. It only runs when started
by hand. Before the first run, turn on Pages once: **Settings → Pages → Source: GitHub Actions**.
