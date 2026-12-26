/**
 * End-to-end check of the built Loan Desk in headless Chromium.
 *   Part 1, phone (390 px): every daily flow, Excel download / re-import, backups, PIN, offline.
 *   Part 2, desktop (1280 px): the live Excel link against a simulated file, including an
 *   edit made in "Excel" while the app has unsaved changes, a conflict, and the backups.
 * Run: npm run e2e -w @vsm/loan-desk   (needs Playwright's Chromium)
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
const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const daysAgo = (n) => { const d = new Date(); d.setDate(d.getDate() - n); return iso(d); };

function harness(p, tag) {
  p.setDefaultTimeout(10000);
  const errors = [];
  p.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  p.on('pageerror', (e) => errors.push(e.message));
  p.on('dialog', (d) => {
    if (d.type() === 'beforeunload') return d.accept();
    errors.push(`unexpected native dialog: ${d.type()} ${d.message()}`);
    d.dismiss();
  });
  const step = async (name, fn) => {
    try { await fn(); console.log('ok   ', tag, name); }
    catch (e) {
      failures++;
      console.log('FAIL ', tag, name, '-', String(e.message).split('\n')[0]);
      await p.screenshot({ path: path.join(tmp, `fail-${failures}.png`), fullPage: true }).catch(() => {});
    }
  };
  const toast = (re) => p.locator('#toast').filter({ hasText: re }).waitFor({ timeout: 8000 });
  const nav = (name) => p.locator('#nav button', { hasText: name }).click();
  const expectText = (text, root = p) => root.getByText(text).first().waitFor({ timeout: 8000 });
  const cfm = p.locator('#cfm');
  const choose = (name) => cfm.getByRole('button', { name, exact: true }).click();
  const drawer = p.locator('#dlg');
  const addLoan = async (o) => {
    await nav('Loans');
    await p.getByRole('button', { name: 'Add loan' }).click();
    await p.locator('#f_no').fill(o.no);
    await p.locator('#f_name').fill(o.name);
    if (o.phone) await p.locator('#f_phone').fill(o.phone);
    if (o.area) await p.locator('#f_native').fill(o.area);
    await p.locator('#f_pr').fill(o.amount);
    if (o.start) await p.locator('#f_st').fill(o.start);
    await p.getByRole('button', { name: 'Save loan' }).click();
    await toast(/Loan saved/);
  };
  const closeDrawer = () => drawer.getByRole('button', { name: 'Close', exact: true }).click();
  return { errors, step, toast, nav, expectText, cfm, choose, drawer, addLoan, closeDrawer };
}

async function phone(browser) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, acceptDownloads: true });
  const p = await ctx.newPage();
  const { errors, step, toast, nav, expectText, cfm, choose, drawer, addLoan, closeDrawer } = harness(p, '[phone]');
  await p.goto(URL_);

  await step('first run is empty and offers import', async () => {
    await expectText('Welcome to VSM Finance');
    await p.getByRole('button', { name: 'Import Excel workbook' }).waitFor();
  });

  await step('add a loan, record a UPI payment with a remark in its drawer', async () => {
    await addLoan({ no: '201', name: 'Test Borrower A', phone: '98765 43210', amount: '10000', area: 'Sholai' });
    await p.locator('#pa').fill('150');
    await p.locator('#pm').selectOption('UPI');
    await p.locator('#pn').fill('gpay ref 1');
    await drawer.getByRole('button', { name: 'Add payment' }).click();
    await toast(/₹150 from Test Borrower A #201 recorded/);
    await expectText('₹9,850', drawer);
    await expectText('gpay ref 1', drawer);
  });

  await step('Undo in the toast voids the payment and keeps it in the history', async () => {
    await p.locator('#pa').fill('100');
    await drawer.getByRole('button', { name: 'Add payment' }).click();
    await expectText('Already paid on this day', cfm);
    await choose('Record another payment');
    await p.locator('#toast').getByRole('button', { name: 'Undo' }).click();
    await toast(/Payment undone/);
    await expectText('Voided: Undone right after entry', drawer);
    await expectText('₹9,850', drawer);
  });

  await step('overpayment needs a decision; cancelling records nothing', async () => {
    await p.locator('#pa').fill('20000');
    await drawer.getByRole('button', { name: 'Add payment' }).click();
    await expectText('More than the balance', cfm);
    await choose('Cancel');
    await expectText('₹9,850', drawer);
  });

  await step('correct a payment: old entry voided with the reason, new entry added', async () => {
    await drawer.locator('tr', { hasText: 'gpay ref 1' }).getByRole('button', { name: 'Correct' }).click();
    await p.locator('#q_a').fill('200');
    await choose('Save correction');
    await toast(/Reason is required/);
    await p.locator('#q_why').fill('typed 150 instead of 200');
    await choose('Save correction');
    await toast(/Payment corrected/);
    await expectText('Voided: Corrected: typed 150 instead of 200', drawer);
    await expectText('₹9,800', drawer);
    await closeDrawer();
  });

  await step('Collect: type and press Enter, the cursor moves on; duplicate guard asks', async () => {
    await addLoan({ no: '202', name: 'Test Borrower B', amount: '5000', area: 'Tiruvarur' });
    await closeDrawer();
    await nav('Collect');
    const a = p.locator('.crow', { hasText: 'Test Borrower B' }).locator('input.ci');
    await a.fill('250');
    await a.press('Enter');
    await toast(/₹250 from Test Borrower B #202 recorded/);
    await p.locator('.crow.done', { hasText: 'Test Borrower B' }).waitFor();
    await expectText('₹450');
    // second payment the same day from the drawer asks first
    await p.locator('.crow', { hasText: 'Test Borrower B' }).getByRole('button', { name: 'Test Borrower B', exact: true }).click();
    await p.locator('#pa').fill('10');
    await drawer.getByRole('button', { name: 'Add payment' }).click();
    await expectText('Already paid on this day', cfm);
    await choose('Cancel');
    await closeDrawer();
  });

  await step('Home: hero, 30-day chart with tooltip, backup nudge, data check', async () => {
    await nav('Home');
    await expectText('No backup yet.');
    await expectText('2 of 2');
    await expectText('active loans paid');
    await p.locator('#chart').waitFor();
    await p.locator('#chart').evaluate((e) => e.scrollIntoView({ block: 'center' })); // clear of the bottom nav; scrolling hides the tooltip, so settle first
    await p.waitForTimeout(200);
    await p.locator('#chart g[data-i="29"] rect.hit').hover();
    await p.locator('#tip', { hasText: '₹450' }).waitFor();
    await p.locator('#tip', { hasText: '2 loans paid' }).waitFor();
    await expectText('Nobody is behind');
    if (await p.locator('.banner.crim').count()) throw new Error('data check error banner shown');
  });

  await step('audit log lists the payment, the undo and the correction', async () => {
    await nav('Excel');
    for (const t of ['Payment', 'Voided payment', 'Corrected payment', 'Loan added']) await expectText(t, p.locator('main'));
    const [dl] = await Promise.all([p.waitForEvent('download'), p.getByRole('button', { name: 'Export full log (CSV)' }).click()]);
    const f = path.join(tmp, 'audit.csv');
    await dl.saveAs(f);
    const csv = fs.readFileSync(f, 'utf8');
    if (!/Corrected payment.*Test Borrower A.*"200"/.test(csv) || !csv.includes('typed 150 instead of 200') || !csv.includes('"UPI"')) throw new Error('audit CSV incomplete');
  });

  let xlsx;
  await step('download the Excel (counts as a backup)', async () => {
    await nav('Excel');
    const [dl] = await Promise.all([p.waitForEvent('download'), p.getByRole('button', { name: 'Download Excel' }).click()]);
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
    await expectText('₹9,800');
    await expectText('₹4,750');
  });

  await step('needs attention: severity, search by area, quick Collect; multi-loan badge', async () => {
    await addLoan({ no: '204', name: 'Old Debtor', amount: '3000', area: 'Deepakudi', start: daysAgo(70) });
    await closeDrawer();
    await addLoan({ no: '205', name: 'Test Borrower A', amount: '2000', area: 'Sholai', start: daysAgo(20) });
    await closeDrawer();
    await nav('Home');
    const row = p.locator('.arow', { hasText: 'Old Debtor' });
    await row.locator('.pill.high').waitFor();
    await p.locator('.arow', { hasText: 'Test Borrower A' }).locator('.pill.mid').waitFor();
    await p.locator('#aq').fill('deepak');
    await p.locator('.arow').first().waitFor();
    if ((await p.locator('.arow').count()) !== 1) throw new Error('search did not filter');
    await p.locator('#aq').fill('');
    // Area picker: typing narrows the list (hidden options must really disappear).
    await p.locator('#dd_attention').click();
    await p.locator('#msq').fill('deepa');
    const vis = await p.locator('#menu [data-a=setarea]').evaluateAll((xs) => xs.filter((x) => x.offsetParent !== null).map((x) => x.dataset.f));
    if (vis.length !== 1 || vis[0] !== 'deepakudi') throw new Error('area search shows ' + JSON.stringify(vis));
    await p.keyboard.press('Escape');
    await p.locator('.arow', { hasText: 'Test Borrower A' }).getByRole('button', { name: '2 active loans' }).click();
    await expectText('Combined balance', cfm);
    await expectText('₹11,800', cfm);
    await choose('Close');
    await row.getByRole('button', { name: 'Collect' }).click();
    await expectText('Collect from Old Debtor #204', cfm);
    await p.locator('#q_a').fill('300');
    await choose('Record');
    await toast(/₹300 from Old Debtor #204 recorded/);
  });

  let enc;
  await step('encrypted backup, then restore it with the passphrase', async () => {
    await nav('Excel');
    await p.getByRole('button', { name: 'Encrypted backup' }).click();
    await p.locator('#q_pp1').fill('correct horse 42');
    await p.locator('#q_pp2').fill('correct horse 42');
    const [dl] = await Promise.all([p.waitForEvent('download'), choose('OK')]);
    enc = path.join(tmp, 'backup.enc.json');
    await dl.saveAs(enc);
    const raw = fs.readFileSync(enc, 'utf8');
    if (raw.includes('Test Borrower')) throw new Error('backup is not encrypted');
    const chooser = p.waitForEvent('filechooser');
    await p.getByRole('button', { name: 'Restore backup' }).click();
    await (await chooser).setFiles(enc);
    await p.locator('#q_pp1').fill('correct horse 42');
    await choose('OK');
    await expectText('4 loans', cfm);
    await choose('Replace data');
    await toast(/Backup restored/);
  });

  await step('PIN lock: wrong PIN refused, right PIN opens', async () => {
    await nav('Excel');
    await p.getByRole('button', { name: 'Set PIN' }).click();
    await p.locator('#q_p1').fill('2580');
    await p.locator('#q_p2').fill('2580');
    await choose('Save');
    await toast(/PIN saved/);
    await p.getByRole('button', { name: 'Lock now' }).click();
    const tap = async (pin) => { for (const d of pin) await p.locator(`#lock .k[data-k="${d}"]`).click(); };
    // Four taps and no Unlock press: the lock checks on the last digit.
    await tap('1111');
    await p.locator('#lmsg', { hasText: 'Wrong PIN' }).waitFor();
    if (await p.locator('#lgo').isVisible()) throw new Error('the arrow key shows although the PIN length is known');
    await tap('2580');
    await expectText('Excel & settings');
    // The hardware keyboard works too.
    await p.getByRole('button', { name: 'Lock now' }).click();
    await p.locator('#lock').waitFor();
    await p.keyboard.type('2580');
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
    await p.locator('#lock .k[data-k="2"]').waitFor({ timeout: 8000 });
    for (const d of '2580') await p.locator(`#lock .k[data-k="${d}"]`).click();
    await expectText('Collected today');
    await ctx.setOffline(false);
  });

  await step('no console errors, CSP violations or native dialogs', async () => {
    if (errors.length) throw new Error(errors.join(' | '));
  });
  await ctx.close();
}

/*
 * A simulated linked Excel file: showOpenFilePicker returns a handle backed by memory,
 * with the same calls the app uses (getFile, createWritable, permissions). The test edits
 * the "file" with the page's own ExcelJS, the way a person would in Excel.
 */
const FAKE_FSA = () => {
  const store = { name: 'VSM Finance.xlsx', bytes: null, mtime: 1, writes: 0 };
  window.__xl = store;
  const handle = {
    kind: 'file',
    name: store.name,
    async getFile() { return new File([store.bytes], store.name, { lastModified: store.mtime }); },
    async queryPermission() { return 'granted'; },
    async requestPermission() { return 'granted'; },
    async createWritable() {
      let buf = null;
      return {
        async write(b) { buf = new Uint8Array(b.buffer ? b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) : b); },
        async close() { store.bytes = buf; store.mtime += 1000; store.writes++; },
        async abort() { buf = null; },
      };
    },
  };
  window.showOpenFilePicker = async () => [handle];
};

async function desktop(browser, xlsxPath) {
  if (!fs.existsSync(xlsxPath)) {
    failures++;
    console.log('FAIL  [desk]  skipped: the phone part did not produce a workbook');
    return;
  }
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, acceptDownloads: true });
  await ctx.addInitScript(FAKE_FSA);
  const p = await ctx.newPage();
  const { errors, step, toast, nav, expectText, cfm, choose, drawer, addLoan, closeDrawer } = harness(p, '[desk] ');
  await p.goto(URL_);
  const bytes = [...fs.readFileSync(xlsxPath)];
  await p.evaluate((b) => { window.__xl.bytes = new Uint8Array(b); }, bytes);
  // "Excel" edits: load the file with the page's ExcelJS, change cells, save with a new time.
  // ops: {sheet, addr, value} | {sheet, addr, date:'YYYY-MM-DD'} | {sheet, clearAmount}
  const excelEdit = (ops) => p.evaluate(async (ops) => {
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(window.__xl.bytes);
    for (const o of ops) {
      const ws = wb.getWorksheet(o.sheet) || wb.addWorksheet(o.sheet);
      if (o.rows) { o.rows.forEach((r, i) => { ws.getRow(i + 1).values = r; }); continue; }
      if (o.clearAmount !== undefined) {
        for (let r = 5; r < 106; r++) if (ws.getCell(r, 3).value === o.clearAmount) { ws.getCell(r, 2).value = null; ws.getCell(r, 3).value = null; }
      } else if (o.date) ws.getCell(o.addr).value = new Date(o.date + 'T00:00:00Z');
      else ws.getCell(o.addr).value = o.value;
    }
    window.__xl.bytes = new Uint8Array(await wb.xlsx.writeBuffer());
    window.__xl.mtime += 1000;
  }, ops);
  const payInDrawer = async (name, amount) => {
    await nav('Loans');
    await p.getByRole('button', { name, exact: true }).first().click();
    await p.locator('#pa').fill(amount);
    await drawer.getByRole('button', { name: 'Add payment' }).click();
    await choose('Record another payment'); // already paid today in the phone part
  };
  const readBook = () => p.evaluate(async () => {
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(window.__xl.bytes);
    const o = {};
    wb.eachSheet((ws) => { const pays = []; for (let r = 5; r < 106; r++) { const v = ws.getCell(r, 3).value; if (typeof v === 'number') pays.push(v); } o[ws.name] = { name: ws.getCell('B2').value, pays, d5: ws.getCell('D5').value }; });
    return o;
  });

  await step('link the Excel file: loans come in', async () => {
    await nav('Excel');
    await p.getByRole('button', { name: 'Link Excel file' }).click();
    await toast(/Excel: 0 changed, 2 new/);
    await expectText('VSM Finance.xlsx · synced');
  });

  await step('a payment in the app is written into the file, after a backup', async () => {
    await payInDrawer('Test Borrower A', '75.50');
    await toast(/Saved to VSM Finance.xlsx/);
    await p.keyboard.press('Escape');
    const book = await readBook();
    if (!book['201'].pays.includes(75.5)) throw new Error('payment not in file: ' + JSON.stringify(book['201'].pays));
    if (book['201'].d5.formula !== 'SUM(E2-C106)') throw new Error('balance formula changed');
    await nav('Excel');
    await p.locator('#bklist', { hasText: /VSM_Finance_\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}\.xlsx/ }).waitFor();
  });

  await step('an edit made in Excel merges into the app without losing the app\'s own new payment', async () => {
    // Excel adds a payment for B while the app (busy) records one for A; nothing may be lost.
    await excelEdit([{ sheet: '202', addr: 'B6', date: '2026-01-05' }, { sheet: '202', addr: 'C6', value: 99 }]);
    // Hold the "Already paid on this day" question open past one Excel poll (every 3 s), so the merge
    // replaces the loan objects while the question is open. The payment must still land.
    await nav('Loans');
    await p.getByRole('button', { name: 'Test Borrower A', exact: true }).first().click();
    await p.locator('#pa').fill('12');
    await drawer.getByRole('button', { name: 'Add payment' }).click();
    await expectText('Already paid on this day', cfm);
    await p.waitForTimeout(4500);
    await choose('Record another payment');
    await toast(/₹12 from Test Borrower A #201 recorded/);
    await p.keyboard.press('Escape');
    // Wait on the file itself: the "Saved" toast can be replaced by the payment's Undo toast when the
    // Excel poll lands first, so it is not a reliable signal.
    let book = await readBook();
    for (let i = 0; i < 60 && !(book['202'].pays.includes(99) && book['201'].pays.includes(12)); i++) {
      await p.waitForTimeout(250);
      book = await readBook();
    }
    if (!book['202'].pays.includes(99)) throw new Error('Excel edit lost: ' + JSON.stringify(book['202'].pays));
    if (!book['201'].pays.includes(12)) throw new Error('app payment lost: ' + JSON.stringify(book['201'].pays));
  });

  await step('a payment deleted in Excel needs a decision; "Use Excel" voids it with a reason', async () => {
    await excelEdit([
      { sheet: '202', clearAmount: 99 },
      { sheet: '340', rows: [['No', 'Name', 'Work', 'Native', 'Amount', 'Date'], [340, 'Test Borrower New', '', 'Sholai', 5000, '01/12/2026']] },
    ]);
    await p.locator('.banner', { hasText: 'needs your decision' }).waitFor({ timeout: 10000 });
    // A loan that is only in Excel does not wait for the decision, and the page says which file it read.
    await nav('Loans');
    await p.getByRole('button', { name: 'Test Borrower New', exact: true }).first().waitFor();
    await p.locator('#readline', { hasText: /VSM Finance\.xlsx.*to #340/ }).waitFor();
    await p.getByRole('button', { name: 'Review changes' }).first().click();
    await expectText('Payments removed in Excel', cfm);
    await choose("Use Excel's version");
    await nav('Loans');
    await p.getByRole('button', { name: 'Test Borrower B', exact: true }).first().click();
    await expectText('Voided: Removed in Excel', drawer);
  });

  await step('a name changed in both places: "Keep the app" writes the app version back', async () => {
    await drawer.getByRole('button', { name: 'Edit loan' }).click();
    await p.locator('#f_name').fill('Borrower B (app)');
    // the edit is saved to Excel right away, so make the conflicting Excel edit first by pausing writes
    await excelEdit([{ sheet: '202', addr: 'B2', value: 'Borrower B (excel)' }]);
    await p.getByRole('button', { name: 'Save loan' }).click();
    await p.locator('.banner', { hasText: 'needs your decision' }).waitFor({ timeout: 10000 });
    await p.keyboard.press('Escape');
    await p.getByRole('button', { name: 'Review changes' }).first().click();
    await expectText('Changed in both places', cfm);
    await choose("Keep the app's version");
    await toast(/Saved to VSM Finance.xlsx/);
    const book = await readBook();
    if (book['202'].name !== 'Borrower B (app)') throw new Error('app version not written: ' + book['202'].name);
  });

  await step('Collect ⋯ menu: settle asks first with the balance, then records it; the brand resets to Today', async () => {
    await addLoan({ no: '206', name: 'Test Borrower S', amount: '1000', area: 'Sholai' });
    await closeDrawer();
    await nav('Collect');
    const row = p.locator('.crow', { hasText: 'Test Borrower S' });
    if ((await row.locator('input.ci').inputValue()) !== '10') throw new Error('amount not pre-filled with the usual installment');
    await row.locator('[data-a="cmenu"]').click();
    await p.locator('#menu').getByRole('menuitem', { name: 'Close / settle loan' }).click();
    await expectText('Remaining balance to collect', cfm);
    await choose('Cancel');
    if (await p.locator('.crow.done', { hasText: 'Test Borrower S' }).count()) throw new Error('cancelled settle recorded a payment');
    await row.locator('[data-a="cmenu"]').click();
    await p.locator('#menu').getByRole('menuitem', { name: 'Close / settle loan' }).click();
    await choose('Settle ₹1,000');
    await toast(/₹1,000 from Test Borrower S #206 recorded/);
    await p.locator('#cq').fill('zzz-no-match');
    await p.locator('#cd').fill(daysAgo(1));
    await p.locator('#cd').dispatchEvent('change');
    await p.locator('aside .brand').click();
    await p.locator('h1', { hasText: 'Today' }).waitFor();
    await nav('Collect');
    if ((await p.locator('#cq').inputValue()) !== '') throw new Error('brand did not clear the search');
    if ((await p.locator('#cd').inputValue()) === daysAgo(1)) throw new Error('brand did not reset the date');
  });

  await step('desktop screenshots for review', async () => {
    await nav('Home');
    await p.screenshot({ path: path.join(tmp, 'desktop-home.png'), fullPage: true });
    await nav('Collect');
    await p.screenshot({ path: path.join(tmp, 'desktop-collect.png'), fullPage: true });
  });

  await step('no console errors, CSP violations or native dialogs', async () => {
    if (errors.length) throw new Error(errors.join(' | '));
  });
  await ctx.close();
}

/*
 * One book at a time, with the browser's own file handles (private file system), which survive a reload the way
 * a picked file does. Permission is simulated: gone after each page load, granted only when asked for.
 */
async function switching(browser) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  await ctx.addInitScript(() => {
    let perm = sessionStorage.getItem('perm0') ? 'prompt' : 'granted';
    sessionStorage.setItem('perm0', '1');
    window.__asks = 0;
    window.__deny = false;
    FileSystemHandle.prototype.queryPermission = async () => perm;
    FileSystemHandle.prototype.requestPermission = async () => { window.__asks++; return (perm = window.__deny ? 'denied' : 'granted'); };
    const getFile = FileSystemFileHandle.prototype.getFile;
    FileSystemFileHandle.prototype.getFile = async function () { if (window.__strict && perm !== 'granted') throw new DOMException('not allowed', 'NotAllowedError'); return getFile.call(this); };
    window.showOpenFilePicker = async () => [await (await navigator.storage.getDirectory()).getFileHandle(window.__pick)];
    window.__book = async (name, from, to, who) => {
      const wb = new ExcelJS.Workbook();
      for (let i = from; i <= to; i++) {
        const ws = wb.addWorksheet(String(i));
        ws.getRow(1).values = ['No', 'Name', 'Work', 'Native', 'Amount', 'Date'];
        ws.getRow(2).values = [i, `${who} ${i}`, '', 'Sholai', who === 'Test Alpha' ? 5000 : 7000, who === 'Test Alpha' ? '01/11/2026' : '02/11/2026'];
      }
      const w = await (await (await navigator.storage.getDirectory()).getFileHandle(name, { create: true })).createWritable();
      await w.write(await wb.xlsx.writeBuffer());
      await w.close();
    };
    window.__read = async (name) => {
      const wb = new ExcelJS.Workbook();
      await wb.xlsx.load(await (await (await (await navigator.storage.getDirectory()).getFileHandle(name)).getFile()).arrayBuffer());
      return wb.worksheets.map((w) => ({ no: w.name, name: w.getCell('B2').value, pay: w.getCell('C5').value }));
    };
  });
  const p = await ctx.newPage();
  const { errors, step, toast, nav, expectText, cfm, choose, drawer, closeDrawer } = harness(p, '[books]');
  await p.goto(URL_);
  await p.evaluate(async () => {
    await window.__book('old.xlsx', 101, 103, 'Test Alpha');
    await window.__book('newer.xlsx', 101, 105, 'Test Alpha');
    await window.__book('other.xlsx', 101, 102, 'Test Beta');
  });
  const link = async (name) => {
    await p.evaluate((n) => { window.__pick = n; }, name);
    await nav('Excel');
    await p.locator('[data-a=connect]').first().click();
  };
  const names = async () => {
    await nav('Loans');
    await p.locator('#m [data-a=filter][data-f=all]').click();
    return (await p.locator('#list [data-a=open].lnk, #list .t-name').allInnerTexts()).map((x) => x.trim());
  };
  const expectNames = async (who, n) => {
    const got = await names();
    if (got.length !== n || got.some((x) => !x.startsWith(who))) throw new Error(`expected ${n} × ${who}, got ${got.join(', ')}`);
  };
  const pay = async (name, amount) => {
    await nav('Loans');
    await p.getByRole('button', { name, exact: true }).first().click();
    await p.locator('#pa').fill(amount);
    await drawer.getByRole('button', { name: 'Add payment' }).click();
    await toast(/recorded/);
    await closeDrawer();
  };

  await step('a newer copy of the same book updates the app with no question', async () => {
    await link('old.xlsx');
    await toast(/3 new/);
    await expectNames('Test Alpha', 3);
    await link('newer.xlsx');
    await toast(/2 new/);
    if (await cfm.isVisible()) throw new Error('asked a question for the same book');
    await expectNames('Test Alpha', 5);
  });

  await step('a different book asks, Cancel changes nothing, Switch shows only the new book', async () => {
    await link('other.xlsx');
    await expectText('This is a different loan book', cfm);
    await choose('Cancel');
    await expectNames('Test Alpha', 5);
    await link('other.xlsx');
    await choose('Switch to this book');
    await toast(/2 new/);
    await expectNames('Test Beta', 2);
    const old = await p.evaluate(() => window.__read('newer.xlsx'));
    if (old.length !== 5 || old.some((x) => !x.name.startsWith('Test Alpha'))) throw new Error('the old file was changed');
  });

  await step('Bring back returns the old book with its link; the other book becomes the kept copy', async () => {
    await nav('Excel');
    await p.locator('[data-a=undoclear]').click();
    await choose('Bring back');
    await toast(/5 loans brought back/);
    await expectNames('Test Alpha', 5);
    await nav('Excel');
    await p.locator('#undo', { hasText: '2 loans from other.xlsx' }).waitFor();
    await p.locator('.chip.live').waitFor();
  });

  await step('after reopening, the first click asks for the file once, and payments reach it again', async () => {
    await p.reload();
    await p.locator('.banner', { hasText: 'needs your permission' }).waitFor();
    if (await p.evaluate(() => window.__asks)) throw new Error('asked before any click');
    await nav('Loans');
    await p.locator('.chip.live').waitFor();
    if ((await p.evaluate(() => window.__asks)) !== 1) throw new Error('should ask exactly once');
    await pay('Test Alpha 104', '70');
    await toast(/Saved to newer\.xlsx/);
    const f = await p.evaluate(() => window.__read('newer.xlsx'));
    if (f.find((x) => x.no === '104').pay !== 70) throw new Error('payment not in the file');
  });

  await step('Sync now asks for permission itself; a refusal is explained in plain words, then Reconnect works', async () => {
    await p.reload();
    await p.evaluate(() => { window.__strict = true; window.__deny = true; });
    await p.locator('.banner', { hasText: 'needs your permission' }).waitFor();
    // Go to the Excel tab without a click, so the first click is Sync now.
    await p.locator('#nav button', { hasText: 'Excel' }).evaluate((b) => b.dispatchEvent(new MouseEvent('click', { bubbles: true })));
    await p.locator('.banner', { hasText: 'did not give access' }).or(p.locator('[data-a=pullnow]')).first().waitFor();
    await p.locator('[data-a=pullnow]').click();
    await toast(/did not give access to “newer\.xlsx”/);
    if (await p.getByText('Failed to execute').count()) throw new Error('raw browser error shown');
    await p.evaluate(() => { window.__deny = false; });
    await p.locator('[data-a=pullnow]').click();
    await p.locator('.chip.live').waitFor();
    if (await p.getByText('did not give access').locator('visible=true').count() && await p.locator('.banner', { hasText: 'did not give access' }).count()) throw new Error('old error still shown');
    await p.evaluate(() => { window.__strict = false; });
  });

  await step('Unlink offers to save what is waiting, then clears the app; the file keeps everything', async () => {
    await p.locator('#nav button', { hasText: 'Excel' }).click();
    await p.locator('#s_write').uncheck();
    await pay('Test Alpha 105', '90');
    await nav('Excel');
    await p.locator('#s_write').evaluate((x) => { x.checked = true; }); // not saved yet: only the box
    await p.locator('[data-a=disc]').click();
    await expectText('1 entry has not reached Excel yet', cfm);
    await choose('Cancel');
    await p.locator('#s_write').dispatchEvent('change');
    await toast(/Saved to newer\.xlsx/);
    await p.locator('[data-a=disc]').click();
    await choose('Unlink and clear');
    await toast(/App cleared/);
    await p.reload();
    await expectText('Welcome to VSM Finance');
    const f = await p.evaluate(() => window.__read('newer.xlsx'));
    if (f.length !== 5 || f.find((x) => x.no === '105').pay !== 90) throw new Error('file lost data: ' + JSON.stringify(f));
    await link('other.xlsx');
    await toast(/2 new/);
    await expectNames('Test Beta', 2);
  });

  await step('no console errors, CSP violations or native dialogs', async () => {
    if (errors.length) throw new Error(errors.join(' | '));
  });
  await ctx.close();
}

/* A new version reaches the user on the next open, although the host lets browsers cache files (as GitHub Pages does). */
async function updates(browser) {
  const dist = path.join(__dirname, '..', 'dist');
  let ver = 1;
  const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.woff2': 'font/woff2' };
  const srv = require('node:http').createServer((q, r) => {
    let f = new URL(q.url, 'http://x').pathname;
    if (f.endsWith('/')) f += 'index.html';
    let b;
    try { b = fs.readFileSync(path.join(dist, path.normalize(f))); } catch { return r.writeHead(404).end(); }
    if (f.endsWith('index.html')) b = Buffer.from(b.toString().replace(/<title>[^<]*/, `<title>v${ver}`));
    if (f.endsWith('sw.js')) b = Buffer.from(b.toString().replace(/const CACHE = '([^']+)'/, `const CACHE = '$1-v${ver}'`));
    r.writeHead(200, { 'content-type': types[path.extname(f)] || 'application/octet-stream', 'cache-control': 'max-age=600' }).end(b);
  });
  await new Promise((res) => srv.listen(PORT + 1, res));
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const p = await ctx.newPage();
  const { errors, step } = harness(p, '[update]');
  const url = `http://localhost:${PORT + 1}/`;
  const title = (v) => p.waitForFunction((x) => document.title === x, v, { timeout: 10000 });
  await step('opening the app shows a new version by itself, not the old copy', async () => {
    await p.goto(url);
    await p.waitForFunction(() => navigator.serviceWorker.controller);
    await p.reload();
    await title('v1');
    ver = 2;
    await p.reload();
    await title('v2');
  });
  await step('someone already working gets a button instead of a sudden reload', async () => {
    await p.reload();
    await p.waitForTimeout(300);
    await p.mouse.click(700, 20);
    ver = 3;
    await p.evaluate(async () => { await (await navigator.serviceWorker.getRegistration()).update(); });
    await p.locator('#newver').waitFor();
    if ((await p.title()) !== 'v2') throw new Error('reloaded under the user');
    await p.getByRole('button', { name: 'Update now' }).click();
    await title('v3');
  });
  await step('no console errors, CSP violations or native dialogs', async () => {
    if (errors.length) throw new Error(errors.join(' | '));
  });
  await ctx.close();
  srv.close();
}

/* Guards that need their own browser contexts: one open copy, no framing, storage beyond localStorage. */
async function guards(browser) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const p = await ctx.newPage();
  const { errors, step, toast, expectText, addLoan, closeDrawer, drawer } = harness(p, '[guard]');
  await p.goto(URL_);
  await expectText('Welcome to VSM Finance');

  await step('a second tab of the app is stopped, so two copies cannot overwrite each other', async () => {
    const p2 = await ctx.newPage();
    await p2.goto(URL_);
    await p2.locator('#gate', { hasText: 'Already open' }).waitFor();
    if (await p2.locator('#m .top').count()) throw new Error('the second tab rendered the app');
    await p2.close();
    await expectText('Welcome to VSM Finance'); // the first copy keeps working
  });

  await step('inside another page\'s frame the app refuses to run (clickjacking)', async () => {
    const p3 = await ctx.newPage();
    await p3.setContent(`<iframe src="${URL_}" width="390" height="600"></iframe>`);
    await p3.frameLocator('iframe').locator('#gate', { hasText: 'Open Loan Desk directly' }).waitFor();
    await p3.close();
  });
  await ctx.close();

  // localStorage refuses every write (as when its ~5 MB are full): IndexedDB must carry the book.
  const full = await browser.newContext({ viewport: { width: 390, height: 844 } });
  await full.addInitScript(() => {
    const set = Storage.prototype.setItem;
    Storage.prototype.setItem = function (k, v) {
      if (String(k).startsWith('loandesk_v')) throw new DOMException('quota', 'QuotaExceededError');
      return set.call(this, k, v);
    };
  });
  const q = await full.newPage();
  const g = harness(q, '[guard]');
  await q.goto(URL_);
  await g.step('localStorage full: entries are kept in IndexedDB and survive a reload', async () => {
    await g.addLoan({ no: '301', name: 'Test Borrower Q', amount: '3000', area: 'Sholai' });
    await q.locator('#pa').fill('120');
    await g.drawer.getByRole('button', { name: 'Add payment' }).click();
    await g.toast(/₹120 from Test Borrower Q #301 recorded/);
    await g.closeDrawer();
    await q.waitForTimeout(300);
    await q.reload();
    await g.nav('Loans');
    await g.expectText('Test Borrower Q');
    await g.expectText('₹2,880');
    if (await q.getByText('not saving data').count()) throw new Error('storage warning shown although IndexedDB works');
  });
  await g.step('no console errors in the guard checks', async () => {
    const all = [...errors, ...g.errors];
    if (all.length) throw new Error(all.join(' | '));
  });
  await full.close();
}

async function main() {
  const server = spawn(process.execPath, [path.join(__dirname, '..', 'scripts', 'serve.mjs')], {
    env: { ...process.env, PORT: String(PORT) },
    stdio: 'ignore',
  });
  await new Promise((r) => setTimeout(r, 600));
  const browser = await chromium.launch();
  try {
    await phone(browser);
    await desktop(browser, path.join(tmp, 'book.xlsx'));
    await switching(browser);
    await updates(browser);
    await guards(browser);
  } finally {
    await browser.close();
    server.kill();
  }
  console.log(failures ? `\n${failures} step(s) failed. Screenshots in ${tmp}` : `\nAll steps passed. Screenshots in ${tmp}`);
  process.exit(failures ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
