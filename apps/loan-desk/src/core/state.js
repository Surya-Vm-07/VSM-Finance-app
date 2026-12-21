/*
 * The saved app state, checked field by field on every load and restore.
 * v2 (rupee floats, [date, amount] payments) is migrated to v3 (paise, payment records).
 */
import { cleanBase, cleanLine, cleanLoan, cleanText, sortLoans, LIMITS } from './model.js';
import { cleanAliases } from './areas.js';

export const TPL_EN =
  'Hello {name}, this is a reminder from {biz}. Your loan balance is {bal} and your last payment was on {last}. Please pay {emi} today. Thank you.';
export const TPL_TA =
  'வணக்கம் {name}, {biz} சார்பாக நினைவூட்டல். உங்கள் கடன் நிலுவை {bal}. கடைசியாக {last} அன்று செலுத்தியுள்ளீர்கள். தயவுசெய்து இன்று {emi} செலுத்தவும். நன்றி.';
export const DEFAULTS = { biz: 'VSM Finance', cc: '91', gap: 3, skipSun: true, tpl: TPL_EN, theme: 'dark', lockMin: 15, mode: 'CASH' };
export const LOCK_CHOICES = [0, 1, 5, 15, 30];

const num = (v, lo, hi, def) => {
  const n = Number(v);
  return Number.isFinite(n) && n >= lo && n <= hi ? n : def;
};

export function cleanSettings(st) {
  const s = st && typeof st === 'object' ? st : {};
  // ui 2 (the dark redesign): earlier saved defaults move to the new defaults once.
  const first = s.ui !== 2;
  return {
    ui: 2,
    biz: cleanLine(s.biz, 60) || DEFAULTS.biz,
    cc: String(s.cc || '').replace(/\D/g, '').slice(0, 4) || '91',
    gap: Math.min(60, Math.max(1, parseInt(s.gap, 10) || 3)),
    skipSun: s.skipSun !== false,
    tpl: cleanText(s.tpl, 1000) || TPL_EN,
    theme: first && (s.theme === 'auto' || s.theme === undefined) ? 'dark' : ['auto', 'light', 'dark'].includes(s.theme) ? s.theme : DEFAULTS.theme,
    lockMin: first && (Number(s.lockMin) === 5 || s.lockMin === undefined) ? 15 : LOCK_CHOICES.includes(Number(s.lockMin)) ? Number(s.lockMin) : DEFAULTS.lockMin,
    areas: cleanAliases(s.areas),
    pinAsk: s.pinAsk !== false,
    mode: ['CASH', 'UPI', 'BANK'].includes(s.mode) ? s.mode : 'CASH',
  };
}

/** Returns a clean v3 state, or null if `o` is not a Loan Desk state at all. */
export function cleanState(o) {
  if (!o || typeof o !== 'object' || !Array.isArray(o.loans)) return null;
  const legacy = o.v !== 3;
  const seen = new Set();
  const loans = [];
  for (const x of o.loans.slice(0, LIMITS.loans)) {
    const l = cleanLoan(x, legacy);
    if (l && !seen.has(l.id)) {
      seen.add(l.id);
      loans.push(l);
    }
  }
  const base = {};
  if (o.base && typeof o.base === 'object') {
    for (const k of Object.keys(o.base).slice(0, LIMITS.loans)) {
      const b = cleanBase(o.base[k], legacy);
      if (b && b.id === k) base[k] = b;
    }
  }
  const del = (Array.isArray(o.del) ? o.del : []).map((x) => cleanLine(x, 45)).filter((x) => /^V.{1,44}$/.test(x)).slice(0, LIMITS.loans);
  const log = (Array.isArray(o.log) ? o.log : [])
    .slice(-2000)
    .map((g) => g && typeof g === 'object' && { id: cleanLine(g.id, 45), ch: cleanLine(g.ch, 30), date: cleanLine(g.date, 10) })
    .filter((g) => g && g.id && /^\d{4}-\d{2}-\d{2}$/.test(g.date));
  // v2 kept a short text activity list; it moves into the audit log once.
  const legacyAudit = (Array.isArray(o.audit) ? o.audit : [])
    .map((g) => g && typeof g === 'object' && { t: cleanLine(g.t, 20), m: cleanLine(g.m, 160) })
    .filter((g) => g && g.m);
  const x = o.xl && typeof o.xl === 'object'
    ? {
        name: cleanLine(o.xl.name, 100),
        mtime: num(o.xl.mtime, 0, 9e15, 0),
        size: num(o.xl.size, 0, 1e9, 0),
        hash: typeof o.xl.hash === 'string' && /^[0-9a-f]{64}$/.test(o.xl.hash) ? o.xl.hash : '',
        at: cleanLine(o.xl.at, 40),
        write: o.xl.write !== false,
        dir: cleanLine(o.xl.dir, 100),
      }
    : null;
  const q = o.sec && typeof o.sec === 'object' && typeof o.sec.salt === 'string' && typeof o.sec.hash === 'string' && o.sec.salt.length < 64 && o.sec.hash.length < 128
    ? { salt: o.sec.salt, hash: o.sec.hash, iter: num(o.sec.iter, 1e5, 2e6, 2e5), fails: num(o.sec.fails, 0, 1e6, 0), until: num(o.sec.until, 0, 9e15, 0), len: num(o.sec.len, 0, 8, 0) }
    : null;
  return {
    v: 3,
    loans: sortLoans(loans),
    base,
    del,
    log,
    legacyAudit,
    settings: cleanSettings(o.settings),
    xl: x,
    sec: q,
    bk: num(o.bk, 0, 9e15, 0),
    rev: num(o.rev, 0, 9e15, 0),
  };
}
