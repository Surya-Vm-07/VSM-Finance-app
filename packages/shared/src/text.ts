/**
 * Input sanitising for anything a person or a spreadsheet typed.
 *
 * Strips C0/C1 control characters and Unicode bidi overrides (used for
 * "Trojan Source" style spoofing of names and amounts), normalises to NFC so
 * hashes are stable, collapses whitespace and enforces a length cap.
 * Rendering safety is handled by React's escaping; this is about data hygiene.
 */
const BAD = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F‎‏‪-‮⁦-⁩؜﻿]/g;

export function cleanLine(v: unknown, maxLen = 200): string {
  return String(v ?? '')
    .normalize('NFC')
    .replace(BAD, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

export function cleanMultiline(v: unknown, maxLen = 1000): string {
  return String(v ?? '')
    .normalize('NFC')
    .replace(/\r\n?/g, '\n')
    .replace(BAD, '')
    .replace(/[ \t]+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

export function cleanOptional(v: unknown, maxLen = 200): string | null {
  const s = cleanLine(v, maxLen);
  return s === '' ? null : s;
}

/**
 * Normalise an Indian (or international) mobile number to E.164 digits
 * without '+'. Returns null when it cannot be a real mobile number.
 */
export function normalisePhone(raw: unknown, countryCode = '91'): string | null {
  let d = String(raw ?? '').replace(/\D/g, '').replace(/^0+/, '');
  if (d.length === 10) d = countryCode + d;
  if (d.length < 11 || d.length > 15) return null;
  if (countryCode === '91' && d.startsWith('91') && !/^91[6-9]\d{9}$/.test(d)) return null;
  return d;
}

/** Prevent CSV/XLSX formula injection when exporting user-controlled strings. */
export function neutraliseFormula(s: string): string {
  return /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
}
