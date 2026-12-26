/* ---------- actions (one delegated click handler; buttons carry data-a) ---------- */
const byId = (d) => findLoan(d.id);
/** Collect button / Enter in a row: the amount box must hold a real amount (pre-filled with the EMI). */
async function collectRow(id) {
  const l = findLoan(id);
  if (!l || INFLIGHT.has(id)) return;
  const amt = document.getElementById(`ca_${id}`);
  const pa = parseAmount(amt ? amt.value : '');
  if (!pa.ok) {
    if (amt) amt.focus();
    return toast(pa.msg);
  }
  const order = [...document.querySelectorAll('#clist input.ci')].map((x) => x.dataset.id);
  const next = order[order.indexOf(id) + 1];
  const p = await recordPayment(l, U.cd, pa.paise, U.mode, '');
  if (p && next) {
    const n = document.getElementById(`ca_${next}`);
    if (n) {
      n.focus();
      n.select();
    }
  }
}
const A = {
  tab: (d) => {
    TAB = d.t;
    render();
    window.scrollTo(0, 0);
  },
  /* The brand: back to Today with every filter cleared. */
  home: () => {
    Object.assign(U, blankFilters());
    TAB = 'home';
    if (D().open) closeDlg();
    render();
    window.scrollTo(0, 0);
  },
  cmenu: (d, b) => {
    const l = byId(d);
    if (!l) return;
    if (menuFor === b) return closeMenu();
    openMenu(b, collectMenuHtml(l, d.kind));
  },
  areamenu: (d, b) => {
    if (menuFor === b) return closeMenu();
    openMenu(b, areaMenuHtml(d.k), '#msq');
  },
  setarea: (d) => {
    if (d.k === 'collect') U.carea = d.v;
    else U.aarea = d.v;
    closeMenu();
    render();
    const n = document.getElementById(`dd_${d.k}`);
    if (n) n.focus();
  },
  cremark: (d) => askAmount(d.id, true),
  ccustom: (d) => askAmount(d.id, false),
  csettle: (d) => askSettle(d.id),
  syncxl: syncXl,
  pinlater: () => {
    S.settings.pinAsk = false;
    save();
    render();
    toast('You can set a PIN any time in Excel & settings → Security.');
  },
  areamerge: (d) => {
    const g = areaVariants(S.loans.map((l) => l.native), S.settings.areas)[Number(d.i)];
    if (!g) return;
    const al = { ...S.settings.areas };
    for (const n of g.names) if (areaKey(n) !== areaKey(g.keep)) al[areaKey(n)] = g.keep;
    S.settings.areas = cleanAliases(al);
    audit('SETTINGS', { note: `Areas merged: ${g.names.join(', ')} → ${g.keep}` });
    save();
    render();
    toast(`${g.names.length} spellings now show as ${g.keep}. Excel is unchanged.`);
  },
  areaunmerge: (d) => {
    const al = { ...S.settings.areas };
    delete al[d.k];
    S.settings.areas = cleanAliases(al);
    audit('SETTINGS', { note: `Area merge undone: ${d.k}` });
    save();
    render();
  },
  open: (d) => {
    if (CF().open) CF().close();
    detail(d.id);
  },
  close: closeDlg,
  review: openReview,
  integ: openIntegrity,
  xlnotes: (d) => openXlNotes(d.k),
  xlseen: (d) => {
    const all = { missed: MISSED, lost: LOST, fix: FIXES }[d.k];
    for (const x of all) SEEN.add(seenKey[d.k](x));
    keepRead();
    render();
  },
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
  amore: () => {
    U.alim = 1e9;
    render();
  },
  newloan: () => form(),
  edit: (d) => form(d.id),
  saveloan: (d) => saveLoan(d.id),
  del: (d) => deleteLoan(d.id),
  addpay: (d) => drawerPay(d.id, 'amt'),
  addemi: (d) => drawerPay(d.id, 'emi'),
  addclose: (d) => drawerPay(d.id, 'close'),
  pvoid: (d) => askVoid(d.id, d.p),
  pcorrect: (d) => askCorrect(d.id, d.p),
  cpay: (d) => collectRow(d.id),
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
    if (!openOut(`https://wa.me/?text=${encodeURIComponent(msg)}`)) toast('Pop-up blocked. Allow pop-ups, then try again.');
  },
  connect: connectXl,
  reconnect: reconnectXl,
  disc: disconnectXl,
  undoclear: undoClear,
  undodrop: dropUndo,
  upload: () => $('#fx').click(),
  dlxl: downloadXl,
  sharexl: shareXl,
  pullnow: syncNow,
  update: () => location.reload(),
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
/* Money actions ignore an exact repeat (same action, loan and typed amount) within 700 ms:
   a double tap or key repeat. A different amount typed straight after is a new entry. */
const DEBOUNCE = new Set(['cpay', 'qcollect', 'addpay', 'addemi', 'addclose', 'csettle', 'cremark', 'ccustom', 'syncxl']);
let lastClick = { k: '', t: 0 };
document.addEventListener('click', (e) => {
  if (!MENU.hidden && !MENU.contains(e.target) && !(menuFor && menuFor.contains(e.target))) closeMenu();
  const b = e.target.closest('[data-a]');
  if (!b || b.disabled) return;
  e.preventDefault();
  const amt = b.dataset.a === 'addpay' ? $('#pa') : b.dataset.a === 'cpay' ? document.getElementById(`ca_${b.dataset.id}`) : null;
  const k = `${b.dataset.a}|${b.dataset.id || ''}|${amt ? amt.value : ''}`;
  const now = Date.now();
  if (DEBOUNCE.has(b.dataset.a) && lastClick.k === k && now - lastClick.t < 700) return;
  lastClick = { k, t: now };
  if (MENU.contains(b) && b.dataset.a !== 'setarea') closeMenu();
  const f = A[b.dataset.a];
  if (f) f(b.dataset, b);
});
/* Area search inside the picker. */
document.addEventListener('input', (e) => {
  if (e.target.id !== 'msq') return;
  const q = e.target.value.trim().toLowerCase();
  MENU.querySelectorAll('[data-a=setarea]').forEach((x) => (x.hidden = !!q && !x.dataset.f.includes(q)));
});
/* A phone keyboard opening resizes and scrolls the page: only a real width change or a scroll with a
   floating (non-sheet) menu closes it. */
let menuW = window.innerWidth;
window.addEventListener('resize', () => {
  if (window.innerWidth === menuW) return;
  menuW = window.innerWidth;
  closeMenu();
});
window.addEventListener('scroll', (e) => {
  if (!MENU.contains(e.target) && !MENU.classList.contains('sheet')) closeMenu();
}, { passive: true, capture: true });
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
  if (!MENU.hidden && MENU.contains(t)) {
    const all = [...MENU.querySelectorAll('button:not([hidden])')];
    const i = all.indexOf(t);
    if (e.key === 'Escape') {
      e.preventDefault();
      const b = menuFor;
      closeMenu();
      if (b) b.focus();
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const n = all[(i + (e.key === 'ArrowDown' ? 1 : -1) + all.length) % all.length] || all[0];
      if (n) n.focus();
    } else if (e.key === 'Enter' && t.id === 'msq') {
      e.preventDefault();
      if (all[0]) all[0].click();
    }
    return;
  }
  if (e.key === 'Enter' && t.classList.contains('ci')) {
    e.preventDefault();
    collectRow(t.dataset.id);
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
/* A full-screen stop: shown instead of the app, never over live data. */
function gate(title, text) {
  const g = $('#gate');
  $('#gate_h').textContent = title;
  g.querySelector('p').textContent = text;
  g.hidden = false;
  document.querySelector('.app').inert = true;
  $('#gate_go').onclick = () => location.reload();
}
/* One open copy at a time. Two tabs or windows would each save their own version and the last save would
   silently drop the other's payments. The first copy holds a Web Lock for its whole life. */
function oneCopy() {
  if (!navigator.locks || typeof navigator.locks.request !== 'function') return Promise.resolve(true);
  return new Promise((res) => {
    navigator.locks
      .request('loandesk-open', { ifAvailable: true }, (lock) => {
        res(!!lock);
        return lock ? new Promise(() => {}) : undefined;
      })
      .catch(() => res(true));
  });
}
/* Browsers without Web Locks: another copy saving shows up as a storage event; stop this one. */
window.addEventListener('storage', (e) => {
  if (e.key === KEY && e.newValue !== null) gate('Opened somewhere else', 'Loan Desk saved changes from another tab or window. Reload to continue with the latest data.');
});
async function boot() {
  // Inside another site's frame the page could be used for clickjacking; GitHub Pages cannot send a
  // frame-ancestors header, so refuse here.
  let framed = true;
  try {
    framed = window.top !== window.self;
  } catch {
    /* cross-origin parent: framed */
  }
  if (framed) return gate('Open Loan Desk directly', 'For safety, this app does not run inside another page. Open its own address in the browser.');
  if (!(await oneCopy())) return gate('Already open', 'Loan Desk is open in another tab or window. Use that one, or close it and tap Reload. Two open copies could overwrite each other’s payments.');
  await loadSaved();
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
    const sw = navigator.serviceWorker;
    if (sw.controller) {
      // This page came from the stored copy. When a newer version takes over: before anyone has touched the page,
      // show it at once; after that, offer a button, so nothing being typed is lost.
      let used = false;
      for (const ev of ['pointerdown', 'keydown']) document.addEventListener(ev, () => (used = true), { once: true, capture: true });
      sw.addEventListener('controllerchange', () => {
        if (!used && !busy) return location.reload();
        NEWVER = true;
        refresh();
      });
    }
    sw.register('sw.js', { updateViaCache: 'none' })
      .then((reg) => {
        // An app left open for days still hears about a new version.
        document.addEventListener('visibilitychange', () => {
          if (!document.hidden) reg.update().catch(() => {});
        });
      })
      .catch(() => {});
  }
  PHONE.addEventListener('change', () => render());
  $('#lock').addEventListener('click', (e) => {
    const b = e.target.closest('[data-k]');
    if (b) pinKey(b.dataset.k);
  });
  document.addEventListener('keydown', (e) => {
    if ($('#lock').hidden || e.ctrlKey || e.metaKey || e.altKey) return;
    const k = /^\d$/.test(e.key) ? e.key : e.key === 'Backspace' ? 'del' : e.key === 'Enter' ? 'go' : '';
    if (!k) return;
    e.preventDefault();
    pinKey(k);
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
      const ms = await idbGet('missed');
      const rd = ms && ms.READ;
      if (rd && !READ && typeof rd.name === 'string' && Array.isArray(rd.gone)) {
        READ = { name: rd.name, saved: Number(rd.saved) || 0, at: Number(rd.at) || 0, loans: Number(rd.loans) || 0, lo: String(rd.lo), hi: String(rd.hi), gone: rd.gone.map(String) };
        render();
      }
      if (ms && Array.isArray(ms.MISSED) && !parseNotes.length) {
        const rows = (a, keys) => (Array.isArray(a) ? a.filter((x) => x && keys.every((k) => typeof x[k] === 'string')).slice(0, 500) : []);
        MISSED = rows(ms.MISSED, ['sheet', 'why']);
        LOST = rows(ms.LOST, ['no', 'd', 'a']);
        FIXES = rows(ms.FIXES, ['no', 'was', 'd']).filter((x) => isISODate(x.d) && Number.isSafeInteger(x.a));
        if (Array.isArray(ms.SEEN)) SEEN = new Set(ms.SEEN.filter((x) => typeof x === 'string'));
        if (Array.isArray(ms.parseNotes)) parseNotes = ms.parseNotes.filter((x) => typeof x === 'string').slice(0, 500);
        render();
      }
      const u = await idbGet('undo');
      if (u && Array.isArray(u.loans)) {
        UNDO = { at: Number(u.at) || 0, name: String(u.name), n: u.loans.length };
        if (TAB === 'excel') render();
      }
      const h = await idbGet('h');
      if (h && S.xl) {
        H = h;
        await chkPerm();
        askOnFirstClick();
        render();
        if (perm.r) tick();
      }
    } catch {
      /* no saved handles */
    }
    setInterval(tick, 3000);
  })();
}
boot();
