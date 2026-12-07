/**
 * End-to-end check of the built Loan Desk in headless Chromium at phone size.
 * Run: npm run e2e -w @vsm/loan-desk   (needs Playwright's Chromium; preinstalled in CI images)
 *
 * Uses only made-up borrowers. Fails on any step error, console error or CSP violation.
 */
const { chromium } = require('playwright');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const PORT = 4311;
const URL_ = `http://localhost:${PORT}/`;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'loandesk-e2e-'));
let failures = 0;

async function main() {
  const server = spawn(process.execPath, [path.join(__dirname, '..', 'scripts', 'serve.mjs')], {
    env: { ...process.env, PORT: String(PORT) },
    stdio: 'ignore',
  });
  await new Promise((r) => setTimeout(r, 600));
  const browser = await chromium.launch();
  try {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, acceptDownloads: true });
    const p = await ctx.newPage();
    const errors = [];
    p.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
    p.on('pageerror', (e) => errors.push(e.message));
    p.on('dialog', (d) => d.accept());
    const toast = (re) => p.locator('#toast').filter({ hasText: re }).waitFor({ timeout: 8000 });
    const nav = (name) => p.locator('#nav button', { hasText: name }).click();

    const step = async (name, fn) => {
      try { await fn(); console.log('ok   ', name); }
      catch (e) {
        failures++;
        console.log('FAIL ', name, '-', String(e.message).split('\n')[0]);
        await p.screenshot({ path: path.join(tmp, `fail-${failures}.png`), fullPage: true }).catch(() => {});
      }
    };
    const expectText = async (text) => { await p.getByText(text).first().waitFor({ timeout: 8000 }); };

    await p.goto(URL_);

    await step('first run is empty and offers import', async () => {
      await expectText('Welcome to VSM Finance');
      await p.getByRole('button', { name: 'Import Excel workbook' }).waitFor();
    });

    const addLoan = async (no, name, phone, amount) => {
      await nav('Loans');
      await p.getByRole('button', { name: 'Add loan' }).click();
      await p.locator('#f_no').fill(no);
      await p.locator('#f_name').fill(name);
      await p.locator('#f_phone').fill(phone);
      await p.locator('#f_pr').fill(amount);
      await p.getByRole('button', { name: 'Save loan' }).click();
      await toast(/Loan saved/);
    };

    await step('add a loan by hand, then a payment in its passbook', async () => {
      await addLoan('201', 'Test Borrower A', '98765 43210', '10000');
      await p.locator('#pa').fill('150');
      await p.getByRole('button', { name: 'Add payment' }).click();
      await toast(/Payment added/);
      await expectText('₹9,850');
      await p.getByRole('button', { name: 'Close', exact: true }).click();
    });

    await step('collect from the Collect tab with one tap (usual amount)', async () => {
      await addLoan('202', 'Test Borrower B', '', '5000');
      await p.getByRole('button', { name: 'Close', exact: true }).click();
      await nav('Collect');
      const row = p.locator('.col', { hasText: 'Test Borrower B' });
      await row.locator('input.ci').fill('250');
      await row.getByRole('button', { name: 'Add', exact: true }).click();
      await toast(/₹250 added for Test Borrower B/);
      await p.getByText('₹400', { exact: false }).first().waitFor();
    });

    await step('home shows today and nudges for a backup', async () => {
      await nav('Home');
      await expectText('No backup yet.');
      await expectText('2 of 2 active loans paid');
    });

    let xlsx;
    await step('download the updated Excel (counts as a backup)', async () => {
      await nav('Excel');
      const [dl] = await Promise.all([p.waitForEvent('download'), p.getByRole('button', { name: 'Download updated Excel' }).click()]);
      xlsx = path.join(tmp, 'book.xlsx');
      await dl.saveAs(xlsx);
      if (fs.statSync(xlsx).size < 5000) throw new Error('workbook too small');
      await nav('Home');
      if (await p.getByText('No backup yet.').count()) throw new Error('backup nudge still shown');
    });

    await step('wipe the phone, import the Excel back: same loans and balances', async () => {
      await p.evaluate(async () => {
        localStorage.clear();
        await new Promise((r) => { const q = indexedDB.deleteDatabase('loandesk'); q.onsuccess = q.onerror = q.onblocked = () => r(); });
      });
      await p.reload();
      await expectText('Welcome to VSM Finance');
      await p.locator('#fx').setInputFiles(xlsx);
      await toast(/Imported 2 loans/);
      await nav('Loans');
      await expectText('Test Borrower A');
      await expectText('₹9,850');
      await expectText('₹4,750');
    });

    let enc;
    await step('encrypted backup, then restore it with the passphrase', async () => {
      await nav('Excel');
      await p.getByRole('button', { name: 'Encrypted backup' }).click();
      await p.locator('#pp1').fill('correct horse 42');
      await p.locator('#pp2').fill('correct horse 42');
      const [dl] = await Promise.all([p.waitForEvent('download'), p.locator('#ppo').click()]);
      enc = path.join(tmp, 'backup.enc.json');
      await dl.saveAs(enc);
      const raw = fs.readFileSync(enc, 'utf8');
      if (raw.includes('Test Borrower')) throw new Error('backup is not encrypted');
      const chooser = p.waitForEvent('filechooser');
      await p.getByRole('button', { name: 'Restore backup' }).click();
      await (await chooser).setFiles(enc);
      await p.locator('#pp1').fill('correct horse 42');
      await p.locator('#ppo').click();
      await toast(/Backup restored/);
    });

    await step('PIN lock: wrong PIN refused, right PIN opens', async () => {
      await nav('Excel');
      await p.getByRole('button', { name: 'Set PIN' }).click();
      await p.locator('#pn1').fill('2580');
      await p.locator('#pn2').fill('2580');
      await p.getByRole('button', { name: 'Save', exact: true }).click();
      await toast(/PIN saved/);
      await p.getByRole('button', { name: 'Lock now' }).click();
      await p.locator('#lpin').fill('1111');
      await p.locator('#lgo').click();
      await p.locator('#lmsg', { hasText: 'Wrong PIN' }).waitFor();
      await p.locator('#lpin').fill('2580');
      await p.locator('#lgo').click();
      await expectText('Excel & settings');
    });

    await step('installable: manifest with 192 and 512 icons', async () => {
      const m = await p.evaluate(async () => (await fetch('manifest.webmanifest')).json());
      const sizes = m.icons.map((i) => i.sizes);
      if (m.display !== 'standalone' || !sizes.includes('192x192') || !sizes.includes('512x512')) throw new Error(JSON.stringify(m));
      for (const i of m.icons) {
        const ok = await p.evaluate(async (src) => (await fetch(src)).ok, i.src);
        if (!ok) throw new Error('missing ' + i.src);
      }
    });

    await step('opens with no network after the first visit', async () => {
      await p.evaluate(() => navigator.serviceWorker.ready);
      await p.reload();
      await p.evaluate(() => navigator.serviceWorker.ready);
      await ctx.setOffline(true);
      await p.reload();
      await p.locator('#lpin').waitFor({ timeout: 8000 });
      await p.locator('#lpin').fill('2580');
      await p.locator('#lgo').click();
      await expectText('Collected today');
      await ctx.setOffline(false);
    });

    await step('no console errors or CSP violations', async () => {
      if (errors.length) throw new Error(errors.join(' | '));
    });
  } finally {
    await browser.close();
    server.kill();
  }
  console.log(failures ? `\n${failures} step(s) failed. Screenshots in ${tmp}` : '\nAll steps passed.');
  process.exit(failures ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
