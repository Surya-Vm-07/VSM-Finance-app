/*
 * Reconciliation and integrity checks. Run on load, after every sync and before every export.
 * Errors mean the numbers cannot be trusted; warnings need a look but do not block.
 */
import { formatINR, isPaise } from './money.js';
import { isISODate, fmtDMY } from './dates.js';

export function reconcile(loans, today) {
  const issues = [];
  const add = (level, code, l, msg) => issues.push({ level, code, id: l ? l.id : '', msg: l ? `#${l.no} ${l.name}: ${msg}` : msg });
  let lent = 0;
  let collected = 0;
  let outstanding = 0;
  let overpaid = 0;
  const nos = new Map();
  const ids = new Set();

  for (const l of loans) {
    if (ids.has(l.id)) add('error', 'DUP_ID', l, 'appears twice.');
    ids.add(l.id);
    const no = String(l.no).toLowerCase();
    if (nos.has(no)) add('error', 'DUP_NO', l, `loan number is also used by ${nos.get(no)}.`);
    else nos.set(no, l.name);
    if (!isPaise(l.principal) || l.principal <= 0) add('error', 'BAD_AMOUNT', l, 'loan amount is not a valid number.');
    if (!isISODate(l.start)) add('error', 'BAD_DATE', l, 'loan date is not a valid date.');

    let paid = 0;
    const perDay = new Map();
    for (const p of l.pays) {
      if (!isISODate(p.d)) add('error', 'BAD_DATE', l, 'a payment has an invalid date.');
      if (!isPaise(p.a) || p.a <= 0) add('error', 'BAD_AMOUNT', l, 'a payment has an invalid amount.');
      if (p.v) continue;
      paid += p.a;
      if (p.d > today) add('warn', 'FUTURE', l, `payment dated ${fmtDMY(p.d)} is in the future.`);
      if (p.d < l.start) add('warn', 'BEFORE_START', l, `payment on ${fmtDMY(p.d)} is before the loan date ${fmtDMY(l.start)}.`);
      perDay.set(p.d, (perDay.get(p.d) || 0) + 1);
    }
    for (const [d, n] of perDay) if (n > 1) add('warn', 'SAME_DAY', l, `${n} payments on ${fmtDMY(d)}. Check it is not entered twice.`);
    const bal = l.principal - paid;
    if (bal < 0) add('warn', 'OVERPAID', l, `paid ${formatINR(-bal)} more than the loan.`);
    if (isPaise(l.xlBal) && l.xlBal !== Math.max(bal, 0) && l.xlBal !== bal) {
      add('warn', 'XL_BALANCE', l, `Excel shows balance ${formatINR(l.xlBal)}, the payments add up to ${formatINR(bal)}.`);
    }
    lent += l.principal;
    collected += paid;
    outstanding += Math.max(bal, 0);
    overpaid += Math.max(-bal, 0);
  }

  const totals = { lent, collected, outstanding, overpaid };
  if (!Object.values(totals).every(Number.isSafeInteger)) add('error', 'NAN', null, 'Totals are not valid numbers.');
  else if (lent - collected !== outstanding - overpaid) {
    add('error', 'RECON', null, `Total lent − collected (${formatINR(lent - collected)}) does not equal outstanding − overpaid (${formatINR(outstanding - overpaid)}).`);
  }
  const errors = issues.filter((i) => i.level === 'error').length;
  return { ok: errors === 0, errors, warnings: issues.length - errors, issues, totals };
}
