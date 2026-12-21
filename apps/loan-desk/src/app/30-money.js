/* ---------- recording money: every path goes through here ---------- */

/**
 * Record a payment after the guards: errors block; overpayment, a second payment on the
 * same day, and a date before the loan need an explicit choice. Shows a 10-second Undo.
 */
const INFLIGHT = new Set();
/** Greys out a Collect row while its write is in flight (the DOM may have been redrawn). */
function markBusy(id, on) {
  const r = document.querySelector(`[data-row="${CSS.escape(id)}"]`);
  if (!r) return;
  r.classList.toggle('busy', on);
  r.querySelectorAll('button,input').forEach((b) => (b.disabled = on));
}
/**
 * The one door for money in. Refuses when nothing would keep the entry (canWrite), and
 * allows one write per loan at a time, so a double tap or a second click while a question
 * is open cannot record twice.
 */
async function recordPayment(l, d, a, mode, note) {
  // Callers often asked a question first; an Excel merge in that time replaces every loan object.
  // Work on the live one, or the entry would go into a discarded copy and silently vanish.
  l = findLoan(l.id);
  if (!l) return null;
  const w = canWrite();
  if (!w.ok) {
    toast(w.why);
    return null;
  }
  if (INFLIGHT.has(l.id)) return null;
  INFLIGHT.add(l.id);
  markBusy(l.id, true);
  try {
    return await recordChecked(l, d, a, mode, note);
  } finally {
    INFLIGHT.delete(l.id);
    markBusy(l.id, false);
  }
}
async function recordChecked(l, d, a, mode, note) {
  const ck = checkPayment(l, d, a, today());
  if (ck.errors.length) {
    toast(ck.errors[0].msg);
    return null;
  }
  for (const w of ck.warnings) {
    if (w.code === 'OVERPAY') {
      const r = await ask({
        title: 'More than the balance',
        body: `${money(a)} is more than the balance of <b>${money(w.out)}</b> for ${esc(l.name)} #${esc(l.no)}.`,
        choices: [{ k: 'cancel', label: 'Cancel' }, { k: 'all', label: `Record ${money(a)} anyway` }, { k: 'close', label: `Record ${money(w.out)} and close`, cls: 'p' }],
      });
      if (!r) return null;
      if (r.k === 'close') a = w.out;
      else note = cleanLine(`${note ? `${note}; ` : ''}overpaid by ${money(a - w.out)}`, 200);
    } else if (w.code === 'DUPLICATE') {
      const r = await ask({
        title: 'Already paid on this day',
        body: `${esc(l.name)} #${esc(l.no)} already has ${w.same.map(money).join(' + ')} recorded on ${fmtLong(d)}. Record another ${money(a)}?`,
        choices: [{ k: 'cancel', label: 'Cancel' }, { k: 'go', label: 'Record another payment', cls: 'p' }],
      });
      if (!r) return null;
    } else if (w.code === 'BEFORE_START') {
      const r = await ask({
        title: 'Before the loan date',
        body: `${fmtLong(d)} is before the loan date ${fmtLong(l.start)}.`,
        choices: [{ k: 'cancel', label: 'Cancel' }, { k: 'go', label: 'Record it anyway', cls: 'p' }],
      });
      if (!r) return null;
    }
  }
  // Re-read after the questions: deleted, or replaced by an Excel merge, while one was open.
  const live = findLoan(l.id);
  if (!live) return null;
  if (live !== l) {
    l = live;
    if (checkPayment(l, d, a, today()).errors.length) return toast('The loan changed while the question was open. Nothing was recorded; try again.'), null;
  }
  const p = addPayment(l, { d, a, m: mode, n: note }, Date.now());
  audit('PAYMENT', { l, amt: p.a, mode: p.m, d: p.d, note: p.n, ref: p.id });
  touched();
  const c = calc(l, O());
  toast(`${money(p.a)} from ${l.name} #${l.no} recorded${c.closed ? '. Loan closed.' : ''}`, { label: 'Undo', ms: 10000, fn: () => undoPayment(l.id, p.id) });
  return p;
}
function undoPayment(id, pid) {
  const l = findLoan(id);
  const p = l && voidPayment(l, pid, 'Undone right after entry', Date.now());
  if (!p) return;
  audit('VOID', { l, amt: p.a, mode: p.m, d: p.d, ref: p.id, note: p.v.r });
  touched();
  if ($('#dlg').open && OPEN === id) detail(id);
  toast('Payment undone. It stays in the history as voided.');
}
async function askVoid(id, pid) {
  const l = findLoan(id);
  const p = l && l.pays.find((x) => x.id === pid);
  if (!p || p.v) return;
  const r = await ask({
    title: 'Void this payment?',
    body: `${money(p.a)} on ${fmtLong(p.d)} for ${esc(l.name)} #${esc(l.no)}. It stays in the history, struck through, and stops counting.`,
    fields: [{ id: 'why', label: 'Reason', required: true, placeholder: 'e.g. entered on the wrong loan' }],
    choices: [{ k: 'cancel', label: 'Cancel' }, { k: 'go', label: 'Void payment', cls: 'd', check: true }],
  });
  if (!r) return;
  const lv = findLoan(id);
  if (!lv || !voidPayment(lv, pid, r.v.why, Date.now())) return toast('That payment changed while the question was open. Nothing was voided.');
  audit('VOID', { l: lv, amt: p.a, mode: p.m, d: p.d, ref: p.id, note: p.v.r });
  touched();
  detail(id);
  toast('Payment voided.');
}
async function askCorrect(id, pid) {
  const l = findLoan(id);
  const p = l && l.pays.find((x) => x.id === pid);
  if (!p || p.v) return;
  const r = await ask({
    title: 'Correct this payment',
    body: `The old entry (${money(p.a)} on ${fmtLong(p.d)}) is voided with your reason and a corrected entry is added.`,
    fields: [
      { id: 'd', label: 'Date', type: 'date', value: p.d, max: today(), required: true },
      { id: 'a', label: 'Amount (₹)', value: toRupeeText(p.a), required: true },
      { id: 'why', label: 'Reason', required: true, placeholder: 'e.g. typed 1500 instead of 150' },
    ],
    choices: [{ k: 'cancel', label: 'Cancel' }, { k: 'go', label: 'Save correction', cls: 'p', check: true }],
  });
  if (!r) return;
  const pa = parseAmount(r.v.a);
  const d = r.v.d;
  if (!isISODate(d) || d > today()) return toast('Choose a valid date, not in the future.');
  if (!pa.ok) return toast(pa.msg);
  const a = pa.paise;
  if (d === p.d && a === p.a) return toast('Nothing changed.');
  const now = Date.now();
  const lv = findLoan(id);
  const pv = lv && lv.pays.find((x) => x.id === pid);
  if (!pv || pv.v) return toast('That payment changed while the question was open. Nothing was corrected.');
  voidPayment(lv, pid, `Corrected: ${r.v.why}`, now);
  const n = addPayment(lv, { d, a, m: p.m, n: p.n }, now);
  audit('CORRECT', { l: lv, amt: a, mode: n.m, d, ref: n.id, note: `${money(p.a)} on ${fmtDMY(p.d)} → ${money(a)} on ${fmtDMY(d)}: ${cleanLine(r.v.why, 200)}`, detail: p.id });
  touched();
  detail(id);
  toast('Payment corrected.');
}

/* ---------- loans ---------- */
function saveLoan(id) {
  const g = (k) => $('#f_' + k).value;
  const pp = parseAmount(g('pr'));
  const principal = pp.ok ? pp.paise : null;
  const o = {
    no: cleanLine(g('no'), 30),
    name: cleanLine(g('name'), 80),
    work: cleanLine(g('work'), 80),
    native: cleanLine(g('native'), 80),
    address: cleanLine(g('address'), 200),
    notes: cleanText(g('notes'), 500),
    phone: cleanPhone(g('phone')),
    principal,
    start: isISODate(g('st')) ? g('st') : '',
  };
  const cur = id ? findLoan(id) : null;
  if (!o.no) return toast('Enter a loan number.');
  if (!/^[A-Za-z0-9_-]{1,20}$/.test(o.no) && !(cur && cur.no === o.no)) return toast('Loan number can use letters, digits, - and _ only (max 20 characters).');
  if (!o.name) return toast('Enter the borrower name.');
  if (!principal || principal <= 0) return toast('Enter a loan amount above zero.');
  if (!o.start) return toast('Choose the loan date.');
  if (o.phone && !validPhone(o.phone)) return toast('That phone number does not look valid. Use 10 digits, or include the country code.');
  if (S.loans.some((x) => x.id !== id && String(x.no).toLowerCase() === o.no.toLowerCase())) return toast(`Loan number ${o.no} is already used.`);
  if (cur) {
    const ch = FIELDS.filter((f) => cur[f] !== o[f]).map((f) => `${FIELD_LABEL[f]}: ${fieldText(f, cur[f])} → ${fieldText(f, o[f])}`);
    if (!ch.length) return detail(id);
    Object.assign(cur, o);
    audit('LOAN_EDIT', { l: cur, note: ch.join('; ').slice(0, 300) });
  } else {
    if (S.del.includes(`V${o.no}`)) return toast(`Loan number ${o.no} was just deleted; its sheet is still being removed from Excel. Use another number.`);
    const l = { ...o, id: `V${o.no}`, sheet: o.no, pays: [] };
    S.loans = sortLoans([...S.loans, l]);
    audit('LOAN_ADD', { l, amt: principal, d: o.start });
  }
  touched();
  detail(id || `V${o.no}`);
  toast('Loan saved.');
}
async function deleteLoan(id) {
  const l = findLoan(id);
  if (!l) return;
  const inX = !!S.base[l.id];
  const c = calc(l, O());
  const r = await ask({
    title: `Delete ${l.name} #${l.no}?`,
    body: `${c.count} payments (${money(c.paid)}) and the loan leave the app${inX ? ' and the Excel file' : ''}. A full copy is kept in the audit log, and Excel is backed up before the sheet is removed.`,
    fields: [{ id: 'why', label: 'Reason', required: true, placeholder: 'e.g. duplicate entry' }],
    choices: [{ k: 'cancel', label: 'Cancel' }, { k: 'go', label: 'Delete loan', cls: 'd', check: true }],
  });
  if (!r) return;
  const lv = findLoan(id);
  if (!lv) return;
  audit('LOAN_DELETE', { l: lv, amt: lv.principal, note: r.v.why, detail: JSON.stringify(lv) });
  S.loans = S.loans.filter((x) => x.id !== lv.id);
  if (S.base[lv.id] && !S.del.includes(lv.id)) S.del.push(lv.id);
  S.log = S.log.filter((g) => g.id !== l.id);
  closeDlg();
  touched();
  toast('Loan deleted. The audit log keeps a copy.');
}

/* ---------- quick collect (from Home) ---------- */
async function quickCollect(id) {
  const l = findLoan(id);
  if (!l) return;
  const c = calc(l, O());
  if (c.closed) return toast('This loan is already fully paid.');
  const r = await ask({
    title: `Collect from ${l.name} #${l.no}`,
    body: `Balance ${money(c.out)} · usual ${money(c.usual)} · ${c.missed} days missed. Mode: <b>${MODE_LABEL[U.mode]}</b> (change it on the Collect tab).`,
    fields: [
      { id: 'a', label: 'Amount (₹)', value: toRupeeText(c.usual), required: true },
      { id: 'n', label: 'Remark (optional)', placeholder: 'e.g. paid by son' },
    ],
    choices: [{ k: 'cancel', label: 'Cancel' }, { k: 'close', label: `Close loan (${money(c.out)})` }, { k: 'go', label: 'Record', cls: 'p', check: true }],
  });
  if (!r) return;
  if (r.k === 'close') return askSettle(id, today());
  const pa = parseAmount(r.v.a);
  if (!pa.ok) return toast(pa.msg);
  await recordPayment(l, today(), pa.paise, U.mode, r.v.n);
}

/* ---------- Collect row menu: remark, custom amount, settle ---------- */
async function askAmount(id, focusRemark) {
  const l = findLoan(id);
  if (!l) return;
  const c = calc(l, O());
  const amt = { id: 'a', label: 'Amount (₹)', value: toRupeeText(Math.min(c.usual, c.out) || c.usual), required: true };
  const note = { id: 'n', label: focusRemark ? 'Remark' : 'Remark (optional)', placeholder: 'e.g. paid by son, part payment', required: !!focusRemark };
  const r = await ask({
    title: `${focusRemark ? 'Collect with a remark' : 'Custom amount'} · ${l.name} #${l.no}`,
    body: `Balance <b>${money(c.out)}</b> · usual ${money(c.usual)} · ${esc(MODE_LABEL[U.mode])} on ${fmtLong(U.cd)}.`,
    fields: focusRemark ? [note, amt] : [amt, note],
    choices: [{ k: 'cancel', label: 'Cancel' }, { k: 'go', label: 'Collect', cls: 'p', check: true }],
  });
  if (!r) return;
  const pa = parseAmount(r.v.a);
  if (!pa.ok) return toast(pa.msg);
  await recordPayment(l, U.cd, pa.paise, U.mode, r.v.n);
}
/** Close / settle: shows exactly what is left and records that amount, behind a confirmation. */
async function askSettle(id, day) {
  const l = findLoan(id);
  if (!l) return;
  const c = calc(l, O());
  const d = day || U.cd;
  if (c.closed) return toast('This loan is already fully paid.');
  const r = await ask({
    title: `Settle ${l.name} #${l.no}?`,
    body: `<dl class="settle"><dt>Loan amount</dt><dd class="num">${money(l.principal)}</dd><dt>Collected so far · ${c.count} payment${c.count === 1 ? '' : 's'}</dt><dd class="num">${money(c.paid)}</dd><dt>Last payment</dt><dd>${c.last ? fmtDMY(c.last) : 'never'}</dd><dt class="tot">Remaining balance to collect</dt><dd class="tot num">${money(c.out)}</dd></dl>Records <b>${money(c.out)}</b> as ${esc(MODE_LABEL[U.mode])} on ${fmtLong(d)}. The loan then shows as closed.`,
    fields: [{ id: 'n', label: 'Remark (optional)', placeholder: 'e.g. settled in full', value: 'Settled in full' }],
    choices: [{ k: 'cancel', label: 'Cancel' }, { k: 'go', label: `Settle ${money(c.out)}`, cls: 'p' }],
  });
  if (!r) return;
  const now = calc(findLoan(id) || l, O());
  if (now.out !== c.out) return toast('The balance changed while this was open. Nothing was recorded; try again.');
  await recordPayment(l, d, c.out, U.mode, r.v.n);
}
