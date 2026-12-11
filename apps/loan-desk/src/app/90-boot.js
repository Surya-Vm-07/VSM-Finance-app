/* ---------- actions (one delegated click handler; buttons carry data-a) ---------- */
const byId = (d) => findLoan(d.id);
async function collectRow(id, kind) {
  const l = findLoan(id);
  if (!l) return;
  const c = calc(l, O());
  const amt = document.getElementById(`ca_${id}`);
  const v = amt ? amt.value.trim() : '';
  const a = kind === 'emi' ? c.usual : kind === 'close' ? c.out : v === '' ? c.usual : toPaise(v);
  if (!a || a <= 0) return toast('Enter an amount like 500 or 250.50.');
  if (kind === 'close') {
    const r = await ask({ title: `Close loan #${l.no}?`, body: `Records ${money(c.out)} from ${esc(l.name)} on ${fmtLong(U.cd)}, which pays the loan off.`, choices: [{ k: 'cancel', label: 'Cancel' }, { k: 'go', label: `Record ${money(c.out)}`, cls: 'p' }] });
    if (!r) return;
  }
  const order = [...document.querySelectorAll('#clist input.ci')].map((x) => x.dataset.id);
  const next = order[order.indexOf(id) + 1];
  const noteEl = document.getElementById(`cn_${id}`);
  const p = await recordPayment(l, U.cd, a, U.mode, noteEl ? noteEl.value : '');
  if (p && next) {
    const n = document.getElementById(`ca_${next}`);
    if (n) n.focus();
  }
}
const A = {
  tab: (d) => {
    TAB = d.t;
    render();
    window.scrollTo(0, 0);
  },
  open: (d) => {
    if (CF().open) CF().close();
    detail(d.id);
  },
  close: closeDlg,
  review: openReview,
  integ: openIntegrity,
  integok: () => {
    integSeen = true;
    render();
  },
  day: (d) => {
    U.day = d.d;
    render();
  },
  aarea: (d) => {
    U.aarea = d.v;
    render();
  },
  carea: (d) => {
    U.carea = d.v;
    render();
  },
  filter: (d) => {
    U.lf = d.f;
    render();
  },
  mode: (d) => {
    U.mode = d.m;
    S.settings.mode = d.m;
    save();
    render();
  },
  multi: (d) => multiDialog(d.id),
  newloan: () => form(),
  edit: (d) => form(d.id),
  saveloan: (d) => saveLoan(d.id),
  del: (d) => deleteLoan(d.id),
  addpay: (d) => drawerPay(d.id, 'amt'),
  addemi: (d) => drawerPay(d.id, 'emi'),
  addclose: (d) => drawerPay(d.id, 'close'),
  pvoid: (d) => askVoid(d.id, d.p),
  pcorrect: (d) => askCorrect(d.id, d.p),
  cpay: (d) => collectRow(d.id, 'amt'),
  cemi: (d) => collectRow(d.id, 'emi'),
  cclose: (d) => collectRow(d.id, 'close'),
  cvoid: (d) => askVoid(d.id, d.p),
  qcollect: (d) => quickCollect(d.id),
  remind: (d) => {
    const l = byId(d);
    if (l) waOpen(l, fill(l, calc(l, O())));
    refresh();
  },
  stmt: (d) => {
    const l = byId(d);
    if (l) waOpen(l, stmt(l), 'WhatsApp statement');
  },
  receipt: (d) => {
    const l = byId(d);
    if (!l) return;
    const c = calc(l, O());
    const day = d.d || c.last;
    if (!day) return;
    waOpen(l, receipt(l, day, paidOn(l, day)), 'WhatsApp receipt');
  },
  copy: (d) => {
    const l = byId(d);
    if (l) copyTxt(fill(l, calc(l, O())), 'Message copied.');
  },
  copyall: () => copyTxt(items().filter((x) => x.c.due).map((x) => `${x.l.name} (${x.l.phone || 'no number'})\n${fill(x.l, x.c)}`).join('\n\n'), 'All messages copied.'),
  queue,
  summary: () => {
    const t = today();
    const st = dayStats(S.loans, t, O());
    const due = items().filter((x) => x.c.due).sort(SORTS.overdue);
    const out = items().reduce((s, x) => s + x.c.out, 0);
    const msg = `*${S.settings.biz} – Daily summary (${fmtDMY(t)})*\nCollected today: ${money(st.collected)} of ${money(st.expected)} expected (${st.paidLoans} of ${st.active} loans)\nOutstanding: ${money(out)}\nBehind: ${due.length}` +
      (due.length ? `\n${due.slice(0, 15).map((x) => `- ${x.l.name} (#${x.l.no}): ${x.c.missed} days, ${money(x.c.out)}`).join('\n')}` : '');
    if (!window.open(`https://wa.me/?text=${encodeURIComponent(msg)}`, '_blank')) toast('Pop-up blocked. Allow pop-ups, then try again.');
  },
  connect: connectXl,
  reconnect: reconnectXl,
  disc: disconnectXl,
  upload: () => $('#fx').click(),
  dlxl: downloadXl,
  sharexl: shareXl,
  pullnow: () => pullXl(true),
  bkdir: chooseBackupDir,
  bkdirok: allowBackupDir,
  bkget: async (d) => {
    const b = await idb('bk', 'readonly', (s) => s.get(d.n));
    if (b) dlBuf(b.buf, b.name, XLSX_TYPE);
  },
  bk: backupPlain,
  bkenc: backupEnc,
  rs: restore,
  csv: loansCsv,
  auditcsv: auditCsv,
  saveset: () => {
    const before = JSON.stringify(S.settings);
    S.settings = cleanSettings({
      ...S.settings,
      biz: $('#s_biz').value,
      cc: $('#s_cc').value,
      gap: $('#s_gap').value,
      skipSun: $('#s_sun').checked,
      tpl: $('#s_tpl').value,
      theme: $('#s_theme').value,
      lockMin: $('#s_lock') ? $('#s_lock').value : S.settings.lockMin,
    });
    if (JSON.stringify(S.settings) !== before) audit('SETTINGS', { note: 'Settings changed' });
    applyTheme();
    save();
    ITEMS = null;
    runIntegrity();
    render();
    toast('Settings saved.');
  },
  tplen: () => {
    $('#s_tpl').value = TPL_EN;
  },
  tplta: () => {
    $('#s_tpl').value = TPL_TA;
    toast('Tamil message added. Review it, then Save settings.');
  },
  locknow: lockNow,
  pinset: () => pinDlg('set'),
  pinchg: () => pinDlg('chg'),
  pinrm: () => pinDlg('rm'),
};

/* ---------- events ---------- */
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-a]');
  if (!b || b.disabled) return;
  e.preventDefault();
  const f = A[b.dataset.a];
  if (f) f(b.dataset);
});
const LIVE = { q: 'lq', aq: 'aq', cq: 'cq' };
document.addEventListener('input', (e) => {
  const k = LIVE[e.target.id];
  if (k) {
    U[k] = e.target.value;
    render();
  }
});
document.addEventListener('change', (e) => {
  const t = e.target;
  if (t.id === 'so') U.lsort = t.value;
  else if (t.id === 'asort') U.asort = t.value;
  else if (t.id === 'cd') {
    if (!isISODate(t.value) || t.value > today()) return;
    U.cd = t.value;
  } else if (t.id === 'hday') {
    if (!isISODate(t.value) || t.value > today()) return;
    U.day = t.value;
  } else if (t.id === 's_write' && S.xl) {
    S.xl.write = t.checked;
    save();
    if (t.checked) pushXl();
    return;
  } else if (t.id === 'fx') {
    uploadXl(t.files[0]);
    t.value = '';
    return;
  } else return;
  render();
});
document.addEventListener('keydown', (e) => {
  const t = e.target;
  if (e.key === 'Enter' && (t.classList.contains('ci') || t.classList.contains('cn'))) {
    e.preventDefault();
    collectRow(t.dataset.id, 'amt');
  } else if (e.key === 'Escape' && t.classList.contains('ci')) t.value = '';
  else if (e.key === 'Enter' && ['pa', 'pn'].includes(t.id)) {
    e.preventDefault();
    const b = document.querySelector('[data-a=addpay]');
    if (b) b.click();
  }
});
['dragover', 'drop'].forEach((n) =>
  document.addEventListener(n, (e) => {
    e.preventDefault();
    if (n === 'drop' && e.dataTransfer.files[0]) uploadXl(e.dataTransfer.files[0]);
  }),
);
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) {
    autoLock();
    tick();
  }
});

/* Chart tooltip: date, amount, number of loans. */
const tip = $('#tip');
function showTip(g, x, y) {
  const p = CH[Number(g.dataset.i)];
  if (!p) return;
  document.querySelectorAll('#chart g.on').forEach((n) => n.classList.remove('on'));
  g.classList.add('on');
  tip.innerHTML = `<span class="mut">${DAYS[weekday(p.d)].slice(0, 3)}, ${fmtLong(p.d)}</span><b class="num">${money(p.amt)}</b><span class="mut">${p.loans} loan${p.loans === 1 ? '' : 's'} paid</span>`;
  tip.hidden = false;
  const w = tip.offsetWidth, h = tip.offsetHeight;
  tip.style.left = `${Math.max(8, Math.min(window.innerWidth - w - 8, x - w / 2))}px`;
  tip.style.top = `${Math.max(8, y - h - 14)}px`;
}
function hideTip() {
  tip.hidden = true;
  document.querySelectorAll('#chart g.on').forEach((n) => n.classList.remove('on'));
}
document.addEventListener('pointermove', (e) => {
  const g = e.target.closest && e.target.closest('#chart g[data-i]');
  if (g) showTip(g, e.clientX, e.clientY);
  else if (!tip.hidden) hideTip();
});
document.addEventListener('pointerdown', (e) => {
  const g = e.target.closest && e.target.closest('#chart g[data-i]');
  if (g) showTip(g, e.clientX, e.clientY);
});
window.addEventListener('scroll', hideTip, { passive: true });

/* ---------- boot ---------- */
stPut('loandesk_probe', '1');
applyTheme();
if (S.legacyAudit && S.legacyAudit.length) {
  for (const g of S.legacyAudit) audit('LEGACY', { ts: g.t, note: g.m });
  S.legacyAudit = [];
}
save();
(async () => {
  const all = await auditAll();
  RECENT = all.sort((a, b) => a.at - b.at).slice(-15);
  if (TAB === 'excel') render();
})();
(async () => {
  try {
    if (navigator.storage && navigator.storage.persist) {
      persisted = (await navigator.storage.persisted()) || (await navigator.storage.persist());
      if (TAB === 'excel') render();
    }
  } catch {
    /* unknown */
  }
})();
if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
  navigator.serviceWorker
    .register('sw.js')
    .then((reg) => {
      reg.addEventListener('updatefound', () => {
        const w = reg.installing;
        if (!w) return;
        w.addEventListener('statechange', () => {
          if (w.state === 'installed' && navigator.serviceWorker.controller) toast('A new version is ready. Close and reopen the app to use it.');
        });
      });
    })
    .catch(() => {});
}
$('#lgo').onclick = unlock;
$('#lpin').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') unlock();
});
['pointerdown', 'keydown', 'touchstart'].forEach((ev) => document.addEventListener(ev, () => (lastAct = Date.now()), { passive: true, capture: true }));
setInterval(autoLock, 5000);
window.addEventListener('beforeunload', (e) => {
  // Everything is already saved on the phone; warn only while the linked Excel file is behind.
  if (H && S.xl && S.xl.write && pendingCount() && (busy || xlErr || REVIEW)) {
    e.preventDefault();
    e.returnValue = '';
  }
});
render();
(async () => {
  try {
    DIR = (await idbGet('dir')) || null;
    const h = await idbGet('h');
    if (h && S.xl) {
      H = h;
      await chkPerm();
      render();
      if (perm.r) tick();
    }
  } catch {
    /* no saved handles */
  }
  setInterval(tick, 3000);
})();
