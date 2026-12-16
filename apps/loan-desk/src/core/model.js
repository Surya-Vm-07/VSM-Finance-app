/*
 * Data model v3. Money is integer paise. Payments are records that are never deleted:
 * a correction voids the old record (with a reason) and, if needed, adds a new one.
 *
 * Loan    {id, sheet, no, name, work, native, address, phone, notes, principal, start, pays, xlBal?}
 * Payment {id, d, a, m, n, at, src, v}
 *   d: ISO date   a: paise > 0   m: 'CASH' | 'UPI' | 'BANK' | ''   n: note
 *   at: ms when recorded   src: 'app' | 'excel'   v: null | {at, r} (voided, with reason)
 */
import { isPaise, toPaise } from './money.js';
import { isISODate, toISODate, collectionDays, weekday } from './dates.js';

export const MODES = ['CASH', 'UPI', 'BANK'];
export const MODE_LABEL = { CASH: 'Cash', UPI: 'UPI', BANK: 'Bank', '': '—' };
export const FIELDS = ['no', 'name', 'work', 'native', 'address', 'phone', 'notes', 'principal', 'start'];
export const LIMITS = { loans: 5000, paysPerLoan: 20000 };

// eslint-disable-next-line no-control-regex -- control and bidi-override characters are removed on purpose
const BAD = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F‪-‮⁦-⁩‎‏؜]/g;
/** One line of untrusted text: control and bidi characters removed, spaces collapsed. */
export const cleanLine = (v, n = 200) => String(v ?? '').replace(BAD, '').replace(/\s+/g, ' ').trim().slice(0, n);
/** Multi-line untrusted text. */
export const cleanText = (v, n = 1000) => String(v ?? '').replace(BAD, '').replace(/\r\n?/g, '\n').trim().slice(0, n);
export const cleanPhone = (v) => cleanLine(v, 20).replace(/[^\d+]/g, '');

export function newId(prefix) {
  const r = new Uint8Array(6);
  globalThis.crypto.getRandomValues(r);
  return prefix + Date.now().toString(36) + Array.from(r, (b) => b.toString(16).padStart(2, '0')).join('');
}

const byDate = (x, y) => (x.d < y.d ? -1 : x.d > y.d ? 1 : x.at - y.at);
export const sortPays = (pays) => pays.sort(byDate);

/** A payment record from stored data. v2 stored [date, rupees]; v3 stores records. */
export function cleanPay(o, legacy) {
  if (Array.isArray(o)) {
    const d = toISODate(o[0]);
    const a = toPaise(Number(o[1]));
    return d && a > 0 ? { id: newId('p'), d, a, m: '', n: '', at: 0, src: 'excel', v: null } : null;
  }
  if (!o || typeof o !== 'object' || legacy) return null;
  const d = isISODate(o.d) ? o.d : '';
  const a = o.a;
  if (!d || !isPaise(a) || a <= 0) return null;
  const v = o.v && typeof o.v === 'object' ? { at: Number(o.v.at) || 0, r: cleanLine(o.v.r, 200) || 'Voided' } : null;
  return {
    id: cleanLine(o.id, 40) || newId('p'),
    d,
    a,
    m: MODES.includes(o.m) ? o.m : '',
    n: cleanLine(o.n, 200),
    at: Number.isFinite(o.at) && o.at > 0 ? o.at : 0,
    src: o.src === 'app' ? 'app' : 'excel',
    v,
  };
}

/** A loan from stored data. `legacy` = v2, where money was rupee floats. */
export function cleanLoan(o, legacy) {
  if (!o || typeof o !== 'object') return null;
  const id = cleanLine(o.id, 45);
  if (!/^V.{1,44}$/.test(id)) return null;
  const principal = legacy ? toPaise(Number(o.principal)) : o.principal;
  const start = toISODate(o.start);
  const name = cleanLine(o.name, 80);
  if (!isPaise(principal) || principal <= 0 || !start || !name) return null;
  const seen = new Set();
  const pays = (Array.isArray(o.pays) ? o.pays : [])
    .slice(0, LIMITS.paysPerLoan)
    .map((p) => cleanPay(p, legacy && !Array.isArray(p)))
    .filter((p) => p && !seen.has(p.id) && seen.add(p.id));
  const l = {
    id,
    sheet: cleanLine(o.sheet || id.slice(1), 31),
    no: cleanLine(o.no || id.slice(1), 30),
    name,
    work: cleanLine(o.work, 80),
    native: cleanLine(o.native, 80),
    address: cleanLine(o.address, 200),
    phone: cleanPhone(o.phone),
    notes: cleanText(o.notes, 500),
    principal,
    start,
    pays: sortPays(pays),
  };
  if (isPaise(o.xlBal)) l.xlBal = o.xlBal;
  return l;
}

/** What Excel held for a loan at the last sync: fields plus [date, paise] pairs. */
export function cleanBase(o, legacy) {
  const l = cleanLoan(o, legacy);
  if (!l) return null;
  const pairs = (Array.isArray(o.pays) ? o.pays : [])
    .map((p) => (Array.isArray(p) ? [toISODate(p[0]), legacy ? toPaise(Number(p[1])) : p[1]] : null))
    .filter((p) => p && p[0] && isPaise(p[1]) && p[1] > 0)
    .sort((x, y) => (x[0] < y[0] ? -1 : x[0] > y[0] ? 1 : 0));
  return { ...pick(l), pays: pairs };
}

export const pick = (l) => {
  const o = { id: l.id, sheet: l.sheet };
  for (const f of FIELDS) o[f] = l[f];
  return o;
};

/** The payments that count: not voided, date order. */
export const livePays = (l) => l.pays.filter((p) => !p.v);
/** What Excel should hold for a loan: [date, paise] of live payments. */
export const livePairs = (l) => livePays(l).map((p) => [p.d, p.a]);

/** Most common payment amount (ties: the larger), capped at the balance. */
export function usualAmount(l, out) {
  const count = new Map();
  let best = 0;
  let max = 0;
  for (const p of livePays(l)) {
    const k = (count.get(p.a) || 0) + 1;
    count.set(p.a, k);
    if (k > max || (k === max && p.a > best)) {
      max = k;
      best = p.a;
    }
  }
  if (!best) best = Math.max(100, Math.round(l.principal / 100)); // 1% of the loan, at least ₹1
  return out > 0 ? Math.min(best, out) : best;
}

export function severity(missed) {
  if (missed > 45) return 'high';
  if (missed >= 15) return 'mid';
  if (missed >= 1) return 'low';
  return 'none';
}

/** Everything the screens need about one loan. opts: {today, skipSun, gap}. */
export function calc(l, opts) {
  const live = livePays(l);
  let paid = 0;
  for (const p of live) paid += p.a;
  const out = Math.max(l.principal - paid, 0);
  const over = Math.max(paid - l.principal, 0);
  const closed = paid >= l.principal;
  const last = live.length ? live[live.length - 1].d : null;
  const missed = closed ? 0 : collectionDays(last || l.start, opts.today, opts.skipSun);
  let bal = l.principal;
  const rows = l.pays.map((p, i) => {
    if (!p.v) bal -= p.a;
    return { i, p, bal };
  });
  return {
    paid,
    out,
    over,
    closed,
    last,
    missed,
    sev: severity(missed),
    due: !closed && missed >= opts.gap,
    usual: usualAmount(l, out),
    count: live.length,
    rows,
  };
}

export const paidOn = (l, d) => livePays(l).reduce((t, p) => (p.d === d ? t + p.a : t), 0);

/**
 * One business day across the book.
 * expected: for every loan running that day, its usual amount capped at what was still owed
 * that morning (0 on Sundays when Sundays are skipped). active: loans running that day.
 */
export function dayStats(loans, d, opts) {
  const sunday = opts.skipSun && weekday(d) === 0;
  let collected = 0;
  let expected = 0;
  let active = 0;
  let paidLoans = 0;
  let payments = 0;
  for (const l of loans) {
    if (l.start > d) continue;
    let before = 0;
    let on = 0;
    let n = 0;
    for (const p of l.pays) {
      if (p.v) continue;
      if (p.d < d) before += p.a;
      else if (p.d === d) {
        on += p.a;
        n++;
      }
    }
    const owed = l.principal - before;
    if (owed > 0) {
      active++;
      if (!sunday) expected += Math.min(usualAmount(l, owed), owed);
    }
    if (on > 0) {
      collected += on;
      paidLoans++;
      payments += n;
    }
  }
  return { d, collected, expected, active, paidLoans, payments };
}

/** Daily totals for the n days ending on `end`: [{d, amt, loans}]. */
export function series(loans, days) {
  const idx = new Map(days.map((d, i) => [d, i]));
  const out = days.map((d) => ({ d, amt: 0, loans: 0 }));
  for (const l of loans) {
    const seen = new Set();
    for (const p of l.pays) {
      if (p.v) continue;
      const i = idx.get(p.d);
      if (i === undefined) continue;
      out[i].amt += p.a;
      if (!seen.has(i)) {
        seen.add(i);
        out[i].loans++;
      }
    }
  }
  return out;
}

const normName = (s) => s.toLowerCase().replace(/\s+/g, ' ').trim();
const last10 = (p) => String(p || '').replace(/\D/g, '').slice(-10);

/**
 * Borrowers with more than one active loan. Same name = same person, unless both loans
 * carry different phone numbers. Returns Map loanId → {ids, out} (combined balance).
 */
export function multiLoans(items) {
  const byName = new Map();
  for (const it of items) {
    if (it.c.closed) continue;
    const k = normName(it.l.name);
    if (!byName.has(k)) byName.set(k, []);
    byName.get(k).push(it);
  }
  const res = new Map();
  for (const list of byName.values()) {
    if (list.length < 2) continue;
    const byPhone = new Map();
    const none = [];
    for (const it of list) {
      const ph = last10(it.l.phone);
      if (!ph) none.push(it);
      else {
        if (!byPhone.has(ph)) byPhone.set(ph, []);
        byPhone.get(ph).push(it);
      }
    }
    const groups = [...byPhone.values()];
    if (groups.length <= 1) groups.splice(0, groups.length, [...(groups[0] || []), ...none]);
    for (const g of groups) {
      if (g.length < 2) continue;
      const ids = g.map((it) => it.l.id);
      const out = g.reduce((t, it) => t + it.c.out, 0);
      for (const it of g) res.set(it.l.id, { ids, out });
    }
  }
  return res;
}

/**
 * Checks a payment before it is recorded.
 * errors block it. warnings need the user to confirm: OVERPAY, DUPLICATE, BEFORE_START.
 */
export function checkPayment(l, d, a, today) {
  const errors = [];
  const warnings = [];
  if (!isISODate(d)) errors.push({ code: 'DATE', msg: 'Choose a valid date.' });
  else if (d > today) errors.push({ code: 'FUTURE', msg: 'That date is in the future.' });
  if (!isPaise(a) || a <= 0) errors.push({ code: 'AMOUNT', msg: 'Enter an amount above zero.' });
  if (errors.length) return { errors, warnings };
  const live = livePays(l);
  const paid = live.reduce((t, p) => t + p.a, 0);
  const out = l.principal - paid;
  if (out <= 0) errors.push({ code: 'CLOSED', msg: 'This loan is already fully paid.' });
  else if (a > out) warnings.push({ code: 'OVERPAY', out });
  const same = live.filter((p) => p.d === d);
  if (same.length) warnings.push({ code: 'DUPLICATE', same: same.map((p) => p.a) });
  if (d < l.start) warnings.push({ code: 'BEFORE_START' });
  return { errors, warnings };
}

export function addPayment(l, { d, a, m, n }, now) {
  const p = { id: newId('p'), d, a, m: MODES.includes(m) ? m : '', n: cleanLine(n, 200), at: now, src: 'app', v: null };
  l.pays.push(p);
  sortPays(l.pays);
  return p;
}

export function voidPayment(l, payId, reason, now) {
  const p = l.pays.find((x) => x.id === payId);
  if (!p || p.v) return null;
  p.v = { at: now, r: cleanLine(reason, 200) || 'Voided' };
  return p;
}

export function nextLoanNo(loans) {
  return String(Math.max(100, ...loans.map((l) => parseInt(l.no, 10) || 0)) + 1);
}

export const sortLoans = (a) =>
  a.slice().sort((x, y) => (parseFloat(x.no) || 0) - (parseFloat(y.no) || 0) || x.no.localeCompare(y.no));
