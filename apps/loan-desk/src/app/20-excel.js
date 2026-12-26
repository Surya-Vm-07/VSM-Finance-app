/* ---------- integrity ---------- */
let INTEG = reconcile(S.loans, today());
let integSeen = false;
let parseNotes = [];
/** Loan-looking sheets the last Excel read could not import: [{sheet, why}]. Kept across reloads. */
let MISSED = [];
/** What the last Excel read saw: {name, saved, at, loans, lo, hi, gone}. Shown under the Loans list. */
let READ = null;
/** Mistyped payment dates the last read put right, and payment rows it could not count. */
let FIXES = [];
let LOST = [];
/** Items the user has dismissed; they stay in the notes on the Excel tab but do not come back as a banner. */
let SEEN = new Set();
const seenKey = { missed: (m) => `m|${m.sheet}|${m.why}`, fix: (f) => `f|${f.no}|${f.was}|${f.d}|${f.a}`, lost: (x) => `l|${x.no}|${x.d}|${x.a}` };
const unseen = (kind, list) => list.filter((x) => !SEEN.has(seenKey[kind](x)));
const keepRead = () => idbSet('missed', { MISSED, parseNotes, READ, FIXES, LOST, SEEN: [...SEEN].slice(-2000) }).catch(() => {});
const minuteStamp = (t) => `${fmtDMY(stamp(t).slice(0, 10))} ${stamp(t).slice(11, 16)}`;
/** One line that answers "why is my loan not here?": which copy of the file, and where it ends. */
function readLine() {
  if (!READ) return '';
  const gone = READ.gone.length ? ` ${READ.gone.length} more ${READ.gone.length > 1 ? 'were' : 'was'} deleted in the app: ${READ.gone.slice(0, 12).map((n) => `#${esc(n)}`).join(', ')}.` : '';
  return `Last read <b>${esc(READ.name)}</b>${READ.saved ? `, saved ${minuteStamp(READ.saved)}` : ''}: ${READ.loans} loan sheets, <b>#${esc(READ.lo)} to #${esc(READ.hi)}</b>${MISSED.length ? `, ${MISSED.length} not imported` : ''}.${gone}`;
}
function runIntegrity() {
  INTEG = reconcile(S.loans, today());
  return INTEG;
}

/* ---------- Excel file link (File System Access: desktop Chrome / Edge) ---------- */
let H = null;
let perm = { r: false, w: false };
let busy = false;
let lastTry = 0;
let xlErr = '';
let REVIEW = null;
const FSA = typeof window.showOpenFilePicker === 'function';
const loadWb = async (buf) => {
  const wb = new ExcelJS.Workbook();
  if (buf) await wb.xlsx.load(buf);
  return wb;
};
async function sha(buf) {
  const h = await crypto.subtle.digest('SHA-256', buf);
  return Array.from(new Uint8Array(h), (b) => b.toString(16).padStart(2, '0')).join('');
}
const pendingCount = () => S.loans.filter((l) => isDirty(l, S.base[l.id])).length + S.del.length;
/** Linked to an Excel file that this page cannot write to right now: entries queue on the device. */
const xlOffline = () => !!(S.xl && S.xl.write && (!H || !perm.w));
/**
 * Can an entry be kept right now? With browser storage it is saved on the device at once
 * (and queued for Excel). With storage blocked, only a writable linked file can keep it;
 * otherwise recording is locked instead of letting an entry vanish when the page closes.
 */
function canWrite() {
  if (storeOk) return { ok: true, why: '' };
  if (H && perm.w && S.xl && S.xl.write && !REVIEW) return { ok: true, why: '' };
  return { ok: false, why: 'This browser is not keeping data on this device (private window or blocked storage) and no Excel file is connected for writing, so an entry would be lost when the page closes. Open the installed app or a normal window, or reconnect Excel.' };
}
/** One click from the offline queue: get permission back, merge Excel's side, write the queue. */
async function syncXl() {
  if (!FSA) return toast('This browser cannot write to a file. Use Download Excel or Share Excel to send the latest book.');
  if (!H) return connectXl();
  await reconnectXl();
  if (!perm.w) return toast('Excel is still read-only here. Allow editing when Chrome asks, then try again.');
  if (!REVIEW) await pushXl();
  render();
}

async function chkPerm() {
  if (!H) return;
  try {
    perm.r = (await H.queryPermission({ mode: 'read' })) === 'granted';
    perm.w = (await H.queryPermission({ mode: 'readwrite' })) === 'granted';
  } catch {
    perm = { r: false, w: false };
  }
}
async function connectXl() {
  if (!FSA) return toast('This browser cannot link a file. Use Upload Excel instead (Chrome or Edge on a computer can link live).');
  try {
    const [h] = await window.showOpenFilePicker({ types: [{ description: 'Excel workbook', accept: { 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': ['.xlsx'] } }] });
    H = h;
    await idbSet('h', h);
    try {
      await h.requestPermission({ mode: 'readwrite' });
    } catch {
      /* read-only is still useful */
    }
    await chkPerm();
    S.xl = { name: h.name, mtime: 0, size: 0, hash: '', at: '', write: true, dir: S.xl ? S.xl.dir : '' };
    save();
    await pullXl(true);
  } catch (e) {
    if (e.name !== 'AbortError') toast(`Could not open the file: ${e.message}`);
  }
}
async function reconnectXl() {
  if (!H) return;
  try {
    await H.requestPermission({ mode: 'readwrite' });
  } catch {
    try {
      await H.requestPermission({ mode: 'read' });
    } catch {
      /* stays read-only */
    }
  }
  await chkPerm();
  await pullXl(true);
  render();
}
async function disconnectXl() {
  H = null;
  S.xl = null;
  REVIEW = null;
  await idbSet('h', null);
  save();
  render();
  toast('Excel link removed. Your data stays in the app.');
}

/**
 * Bring a parsed workbook into the app. Safe changes apply at once. Anything that would
 * overwrite or drop data in the app waits for a person (REVIEW) and blocks saving to Excel.
 * source: 'link' | 'auto' | 'upload'
 */
function ingest(parsed, buf, meta, source, name) {
  parseNotes = [...parsed.skipped, ...parsed.warnings];
  MISSED = parsed.missed;
  FIXES = parsed.fixes;
  LOST = parsed.lost;
  Object.assign(S, applyDateFixes(S, FIXES));
  const plan = planSync(S, parsed.loans, 'excel', Date.now());
  const inFile = sortLoans(parsed.loans);
  READ = {
    name: name || (S.xl && S.xl.name) || 'workbook',
    saved: (meta && meta.mtime) || 0,
    at: Date.now(),
    loans: inFile.length,
    lo: inFile[0].no,
    hi: inFile[inFile.length - 1].no,
    gone: plan.report.deletedHere,
  };
  keepRead();
  if (plan.review) {
    const fresh = plan.report.addedLoans.length;
    if (fresh) {
      const r = addNewLoans(S, plan);
      S.loans = sortLoans(r.loans);
      S.base = r.base;
      audit('SYNC_IN', { note: `${READ.name}: ${fresh} new; other changes wait for a decision` });
      ITEMS = null;
      save();
      runIntegrity();
    }
    REVIEW = { parsed, buf, meta, source, name, report: plan.report };
    refresh();
    if (source === 'auto') toast('Excel changed in a way that needs your decision. Saving to Excel is paused.');
    else openReview();
    return false;
  }
  commitSync(plan, { buf, meta, source, name }, 'excel');
  return true;
}
function commitSync(plan, ctx, policy) {
  const prev = new Map(S.loans.map((l) => [l.id, l]));
  const r = plan.report;
  S.loans = sortLoans(plan.loans);
  S.base = plan.base;
  S.del = plan.del;
  if (ctx.meta && ctx.source !== 'upload' && S.xl) Object.assign(S.xl, ctx.meta, { at: new Date().toISOString() });
  if (policy === 'excel') {
    for (const x of r.removedPays) audit('VOID', { l: prev.get(x.id), amt: x.a, d: x.d, ref: x.pay, note: 'Removed in Excel' });
    for (const x of r.removedSheets) {
      const l = prev.get(x.id);
      audit('LOAN_DELETE', { l, amt: l.principal, note: 'Sheet removed in Excel', detail: JSON.stringify(l) });
    }
  }
  const reviewed = r.conflicts.length + r.removedPays.length + r.removedSheets.length;
  const changed = r.addedLoans.length + r.changedLoans.length;
  if (changed || reviewed || ctx.source !== 'auto') {
    audit(ctx.source === 'upload' ? 'IMPORT' : 'SYNC_IN', {
      note: `${ctx.name || (S.xl && S.xl.name) || 'workbook'}: ${r.addedLoans.length} new, ${r.changedLoans.length} changed, ${r.newPays} new payments` +
        (reviewed ? `; review: ${policy === 'excel' ? "used Excel's version" : "kept the app's version"}` : ''),
    });
  }
  xlErr = '';
  REVIEW = null;
  save();
  idbSet('last', ctx.buf);
  ITEMS = null;
  runIntegrity();
  refresh();
  const msg = ctx.source === 'upload'
    ? `Imported ${plan.loans.length} loans: ${r.addedLoans.length} new, ${r.changedLoans.length} updated. The file ends at #${READ ? READ.hi : '?'}.`
    : changed || ctx.source === 'link'
      ? `Excel: ${r.changedLoans.length} changed, ${r.addedLoans.length} new, ${r.newPays} new payments. The file ends at #${READ ? READ.hi : '?'}.`
      : '';
  if (msg) toast(msg + (parseNotes.length ? ` ${parseNotes.length} note${parseNotes.length > 1 ? 's' : ''} in the Excel tab.` : ''));
}

const FIELD_LABEL = { no: 'Loan no', name: 'Name', work: 'Work', native: 'Area', address: 'Address', phone: 'Mobile', notes: 'Notes', principal: 'Amount', start: 'Loan date' };
const fieldText = (f, v) => (f === 'principal' ? money(v) : f === 'start' ? fmtDMY(v) : v || '(empty)');
function openReview() {
  if (!REVIEW) return;
  const r = REVIEW.report;
  const sec = (title, rows) => (rows.length ? `<h3 style="margin:14px 0 6px">${title}</h3><div class="tw"><table><tbody>${rows.join('')}</tbody></table></div>` : '');
  const body =
    `<p style="margin:0">The Excel file and the app disagree. New loans from Excel are already in. Nothing else has been changed yet: choose which version wins for the items below, and the rest of Excel's changes come in with it.</p>` +
    sec('Changed in both places', r.conflicts.map((c) => `<tr><td>#${esc(c.no)} ${esc(c.name)}</td><td>${FIELD_LABEL[c.f]}</td><td>App: <b>${esc(fieldText(c.f, c.app))}</b></td><td>Excel: <b>${esc(fieldText(c.f, c.excel))}</b></td></tr>`)) +
    sec('Payments removed in Excel', r.removedPays.map((x) => `<tr><td>#${esc(x.no)} ${esc(x.name)}</td><td>${fmtDMY(x.d)}</td><td class="r">${money(x.a)}</td></tr>`)) +
    sec('Sheets deleted in Excel', r.removedSheets.map((x) => `<tr><td>#${esc(x.no)} ${esc(x.name)}</td><td>${x.live} payments in the app</td></tr>`)) +
    `<p class="small" style="margin-top:12px">“Use Excel” voids removed payments with the reason “Removed in Excel” and records deleted loans in the audit log. “Keep the app” writes the app's version back into Excel.</p>`;
  ask({
    title: 'Review changes from Excel',
    body,
    choices: [{ k: 'later', label: 'Decide later' }, { k: 'app', label: "Keep the app's version" }, { k: 'excel', label: "Use Excel's version", cls: 'p' }],
  }).then((a) => {
    if (!a || a.k === 'later' || !REVIEW) return;
    const R = REVIEW;
    const plan = planSync(S, R.parsed.loans, a.k, Date.now());
    commitSync(plan, R, a.k);
    audit('REVIEW', { note: a.k === 'excel' ? "Used Excel's version" : "Kept the app's version" });
    if (a.k === 'app') schedulePush();
  });
}

async function pullXl(force) {
  if (!H || busy) return;
  busy = true;
  try {
    const f = await H.getFile();
    if (f.size > MAXF) throw new Error('the file is larger than 20 MB');
    const buf = await f.arrayBuffer();
    const bad = checkXlsxBytes(buf);
    if (bad) throw new Error(bad.replace(/\.$/, ''));
    const hash = await sha(buf);
    const meta = { mtime: f.lastModified, size: f.size, hash };
    if (!force && S.xl && S.xl.hash === hash) {
      Object.assign(S.xl, meta);
      save();
    } else {
      const parsed = parseWorkbook(await loadWb(buf));
      if (!parsed.loans.length) throw new Error('no loan sheets found in this workbook');
      ingest(parsed, buf, meta, force ? 'link' : 'auto');
    }
  } catch (e) {
    xlErr = `Could not read Excel (${e.message || e.name}). Will retry.`;
    if (force) toast(xlErr);
  } finally {
    busy = false;
  }
  if (!REVIEW && S.xl && S.xl.write && pendingCount()) schedulePush();
}

const lockMsg = (e) =>
  e.name === 'NoModificationAllowedError' || e.name === 'NotReadableError' || e.name === 'InvalidStateError' || /lock|busy|in use/i.test(e.message || '')
    ? 'Excel could not be saved because the file is open or locked. Your changes are safe in the app and will save when the file is free.'
    : `Could not save to Excel: ${e.message || e.name}`;

/**
 * Save app changes into the linked file:
 * 1. read the file and compare its SHA-256 with the last synced version; if someone else
 *    changed it, merge first (or ask), never overwrite;
 * 2. keep a timestamped backup of the current file (20 kept);
 * 3. build the new workbook and check it parses back to exactly the app's numbers;
 * 4. re-check the file did not change meanwhile, then write through the browser's
 *    atomic writable (a swap file replaces the original only on close; abort on error);
 * 5. read the file back and compare hashes before marking anything as saved.
 */
async function pushXl() {
  if (!H || busy || REVIEW || !S.xl || !S.xl.write || !pendingCount()) return;
  await chkPerm();
  if (!perm.w) {
    xlErr = 'Excel is read-only until you allow editing.';
    refresh();
    return;
  }
  busy = true;
  lastTry = Date.now();
  let w = null;
  let ok = false;
  try {
    const f = await H.getFile();
    if (f.size > MAXF) throw new Error('the file is larger than 20 MB');
    const buf = await f.arrayBuffer();
    const bad = checkXlsxBytes(buf);
    if (bad) throw new Error(bad.replace(/\.$/, ''));
    const hash = await sha(buf);
    const changed = S.xl.hash ? hash !== S.xl.hash : f.lastModified !== S.xl.mtime || f.size !== S.xl.size;
    if (changed) {
      busy = false;
      await pullXl(false);
      return;
    }
    const dirty = S.loans.filter((l) => isDirty(l, S.base[l.id]));
    const del = S.del.slice();
    const snap = dirty.map((l) => ({ ...pick(l), pays: livePairs(l) }));
    const wb = await loadWb(buf);
    applyToWorkbook(wb, dirty, del);
    const out = new Uint8Array(await wb.xlsx.writeBuffer());
    const check = new Map(parseWorkbook(await loadWb(out)).loans.map((x) => [x.id, x]));
    for (const s of snap) {
      const x = check.get(`V${dirty.find((l) => l.id === s.id).sheet}`);
      if (!x || x.principal !== s.principal || !sameMultiset(x.pays, s.pays)) throw new Error(`check failed for loan #${s.no} before writing; the file was not changed`);
    }
    const bk = await saveBackup(buf, 'Before saving to Excel');
    const f1 = await H.getFile();
    if (f1.lastModified !== f.lastModified || f1.size !== f.size) {
      busy = false;
      lastTry = 0;
      await pullXl(false);
      return;
    }
    w = await H.createWritable({ keepExistingData: false });
    await w.write(out);
    await w.close();
    w = null;
    const f2 = await H.getFile();
    const outHash = await sha(out);
    if ((await sha(await f2.arrayBuffer())) !== outHash) throw new Error(`the saved file did not read back the same. The previous file is in Backups (${bk})`);
    for (const s of snap) S.base[s.id] = s;
    for (const id of del) delete S.base[id];
    S.del = S.del.filter((id) => !del.includes(id));
    Object.assign(S.xl, { mtime: f2.lastModified, size: f2.size, hash: outHash, at: new Date().toISOString() });
    xlErr = '';
    audit('SYNC_OUT', { note: `${snap.length} loan${snap.length === 1 ? '' : 's'} written to ${S.xl.name}${del.length ? `, ${del.length} sheet(s) removed` : ''}; backup ${bk}` });
    save();
    await idbSet('last', out.buffer);
    ok = true;
  } catch (e) {
    if (w) {
      try {
        await w.abort();
      } catch {
        /* nothing more to undo */
      }
    }
    xlErr = lockMsg(e);
    toast(xlErr);
  } finally {
    busy = false;
    refresh();
  }
  if (ok) toast(`Saved to ${S.xl.name}`);
}
let pushTimer = 0;
function schedulePush() {
  clearTimeout(pushTimer);
  pushTimer = setTimeout(pushXl, 700);
}
async function tick() {
  if (!H || document.hidden || REVIEW) return;
  await chkPerm();
  if (!perm.r) return refresh();
  try {
    const f = await H.getFile();
    if (!S.xl || f.lastModified !== S.xl.mtime || f.size !== S.xl.size) await pullXl(false);
    else if (pendingCount() && S.xl.write && Date.now() - lastTry > 15000) await pushXl();
  } catch {
    /* next tick */
  }
}
/** After any change to loans: save, redraw, and queue a write to the linked file. */
function touched() {
  ITEMS = null;
  save();
  runIntegrity();
  refresh();
  if (H) schedulePush();
}

async function uploadXl(file) {
  if (!file) return;
  const why = checkXlsxFile(file);
  if (why) return toast(why);
  let parsed, buf;
  try {
    buf = await file.arrayBuffer();
    const bad = checkXlsxBytes(buf);
    if (bad) return toast(bad);
    parsed = parseWorkbook(await loadWb(buf));
  } catch (e) {
    return toast(`Could not read that workbook${e && /sheets/.test(e.message) ? ` (${e.message})` : ''}. Nothing was changed.`);
  }
  if (!parsed.loans.length) return toast('No loan sheets found. Each sheet needs No, Name, Work, Native, Amount, Date in row 1. Nothing was changed.');
  ingest(parsed, buf, { mtime: file.lastModified, size: file.size, hash: '' }, 'upload', file.name);
}

/** Integrity gate for exports: errors need an explicit "export anyway". */
async function exportGate() {
  const r = runIntegrity();
  if (!r.errors) return true;
  const a = await ask({
    title: 'The data check found problems',
    body: `${r.errors} error${r.errors > 1 ? 's' : ''}: ${esc(r.issues.find((i) => i.level === 'error').msg)}${r.errors > 1 ? ' …' : ''}<br>Exporting now copies the problem into the file.`,
    choices: [{ k: 'cancel', label: 'Cancel' }, { k: 'look', label: 'Show problems' }, { k: 'go', label: 'Export anyway', cls: 'd' }],
  });
  if (a && a.k === 'look') openIntegrity();
  return !!a && a.k === 'go';
}
/** The workbook as the app sees it: the last synced file with the app's changes applied. */
async function buildXl() {
  const last = await idbGet('last');
  const wb = await loadWb(last || null);
  if (last) applyToWorkbook(wb, S.loans.filter((l) => isDirty(l, S.base[l.id])), S.del);
  else applyToWorkbook(wb, S.loans, []);
  return wb.xlsx.writeBuffer();
}
const XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
async function downloadXl() {
  if (!(await exportGate())) return;
  try {
    dlBuf(await buildXl(), `VSM_Finance_${today()}.xlsx`);
    S.bk = Date.now();
    audit('EXPORT', { note: 'Excel downloaded' });
    save();
    render();
  } catch (e) {
    toast(`Could not build the Excel file: ${e.message}`);
  }
}
async function shareXl() {
  if (!(await exportGate())) return;
  try {
    const b = await buildXl();
    const f = new File([b], `VSM_Finance_${today()}.xlsx`, { type: XLSX_TYPE });
    if (navigator.canShare && navigator.canShare({ files: [f] })) await navigator.share({ files: [f], title: S.settings.biz });
    else dlBuf(b, f.name);
    S.bk = Date.now();
    audit('EXPORT', { note: 'Excel shared' });
    save();
    render();
  } catch (e) {
    if (e.name !== 'AbortError') toast(`Could not share: ${e.message}`);
  }
}
function dlBuf(b, name, type) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([b], type ? { type } : {}));
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}
async function chooseBackupDir() {
  if (typeof window.showDirectoryPicker !== 'function') return toast('This browser cannot pick a folder. Backups are kept inside the app (last 20).');
  try {
    DIR = await window.showDirectoryPicker({ id: 'vsm-backups', mode: 'readwrite' });
    await idbSet('dir', DIR);
    dirErr = '';
    toast(`Backups will also be saved to “${DIR.name}”.`);
    render();
  } catch (e) {
    if (e.name !== 'AbortError') toast(`Could not use that folder: ${e.message}`);
  }
}
async function allowBackupDir() {
  if (!DIR) return;
  try {
    await DIR.requestPermission({ mode: 'readwrite' });
    dirErr = '';
  } catch {
    /* stays as is */
  }
  render();
}
