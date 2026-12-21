/* ---------- PIN lock and encrypted backups ---------- */
const subtle = window.crypto && window.crypto.subtle;
const rnd = (n) => crypto.getRandomValues(new Uint8Array(n));
function b64e(buf) {
  const u = new Uint8Array(buf);
  let s = '';
  for (let i = 0; i < u.length; i += 8192) s += String.fromCharCode.apply(null, u.subarray(i, i + 8192));
  return btoa(s);
}
const b64d = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const eq = (a, b) => {
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
};
async function pinHash(p, salt, iter) {
  const k = await subtle.importKey('raw', new TextEncoder().encode(String(p).normalize('NFKC')), 'PBKDF2', false, ['deriveBits']);
  return b64e(await subtle.deriveBits({ name: 'PBKDF2', salt, iterations: iter, hash: 'SHA-256' }, k, 256));
}
async function aesKey(pass, salt, iter) {
  const k = await subtle.importKey('raw', new TextEncoder().encode(String(pass).normalize('NFKC')), 'PBKDF2', false, ['deriveKey']);
  return subtle.deriveKey({ name: 'PBKDF2', salt, iterations: iter, hash: 'SHA-256' }, k, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}
async function encJSON(obj, pass) {
  const salt = rnd(16), iv = rnd(12), iter = 310000;
  const key = await aesKey(pass, salt, iter);
  const ct = await subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(JSON.stringify(obj)));
  return JSON.stringify({ app: 'loandesk', enc: 1, kdf: 'PBKDF2-SHA256', iter, salt: b64e(salt), iv: b64e(iv), data: b64e(ct) });
}
async function decJSON(o, pass) {
  const iter = Number(o.iter);
  if (!(iter >= 1e5 && iter <= 2e6)) throw new Error('bad kdf');
  const salt = b64d(String(o.salt)), iv = b64d(String(o.iv));
  if (salt.length !== 16 || iv.length !== 12) throw new Error('bad header');
  const key = await aesKey(pass, salt, iter);
  return JSON.parse(new TextDecoder().decode(await subtle.decrypt({ name: 'AES-GCM', iv }, key, b64d(String(o.data)))));
}
/** Backup content: loans, sync state, settings and the full audit log. */
async function exportState() {
  return { v: 3, app: 'loandesk', at: new Date().toISOString(), loans: S.loans, base: S.base, del: S.del, log: S.log, settings: S.settings, audit: await auditAll() };
}

/* Lock screen: an on-screen keypad (no phone keyboard), dots for the digits typed, and the lock opens
   as soon as the last digit of the PIN goes in. PINs set before the length was stored need the arrow once. */
let pinBuf = '';
let pinBusy = false;
let lockTimer = 0;
function paintPin(bad) {
  const n = Math.max(S.sec && S.sec.len ? S.sec.len : 4, pinBuf.length);
  const d = $('#ldots');
  if (!d) return;
  d.innerHTML = Array.from({ length: n }, (_, i) => `<i class="${i < pinBuf.length ? 'on' : ''}"></i>`).join('');
  d.classList.toggle('bad', !!bad);
  const wait = S.sec ? S.sec.until - Date.now() : 0;
  document.querySelectorAll('#lock .k').forEach((b) => (b.disabled = pinBusy || wait > 0));
  $('#lgo').hidden = !!(S.sec && S.sec.len);
}
function lockCountdown() {
  clearInterval(lockTimer);
  const tick = () => {
    const w = S.sec ? S.sec.until - Date.now() : 0;
    if (w > 0) $('#lmsg').textContent = `Too many attempts. Try again in ${Math.ceil(w / 1000)} s.`;
    else {
      clearInterval(lockTimer);
      $('#lmsg').textContent = 'Enter your PIN';
    }
    paintPin();
  };
  tick();
  if (S.sec && S.sec.until > Date.now()) lockTimer = setInterval(tick, 1000);
}
function showLock() {
  $('#nav').innerHTML = '';
  $('#m').innerHTML = '';
  if (D().open) D().close();
  if (CF().open) CF().close();
  TOAST.hidden = true;
  if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
  const wasHidden = $('#lock').hidden;
  $('#lock').hidden = false;
  $('#lbiz').textContent = S.settings.biz || 'Loan Desk';
  document.querySelector('.app').inert = true;
  if (wasHidden) {
    pinBuf = '';
    lockCountdown();
  }
}
function hideLock() {
  if (!$('#lock').hidden) {
    $('#lock').hidden = true;
    document.querySelector('.app').inert = false;
    clearInterval(lockTimer);
  }
}
function lockNow() {
  if (!S.sec) return;
  locked = true;
  render();
}
function autoLock() {
  if (S.sec && !locked && S.settings.lockMin > 0 && Date.now() - lastAct > S.settings.lockMin * 60000) lockNow();
}
/** One key from the keypad or the keyboard: a digit, 'del' or 'go'. */
function pinKey(k) {
  if (!S.sec || pinBusy || $('#lock').hidden || S.sec.until > Date.now()) return;
  if (k === 'del') pinBuf = pinBuf.slice(0, -1);
  else if (k === 'go') return void (pinBuf.length >= 4 && unlock());
  else if (/^\d$/.test(k) && pinBuf.length < 8) pinBuf += k;
  $('#lmsg').textContent = 'Enter your PIN';
  paintPin();
  if (S.sec.len && pinBuf.length === S.sec.len) unlock();
}
async function unlock() {
  const sec = S.sec;
  if (!sec || !subtle || pinBusy) return;
  if (sec.until > Date.now()) return lockCountdown();
  const tried = pinBuf;
  pinBusy = true;
  paintPin();
  const h = await pinHash(tried, b64d(sec.salt), sec.iter);
  pinBusy = false;
  pinBuf = '';
  if (eq(h, sec.hash)) {
    sec.fails = 0;
    sec.until = 0;
    sec.len = tried.length;
    save();
    locked = false;
    lastAct = Date.now();
    $('#lmsg').textContent = 'Enter your PIN';
    render();
  } else {
    sec.fails++;
    if (sec.fails >= 5) sec.until = Date.now() + Math.min(30000 * 2 ** (sec.fails - 5), 9e5);
    save();
    if (navigator.vibrate) navigator.vibrate(60);
    paintPin(true);
    $('#lmsg').textContent = sec.fails >= 5 ? 'Wrong PIN.' : `Wrong PIN. ${5 - sec.fails} ${5 - sec.fails === 1 ? 'try' : 'tries'} before a wait.`;
    if (sec.fails >= 5) setTimeout(lockCountdown, 900);
  }
}
async function pinDlg(mode) {
  const fields = [];
  if (mode !== 'set') fields.push({ id: 'p0', label: 'Current PIN', type: 'password', required: true, num: true });
  if (mode !== 'rm') fields.push({ id: 'p1', label: 'New PIN (4 to 8 digits)', type: 'password', required: true, num: true }, { id: 'p2', label: 'Repeat new PIN', type: 'password', required: true, num: true });
  const r = await ask({ title: mode === 'rm' ? 'Remove PIN' : mode === 'chg' ? 'Change PIN' : 'Set PIN', fields, choices: [{ k: 'cancel', label: 'Cancel' }, { k: 'go', label: 'Save', cls: 'p', check: true }] });
  if (!r) return;
  if (mode !== 'set' && !eq(await pinHash(r.v.p0, b64d(S.sec.salt), S.sec.iter), S.sec.hash)) return toast('Current PIN is wrong.');
  if (mode === 'rm') {
    S.sec = null;
    audit('PIN', { note: 'PIN removed' });
    save();
    render();
    return toast('PIN removed.');
  }
  if (!/^\d{4,8}$/.test(r.v.p1)) return toast('PIN must be 4 to 8 digits.');
  if (r.v.p1 !== r.v.p2) return toast('The two PINs do not match.');
  const salt = rnd(16);
  S.sec = { salt: b64e(salt), iter: 200000, hash: await pinHash(r.v.p1, salt, 200000), fails: 0, until: 0, len: r.v.p1.length };
  audit('PIN', { note: mode === 'chg' ? 'PIN changed' : 'PIN set' });
  save();
  render();
  toast('PIN saved.');
}
async function askPass(title, again) {
  const fields = [{ id: 'pp1', label: 'Passphrase', type: 'password', required: true }];
  if (again) fields.push({ id: 'pp2', label: 'Repeat passphrase', type: 'password', required: true });
  const r = await ask({ title, body: again ? 'Use at least 8 characters. If you forget it, the backup cannot be opened.' : '', fields, choices: [{ k: 'cancel', label: 'Cancel' }, { k: 'go', label: 'OK', cls: 'p', check: true }] });
  if (!r) return null;
  if (again && r.v.pp1.length < 8) return toast('Use at least 8 characters.'), null;
  if (again && r.v.pp1 !== r.v.pp2) return toast('The two passphrases do not match.'), null;
  return r.v.pp1;
}

/* ---------- JSON backup / restore and CSV exports ---------- */
async function backupPlain() {
  if (!(await exportGate())) return;
  dlBuf(JSON.stringify(await exportState()), `loan-desk-backup-${today()}.json`, 'application/json');
  S.bk = Date.now();
  audit('BACKUP', { note: 'Plain backup downloaded' });
  save();
  render();
}
async function backupEnc() {
  if (!subtle) return toast('Encryption needs a secure page. Use the plain backup here.');
  if (!(await exportGate())) return;
  const p = await askPass('Encrypt backup', true);
  if (!p) return;
  try {
    dlBuf(await encJSON(await exportState(), p), `loan-desk-backup-${today()}.enc.json`, 'application/json');
    audit('BACKUP', { note: 'Encrypted backup downloaded' });
    S.bk = Date.now();
    save();
    render();
    toast('Encrypted backup downloaded.');
  } catch (e) {
    toast(`Could not encrypt: ${e.message}`);
  }
}
function restore() {
  const i = document.createElement('input');
  i.type = 'file';
  i.accept = '.json,application/json';
  i.onchange = async () => {
    const f = i.files[0];
    if (!f) return;
    if (f.size > MAXF * 3) return toast('That file is too large.');
    try {
      let o = JSON.parse(await f.text());
      if (o && o.enc === 1) {
        if (!subtle) throw new Error('no crypto');
        const p = await askPass('Backup passphrase', false);
        if (!p) return;
        try {
          o = await decJSON(o, p);
        } catch {
          return toast('Wrong passphrase, or the file is damaged.');
        }
      }
      const n = cleanState(o);
      if (!n) throw new Error('invalid');
      const chk = reconcile(n.loans, today());
      const r = await ask({
        title: 'Replace all data with this backup?',
        body: `${n.loans.length} loans, ${money(chk.totals.outstanding)} outstanding${chk.errors ? `, <b class="crim">${chk.errors} data errors</b>` : ''}. Current data is saved as an Excel backup first.`,
        choices: [{ k: 'cancel', label: 'Cancel' }, { k: 'go', label: 'Replace data', cls: 'p' }],
      });
      if (!r) return;
      try {
        await saveBackup(await buildXl(), 'Before restoring a backup');
      } catch {
        /* nothing to back up yet */
      }
      n.sec = S.sec;
      n.xl = S.xl;
      n.bk = Date.now();
      const prevAudit = (await auditAll()).length;
      S = n;
      if (!prevAudit && Array.isArray(o.audit)) {
        // A fresh phone gets the backup's history; an existing log is never rewritten.
        for (const e of o.audit.slice(-50000)) if (e && typeof e === 'object' && typeof e.act === 'string') await idb('audit', 'readwrite', (s) => s.add({ at: Number(e.at) || 0, ts: cleanLine(e.ts, 20), act: cleanLine(e.act, 20), loan: cleanLine(e.loan, 45), no: cleanLine(e.no, 30), name: cleanLine(e.name, 80), amt: Number.isSafeInteger(e.amt) ? e.amt : null, mode: MODES.includes(e.mode) ? e.mode : '', d: cleanLine(e.d, 10), note: cleanLine(e.note, 300), ref: cleanLine(e.ref, 40), detail: typeof e.detail === 'string' ? e.detail.slice(0, 200000) : '' }));
      }
      audit('RESTORE', { note: `${n.loans.length} loans from ${cleanLine(f.name, 80)}` });
      U.mode = S.settings.mode;
      save();
      applyTheme();
      touched();
      toast('Backup restored.');
    } catch {
      toast('That file is not a valid backup.');
    }
  };
  i.click();
}
/** CSV cell: quoted, and text that Excel would run as a formula is neutralised. */
const csvCell = (v) => `"${formulaSafe(v).replace(/"/g, '""')}"`;
function loansCsv() {
  const rows = items().map(({ l, c }) => [l.no, l.name, l.work, l.native, l.phone, l.address, l.notes, l.start, toRupeeText(l.principal), toRupeeText(c.paid), toRupeeText(c.out), c.last || ''].map(csvCell).join(','));
  dlBuf('﻿' + ['No,Name,Work,Native,Mobile,Address,Notes,Date,Amount,Paid,Balance,Last payment', ...rows].join('\r\n'), `loans-${today()}.csv`, 'text/csv;charset=utf-8');
  audit('EXPORT', { note: 'Loans CSV' });
}
async function auditCsv() {
  const all = (await auditAll()).sort((a, b) => a.at - b.at);
  const rows = all.map((e) => [e.ts, ACT[e.act] || e.act, e.no, e.name, e.amt != null ? toRupeeText(e.amt) : '', MODE_LABEL[e.mode] && e.mode ? MODE_LABEL[e.mode] : '', e.d, e.note, e.ref].map(csvCell).join(','));
  dlBuf('﻿' + ['Time,Action,Loan no,Borrower,Amount,Mode,Payment date,Note,Reference', ...rows].join('\r\n'), `audit-log-${today()}.csv`, 'text/csv;charset=utf-8');
}
function applyTheme() {
  const t = S.settings.theme;
  document.documentElement.dataset.theme = ['light', 'dark', 'auto'].includes(t) ? t : 'dark';
  const m = document.querySelector('meta[name=theme-color]');
  if (m) m.content = getComputedStyle(document.documentElement).getPropertyValue('--bg').trim() || '#0A0A0C';
}
