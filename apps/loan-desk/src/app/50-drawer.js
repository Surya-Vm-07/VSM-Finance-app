/* ---------- loan drawer, loan form, integrity list ---------- */
const D = () => $('#dlg');
let OPEN = null;
let hist = false;
let popping = false;
let lastBack = 0;
function openDlg(h) {
  const d = D();
  d.innerHTML = h; // replaces the toast too if it was living in here
  if (!d.open) {
    d.showModal();
    try {
      history.pushState({ dlg: 1 }, '');
      hist = true;
    } catch {
      hist = false;
    }
  }
  if (!TOAST.hidden) toastHost();
}
function closeDlg() {
  if (D().open) D().close();
}
D().addEventListener('close', () => {
  OPEN = null;
  if (hist && !popping) {
    lastBack = Date.now();
    try {
      history.back();
    } catch {
      /* no history */
    }
  }
  hist = false;
  popping = false;
});
window.addEventListener('popstate', () => {
  if (CF().open) CF().close();
  else if (D().open && Date.now() - lastBack > 500) {
    popping = true;
    D().close();
  }
});

function etaLine(c) {
  if (c.closed || !c.out) return '';
  const n = Math.ceil(c.out / c.usual);
  const cal = S.settings.skipSun ? n + Math.floor(n / 6) : n;
  return `<p class="mut small" style="margin:0 0 10px">At ${money(c.usual)} per collection day: about ${n} more payments, finishing around ${fmtDMY(addDays(today(), cal))}.</p>`;
}
function detail(id) {
  const l = findLoan(id);
  if (!l) return closeDlg();
  OPEN = id;
  const c = calc(l, O());
  const pct = Math.min(100, Math.floor((c.paid * 100) / l.principal));
  const ok = validPhone(l.phone);
  const multi = multiLoans(items()).get(l.id);
  const others = multi ? multi.ids.filter((x) => x !== l.id).map(findLoan) : [];
  const same = S.loans.filter((x) => x.id !== l.id && !others.includes(x) && x.name.trim().toLowerCase() === l.name.trim().toLowerCase());
  const modeOpt = MODES.map((m) => `<option value="${m}" ${U.mode === m ? 'selected' : ''}>${MODE_LABEL[m]}</option>`).join('');
  const rows = c.rows
    .slice()
    .reverse()
    .map(({ i, p, bal }) =>
      p.v
        ? `<tr class="void"><td>${i + 1}</td><td>${fmtDMY(p.d)}</td><td class="r num">${money(p.a)}</td><td>${MODE_LABEL[p.m]}</td><td class="why mut" colspan="2">Voided: ${esc(p.v.r)}</td><td></td></tr>`
        : `<tr><td>${i + 1}</td><td>${fmtDMY(p.d)}</td><td class="r num">${money(p.a)}</td><td>${MODE_LABEL[p.m]}</td><td class="mut small" style="white-space:normal;max-width:180px">${esc(p.n)}</td><td class="r num">${money(Math.max(bal, 0))}</td><td class="acts"><div class="row"><button class="s g" data-a="pcorrect" data-id="${esc(l.id)}" data-p="${esc(p.id)}">Correct</button><button class="s g d" data-a="pvoid" data-id="${esc(l.id)}" data-p="${esc(p.id)}">Void</button></div></td></tr>`,
    )
    .join('');
  openDlg(`<div class="drawer-h"><h2>${esc(l.name)} <span class="mut" style="font-weight:500;font-size:15px">#${esc(l.no)}</span></h2>${status(c)}<button class="ic g sp" data-a="close" aria-label="Close" title="Close">${ic('x')}</button></div>
  <p class="mut small" style="margin:2px 0 0">${esc([l.work, area(l), l.address].filter(Boolean).join(' · '))}${l.phone ? ` · <a href="tel:+${waNum(l.phone)}" style="color:inherit">${esc(l.phone)}</a>` : ' · no phone number'} · started ${fmtDMY(l.start)}</p>
  <div class="mini"><div><span class="lbl">Loan</span><b class="num">${money(l.principal)}</b></div><div><span class="lbl">Paid (${c.count})</span><b class="num">${money(c.paid)}</b></div><div><span class="lbl">Balance</span><b class="num">${money(c.out)}</b></div><div><span class="lbl">Usual payment</span><b class="num">${money(c.usual)}</b></div></div>
  <div class="bar" style="margin-bottom:8px"><i style="width:${pct}%"></i></div>${etaLine(c)}
  ${multi ? `<div class="banner" style="margin:0 0 10px">${ic('alert')}<span>${multi.ids.length} active loans: ${others.map((x) => `<button class="lnk" data-a="open" data-id="${esc(x.id)}">#${esc(x.no)}</button> (${money(calc(x, O()).out)})`).join(', ')}. Combined balance <b class="num">${money(multi.out)}</b>.</span></div>` : ''}
  ${same.length ? `<p class="mut small" style="margin:0 0 10px">Also: ${same.map((x) => `<button class="lnk" data-a="open" data-id="${esc(x.id)}">#${esc(x.no)}</button> (${calc(x, O()).closed ? 'closed' : 'active'})`).join(', ')}</p>` : ''}
  ${l.notes ? `<div class="msg" style="margin:0 0 10px">${esc(l.notes)}</div>` : ''}
  ${c.closed ? '' : `<div class="pay"><label>Date<input type="date" id="pd" value="${today()}" max="${today()}"></label><label>Amount (₹)<input id="pa" inputmode="decimal" placeholder="${toRupeeText(c.usual)}" autocomplete="off"></label><label>Mode<select id="pm">${modeOpt}</select></label><label>Remark<input id="pn" placeholder="Optional" autocomplete="off"></label>
   <div class="row btns" style="grid-column:1/-1"><button class="p" data-a="addpay" data-id="${esc(l.id)}">Add payment</button><button data-a="addemi" data-id="${esc(l.id)}">EMI ${money(c.usual)}</button><button class="g" data-a="addclose" data-id="${esc(l.id)}">Close loan (${money(c.out)})</button></div></div>`}
  <div class="row btns3" style="margin-bottom:12px"><button class="w" data-a="remind" data-id="${esc(l.id)}" ${ok && !c.closed ? '' : 'disabled'}>${ic('wa')}Reminder</button><button class="w" data-a="stmt" data-id="${esc(l.id)}" ${ok ? '' : 'disabled'}>Statement</button><button class="w" data-a="receipt" data-id="${esc(l.id)}" ${ok && c.last ? '' : 'disabled'}>Last receipt</button>${ok ? `<a class="btn" href="tel:+${waNum(l.phone)}">${ic('phone')}Call</a>` : ''}<button data-a="edit" data-id="${esc(l.id)}">Edit loan</button><button class="d g sp" data-a="del" data-id="${esc(l.id)}">Delete</button></div>
  <div class="tw" style="max-height:46vh;overflow:auto;border:1px solid var(--line);border-radius:var(--r)"><table class="ledger"><thead><tr><th>#</th><th>Date</th><th class="r">Paid</th><th>Mode</th><th>Remark</th><th class="r">Balance</th><th></th></tr></thead><tbody>${rows || '<tr><td colspan="7" class="mut">No payments yet.</td></tr>'}</tbody></table></div>`);
}
async function drawerPay(id, kind) {
  const l = findLoan(id);
  if (!l) return;
  const c = calc(l, O());
  const d = $('#pd').value;
  if (kind === 'close') {
    await askSettle(id, d);
    if (OPEN === id) detail(id);
    return;
  }
  let a = c.usual;
  if (kind !== 'emi') {
    const pa = parseAmount($('#pa').value);
    if (!pa.ok) return toast(pa.msg);
    a = pa.paise;
  }
  const m = $('#pm').value;
  const p = await recordPayment(l, d, a, m, $('#pn').value);
  if (p && OPEN === id) detail(id);
}

function form(id) {
  const l = (id && findLoan(id)) || { no: nextLoanNo(S.loans), name: '', work: '', native: '', address: '', phone: '', notes: '', principal: 0, start: today() };
  OPEN = null;
  openDlg(`<div class="drawer-h"><h2>${id ? 'Edit loan' : 'Add loan'}</h2><button class="ic g sp" data-a="${id ? 'open' : 'close'}" data-id="${esc(id || '')}" aria-label="Close">${ic('x')}</button></div><p class="mut small">Changes are logged. Payments are never edited here; correct them from the payment list.</p>
  <div class="f"><label>Loan no<input id="f_no" value="${esc(l.no)}"></label><label>Borrower name<input id="f_name" value="${esc(l.name)}"></label><label>Work<input id="f_work" value="${esc(l.work)}"></label><label>Area / native<input id="f_native" value="${esc(l.native)}"></label><label>WhatsApp number<input id="f_phone" inputmode="tel" value="${esc(l.phone)}" placeholder="10 digits"></label><label>Address<input id="f_address" value="${esc(l.address)}"></label><label style="grid-column:1/-1">Notes<textarea id="f_notes" rows="2" maxlength="500">${esc(l.notes || '')}</textarea></label><label>Loan amount (₹)<input id="f_pr" inputmode="decimal" value="${l.principal ? toRupeeText(l.principal) : ''}"></label><label>Loan date<input id="f_st" type="date" value="${l.start}"></label></div>
  <div class="row" style="margin-top:14px"><button class="p" data-a="saveloan" data-id="${esc(id || '')}">Save loan</button><button data-a="${id ? 'open' : 'close'}" data-id="${esc(id || '')}">Cancel</button></div>`);
}

function openIntegrity() {
  runIntegrity();
  const r = INTEG;
  ask({
    title: 'Data check',
    body: `${integSummary()}${r.issues.length ? `<div style="margin-top:10px;max-height:46vh;overflow:auto">${r.issues
      .map((i) => `<div class="issue"><span class="pill ${i.level === 'error' ? 'high' : 'mid'}">${i.level === 'error' ? 'Error' : 'Check'}</span><span style="flex:1">${esc(i.msg)}</span>${i.id ? `<button class="s g" data-a="open" data-id="${esc(i.id)}">Open</button>` : ''}</div>`)
      .join('')}</div>` : ''}`,
    choices: [{ k: 'cancel', label: 'Close' }],
  });
  render();
}
/** What the last Excel read could not take as it stood. kind: missed | lost | fix */
function openXlNotes(kind) {
  const row = (pill, cls, text) => `<div class="issue"><span class="pill ${cls}">#${esc(pill)}</span><span style="flex:1">${text}</span></div>`;
  const V = {
    missed: () => ({
      title: `${MISSED.length} sheet${MISSED.length > 1 ? 's' : ''} not imported`,
      intro: 'Each loan sheet needs row 1 headers (No, Name, Amount, Date) and the values in row 2: a name, the loan amount and the loan date. Fix these in Excel, then import again.',
      rows: MISSED.map((m) => row(m.sheet, 'high', esc(m.why))),
    }),
    lost: () => ({
      title: `${LOST.length} payment${LOST.length > 1 ? 's' : ''} not counted`,
      intro: 'The date or the amount in these rows cannot be read, so the balance in the app is too high. Correct them in Excel. The app leaves the rows as they are.',
      rows: LOST.map((x) => row(x.no, 'high', `Row ${x.row}: date “${esc(x.d || 'empty')}”, amount “${esc(x.a || 'empty')}”`)),
    }),
    fix: () => ({
      title: `${FIXES.length} payment date${FIXES.length > 1 ? 's' : ''} corrected`,
      intro: 'Check each one, and correct the cell in Excel. The app also writes the right date the next time it saves that loan.',
      rows: FIXES.map((x) => row(x.no, 'mid', `Row ${x.row}, ${money(x.a)}: typed “${esc(x.was)}”, read as <b>${fmtDMY(x.d)}</b>`)),
    }),
  }[kind]();
  ask({ title: V.title, body: `<p class="mut small" style="margin-top:0">${V.intro}</p><div style="max-height:46vh;overflow:auto">${V.rows.join('')}</div>`, choices: [{ k: 'cancel', label: 'Close' }] });
}
function multiDialog(id) {
  const g = multiLoans(items()).get(id);
  if (!g) return;
  const ls = g.ids.map(findLoan);
  ask({
    title: `${ls[0].name}: ${g.ids.length} active loans`,
    body: `<div class="tw"><table><tbody>${ls.map((l) => {
      const c = calc(l, O());
      return `<tr><td><button class="lnk" data-a="open" data-id="${esc(l.id)}">#${esc(l.no)}</button></td><td class="mut">${fmtDMY(l.start)}</td><td>${status(c)}</td><td class="r num">${money(c.out)}</td></tr>`;
    }).join('')}<tr><td colspan="3"><b>Combined balance</b></td><td class="r num"><b>${money(g.out)}</b></td></tr></tbody></table></div>`,
    choices: [{ k: 'cancel', label: 'Close' }],
  });
}
