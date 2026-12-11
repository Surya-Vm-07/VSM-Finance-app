/*
 * Loan Desk: page layer. The build joins src/core/*.js and src/app/*.js (in name order)
 * into one script inside a single function scope; only the imports below cross files.
 */
import { formatINR, toPaise, toRupeeText } from '../core/money.js';
import { addDays, fmtDMY, fmtLong, fmtShort, isISODate, localISO, stamp, weekday } from '../core/dates.js';
import {
  MODES, MODE_LABEL, FIELDS, addPayment, calc, checkPayment, cleanLine, cleanPhone, cleanText, dayStats,
  livePairs, livePays, multiLoans, nextLoanNo, paidOn, pick, series, sortLoans, voidPayment,
} from '../core/model.js';
import { isDirty, planSync, sameMultiset } from '../core/merge.js';
import { reconcile } from '../core/integrity.js';
import { applyToWorkbook, parseWorkbook } from '../core/excel.js';
import { DEFAULTS, TPL_EN, TPL_TA, cleanSettings, cleanState } from '../core/state.js';

const KEY = 'loandesk_v3';
const OLD_KEY = 'loandesk_v2';
const MAXF = 20e6;
const BACKUPS = 20;

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const money = (p) => formatINR(p);
const today = () => localISO();
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

/* Icons: 24px stroke paths, drawn with currentColor. */
const ICON = {
  home: 'M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z',
  collect: 'M12 5v14M5 12h14',
  loans: 'M4 6h16M4 12h16M4 18h10',
  remind: 'M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z',
  excel: 'M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9zM14 3v6h6M9 13l4 5M13 13l-4 5',
  wa: 'M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12zM9 9.5c0 3 2.5 5.5 5.5 5.5l1-1.5-2-1-1 1c-1-.4-1.6-1-2-2l1-1-1-2z',
  phone: 'M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2',
  search: 'M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM21 21l-4.3-4.3',
  x: 'M18 6 6 18M6 6l12 12',
  open: 'M9 6l6 6-6 6',
  cal: 'M7 3v3M17 3v3M4 8h16M5 5h14a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1z',
  alert: 'M12 9v4M12 17h.01M10.3 3.9 2.4 18a2 2 0 0 0 1.7 3h15.8a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z',
  check: 'M20 6 9 17l-5-5',
  shield: 'M12 3 4 6v6c0 5 3.5 8 8 9 4.5-1 8-4 8-9V6z',
  down: 'M12 4v12M6 10l6 6 6-6M5 20h14',
};
const ic = (k) => `<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><path d="${ICON[k]}"/></svg>`;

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
    storeOk = false;
    return MEM[k] ?? null;
  }
};
function stPut(k, v) {
  try {
    localStorage.setItem(k, v);
    return true;
  } catch {
    storeOk = false;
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
// v2 data stays under its old key untouched, as a fallback copy, until v3 has been saved.
let S = loadState();
locked = !!S.sec;
let saveWarned = false;
function save() {
  const { legacyAudit, ...rest } = S;
  if (!stPut(KEY, JSON.stringify(legacyAudit && legacyAudit.length ? S : rest)) && !saveWarned) {
    saveWarned = true;
    setTimeout(() => toast('Browser storage is blocked here. Changes live only until you close this page. Download a backup.'), 50);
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
  BACKUP: 'Backup', EXPORT: 'Export', SETTINGS: 'Settings', PIN: 'PIN', REVIEW: 'Excel review', LEGACY: 'Earlier activity',
};

/* Rolling Excel backups: VSM_Finance_YYYY-MM-DD_HH-mm-ss.xlsx, the newest 20 kept. */
let DIR = null;
let dirErr = '';
const BK_RE = /^VSM_Finance_\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}(_\d+)?\.xlsx$/;
function bkName(t = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `VSM_Finance_${localISO(t)}_${p(t.getHours())}-${p(t.getMinutes())}-${p(t.getSeconds())}.xlsx`;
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
      .map((x) => `<label style="margin-top:10px">${esc(x.label)}<input id="q_${x.id}" type="${x.type || 'text'}" value="${esc(x.value ?? '')}" placeholder="${esc(x.placeholder || '')}" ${x.max ? `max="${x.max}"` : ''} autocomplete="off"></label>`)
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
