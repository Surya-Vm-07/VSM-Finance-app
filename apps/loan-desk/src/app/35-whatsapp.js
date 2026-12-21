/* ---------- phones and WhatsApp (the app prepares; the person presses send) ---------- */
function waNum(p) {
  let d = String(p || '').replace(/\D/g, '').replace(/^0+/, '');
  const cc = String(S.settings.cc).replace(/\D/g, '');
  if (d.length === 10) d = cc + d;
  return d;
}
function validPhone(p) {
  const d = waNum(p);
  if (d.length < 11 || d.length > 15) return false;
  const cc = String(S.settings.cc).replace(/\D/g, '');
  if (cc === '91' && d.startsWith('91')) return /^91[6-9]\d{9}$/.test(d);
  return true;
}
const waUrl = (p, t) => `https://wa.me/${waNum(p)}?text=${encodeURIComponent(t)}`;
function waOpen(l, msg, kind) {
  if (!validPhone(l.phone)) {
    toast(l.phone ? `The number for ${l.name} looks invalid. Edit it first.` : `No WhatsApp number for ${l.name}. Add one first.`);
    return false;
  }
  const w = openOut(waUrl(l.phone, msg));
  if (!w) {
    toast('Pop-up blocked. Allow pop-ups for this page, then try again.');
    return false;
  }
  try {
    w.opener = null;
  } catch {
    /* cross-origin already */
  }
  S.log.push({ id: l.id, ch: kind || 'WhatsApp', date: today() });
  S.log = S.log.slice(-2000);
  save();
  return true;
}
function fill(l, c) {
  const m = { name: l.name, no: l.no, biz: S.settings.biz, bal: money(c.out), emi: money(c.usual), last: c.last ? fmtDMY(c.last) : 'not yet', total: money(l.principal), paid: money(c.paid) };
  // A loan never paid: the stock wording "last payment was on {last}" would read "was on not yet".
  const tpl = c.last ? S.settings.tpl : S.settings.tpl
    .replace(/(?:your )?last payment was on \{last\}/gi, 'no payment has been made yet')
    .replace(/கடைசியாக \{last\} அன்று செலுத்தியுள்ளீர்கள்\./g, 'இதுவரை எந்த தவணையும் செலுத்தப்படவில்லை.');
  return tpl.replace(/\{(\w+)\}/g, (a, k) => (Object.prototype.hasOwnProperty.call(m, k) ? m[k] : a));
}
function stmt(l) {
  const c = calc(l, O());
  const r = livePays(l).slice(-5).map((p) => `• ${fmtDMY(p.d)}  ${money(p.a)}`).join('\n');
  return `*${S.settings.biz} – Loan statement*\nLoan No: ${l.no}\nName: ${l.name}\nLoan amount: ${money(l.principal)}\nPaid so far: ${money(c.paid)} (${c.count} payments)\n*Balance: ${money(c.out)}*\n` +
    (r ? `\nRecent payments:\n${r}\n` : '') + (c.closed ? '\nLoan fully repaid. Thank you!' : '\nThank you.');
}
function receipt(l, d, a) {
  const c = calc(l, O());
  return `*${S.settings.biz} – Payment received*\n${l.name} (Loan ${l.no})\nAmount: ${money(a)}\nDate: ${fmtDMY(d)}\n*Balance: ${money(c.out)}*\n` + (c.closed ? 'Loan fully repaid. Thank you!' : 'Thank you.');
}
function copyTxt(t, m) {
  (navigator.clipboard ? navigator.clipboard.writeText(t) : Promise.reject(new Error('no clipboard')))
    .then(() => toast(m))
    .catch(() => ask({ title: 'Copy this text', body: `<div class="msg">${esc(t)}</div>`, choices: [{ k: 'cancel', label: 'Close' }] }));
}
function queue() {
  const rows = items().filter((x) => x.c.due && validPhone(x.l.phone)).sort((a, b) => b.c.missed - a.c.missed);
  if (!rows.length) return toast('Nobody behind has a valid WhatsApp number.');
  let k = 0;
  const step = async () => {
    if (k >= rows.length) return toast(`Done. Reminders opened: ${rows.length}`);
    const { l, c } = rows[k];
    const r = await ask({
      title: `${k + 1} of ${rows.length}: ${l.name}`,
      body: `${esc(l.phone)} · balance ${money(c.out)} · ${c.missed} days<div class="msg">${esc(fill(l, c))}</div>`,
      choices: [{ k: 'cancel', label: 'Stop' }, { k: 'skip', label: 'Skip' }, { k: 'go', label: 'Open WhatsApp and next', cls: 'p' }],
    });
    if (!r) return;
    if (r.k === 'go') waOpen(l, fill(l, c));
    k++;
    step();
  };
  step();
}
