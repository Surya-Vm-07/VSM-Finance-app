/*
 * Loan Desk: page layer. The build joins src/core/*.js and src/app/*.js (in name order)
 * into one script inside a single function scope; only the imports below cross files.
 */
import { formatINR, parseAmount, toRupeeText } from '../core/money.js';
import { addDays, fmtDMY, fmtLong, fmtShort, isISODate, istClock, istISO, stamp, weekday } from '../core/dates.js';
import { areaCounts, areaName, areaVariants, cleanAliases, areaKey } from '../core/areas.js';
import {
  MODES, MODE_LABEL, FIELDS, addPayment, calc, checkPayment, cleanLine, cleanPhone, cleanText, dayStats,
  livePairs, livePays, multiLoans, nextLoanNo, paidOn, pick, series, sortLoans, voidPayment,
} from '../core/model.js';
import { addNewLoans, applyDateFixes, isDirty, pendingEntries, planSync, sameBook, sameMultiset } from '../core/merge.js';
import { reconcile } from '../core/integrity.js';
import { applyToWorkbook, checkXlsxBytes, checkXlsxFile, formulaSafe, parseWorkbook } from '../core/excel.js';
import { TPL_EN, TPL_TA, cleanSettings, cleanState } from '../core/state.js';

const KEY = 'loandesk_v3';
const OLD_KEY = 'loandesk_v2';
const MAXF = 20e6;
const BACKUPS = 20;

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const money = (p) => formatINR(p);
/** Opens WhatsApp in a new tab without handing that tab a reference back to this page. */
function openOut(url) {
  const w = window.open(url, '_blank');
  if (w) {
    try {
      w.opener = null;
    } catch {
      /* already detached */
    }
  }
  return w;
}
/** Newest moment anything was recorded; a phone clock behind it would back-date new entries. */
function lastRecordedAt() {
  let m = 0;
  for (const l of S.loans) for (const p of l.pays) if (p.at > m) m = p.at;
  return m;
}
/** Today in India (Asia/Kolkata), whatever the device's own time zone. */
const today = () => istISO();
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

/*
 * Icons: Lucide (ISC licence, lucide.dev) drawn inline at 24px, stroke 1.75, currentColor.
 * The app has no React, so the SVG paths are used directly instead of lucide-react.
 */
const ICON = {
  home: '<path d="M15 21v-8a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1v8"/><path d="M3 10a2 2 0 0 1 .709-1.528l7-5.999a2 2 0 0 1 2.582 0l7 5.999A2 2 0 0 1 21 10v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
  collect: '<path d="M19 7V4a1 1 0 0 0-1-1H5a2 2 0 0 0 0 4h15a1 1 0 0 1 1 1v4h-3a2 2 0 0 0 0 4h3a1 1 0 0 0 1-1v-2a1 1 0 0 0-1-1"/><path d="M3 5v14a2 2 0 0 0 2 2h15a1 1 0 0 0 1-1v-4"/>',
  loans: '<path d="M3 12h.01"/><path d="M3 18h.01"/><path d="M3 6h.01"/><path d="M8 12h13"/><path d="M8 18h13"/><path d="M8 6h13"/>',
  remind: '<path d="M10.268 21a2 2 0 0 0 3.464 0"/><path d="M3.262 15.326A1 1 0 0 0 4 17h16a1 1 0 0 0 .74-1.673C19.41 13.956 18 12.499 18 8A6 6 0 0 0 6 8c0 4.499-1.411 5.956-2.738 7.326"/>',
  excel: '<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/><path d="M8 13h2"/><path d="M14 13h2"/><path d="M8 17h2"/><path d="M14 17h2"/>',
  wa: '<path d="M7.9 20A9 9 0 1 0 4 16.1L2 22Z"/>',
  phone: '<path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z"/>',
  search: '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>',
  x: '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
  open: '<path d="m9 18 6-6-6-6"/>',
  chev: '<path d="m6 9 6 6 6-6"/>',
  cal: '<path d="M8 2v4"/><path d="M16 2v4"/><rect width="18" height="18" x="3" y="4" rx="2"/><path d="M3 10h18"/>',
  alert: '<path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3"/><path d="M12 9v4"/><path d="M12 17h.01"/>',
  check: '<path d="M20 6 9 17l-5-5"/>',
  shield: '<path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z"/><path d="m9 12 2 2 4-4"/>',
  down: '<path d="M12 15V3"/><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="m7 10 5 5 5-5"/>',
  more: '<circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/><circle cx="5" cy="12" r="1"/>',
  lock: '<rect width="18" height="11" x="3" y="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/>',
  pin: '<path d="M20 10c0 4.993-5.539 10.193-7.399 11.799a1 1 0 0 1-1.202 0C9.539 20.193 4 14.993 4 10a8 8 0 0 1 16 0"/><circle cx="12" cy="10" r="3"/>',
  sync: '<path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/><path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16"/><path d="M8 16H3v5"/>',
  note: '<path d="M12 20h9"/><path d="M16.376 3.622a1 1 0 0 1 3.002 3.002L7.368 18.635a2 2 0 0 1-.855.506l-2.872.838a.5.5 0 0 1-.62-.62l.838-2.872a2 2 0 0 1 .506-.854z"/>',
  rupee: '<path d="M6 3h12"/><path d="M6 8h12"/><path d="m6 13 8.5 8"/><path d="M6 13h3"/><path d="M9 13c6.667 0 6.667-10 0-10"/>',
  settle: '<path d="M21.801 10A10 10 0 1 1 17 3.335"/><path d="m9 11 3 3L22 4"/>',
  ledger: '<path d="M12 7v14"/><path d="M3 18a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h5a4 4 0 0 1 4 4 4 4 0 0 1 4-4h5a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1h-6a3 3 0 0 0-3 3 3 3 0 0 0-3-3z"/>',
  receipt: '<path d="M4 2v20l2-1 2 1 2-1 2 1 2-1 2 1 2-1 2 1V2l-2 1-2-1-2 1-2-1-2 1-2-1-2 1Z"/><path d="M16 8h-6a2 2 0 1 0 0 4h4a2 2 0 1 1 0 4H8"/><path d="M12 17.5v-11"/>',
  ban: '<circle cx="12" cy="12" r="10"/><path d="m4.9 4.9 14.2 14.2"/>',
  plus: '<path d="M5 12h14"/><path d="M12 5v14"/>',
};
const ic = (k) => `<svg class="i" viewBox="0 0 24 24" aria-hidden="true">${ICON[k]}</svg>`;
/** The VSM Finance mark: two crossing blades forming a V, on the signature violet. */
const MARK = '<svg class="mark" viewBox="0 0 32 32" aria-hidden="true"><rect width="32" height="32" rx="9" fill="#8B5CF6"/><path d="M7.5 8h4.6l5.2 16h-4.6z" fill="#fff" fill-opacity=".55"/><path d="M19.9 8h4.6l-5.2 16h-4.6z" fill="#fff"/></svg>';

/* ---------- floating menu (row actions, area picker) ---------- */
const MENU = $('#menu');
let menuFor = null;
function closeMenu() {
  if (MENU.hidden) return;
  MENU.hidden = true;
  MENU.replaceChildren();
  const b = menuFor;
  menuFor = null;
  if (b && document.contains(b)) b.setAttribute('aria-expanded', 'false');
}
/** Opens the menu under `btn` with trusted, already-escaped markup. */
function openMenu(btn, html, focusSel) {
  closeMenu();
  MENU.innerHTML = html;
  MENU.hidden = false;
  menuFor = btn;
  btn.setAttribute('aria-expanded', 'true');
  // On a phone the menu is a bottom sheet: it stays put while the keyboard opens and the page scrolls.
  const sheet = window.matchMedia('(max-width: 820px)').matches;
  MENU.classList.toggle('sheet', sheet);
  if (sheet) {
    MENU.style.left = MENU.style.top = '';
    const b = MENU.querySelector('button:not([hidden])');
    if (b) b.focus({ preventScroll: true });
    return;
  }
  const r = btn.getBoundingClientRect();
  const w = MENU.offsetWidth, h = MENU.offsetHeight;
  let x = r.right - w;
  if (x < 8) x = Math.min(r.left, window.innerWidth - w - 8);
  let y = r.bottom + 6;
  if (y + h > window.innerHeight - 8) y = Math.max(8, r.top - h - 6);
  MENU.style.left = `${Math.max(8, x)}px`;
  MENU.style.top = `${y}px`;
  const f = MENU.querySelector(focusSel || 'button');
  if (f) f.focus({ preventScroll: true });
}

/* ---------- local storage ---------- */
const MEM = {};
let storeOk = true;
let persisted = null;
let locked = false;
let lastAct = Date.now();
const stGet = (k) => {
  try {
    return localStorage.getItem(k);
  } catch {
    return MEM[k] ?? null;
  }
};
function stPut(k, v) {
  try {
    localStorage.setItem(k, v);
    return true;
  } catch {
    MEM[k] = v;
    return false;
  }
}

function loadState() {
  for (const k of [KEY, OLD_KEY]) {
    try {
      const s = cleanState(JSON.parse(stGet(k)));
      if (s) return s;
    } catch {
      /* try the next */
    }
  }
  return cleanState({ loans: [] });
}
/*
 * Storage. IndexedDB holds the book (hundreds of MB available); localStorage keeps a second copy while it
 * fits (about 5 MB, roughly a year of daily collection on 100 loans). Every save stamps a revision that only
 * goes up, and the app opens whichever copy is newer, so a full or stale localStorage can never win.
 * v2 data stays under its old key untouched, as a fallback copy, until v3 has been saved.
 */
let S = loadState();
let revHigh = S.rev || 0;
locked = !!S.sec;
let saveWarned = false;
let lsFull = false;
let idbOk = null;
let idbNext = null;
let idbQ = Promise.resolve();
function storageLost() {
  storeOk = false;
  if (saveWarned) return;
  saveWarned = true;
  setTimeout(() => {
    toast('This browser is not saving data. Changes live only until you close this page. Download a backup now.');
    render();
  }, 50);
}
async function flushIdb() {
  if (idbNext === null) return;
  const j = idbNext;
  idbNext = null;
  idbOk = !!(await idb('k', 'readwrite', (s) => s.put(j, 'state')));
  if (!idbOk && lsFull) storageLost();
}
function save() {
  revHigh = Math.max(revHigh, S.rev || 0) + 1;
  S.rev = revHigh;
  const { legacyAudit, ...rest } = S;
  const json = JSON.stringify(legacyAudit && legacyAudit.length ? S : rest);
  if (!lsFull && !stPut(KEY, json)) lsFull = true;
  idbNext = json;
  idbQ = idbQ.then(flushIdb);
  if (lsFull && idbOk === false) storageLost();
}
/** Boot: IndexedDB's copy replaces the localStorage one when it is newer. */
async function loadSaved() {
  const j = await idb('k', 'readonly', (s) => s.get('state'));
  if (typeof j !== 'string') return;
  let s = null;
  try {
    s = cleanState(JSON.parse(j));
  } catch {
    return;
  }
  if (!s) return;
  revHigh = Math.max(revHigh, s.rev || 0);
  if ((s.rev || 0) > (S.rev || 0)) {
    S = s;
    locked = !!S.sec;
  }
}
const O = () => ({ today: today(), skipSun: S.settings.skipSun, gap: S.settings.gap });
let ITEMS = null;
/** Every loan with its numbers, computed once per render. */
const items = () => ITEMS || (ITEMS = S.loans.map((l) => ({ l, c: calc(l, O()) })));
const findLoan = (id) => S.loans.find((x) => x.id === id);

/* ---------- IndexedDB: file handle, last workbook, audit log, backups ---------- */
const DB = new Promise((res) => {
  try {
    const r = indexedDB.open('loandesk', 2);
    r.onupgradeneeded = () => {
      const d = r.result;
      if (!d.objectStoreNames.contains('k')) d.createObjectStore('k');
      if (!d.objectStoreNames.contains('audit')) d.createObjectStore('audit', { keyPath: 'seq', autoIncrement: true });
      if (!d.objectStoreNames.contains('bk')) d.createObjectStore('bk', { keyPath: 'name' });
    };
    r.onsuccess = () => res(r.result);
    r.onerror = () => res(null);
    r.onblocked = () => res(null);
  } catch {
    res(null);
  }
});
async function idb(store, mode, fn) {
  const d = await DB;
  if (!d) return null;
  return new Promise((res) => {
    let out = null;
    try {
      const t = d.transaction(store, mode);
      const q = fn(t.objectStore(store));
      if (q) q.onsuccess = () => (out = q.result);
      t.oncomplete = () => res(out ?? (mode === 'readwrite' ? true : null));
      t.onerror = t.onabort = () => res(null);
    } catch {
      res(null);
    }
  });
}
const idbGet = (k) => idb('k', 'readonly', (s) => s.get(k));
const idbSet = (k, v) => idb('k', 'readwrite', (s) => s.put(v, k));

/*
 * Audit log: append-only. The app never updates or deletes an entry. Every money event
 * (payment, void, correction, loan add/edit/delete, sync, import, restore) is recorded
 * with time, loan, borrower, amount, mode and note.
 */
let RECENT = [];
const MEM_AUDIT = [];
function audit(act, o = {}) {
  const l = o.l || null;
  const e = {
    at: Date.now(),
    ts: o.ts || stamp(),
    act,
    loan: l ? l.id : '',
    no: l ? l.no : '',
    name: l ? l.name : '',
    amt: Number.isSafeInteger(o.amt) ? o.amt : null,
    mode: o.mode || '',
    d: o.d || '',
    note: cleanLine(o.note || '', 300),
    ref: o.ref || '',
    detail: o.detail || '',
  };
  RECENT = [...RECENT, e].slice(-15);
  idb('audit', 'readwrite', (s) => s.add(e)).then((ok) => {
    if (!ok) MEM_AUDIT.push(e);
  });
}
async function auditAll() {
  const rows = (await idb('audit', 'readonly', (s) => s.getAll())) || [];
  return [...rows, ...MEM_AUDIT];
}
const ACT = {
  PAYMENT: 'Payment', VOID: 'Voided payment', CORRECT: 'Corrected payment', LOAN_ADD: 'Loan added', LOAN_EDIT: 'Loan edited',
  LOAN_DELETE: 'Loan deleted', SYNC_IN: 'Excel → app', SYNC_OUT: 'App → Excel', IMPORT: 'Excel imported', RESTORE: 'Backup restored',
  BACKUP: 'Backup', EXPORT: 'Export', SETTINGS: 'Settings', PIN: 'PIN', REVIEW: 'Excel review', LEGACY: 'Earlier activity', CLEAR: 'App cleared', UNDO: 'Brought back',
};

/* Rolling Excel backups: VSM_Finance_YYYY-MM-DD_HH-mm-ss.xlsx, the newest 20 kept. */
let DIR = null;
let dirErr = '';
const BK_RE = /^VSM_Finance_\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}(_\d+)?\.xlsx$/;
function bkName(t = Date.now()) {
  const c = istClock(t);
  return `VSM_Finance_${c.date}_${c.hh}-${c.mm}-${c.ss}.xlsx`;
}
const bkList = async () => ((await idb('bk', 'readonly', (s) => s.getAll())) || []).sort((a, b) => b.at - a.at);
async function saveBackup(buf, reason) {
  const list = await bkList();
  let name = bkName();
  for (let i = 2; list.some((b) => b.name === name); i++) name = bkName().replace('.xlsx', `_${i}.xlsx`);
  const ok = await idb('bk', 'readwrite', (s) => s.put({ name, at: Date.now(), size: buf.byteLength, reason, buf }));
  if (!ok) throw new Error('could not store a backup copy in this browser, so the file was not changed');
  for (const old of list.slice(BACKUPS - 1)) await idb('bk', 'readwrite', (s) => s.delete(old.name));
  if (DIR) {
    try {
      if ((await DIR.queryPermission({ mode: 'readwrite' })) !== 'granted') throw new Error('permission');
      const fh = await DIR.getFileHandle(name, { create: true });
      const w = await fh.createWritable();
      await w.write(buf);
      await w.close();
      const names = [];
      for await (const [n, h] of DIR.entries()) if (h.kind === 'file' && BK_RE.test(n)) names.push(n);
      names.sort().reverse();
      for (const n of names.slice(BACKUPS)) await DIR.removeEntry(n);
      dirErr = '';
    } catch (e) {
      dirErr = e.message === 'permission' ? 'The backups folder needs permission again.' : `Could not write to the backups folder: ${e.message || e.name}`;
    }
  }
  return name;
}

/* ---------- toast with an optional action (Undo) ---------- */
let toastTimer = 0;
/**
 * A modal dialog makes the rest of the page inert, so the toast (and its Undo) lives in the
 * topmost open dialog while one is open, and goes back to the page when that dialog closes.
 */
const TOAST = $('#toast');
function toastHost() {
  const e = TOAST;
  const host = $('#cfm').open ? $('#cfm') : $('#dlg').open ? $('#dlg') : document.body;
  if (e.parentNode !== host) host.append(e);
  return e;
}
for (const id of ['#cfm', '#dlg']) $(id).addEventListener('close', () => setTimeout(toastHost, 0));
function toast(text, action) {
  const e = toastHost();
  e.replaceChildren();
  const s = document.createElement('span');
  s.textContent = text;
  e.append(s);
  e.classList.toggle('act', !!action);
  if (action) {
    const b = document.createElement('button');
    b.className = 's';
    b.textContent = action.label;
    b.onclick = () => {
      e.hidden = true;
      clearTimeout(toastTimer);
      action.fn();
    };
    e.append(b);
  }
  e.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (e.hidden = true), action ? action.ms || 10000 : 3800);
}

/* ---------- in-app confirm / prompt (never window.confirm) ---------- */
const CF = () => $('#cfm');
/**
 * ask({title, body (html), fields:[{id,label,type,value,required,placeholder}], choices:[{k,label,cls}]})
 * → Promise<{k, v:{id:value}} | null>. A choice with `check:true` validates required fields.
 */
function ask(o) {
  return new Promise((res) => {
    const d = CF();
    const f = (o.fields || [])
      .map((x) => `<label style="margin-top:10px">${esc(x.label)}<input id="q_${x.id}" type="${x.type || 'text'}" value="${esc(x.value ?? '')}" placeholder="${esc(x.placeholder || '')}" ${x.max ? `max="${x.max}"` : ''}${x.num ? ' inputmode="numeric" pattern="[0-9]*" maxlength="8"' : ''} autocomplete="off"></label>`)
      .join('');
    d.innerHTML = `<h2>${esc(o.title)}</h2><div class="mut">${o.body || ''}</div>${f}<div class="row">${o.choices
      .map((c) => `<button class="${c.cls || ''}" data-k="${c.k}">${esc(c.label)}</button>`)
      .join('')}</div>`;
    if (!TOAST.hidden) toastHost();
    let done = false;
    const fin = (v) => {
      if (done) return;
      done = true;
      d.removeEventListener('close', onClose);
      res(v);
      if (d.open) d.close();
    };
    const onClose = () => fin(null);
    d.addEventListener('close', onClose);
    d.querySelectorAll('[data-k]').forEach((b) =>
      b.addEventListener('click', (ev) => {
        ev.stopPropagation();
        const c = o.choices.find((x) => x.k === b.dataset.k);
        const v = {};
        for (const x of o.fields || []) v[x.id] = $('#q_' + x.id).value;
        if (c.check) {
          const miss = (o.fields || []).find((x) => x.required && !String(v[x.id]).trim());
          if (miss) {
            $('#q_' + miss.id).focus();
            return toast(`${miss.label} is required.`);
          }
        }
        fin(c.k === 'cancel' ? null : { k: c.k, v });
      }),
    );
    d.showModal();
    const first = d.querySelector('input') || d.querySelector('button.p');
    if (first) first.focus();
  });
}
