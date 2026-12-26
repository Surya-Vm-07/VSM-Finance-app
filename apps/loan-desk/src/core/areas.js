/*
 * Area (route) names. The Excel "Native" column is typed by hand, so the same place shows up
 * as "Tiruvarur", "Thiruvarur" or " tiruvarur  ". Loans keep exactly what Excel says; the app
 * groups by a cleaned name, an alias map the user confirms, and flags likely spellings of
 * the same place for review. Nothing here changes a loan.
 */

const BAD_KEYS = new Set(['__proto__', 'prototype', 'constructor']);

/** Trim and collapse runs of white space; keeps the letters as typed. */
export function cleanArea(s) {
  // eslint-disable-next-line no-control-regex -- stripping control characters is the point
  return String(s ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60);
}
/** Exact grouping key: case and spacing do not matter. */
export const areaKey = (s) => cleanArea(s).toLowerCase();
/**
 * Loose key for spotting spellings of one place: Tamil place names are transliterated in
 * several ways (th/t, dh/d, doubled letters, ee/i, oo/u, trailing -am/-um).
 */
export function looseKey(s) {
  return areaKey(s)
    .replace(/[^a-z]/g, '')
    .replace(/th/g, 't')
    .replace(/dh/g, 'd')
    .replace(/zh/g, 'l')
    .replace(/ee/g, 'i')
    .replace(/oo/g, 'u')
    .replace(/w/g, 'v')
    .replace(/(.)\1+/g, '$1');
}

/** Validated alias map {areaKey: canonical name}; drops unsafe and empty entries. */
export function cleanAliases(o) {
  const out = Object.create(null);
  if (!o || typeof o !== 'object' || Array.isArray(o)) return out;
  for (const [k, v] of Object.entries(o).slice(0, 500)) {
    const key = areaKey(k);
    const val = cleanArea(v);
    if (!key || !val || BAD_KEYS.has(key) || key === areaKey(val)) continue;
    out[key] = val;
  }
  return out;
}

/** The name a loan is grouped and shown under: alias first, else the cleaned spelling. */
export function areaName(raw, aliases) {
  const c = cleanArea(raw);
  const k = c.toLowerCase();
  return (aliases && Object.prototype.hasOwnProperty.call(aliases, k) && aliases[k]) || c;
}

/**
 * Areas with counts, after aliases. `names` is the raw area of each loan.
 * Spellings that differ only by case or spaces are one area, shown in the most common form.
 */
export function areaCounts(names, aliases) {
  const m = new Map();
  for (const raw of names) {
    const n = areaName(raw, aliases);
    const k = n.toLowerCase();
    const e = m.get(k) || { name: n, count: 0, forms: new Map() };
    e.count++;
    e.forms.set(n, (e.forms.get(n) || 0) + 1);
    m.set(k, e);
  }
  return [...m.values()]
    .map((e) => ({ name: [...e.forms.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0][0], count: e.count }))
    .sort((a, b) => (a.name && b.name ? a.name.localeCompare(b.name) : a.name ? -1 : 1));
}

/** Do two words differ by one letter added, dropped or changed, or two neighbours swapped? */
export function oneSlip(a, b) {
  if (a === b || Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  const [x, y] = [a.slice(i), b.slice(i)];
  if (x.length === y.length) return x.slice(1) === y.slice(1) || (x[0] === y[1] && x[1] === y[0] && x.slice(2) === y.slice(2));
  return x.length > y.length ? x.slice(1) === y : x === y.slice(1);
}

/**
 * Likely duplicate spellings (after aliases): groups of two or more areas with one loose key.
 * Each group suggests the most used spelling as the name to keep.
 */
export function areaVariants(names, aliases) {
  const g = new Map();
  for (const a of areaCounts(names, aliases)) {
    if (!a.name) continue;
    if (!looseKey(a.name)) continue;
    const k = looseKey(a.name) + a.name.replace(/\D/g, ''); // "Street 1" and "Street 2" stay apart
    g.set(k, [...(g.get(k) || []), a]);
  }
  // One slip apart ("Ramapuram"/"Rampuram") joins the bigger group. Only suggested, never merged
  // without a tap. Names with digits are left alone: "Street 1" and "Street 2" are different places.
  const size = (k) => g.get(k).reduce((t, x) => t + x.count, 0);
  const keys = [...g.keys()].sort((a, b) => size(b) - size(a) || a.localeCompare(b));
  for (let i = keys.length - 1; i > 0; i--) {
    const k = keys[i];
    if (k.length < 6 || g.get(k).some((x) => /\d/.test(x.name))) continue;
    const to = keys.slice(0, i).find((o) => o.length >= 6 && !g.get(o).some((x) => /\d/.test(x.name)) && oneSlip(k, o));
    if (!to) continue;
    g.set(to, [...g.get(to), ...g.get(k)]);
    g.delete(k);
  }
  return [...g.values()]
    .filter((v) => v.length > 1)
    .map((v) => {
      const s = v.slice().sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
      return { keep: s[0].name, names: s.map((x) => x.name), count: s.reduce((t, x) => t + x.count, 0) };
    });
}
