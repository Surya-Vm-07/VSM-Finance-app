/*
 * Three-way merge between the app and the Excel file.
 *   B (base)     what Excel held at the last sync
 *   L (local)    the app's loan (payment records)
 *   N (incoming) what Excel holds now ([date, paise] pairs)
 * Excel only stores date and amount, so payments are compared as multisets of "date|paise".
 *
 * Nothing is lost silently. Additions on either side merge automatically. These need a
 * person to decide (report.review): a field changed differently on both sides, payments
 * removed in Excel, and sheets deleted in Excel. `policy` says how they are resolved:
 *   'excel'  take Excel's version (removed payments are voided with a reason, not deleted)
 *   'app'    keep the app's version (it is written back to Excel on the next save)
 */
import { FIELDS, livePays, livePairs, newId, pick, sortPays } from './model.js';

const key = (d, a) => `${d}|${a}`;

export function multiset(pairs) {
  const m = new Map();
  for (const [d, a] of pairs) m.set(key(d, a), (m.get(key(d, a)) || 0) + 1);
  return m;
}

export function sameMultiset(a, b) {
  const A = multiset(a);
  const B = multiset(b);
  if (A.size !== B.size) return false;
  for (const [k, n] of A) if (B.get(k) !== n) return false;
  return true;
}

/**
 * How many entries the linked Excel file is behind the app (the offline queue): payments
 * recorded or voided since the last sync, loans added or edited, and loans deleted.
 */
export function pendingEntries(state) {
  let n = state.del.length;
  for (const l of state.loans) {
    const B = state.base[l.id];
    const live = livePairs(l);
    if (!B) {
      n += 1 + live.length;
      continue;
    }
    if (FIELDS.some((f) => l[f] !== B[f])) n++;
    const m = multiset(B.pays);
    for (const [d, a] of live) {
      const k = key(d, a);
      if (m.get(k)) m.set(k, m.get(k) - 1);
      else n++;
    }
    for (const c of m.values()) n += c;
  }
  return n;
}

export function isDirty(l, B) {
  return !B || FIELDS.some((f) => l[f] !== B[f]) || !sameMultiset(livePairs(l), B.pays);
}

const excelPay = (k) => {
  const [d, a] = k.split('|');
  return { id: newId('p'), d, a: Number(a), m: '', n: '', at: 0, src: 'excel', v: null };
};

/** Merge one loan. Returns {loan, conflicts, added, removed}; `loan` is a new object. */
export function mergeLoan(B, L, N, policy, now) {
  const loan = { ...L, pays: L.pays.map((p) => ({ ...p })), sheet: N.sheet, id: N.id };
  if ('xlBal' in N) loan.xlBal = N.xlBal;
  else delete loan.xlBal;
  const conflicts = [];
  for (const f of FIELDS) {
    const l = L[f];
    const n = N[f];
    if (l === n) continue;
    let conflict = false;
    if (B) {
      if (l === B[f]) loan[f] = n; // only Excel changed it
      else if (n === B[f]) loan[f] = l; // only the app changed it
      else conflict = true;
    } else if (n === '' || n === undefined) loan[f] = l;
    else if (l === '' || l === undefined) loan[f] = n;
    else conflict = true;
    if (conflict) {
      conflicts.push({ f, app: l, excel: n });
      loan[f] = policy === 'app' ? l : n;
    }
  }

  const Lm = multiset(livePairs(L));
  const Nm = multiset(N.pays);
  const Bm = B ? multiset(B.pays) : new Map();
  const keys = new Set([...Lm.keys(), ...Nm.keys(), ...Bm.keys()]);
  const added = [];
  const removed = [];
  for (const k of keys) {
    const l = Lm.get(k) || 0;
    const n = Nm.get(k) || 0;
    const b = Bm.get(k) || 0;
    if (!B) {
      // Never synced: take the union. Excel copies of app payments are the same payments.
      for (let i = l; i < n; i++) added.push(excelPay(k));
      continue;
    }
    const lAdd = Math.max(l - b, 0);
    const lRem = Math.max(b - l, 0);
    const nAdd = Math.max(n - b, 0);
    const nRem = Math.max(b - n, 0);
    // Excel added more than the app did on the same date and amount: new payments.
    for (let i = 0; i < nAdd - lAdd; i++) added.push(excelPay(k));
    // Excel removed payments the app still has: a person decides.
    const gone = nRem - lRem;
    if (gone > 0) {
      const live = loan.pays.filter((p) => !p.v && key(p.d, p.a) === k).sort((x, y) => y.at - x.at);
      removed.push(...live.slice(0, gone));
    }
  }
  loan.pays.push(...added);
  if (policy === 'excel') {
    for (const p of removed) p.v = { at: now, r: 'Removed in Excel' };
  }
  sortPays(loan.pays);
  return { loan, conflicts, added, removed };
}

/**
 * Merge a whole workbook into the app state.
 * state: {loans, base, del}. incoming: parsed loans from Excel.
 * Returns the next {loans, base, del} plus a report; the caller saves only if it accepts.
 */
export function planSync(state, incoming, policy, now) {
  const report = { addedLoans: [], changedLoans: [], newPays: 0, conflicts: [], removedPays: [], removedSheets: [], deletedHere: [] };
  const inIds = new Set(incoming.map((N) => N.id));
  const byId = new Map(state.loans.map((l) => [l.id, l]));
  const del = new Set(state.del);
  const next = [];
  for (const N of incoming) {
    if (del.has(N.id)) {
      report.deletedHere.push(N.no); // deleted in the app; the sheet goes on the next save
      continue;
    }
    const L = byId.get(N.id);
    if (!L) {
      next.push({ ...pick(N), ...('xlBal' in N ? { xlBal: N.xlBal } : {}), pays: N.pays.map(([d, a]) => excelPay(key(d, a))) });
      report.addedLoans.push(N.id);
      continue;
    }
    const m = mergeLoan(state.base[N.id] || null, L, N, policy, now);
    const tag = { id: L.id, no: L.no, name: L.name };
    for (const c of m.conflicts) report.conflicts.push({ ...tag, ...c });
    for (const p of m.removed) report.removedPays.push({ ...tag, pay: p.id, d: p.d, a: p.a });
    report.newPays += m.added.length;
    if (m.added.length || FIELDS.some((f) => m.loan[f] !== L[f]) || (policy === 'excel' && m.removed.length)) {
      report.changedLoans.push(L.id);
    }
    next.push(m.loan);
  }
  for (const L of state.loans) {
    if (inIds.has(L.id)) continue;
    if (state.base[L.id]) {
      report.removedSheets.push({ id: L.id, no: L.no, name: L.name, live: livePays(L).length });
      if (policy === 'excel') continue;
    }
    next.push(L);
  }
  const base = {};
  for (const N of incoming) base[N.id] = { ...pick(N), pays: N.pays.map((p) => [p[0], p[1]]) };
  return {
    loans: next,
    base,
    del: state.del.filter((id) => inIds.has(id)),
    report,
    review: report.conflicts.length + report.removedPays.length + report.removedSheets.length > 0,
  };
}

/**
 * The part of a plan that needs no decision even when the rest waits for one: loans that are only in Excel.
 * They touch nothing in the app, so they must not be held back by a conflict on another loan.
 */
export function addNewLoans(state, plan) {
  const ids = new Set(plan.report.addedLoans);
  const base = { ...state.base };
  for (const id of ids) base[id] = plan.base[id];
  return { loans: [...state.loans, ...plan.loans.filter((l) => ids.has(l.id))], base };
}

/**
 * Earlier reads took a mistyped future date ("08/12/2027") as it stood. Now that the parser puts such dates
 * right, move the same payment in the app and in the merge base, so it is not seen as removed and added again.
 * fixes: parseWorkbook().fixes. Returns new {loans, base}; the input is untouched.
 */
export function applyDateFixes(state, fixes) {
  const loans = state.loans.slice();
  const base = { ...state.base };
  for (const f of fixes) {
    if (!f.from) continue;
    const i = loans.findIndex((l) => l.id === f.id);
    const b = base[f.id];
    if (i < 0 || !b) continue;
    const bi = b.pays.findIndex((p) => p[0] === f.from && p[1] === f.a);
    const p = livePays(loans[i]).find((x) => x.d === f.from && x.a === f.a);
    if (bi < 0 || !p) continue;
    loans[i] = { ...loans[i], pays: sortPays(loans[i].pays.map((x) => (x.id === p.id ? { ...x, d: f.d } : x))) };
    base[f.id] = { ...b, pays: b.pays.map((x, k) => (k === bi ? [f.d, f.a] : x)).sort((x, y) => (x[0] < y[0] ? -1 : x[0] > y[0] ? 1 : 0)) };
  }
  return { loans, base };
}

/**
 * Is an incoming workbook another copy of the book the app already holds, or a different book?
 * Loans are matched by sheet number, so two different books must never be merged: #101 in one is not #101
 * in the other. Same book = at least half of the shared sheets carry the same borrower or the same loan.
 */
export function sameBook(state, incoming) {
  const known = state.loans.filter((l) => state.base[l.id]);
  if (!known.length) return !state.loans.length || !incoming.some((N) => state.loans.some((l) => l.id === N.id));
  const byId = new Map(incoming.map((N) => [N.id, N]));
  const norm = (t) => String(t).normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
  const shared = known.filter((l) => byId.has(l.id));
  const same = shared.filter((l) => {
    const N = byId.get(l.id);
    return norm(N.name) === norm(l.name) || (N.start === l.start && N.principal === l.principal);
  });
  return shared.length > 0 && same.length * 2 >= shared.length;
}
