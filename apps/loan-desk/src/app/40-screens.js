/* ---------- screens ---------- */
let TAB = 'home';
const blankFilters = () => ({ day: today(), aq: '', aarea: '', asort: 'no', alim: 12, lq: '', lf: 'active', lsort: 'no', cd: today(), cq: '', carea: '' });
const U = { ...blankFilters(), mode: S.settings.mode };
/* Phones get list tiles instead of wide tables; the page re-renders when the width crosses this line. */
const PHONE = window.matchMedia('(max-width: 820px)');
const TABS = [['home', 'Home', 'home'], ['collect', 'Collect', 'collect'], ['loans', 'Loans', 'loans'], ['remind', 'Remind', 'remind'], ['excel', 'Excel', 'excel']];
const TITLES = { home: 'Today', collect: 'Collect payments', loans: 'Loans', remind: 'Reminders', excel: 'Excel & settings' };
/** A loan's area as grouped and shown: cleaned, with the user's confirmed aliases applied. */
let AREA_CANON = null;
/** Most common spelling for each area key ("sholai" and "Sholai " both show as "Sholai"). */
const canonAreas = () => AREA_CANON || (AREA_CANON = new Map(areaCounts(S.loans.map((l) => l.native), S.settings.areas).map((c) => [areaKey(c.name), c.name])));
const area = (l) => {
  const n = areaName(l.native, S.settings.areas);
  return canonAreas().get(areaKey(n)) || n;
};
const sameArea = (l, name) => areaKey(area(l)) === areaKey(name);

function render() {
  if (locked) return showLock();
  hideLock();
  // A background re-render (an Excel sync landing, a timer) must not shut a menu the user just opened:
  // remember which button owned it and reopen it on the new button, if that row still offers the same menu.
  const keep = !MENU.hidden && menuFor ? { ...menuFor.dataset, q: ($('#msq') || {}).value || '' } : null;
  closeMenu();
  ITEMS = null;
  AREA_CANON = null;
  const a = document.activeElement;
  const fid = a && a.id && $('#m').contains(a) ? a.id : '';
  let sel = null;
  try {
    sel = fid && typeof a.selectionStart === 'number' ? [a.selectionStart, a.selectionEnd] : null;
  } catch {
    sel = null;
  }
  const brand = (cls) => `<button class="brand${cls}" data-a="home" aria-label="${esc(S.settings.biz)}: go to Today">${MARK}<span>${esc(S.settings.biz)}<small>Loan Desk</small></span></button>`;
  $('#nav').innerHTML =
    brand('') +
    `<nav>${TABS.map(([k, t, i]) => `<button class="${TAB === k ? 'on' : ''}" data-a="tab" data-t="${k}" ${TAB === k ? 'aria-current="page"' : ''}>${ic(i)}${t}</button>`).join('')}</nav>` +
    `<div class="foot">Data stays on this device · IST</div>`;
  $('#m').innerHTML = `<div class="top">${brand(' mbrand')}<h1>${TITLES[TAB]}</h1><span class="sp row">${xlChip()}</span></div>${banners()}${{ home, collect, loans, remind, excel }[TAB]()}`;
  if (fid) {
    const n = document.getElementById(fid);
    if (n) {
      n.focus();
      try {
        if (sel) n.setSelectionRange(sel[0], sel[1]);
      } catch {
        /* not a text field */
      }
    }
  }
  if (TAB === 'excel') paintExcelTab();
  if (keep) reopenMenu(keep);
}
function reopenMenu(k) {
  const sel = ['a', 'id', 'kind', 'k'].filter((f) => k[f] !== undefined).map((f) => `[data-${f}="${CSS.escape(k[f])}"]`).join('');
  const b = $('#m').querySelector(sel);
  if (!b || !A[k.a]) return;
  A[k.a](b.dataset, b);
  const q = $('#msq');
  if (q && k.q) {
    q.value = k.q;
    q.dispatchEvent(new Event('input', { bubbles: true }));
  }
}
function refresh() {
  render();
}

function xlChip() {
  // Long label on a computer, short one on a phone (CSS picks): the header stays on one line.
  const lab = (long, short) => `<span class="cl">${long}</span><span class="cs">${short}</span>`;
  if (!S.xl) return `<button class="chip" data-a="tab" data-t="excel" aria-label="Excel not linked"><i></i>${lab('Excel not linked', 'Not linked')}</button>`;
  if (REVIEW) return `<button class="chip warn" data-a="review" aria-label="Excel needs a decision"><i></i>${lab('Excel needs a decision', 'Decide')}</button>`;
  const q = pendingEntries(S);
  if (xlOffline()) return `<button class="chip warn queue" data-a="syncxl" title="Reconnect and write the queued entries to Excel" aria-label="Excel disconnected${q ? `, ${q} pending sync` : ''}"><i></i>${lab(`Excel disconnected${q ? ` · ${q} pending sync` : ''}`, q ? `${q} pending` : 'Offline')}</button>`;
  return `<button class="chip ${xlErr ? 'warn' : 'live'}" data-a="tab" data-t="excel" aria-label="${esc(S.xl.name)}${q ? `, ${q} to save` : ', synced'}"><i></i>${lab(`${esc(S.xl.name)}${q ? ` · ${q} to save` : ' · synced'}`, q ? `${q} to save` : 'Synced')}</button>`;
}
/** A newer version is stored and waits for a reload. */
let NEWVER = false;
function banners() {
  let h = NEWVER ? `<div class="banner acc" id="newver">${ic('sync')}<span><b>A new version is ready.</b> Your loans stay as they are.</span><span class="sp"><button class="s p" data-a="update">Update now</button></span></div>` : '';
  const w = canWrite();
  if (!w.ok) h += `<div class="banner crim">${ic('lock')}<span><b>Recording is locked.</b> ${esc(w.why)}</span>${S.xl && FSA ? '<span class="sp"><button class="s p" data-a="syncxl">Reconnect Excel</button></span>' : ''}</div>`;
  else if (!storeOk) h += `<div class="banner crim">${ic('alert')}<span>Browser storage is blocked in this mode. Entries are written straight to the linked Excel file only.</span></div>`;
  const last = lastRecordedAt();
  if (last > Date.now() + 10 * 60e3) h += `<div class="banner crim">${ic('alert')}<span><b>This phone's clock is behind.</b> An entry was already saved at ${esc(stamp(last))} IST, later than the time now. Set the date and time to automatic before recording, or new entries get the wrong date.</span></div>`;
  if (xlOffline() && w.ok) {
    const q = pendingEntries(S);
    h += `<div class="banner amb">${ic('sync')}<span><b>Offline queue.</b> The browser needs your permission for the Excel file again. Until then, new entries are saved on this device${q ? `: <b>${q} pending sync</b>` : ''}. Nothing is lost.</span><span class="sp"><button class="s p" data-a="syncxl">${ic('sync')}Reconnect &amp; sync to Excel</button></span></div>`;
  }
  const list = (a) => `${esc(a.slice(0, 12).map((n) => `#${n}`).join(', '))}${a.length > 12 ? ` and ${a.length - 12} more` : ''}`;
  const readBanner = (cls, kind, a, text, btn) =>
    a.length ? `<div class="banner ${cls}">${ic('alert')}<span>${text}</span><span class="sp"><button class="s p" data-a="xlnotes" data-k="${kind}">${btn}</button><button class="s g" data-a="xlseen" data-k="${kind}">Dismiss</button></span></div>` : '';
  const ms = unseen('missed', MISSED), ls = unseen('lost', LOST), fx = unseen('fix', FIXES);
  h += readBanner('crim', 'missed', ms, `<b>${ms.length} Excel sheet${ms.length > 1 ? 's were' : ' was'} not imported:</b> ${list(ms.map((m) => m.sheet))}. Fix ${ms.length > 1 ? 'them' : 'it'} in Excel, then import again.`, 'Why');
  h += readBanner('crim', 'lost', ls, `<b>${ls.length} payment${ls.length > 1 ? 's' : ''} in Excel could not be read and ${ls.length > 1 ? 'are' : 'is'} not counted:</b> loan ${list([...new Set(ls.map((x) => x.no))])}.`, 'Show');
  h += readBanner('amb', 'fix', fx, `<b>${fx.length} payment date${fx.length > 1 ? 's' : ''} in Excel ${fx.length > 1 ? 'were' : 'was'} mistyped.</b> The app used the date that fits the rows around ${fx.length > 1 ? 'them' : 'it'}: loan ${list([...new Set(fx.map((x) => x.no))])}.`, 'Check');
  if (REVIEW) h += `<div class="banner amb">${ic('alert')}<span>Excel changed in a way that needs your decision. Saving to Excel is paused until you choose.</span><span class="sp"><button class="s p" data-a="review">Review changes</button></span></div>`;
  if (INTEG.errors) h += `<div class="banner crim">${ic('alert')}<span><b>Data check:</b> ${INTEG.errors} error${INTEG.errors > 1 ? 's' : ''}. ${esc(INTEG.issues.find((i) => i.level === 'error').msg)}</span><span class="sp"><button class="s" data-a="integ">Show all</button></span></div>`;
  else if (INTEG.warnings && !integSeen && (TAB === 'home' || TAB === 'excel'))
    h += `<div class="banner">${ic('shield')}<span><b>Data check:</b> totals reconcile. ${INTEG.warnings} thing${INTEG.warnings > 1 ? 's' : ''} to look at.</span><span class="sp"><button class="s" data-a="integ">Show</button><button class="s g" data-a="integok">Dismiss</button></span></div>`;
  return h;
}

/* --- Home --- */
function welcome() {
  return `<div class="card" style="max-width:640px"><h2 style="font-size:18px;margin-bottom:6px">Welcome to ${esc(S.settings.biz)}</h2><p class="mut" style="margin-top:0">Your loans live only on this phone. Bring your book in once, then collect every day.</p>
  <div class="row btns"><button class="p" data-a="upload">Import Excel workbook</button><button data-a="rs">Restore a backup</button><button data-a="newloan">Add a loan by hand</button></div>
  <p class="mut small" style="margin-bottom:0">Excel: one sheet per loan with No, Name, Work, Native, Amount, Date in row 1, the values in row 2, and payments (date, amount) from row 5, the same layout as your current workbook.</p></div>`;
}
function bkNudge() {
  const n = S.bk ? Math.floor((Date.now() - S.bk) / 864e5) : null;
  if (n !== null && n < 7) return '';
  return `<div class="banner amb">${ic('alert')}<span><b>${n === null ? 'No backup yet.' : `Last backup ${n} days ago.`}</b> If this phone is lost or the app is cleared, your loans go with it.</span><span class="sp"><button class="s p" data-a="sharexl">Share Excel</button><button class="s" data-a="bkenc">Encrypted backup</button></span></div>`;
}
function pinNudge() {
  if (S.sec || !S.settings.pinAsk || !subtle) return '';
  return `<div class="banner acc">${ic('lock')}<span><b>Protect this desk with a PIN.</b> Anyone at this computer or phone can see and change loans. With a PIN it locks after ${S.settings.lockMin || 15} minutes idle.</span><span class="sp"><button class="s p" data-a="pinset">Set PIN</button><button class="s g" data-a="pinlater">Not now</button></span></div>`;
}
function home() {
  if (!S.loans.length) return pinNudge() + welcome();
  const t = today();
  const d = U.day;
  const st = dayStats(S.loans, d, O());
  const pct = st.expected ? Math.min(100, Math.round((st.collected * 100) / st.expected)) : st.collected ? 100 : 0;
  const I = items();
  const act = I.filter((x) => !x.c.closed);
  const ym = t.slice(0, 7);
  let lent = 0, paid = 0, out = 0, mo = 0;
  for (const { l, c } of I) {
    lent += l.principal;
    paid += c.paid;
    out += c.out;
    for (const p of l.pays) if (!p.v && p.d.slice(0, 7) === ym) mo += p.a;
  }
  const due = I.filter((x) => x.c.due).length;
  const yd = addDays(t, -1);
  const sunday = S.settings.skipSun && weekday(d) === 0;
  const rec = S.loans.flatMap((l) => livePays(l).map((p) => ({ l, p }))).sort((x, y) => (y.p.d === x.p.d ? y.p.at - x.p.at : y.p.d < x.p.d ? -1 : 1)).slice(0, 8);
  return `${pinNudge()}${bkNudge()}<div class="hero">
  <section class="card" aria-label="Collections for the day">
   <div class="row" style="margin-bottom:12px"><div class="seg" role="group" aria-label="Day"><button class="${d === t ? 'on' : ''}" data-a="day" data-d="${t}">Today</button><button class="${d === yd ? 'on' : ''}" data-a="day" data-d="${yd}">Yesterday</button><label class="${d !== t && d !== yd ? 'on' : ''}">${ic('cal')}<input type="date" id="hday" value="${d}" max="${t}" aria-label="Pick a date"></label></div><span class="mut small sp">${DAYS[weekday(d)]}, ${fmtLong(d)}</span></div>
   <div class="lbl">Collected${d === t ? ' today' : ''}</div>
   <div class="big num">${money(st.collected)} <span class="of">/ ${money(st.expected)} target</span></div>
   <div class="bar" style="margin-top:10px" role="progressbar" aria-valuenow="${pct}" aria-valuemin="0" aria-valuemax="100" aria-label="Collected against target"><i style="width:${pct}%"></i></div>
   <div class="hero-sub"><span><b>${st.paidLoans} of ${st.active}</b> active loans paid</span><span>${pct}% of target</span>${sunday ? '<span class="mut">Sunday: nothing expected</span>' : ''}</div>
   <div class="row btns"><button class="p" data-a="tab" data-t="collect">Collect payments</button><button data-a="summary">${ic('wa')}Send summary</button></div>
  </section>
  <section class="card" aria-label="Collections, last 30 days"><div class="card-h"><h2>Last 30 days</h2></div>${chart()}</section></div>
  <div class="kpis"><div class="kpi"><span class="lbl">Total lent</span><b class="num">${money(lent)}</b></div><div class="kpi"><span class="lbl">Collected to date</span><b class="num ok">${money(paid)}</b></div><div class="kpi"><span class="lbl">Outstanding</span><b class="num">${money(out)}</b></div><div class="kpi"><span class="lbl">This month</span><b class="num">${money(mo)}</b></div><div class="kpi"><span class="lbl">Active / closed</span><b class="num">${act.length} / ${I.length - act.length}</b></div><div class="kpi"><span class="lbl">Need attention</span><b class="num">${due}</b></div></div>
  ${attention()}
  <section class="card"><div class="card-h"><h2>Recent payments</h2></div><div class="tw"><table class="recent"><thead><tr><th class="c-no">No.</th><th>Date</th><th>Borrower</th><th class="hs">Mode</th><th class="r">Amount</th></tr></thead><tbody>${
    rec.map((r) => `<tr><td class="c-no">${sno(r.l)}</td><td class="c-date">${fmtShort(r.p.d)}</td><td class="c-who"><button class="lnk" data-a="open" data-id="${esc(r.l.id)}">${esc(r.l.name)}</button></td><td class="mut hs">${MODE_LABEL[r.p.m] || '—'}</td><td class="r num ok">${money(r.p.a)}</td></tr>`).join('') ||
    '<tr><td colspan="5" class="mut">No payments yet.</td></tr>'
  }</tbody></table></div></section>`;
}

/* 30-day collections: single series, one hue, recessive grid, average line, hover tooltip. */
let CH = [];
/** Smallest round step (1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 8 × 10ⁿ paise) at least v, so 4 steps hug the tallest bar. */
function niceStep(v) {
  const e = 10 ** Math.floor(Math.log10(Math.max(v, 1)));
  const f = [1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10].find((k) => k * e >= v - 1e-9) || 10;
  return Math.max(100, Math.round(f * e));
}
function chart() {
  const t = today();
  const days = [];
  for (let i = 29; i >= 0; i--) days.push(addDays(t, -i));
  const data = series(S.loans, days);
  CH = data;
  const total = data.reduce((s, x) => s + x.amt, 0);
  if (!total) return `<div class="empty"><b>No collections in the last 30 days</b>Every payment you record shows up here as a daily bar.</div>`;
  const cdays = data.filter((x) => !(S.settings.skipSun && weekday(x.d) === 0)).length || 30;
  const avg = Math.round(total / (cdays * 100)) * 100; // whole rupees
  const step = niceStep(Math.max(...data.map((x) => x.amt), avg) / 4);
  const top = step * 4;
  const W = PHONE.matches ? 360 : 600, Hh = PHONE.matches ? 180 : 200, L = PHONE.matches ? 38 : 48, R = 40, T = 10, B = 22;
  const pw = W - L - R, ph = Hh - T - B, bw = pw / 30;
  const y = (v) => T + ph - (v / top) * ph;
  let g = '';
  for (let k = 0; k <= 4; k++) {
    const yy = y(k * step).toFixed(1);
    g += `<line class="${k ? 'gl' : 'bl'}" x1="${L}" x2="${W - R}" y1="${yy}" y2="${yy}"/><text x="${L - 8}" y="${(+yy + 3.5).toFixed(1)}" text-anchor="end">${formatINR(k * step, { compact: true })}</text>`;
  }
  const bars = data
    .map((x, i) => {
      const x0 = L + i * bw + 1, w = bw - 2, h = (x.amt / top) * ph, base = T + ph;
      const r = Math.min(4, w / 2, h);
      const off = S.settings.skipSun && weekday(x.d) === 0;
      const path = x.amt
        ? `<path class="b${i === 29 ? ' now' : ''}" d="M${x0.toFixed(1)},${base} V${(base - h + r).toFixed(1)} Q${x0.toFixed(1)},${(base - h).toFixed(1)} ${(x0 + r).toFixed(1)},${(base - h).toFixed(1)} H${(x0 + w - r).toFixed(1)} Q${(x0 + w).toFixed(1)},${(base - h).toFixed(1)} ${(x0 + w).toFixed(1)},${(base - h + r).toFixed(1)} V${base} Z"/>`
        : `<rect class="${off ? 'zs' : 'z'}" x="${(x0 + w / 2 - 1.5).toFixed(1)}" y="${base - 2}" width="3" height="2" rx="1"/>`;
      return `<g data-i="${i}"><rect class="hit" x="${(L + i * bw).toFixed(1)}" y="${T}" width="${bw.toFixed(1)}" height="${ph}"><title>${fmtLong(x.d)}: ${x.amt ? `${money(x.amt)}, ${x.loans} loan${x.loans === 1 ? '' : 's'}` : S.settings.skipSun && weekday(x.d) === 0 ? 'Sunday, no collection' : 'nothing collected'}</title></rect>${path}</g>`;
    })
    .join('');
  const ya = y(avg).toFixed(1);
  // A quiet stretch at the end (3+ days with nothing recorded) is labelled, so it never reads as a broken chart.
  let q = 30;
  while (q > 0 && !data[q - 1].amt) q--;
  const zone = (30 - q) * bw - 4;
  const qd = q ? fmtShort(data[q - 1].d) : '';
  const qtxt = 30 - q < 3 ? '' : [`Nothing recorded since ${qd}`, `None since ${qd}`, `Since ${qd}`].find((t) => t.length * 5.6 <= zone) || '';
  const quiet = qtxt ? `<text class="qt" x="${(L + q * bw + ((30 - q) * bw) / 2).toFixed(1)}" y="${(T + ph - 9).toFixed(1)}" text-anchor="middle">${qtxt}</text>` : '';
  const lab = (PHONE.matches ? [0, 15, 29] : [0, 10, 20, 29]).map((i) => `<text x="${(L + i * bw + bw / 2).toFixed(1)}" y="${Hh - 6}" text-anchor="${i === 0 ? 'start' : i === 29 ? 'end' : 'middle'}">${i === 29 ? 'Today' : fmtShort(data[i].d)}</text>`).join('');
  return `<svg class="chart" id="chart" viewBox="0 0 ${W} ${Hh}" role="img" aria-label="Daily collections for the last 30 days. Total ${money(total)}, average ${money(avg)} per collection day.">${g}${bars}<line class="avg" x1="${L}" x2="${W - R}" y1="${ya}" y2="${ya}"/>${quiet}<text class="avgt" x="${W - R + 5}" y="${(+ya - 2).toFixed(1)}">Avg<tspan x="${W - R + 5}" dy="11">${formatINR(avg, { compact: true })}</tspan></text>${lab}</svg>
  <div class="row small mut" style="margin-top:4px"><span>Total <b class="num" style="color:var(--ink)">${money(total)}</b></span><span>Average <b class="num" style="color:var(--ink)">${money(avg)}</b> per collection day</span></div>
  <details class="tv"><summary>Show as table</summary><div class="tw" style="max-height:240px;overflow:auto"><table><thead><tr><th>Date</th><th class="r">Collected</th><th class="r">Loans</th></tr></thead><tbody>${data.slice().reverse().map((x) => `<tr><td>${fmtLong(x.d)}</td><td class="r">${money(x.amt)}</td><td class="r">${x.loans}</td></tr>`).join('')}</tbody></table></div></details>`;
}

/** Loan number, smallest first: 2 before 10, and "A12" after the plain numbers. */
const byNo = (a, b) => (parseFloat(a.l.no) || 0) - (parseFloat(b.l.no) || 0) || a.l.no.localeCompare(b.l.no, undefined, { numeric: true });
const SORTS = {
  no: byNo,
  overdue: (a, b) => b.c.missed - a.c.missed || b.c.out - a.c.out,
  balance: (a, b) => b.c.out - a.c.out,
  area: (a, b) => area(a.l).localeCompare(area(b.l)) || b.c.missed - a.c.missed,
  last: (a, b) => (a.c.last || '').localeCompare(b.c.last || '') || b.c.missed - a.c.missed,
};
/* Area / route picker: one button that opens a searchable list with counts. */
const AREAS = {};
function areaDD(key, list, cur) {
  const counts = areaCounts(list.map((x) => x.l.native), S.settings.areas);
  AREAS[key] = { counts, total: list.length };
  if (counts.length < 2 && !cur) return '';
  const n = cur ? (counts.find((c) => areaKey(c.name) === areaKey(cur)) || { count: 0 }).count : list.length;
  return `<button class="dd${cur ? ' set' : ''}" id="dd_${key}" data-a="areamenu" data-k="${key}" aria-haspopup="listbox" aria-expanded="false" aria-label="Area or route: ${cur ? esc(cur) : 'all areas'}">${ic('pin')}<span>${cur ? esc(cur) : 'All areas'}</span><span class="n">${n}</span>${ic('chev')}</button>`;
}
function areaMenuHtml(key) {
  const A = AREAS[key];
  if (!A) return '';
  const cur = key === 'collect' ? U.carea : U.aarea;
  const item = (v, label, n) => `<button role="option" data-a="setarea" data-k="${key}" data-v="${esc(v)}" class="${areaKey(cur) === areaKey(v) ? 'on' : ''}" aria-selected="${areaKey(cur) === areaKey(v)}" data-f="${esc(label.toLowerCase())}">${areaKey(cur) === areaKey(v) ? ic('check') : ic('pin')}<span>${esc(label)}</span><span class="n">${n}</span></button>`;
  return `<input class="msearch" id="msq" type="search" placeholder="Search areas" aria-label="Search areas" autocomplete="off"><div class="mlist" role="listbox" aria-label="Areas">${item('', 'All areas', A.total)}${A.counts.map((c) => item(c.name || '\u0000', c.name || 'No area', c.count)).join('')}</div>`;
}
const matches = (l, q) => !q || [l.name, l.no, `#${l.no}`, l.native, area(l), l.work].join(' ').toLowerCase().includes(q);
/** Area filter: '' = all, '\u0000' = loans with no area. */
const inArea = (l, cur) => cur === '' || (cur === '\u0000' ? !area(l) : sameArea(l, cur));
function multiBadge(l, multi) {
  const g = multi.get(l.id);
  return g ? `<button class="badge" data-a="multi" data-id="${esc(l.id)}" title="${g.ids.length} active loans, combined balance ${money(g.out)}" aria-label="${g.ids.length} active loans">${g.ids.length}${PHONE.matches ? ' loans' : ' active loans'}</button>` : '';
}
function attention() {
  const all = items().filter((x) => x.c.due);
  const multi = multiLoans(items());
  const q = U.aq.trim().toLowerCase();
  const list = all.filter((x) => inArea(x.l, U.aarea) && matches(x.l, q)).sort(SORTS[U.asort]);
  // Home stays short: the worst 12 first, the rest one tap away. A search or an area shows every match.
  const cap = q || U.aarea ? list.length : U.alim;
  const shown = list.slice(0, cap);
  const opt = (v, t) => `<option value="${v}" ${U.asort === v ? 'selected' : ''}>${t}</option>`;
  const wa = (l) => `<button class="ic g" data-a="remind" data-id="${esc(l.id)}" title="WhatsApp reminder" aria-label="WhatsApp reminder to ${esc(l.name)}" ${validPhone(l.phone) ? '' : 'disabled'}>${ic('wa')}</button>`;
  const collectBtn = (l) => `<button class="s p" data-a="qcollect" data-id="${esc(l.id)}">Collect</button>`;
  const rows = PHONE.matches
    ? `<div class="tiles">${shown
        .map(({ l, c }) => `<div class="tile arow"><span class="t-no">${sno(l)}</span><div class="t-name"><button class="lnk" data-a="open" data-id="${esc(l.id)}">${esc(l.name)}</button>${multiBadge(l, multi)}</div><b class="t-amt num">${money(c.out)}</b><div class="t-meta"><span class="pill ${c.sev}">${c.missed} days</span><span class="sub">${esc(area(l) || 'No area')}</span></div><div class="t-act">${wa(l)}${collectBtn(l)}</div></div>`)
        .join('')}</div>`
    : `<div class="tw"><table class="att"><thead><tr><th class="c-no">No.</th><th>Borrower</th><th>Area</th><th>Overdue</th><th class="r">Balance</th><th>Last paid</th><th class="r"><span class="mut">Actions</span></th></tr></thead><tbody>${shown
        .map(({ l, c }) => `<tr class="arow"><td class="c-no">${sno(l)}</td><td><button class="lnk" data-a="open" data-id="${esc(l.id)}">${esc(l.name)}</button>${multiBadge(l, multi)}</td><td class="c-area">${esc(area(l)) || '<span class="mut">—</span>'}</td><td><span class="pill ${c.sev}">${c.missed} days</span></td><td class="r num" style="font-weight:650">${money(c.out)}</td><td class="c-last">${c.last ? fmtShort(c.last) : '<span class="mut">never</span>'}</td><td class="acts"><div class="row">${wa(l)}${collectBtn(l)}<button class="ic g" data-a="open" data-id="${esc(l.id)}" title="Open ledger" aria-label="Open ${esc(l.name)}">${ic('open')}</button></div></td></tr>`)
        .join('')}</tbody></table></div>`;
  const more = list.length > shown.length ? `<button class="more" data-a="amore">Show all ${list.length}</button>` : '';
  return `<section class="card"><div class="card-h"><h2>Needs attention</h2><span class="pill">${all.length}</span><button class="s g sp" data-a="tab" data-t="remind">All reminders</button></div>
  <p class="mut small chint">${S.settings.gap}+ collection days without a payment, ${({ no: 'by loan number', overdue: 'most overdue first', balance: 'highest balance first', area: 'by area', last: 'oldest payment first' })[U.asort] || 'by loan number'}.</p>
  ${all.length ? `<div class="tbar"><label class="search grow">${ic('search')}<input id="aq" type="search" placeholder="Search name, #loan or area" value="${esc(U.aq)}" aria-label="Search needs attention"></label>${areaDD('attention', all, U.aarea)}<select id="asort" aria-label="Sort">${opt('no', 'Loan number')}${opt('overdue', 'Most overdue')}${opt('balance', 'Highest balance')}${opt('area', 'Area')}${opt('last', 'Last paid')}</select></div>` : ''}
  ${!all.length ? '<div class="empty"><b>Nobody is behind</b>Loans show up here after ' + S.settings.gap + ' collection days without a payment.</div>' : !list.length ? '<div class="empty">No matches.</div>' : rows + more}</section>`;
}

/* The loan number, shown in its own left column like a serial number. */
const sno = (l) => `<span class="sno num" title="Loan no ${esc(l.no)}">${esc(l.no)}</span>`;

/* --- Loans --- */
function status(c) {
  if (c.closed) return '<span class="pill ok">Closed</span>';
  if (c.last === today()) return '<span class="pill ok">Paid today</span>';
  if (c.missed >= S.settings.gap) return `<span class="pill ${c.sev}">${c.missed} days missed</span>`;
  if (c.missed > 0) return `<span class="pill">${c.missed} day${c.missed > 1 ? 's' : ''} missed</span>`;
  return '<span class="pill">On track</span>';
}
function loanRow(l, c, multi) {
  if (PHONE.matches)
    return `<div class="tile loan-t"><span class="t-no">${sno(l)}</span><div class="t-name"><button class="lnk" data-a="open" data-id="${esc(l.id)}">${esc(l.name)}</button>${multiBadge(l, multi)}</div><b class="t-amt num">${money(c.out)}</b><div class="t-meta">${status(c).replace(' days missed', ' days').replace(' day missed', ' day')}<span class="sub">${esc([l.work, area(l)].filter(Boolean).join(' · '))}</span></div><div class="t-act">${c.closed ? '' : `<button class="ic g" data-a="remind" data-id="${esc(l.id)}" title="WhatsApp reminder" aria-label="WhatsApp reminder to ${esc(l.name)}" ${validPhone(l.phone) ? '' : 'disabled'}>${ic('wa')}</button>`}<button class="ic g" data-a="open" data-id="${esc(l.id)}" aria-label="Open ${esc(l.name)}">${ic('open')}</button></div></div>`;
  const pct = Math.min(100, Math.floor((c.paid * 100) / l.principal));
  return `<div class="loan"><div class="nocol">${sno(l)}</div><div><button class="lnk" data-a="open" data-id="${esc(l.id)}">${esc(l.name)}</button>${multiBadge(l, multi)}<div class="sub">${esc([l.work, area(l)].filter(Boolean).join(' · '))}</div><div class="mob num">Balance <b>${money(c.out)}</b> ${status(c)}</div></div>
  <div class="hide num"><span class="lbl">Balance</span><br><b>${money(c.out)}</b></div><div class="hide"><div class="bar" style="margin-bottom:4px"><i style="width:${pct}%"></i></div><span class="sub">${pct}% of ${money(l.principal)}</span></div>
  <div class="hide">${status(c)}<div class="sub">last ${c.last ? fmtShort(c.last) : 'never'}</div></div>
  <div class="row" style="gap:4px">${c.closed ? '' : `<button class="ic g" data-a="remind" data-id="${esc(l.id)}" title="WhatsApp reminder" aria-label="WhatsApp reminder to ${esc(l.name)}" ${validPhone(l.phone) ? '' : 'disabled'}>${ic('wa')}</button>`}<button class="s" data-a="open" data-id="${esc(l.id)}">Open</button></div></div>`;
}
function loans() {
  const q = U.lq.trim().toLowerCase();
  const all = items();
  const multi = multiLoans(all);
  const F = { active: (x) => !x.c.closed, due: (x) => x.c.due, closed: (x) => x.c.closed, all: () => true };
  const I = all.filter(F[U.lf]).filter((x) => !q || [x.l.name, x.l.no, `#${x.l.no}`, x.l.work, x.l.native, x.l.phone, x.l.address, x.l.notes].join(' ').toLowerCase().includes(q));
  const so = { no: byNo, bal: SORTS.balance, miss: SORTS.overdue, name: (a, b) => a.l.name.localeCompare(b.l.name), area: SORTS.area };
  I.sort(so[U.lsort]);
  const opt = (v, t) => `<option value="${v}" ${U.lsort === v ? 'selected' : ''}>${t}</option>`;
  return `<div class="tbar" style="margin-bottom:10px"><label class="search grow">${ic('search')}<input id="q" type="search" placeholder="Search name, number, work, place, phone" value="${esc(U.lq)}" aria-label="Search loans"></label><select id="so" aria-label="Sort">${opt('no', 'Sort: loan no')}${opt('bal', 'Sort: balance')}${opt('miss', 'Sort: days missed')}${opt('name', 'Sort: name')}${opt('area', 'Sort: area')}</select><button class="p sp" data-a="newloan">Add loan</button></div>
  <div class="seg" role="group" aria-label="Show" style="margin:0 0 14px">${[['active', 'Active'], ['due', 'Behind'], ['closed', 'Closed'], ['all', 'All']].map(([k, t]) => `<button class="${U.lf === k ? 'on' : ''}" data-a="filter" data-f="${k}" aria-pressed="${U.lf === k}">${t} <span class="mut">${all.filter(F[k]).length}</span></button>`).join('')}</div>
  <div class="card list${PHONE.matches ? ' tiles' : ''}" id="list" style="padding:4px 18px">${I.length ? I.map((x) => loanRow(x.l, x.c, multi)).join('') : '<div class="empty">No loans match.</div>'}</div>
  ${READ ? `<p class="mut small" id="readline" style="margin:12px 4px 0">${readLine()} If a loan is missing here, that copy of the file ends before it: save Excel, then <button class="lnk" data-a="${H ? 'syncxl' : 'upload'}">${H ? 'sync again' : 'upload it again'}</button>.</p>` : ''}`;
}

/* --- Collect: built for fast end-of-day entry --- */
function collectList() {
  const d = U.cd;
  const q = U.cq.trim().toLowerCase();
  const base = items().filter((x) => (!x.c.closed && x.l.start <= d) || paidOn(x.l, d) > 0);
  const I = base.filter((x) => inArea(x.l, U.carea) && matches(x.l, q));
  I.sort(byNo);
  return { base, I };
}
function behind(c) {
  if (c.closed) return '<span class="ok">Closed</span>';
  if (!c.missed) return 'On track';
  return `<span class="${c.sev === 'high' ? 'crim' : c.sev === 'mid' ? 'amb' : ''}">${c.missed} day${c.missed > 1 ? 's' : ''} missed</span>`;
}
function collectRowHtml({ l, c }, d, multi) {
  const ps = livePays(l).filter((p) => p.d === d);
  const paid = ps.reduce((t, x) => t + x.a, 0);
  const id = esc(l.id);
  const who = `<div class="nocol">${sno(l)}</div><div class="who"><button class="lnk" data-a="open" data-id="${id}" title="${esc(l.name)}">${esc(l.name)}</button>${multiBadge(l, multi)}<div class="sub">${esc(area(l) || 'No area')}</div></div>`;
  const bal = `<div class="bal num">${money(c.out)}<div class="sub">${behind(c)}</div></div>`;
  const more = (kind) => `<button class="ic g" data-a="cmenu" data-id="${id}" data-kind="${kind}" aria-label="More actions for ${esc(l.name)}" aria-haspopup="menu" aria-expanded="false">${ic('more')}</button>`;
  const busyCls = INFLIGHT.has(l.id) ? ' busy' : '';
  if (paid) {
    const modes = [...new Set(ps.map((x) => x.m).filter(Boolean).map((m) => MODE_LABEL[m]))].join(', ');
    const notes = ps.map((x) => x.n).filter(Boolean).join('; ');
    return `<div class="crow done${busyCls}" data-row="${id}">${who}${bal}<div><div class="got num">${ic('check')}${money(paid)}${modes ? ` <small>${esc(modes)}</small>` : ''}</div>${notes ? `<div class="sub" style="text-align:right" title="${esc(notes)}">${esc(notes)}</div>` : ''}</div><div class="acts"><button class="s" data-a="receipt" data-id="${id}" data-d="${d}" ${validPhone(l.phone) ? '' : 'disabled title="No valid WhatsApp number"'}>${ic('receipt')}Receipt</button>${more('paid')}</div></div>`;
  }
  return `<div class="crow${busyCls}" data-row="${id}">${who}${bal}<label class="amt"><span>₹</span><input class="ci num" id="ca_${id}" data-id="${id}" inputmode="decimal" value="${toRupeeText(Math.min(c.usual, c.out))}" aria-label="Amount for ${esc(l.name)}" autocomplete="off" enterkeyhint="next"></label><div class="acts"><button class="p" data-a="cpay" data-id="${id}" ${canWrite().ok ? '' : 'disabled'}>Collect</button>${more('open')}</div></div>`;
}
function collect() {
  const d = U.cd;
  const { base, I } = collectList();
  const st = dayStats(S.loans, d, O());
  const multi = multiLoans(items());
  const pct = st.expected ? Math.min(100, Math.round((st.collected * 100) / st.expected)) : st.collected ? 100 : 0;
  const q = xlOffline() ? pendingEntries(S) : 0;
  const seg = MODES.map((m) => `<button class="${U.mode === m ? 'on' : ''}" data-a="mode" data-m="${m}" aria-pressed="${U.mode === m}">${MODE_LABEL[m]}</button>`).join('');
  return `<section class="card" aria-label="Filters">
  <div class="fbar"><label class="search">${ic('search')}<input id="cq" type="search" placeholder="Search name, #loan or area" value="${esc(U.cq)}" aria-label="Search borrowers"></label>${areaDD('collect', base, U.carea) || '<span></span>'}<div class="seg" role="group" aria-label="Payment mode">${seg}</div><input class="datein" type="date" id="cd" value="${d}" max="${today()}" aria-label="Collection date"></div>
  <div class="strip"><div><span class="lbl">Collected ${d === today() ? 'today' : `on ${fmtShort(d)}`}</span><div class="money ok">${money(st.collected)} <span class="mut small">/ ${money(st.expected)} expected</span></div></div><div class="bar" role="progressbar" aria-valuenow="${pct}" aria-valuemin="0" aria-valuemax="100" aria-label="Collected against expected"><i style="width:${pct}%"></i></div><span class="mut small">${st.paidLoans} of ${st.active} loans · ${st.payments} payment${st.payments === 1 ? '' : 's'}</span>${q ? `<button class="pill mid" data-a="syncxl" style="border:0;cursor:pointer">${ic('sync')}${q} pending sync</button>` : ''}</div></section>
  <section class="card cgrid" style="padding:0;overflow:hidden" aria-label="Borrowers"><div class="chead"><span>No.</span><span>Borrower &amp; area</span><span>Balance &amp; status</span><span style="text-align:right">Amount</span><span></span></div><div id="clist">${I.length ? I.map((x) => collectRowHtml(x, d, multi)).join('') : `<div class="empty">${base.length ? 'No matches.' : 'No active loans on this date.'}</div>`}</div></section>
  <p class="mut small">The amount is filled with the usual installment. Change it if needed, then press Enter or Collect; the cursor moves to the next borrower. The ⋯ menu has a remark, a custom amount, settling the loan and its ledger. Every entry can be undone for 10 seconds and voided later with a reason.</p>`;
}
function collectMenuHtml(l, kind) {
  const id = esc(l.id);
  if (kind === 'paid') {
    const last = livePays(l).filter((p) => p.d === U.cd).slice(-1)[0];
    return `<button role="menuitem" data-a="ccustom" data-id="${id}">${ic('plus')}Record another payment</button><button role="menuitem" data-a="cremark" data-id="${id}">${ic('note')}Add with remark</button><button role="menuitem" data-a="open" data-id="${id}">${ic('ledger')}View ledger</button><hr>${last ? `<button role="menuitem" class="d" data-a="cvoid" data-id="${id}" data-p="${esc(last.id)}">${ic('ban')}Void ${money(last.a)} entry</button>` : ''}`;
  }
  return `<button role="menuitem" data-a="cremark" data-id="${id}">${ic('note')}Add remark</button><button role="menuitem" data-a="ccustom" data-id="${id}">${ic('rupee')}Custom amount</button><button role="menuitem" data-a="csettle" data-id="${id}">${ic('settle')}Close / settle loan</button><hr><button role="menuitem" data-a="open" data-id="${id}">${ic('ledger')}View ledger</button>`;
}

/* --- Reminders --- */
function remind() {
  const rows = items().filter((x) => x.c.due).sort(byNo);
  return `<p class="mut" style="margin-top:0">Active loans with ${S.settings.gap} or more collection days without a payment${S.settings.skipSun ? ' (Sundays skipped)' : ''}. WhatsApp opens with the message ready; you press send.</p>
  ${rows.length ? rows.map(({ l, c }) => {
    const sent = S.log.filter((g) => g.id === l.id).slice(-1)[0];
    const ok = validPhone(l.phone);
    return `<div class="card rem"><div class="row">${sno(l)}<button class="lnk" data-a="open" data-id="${esc(l.id)}">${esc(l.name)}</button><span class="pill ${c.sev}">${c.missed} days</span><span class="num mut small">Balance ${money(c.out)} · last paid ${c.last ? fmtDMY(c.last) : 'never'}</span>
    <span class="sp row racts" style="gap:6px"><button class="w" data-a="remind" data-id="${esc(l.id)}" ${ok ? '' : 'disabled'}>${ic('wa')}WhatsApp</button>${ok ? `<a class="btn" href="tel:+${waNum(l.phone)}">${ic('phone')}Call</a>` : `<button data-a="edit" data-id="${esc(l.id)}">Add number</button>`}<button class="g" data-a="copy" data-id="${esc(l.id)}">Copy</button></span></div><div class="msg">${esc(fill(l, c))}</div>${sent ? `<div class="ok small" style="margin-top:4px">Last sent ${fmtDMY(sent.date)} via ${esc(sent.ch)}</div>` : ''}</div>`;
  }).join('') + `<div class="row btns"><button class="p" data-a="queue">Send to all, one by one</button><button data-a="copyall">Copy all messages</button></div>` : '<div class="card empty"><b>Nobody is behind right now</b>Good.</div>'}`;
}

/* --- Excel & settings --- */
function excel() {
  const s = S.settings, x = S.xl;
  const opt = (v, o) => o.map(([k, t]) => `<option value="${k}" ${String(v) === String(k) ? 'selected' : ''}>${t}</option>`).join('');
  const p = S.xl ? pendingEntries(S) : 0;
  return `<div class="col2"><div>
  <section class="card"><h2>Excel link</h2><p class="mut" style="margin-top:0">${x ? `Linked to <b>${esc(x.name)}</b>${x.at ? `. Last sync ${stamp(Date.parse(x.at))} IST` : ''}. Save in Excel and this page updates within seconds; changes made here are written back after a backup is taken. Unlinking clears the app; the file is not changed.` : FSA ? 'Link your Excel file so this page updates every time you save it, and edits here go back into the file.' : 'This browser cannot link files live (Android and Safari cannot). After each Excel change, press Upload Excel. To get app changes back into Excel, use Share Excel or Download Excel.'}</p>
   ${xlErr ? `<div class="banner amb">${ic('alert')}${esc(xlErr)}</div>` : ''}
   <div class="row btns">${FSA ? `<button class="p" data-a="connect">${x ? 'Link a different file' : 'Link Excel file'}</button>` : ''}${H && !perm.r ? '<button class="p" data-a="reconnect">Reconnect</button>' : ''}<button ${FSA ? '' : 'class="p"'} data-a="upload">Upload Excel</button><button data-a="dlxl">Download Excel</button>${navigator.share ? '<button data-a="sharexl">Share Excel</button>' : ''}${x ? '<button data-a="pullnow">Sync now</button><button class="d g" data-a="disc">Unlink and clear</button>' : S.loans.length ? '<button class="d g" data-a="disc">Clear all loans</button>' : ''}</div>
   ${UNDO ? `<div class="banner" id="undo" style="margin:12px 0 0">${ic('shield')}<span><b>Copy kept:</b> ${plural(UNDO.n, 'loan')} from ${esc(UNDO.name)}, cleared ${minuteStamp(UNDO.at)}.</span><span class="sp"><button class="s" data-a="undoclear">Bring back</button><button class="s g" data-a="undodrop">Delete copy</button></span></div>` : ''}
   ${x ? `<label style="margin-top:12px;display:flex;gap:8px;align-items:center"><input type="checkbox" style="width:auto;min-height:0" id="s_write" ${x.write ? 'checked' : ''}> Write changes made in the app back into the Excel file</label>` : ''}
   <p class="mut small" style="margin-bottom:0">${p ? `<b>${p}</b> entr${p === 1 ? 'y' : 'ies'} waiting to reach Excel${xlOffline() ? ' (offline queue, kept on this device)' : ''}.` : 'Excel is up to date with the app.'}${REVIEW ? ' Paused: <button class="s" data-a="review">review Excel changes</button>' : ''}</p>
   ${READ ? `<p class="small" style="margin:8px 0 0">${readLine()}</p>` : ''}
   ${parseNotes.length ? `<details style="margin-top:10px"><summary class="small">${parseNotes.length} note${parseNotes.length > 1 ? 's' : ''} from the last Excel read</summary><div class="msg">${esc(parseNotes.slice(0, 200).join('\n'))}</div></details>` : ''}</section>
  <section class="card"><h2>Excel backups</h2><p class="mut small" style="margin-top:0">Before every write to Excel the current file is copied as <span class="num">VSM_Finance_YYYY-MM-DD_HH-mm-ss.xlsx</span>. The newest ${BACKUPS} are kept in this browser${DIR ? ` and in the folder “${esc(DIR.name)}”` : ''}.</p>
   ${dirErr ? `<div class="banner amb">${ic('alert')}${esc(dirErr)} <button class="s" data-a="bkdirok">Allow</button></div>` : ''}
   <div id="bklist" class="small mut">Loading…</div>
   <div class="row btns" style="margin-top:10px">${typeof window.showDirectoryPicker === 'function' ? `<button data-a="bkdir">${DIR ? 'Change backups folder' : 'Also save backups to a folder'}</button>` : ''}</div></section>
  <section class="card"><h2>Data check</h2><div id="integ">${integSummary()}</div><div class="row btns" style="margin-top:10px"><button data-a="integ">Run check</button></div></section>
  ${areaPanel()}
  <section class="card"><h2>Backup and export</h2><p class="mut small" style="margin-top:0">Last backup: ${S.bk ? `${stamp(S.bk)} IST` : 'never'}. Storage: ${persisted === true ? 'kept by the phone (will not be cleared automatically)' : persisted === false ? 'the browser may clear it if the phone runs low on space; install the app and keep backups' : 'unknown'}.</p>
   <div class="row btns"><button class="p" data-a="bkenc">Encrypted backup</button><button data-a="bk">Plain backup (.json)</button><button data-a="rs">Restore backup</button><button data-a="csv">Export loans (CSV)</button></div><p class="mut small" style="margin-bottom:0">Plain backups and CSV files contain borrower names, phone numbers and balances. Keep them private.</p></section>
  </div><div>
  <section class="card"><h2>Settings</h2><div class="f"><label>Business name<input id="s_biz" maxlength="60" value="${esc(s.biz)}"></label><label>Country code<input id="s_cc" inputmode="numeric" value="${esc(s.cc)}"></label><label>Remind after this many days without payment<input id="s_gap" type="number" min="1" max="60" value="${s.gap}"></label><label>Appearance<select id="s_theme">${opt(s.theme, [['dark', 'Dark'], ['light', 'Light'], ['auto', 'Match phone / computer']])}</select></label><label style="display:flex;gap:8px;align-items:center;margin-top:20px"><input type="checkbox" style="width:auto;min-height:0" id="s_sun" ${s.skipSun ? 'checked' : ''}>Do not count Sundays</label></div>
   <label style="margin-top:12px">Reminder message. Use {name} {no} {biz} {bal} {emi} {last} {paid} {total}<textarea id="s_tpl" rows="4" maxlength="1000">${esc(s.tpl)}</textarea></label><div class="row btns" style="margin-top:10px"><button class="p" data-a="saveset">Save settings</button><button data-a="tplen">Use English message</button><button data-a="tplta">Use Tamil message</button></div></section>
  <section class="card"><h2>Security</h2>${!crypto.subtle ? '<p class="mut">PIN lock and encryption need a secure page. They are not available in this mode.</p>' : S.sec ? `<p class="ok" style="margin-top:0">PIN lock is on.</p><div class="row btns"><button data-a="locknow">Lock now</button><button data-a="pinchg">Change PIN</button><button class="d" data-a="pinrm">Remove PIN</button></div><label style="margin-top:12px;max-width:260px">Auto-lock after<select id="s_lock">${opt(s.lockMin, [[1, '1 minute'], [5, '5 minutes'], [15, '15 minutes'], [30, '30 minutes'], [0, 'Never']])}</select></label><p class="mut small">Press Save settings to apply the auto-lock time.</p>` : '<p class="mut" style="margin-top:0">Protect the desk with a 4 to 8 digit PIN. It locks after 15 minutes without use (change it after setting the PIN). Only a salted hash of the PIN is stored.</p><button class="p" data-a="pinset">Set PIN</button>'}
   <p class="mut small" style="margin-bottom:0">The PIN locks the screen. It does not encrypt what the browser stores. Use the encrypted backup for copies you keep or send.</p></section>
  <section class="card"><div class="card-h"><h2>Audit log</h2><button class="s sp" data-a="auditcsv">Export full log (CSV)</button></div><p class="mut small" style="margin-top:0">Every payment, void, correction, loan change, sync and restore, with time, amount, mode and note. Entries are only ever added.</p>
   <div class="tw"><table class="log"><tbody>${RECENT.slice().reverse().map((e) => `<tr><td class="mut small">${esc(e.ts)}</td><td>${esc(ACT[e.act] || e.act)}</td><td>${e.no ? `#${esc(e.no)} ${esc(e.name)}` : ''}</td><td class="r num">${e.amt != null ? money(e.amt) : ''}</td><td class="mut small" style="white-space:normal">${esc([MODE_LABEL[e.mode] && e.mode ? MODE_LABEL[e.mode] : '', e.note].filter(Boolean).join(' · '))}</td></tr>`).join('') || '<tr><td class="mut">Nothing yet.</td></tr>'}</tbody></table></div></section>
  </div></div>`;
}
/* Area names: likely duplicate spellings, and the aliases already merged. Loans keep Excel's text. */
function areaPanel() {
  const names = S.loans.map((l) => l.native);
  const v = areaVariants(names, S.settings.areas);
  const al = Object.entries(S.settings.areas);
  if (!v.length && !al.length) return '';
  return `<section class="card" id="areas"><div class="card-h"><h2>Area names</h2>${v.length ? `<span class="pill mid">${v.length} to review</span>` : '<span class="pill ok">clean</span>'}</div><p class="mut small" style="margin-top:0">Spellings that look like the same place. Merging groups them under one name in the app; the Excel file keeps what was typed.</p>
  ${v.map((g, i) => `<div class="areaset">${ic('pin')}<span>${g.names.map((n) => `<b>${esc(n)}</b>`).join(' · ')} <span class="mut">(${g.count} loans)</span></span><span class="sp row"><button class="s p" data-a="areamerge" data-i="${i}">Merge as “${esc(g.keep)}”</button></span></div>`).join('')}
  ${al.length ? `<details style="margin-top:10px"><summary class="small mut">${al.length} merged spelling${al.length > 1 ? 's' : ''}</summary>${al.map(([k, n]) => `<div class="areaset"><span>“${esc(k)}” → <b>${esc(n)}</b></span><span class="sp"><button class="s g" data-a="areaunmerge" data-k="${esc(k)}">Undo</button></span></div>`).join('')}</details>` : ''}</section>`;
}
function integSummary() {
  const t = INTEG.totals;
  return `<dl class="kv"><dt>Total lent</dt><dd class="num">${money(t.lent)}</dd><dt>Collected</dt><dd class="num">${money(t.collected)}</dd><dt>Outstanding</dt><dd class="num">${money(t.outstanding)}</dd>${t.overpaid ? `<dt>Overpaid</dt><dd class="num">${money(t.overpaid)}</dd>` : ''}<dt>Lent − collected</dt><dd class="num">${money(t.lent - t.collected)} ${INTEG.ok ? `<span class="pill ok">${ic('check')}reconciles</span>` : '<span class="pill high">does not reconcile</span>'}</dd></dl>
  <p class="small ${INTEG.errors ? 'crim' : 'mut'}" style="margin-bottom:0">${INTEG.errors ? `${INTEG.errors} error${INTEG.errors > 1 ? 's' : ''}` : 'No errors'}${INTEG.warnings ? `, ${INTEG.warnings} warning${INTEG.warnings > 1 ? 's' : ''}` : ''}. Runs on open, after every sync and before every export.</p>`;
}
async function paintExcelTab() {
  const list = await bkList();
  const e = $('#bklist');
  if (!e) return;
  e.innerHTML = list.length
    ? `<div class="tw"><table><tbody>${list.map((b) => `<tr><td class="num">${esc(b.name)}</td><td class="mut">${esc(b.reason || '')}</td><td class="r mut">${Math.round(b.size / 1024)} KB</td><td class="r"><button class="s g" data-a="bkget" data-n="${esc(b.name)}">${ic('down')}Download</button></td></tr>`).join('')}</tbody></table></div>`
    : 'No Excel backups yet. One is made before the app first writes to your Excel file.';
}
