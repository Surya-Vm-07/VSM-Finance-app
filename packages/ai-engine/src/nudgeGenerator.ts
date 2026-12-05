/**
 * Payment reminders in English, Tamil and Tanglish, rendered from fixed
 * templates (no LLM): the wording a borrower receives is reviewed, legal to
 * send, and identical for every agent.
 *
 * Every interpolated value is sanitised first: no phone numbers, ID numbers,
 * e-mails or links can leak into a message through a name field, and
 * WhatsApp formatting characters cannot restyle the text.
 */
import { cleanLine, formatRs, normalisePhone, type Minor } from '@vsm/shared';
import type { RiskBand } from './riskScorer';

export const NUDGE_LANGS = ['en', 'ta', 'tanglish'] as const;
export type NudgeLang = (typeof NUDGE_LANGS)[number];
export type NudgeTone = 'friendly' | 'firm' | 'final';

export interface NudgeInput {
  lang: NudgeLang;
  borrowerName: string;
  orgName: string;
  loanNo: string;
  amountMinor: Minor;
  dpd: number;
}

export interface Nudge {
  lang: NudgeLang;
  tone: NudgeTone;
  text: string;
}

const PII_PATTERNS: readonly RegExp[] = [
  /\b[\w.+-]+@[\w-]+(?:\.[\w-]+)+\b/g, // e-mail
  /\b(?:https?:\/\/|www\.)\S+/gi, // links
  /\b[A-Z]{5}\d{4}[A-Z]\b/gi, // PAN
  /(?:\+?\d[\d\s-]{6,}\d)/g, // phone, Aadhaar, account numbers (7+ digits incl. separators)
];

/** Replace contact and identity numbers with a neutral marker. */
export function redactPii(text: string): string {
  let out = text;
  for (const re of PII_PATTERNS) out = out.replace(re, '[redacted]');
  return out;
}

/** A display name safe to drop into a message. */
export function safeName(raw: string, fallback: string, maxLen = 40): string {
  const s = cleanLine(redactPii(cleanLine(raw, 200)), 200)
    .replace(/\[redacted\]/g, '')
    .replace(/[*_~`<>{}[\]\\|]/g, '') // WhatsApp markup and template braces
    .replace(/\d+/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen)
    .trim();
  return s === '' ? fallback : s;
}

export function safeLoanNo(raw: string): string {
  return cleanLine(raw, 40).replace(/[^A-Za-z0-9/-]/g, '').slice(0, 20);
}

export function toneFor(band: RiskBand, dpd: number): NudgeTone {
  if (band === 'CRITICAL') return 'final';
  if (band === 'HIGH' || dpd > 7) return 'firm';
  return 'friendly';
}

type Vars = { name: string; org: string; loan: string; amount: string; days: string };
type Template = (v: Vars) => string;

const TEMPLATES: Record<NudgeLang, Record<NudgeTone, Template>> = {
  en: {
    friendly: (v) =>
      `Hello ${v.name}, a reminder from ${v.org}. ${v.amount} is due on your loan ${v.loan}. Please pay at your convenience. Thank you.`,
    firm: (v) =>
      `Dear ${v.name}, your loan ${v.loan} with ${v.org} is ${v.days} days overdue. Amount pending: ${v.amount}. Please pay today.`,
    final: (v) =>
      `Dear ${v.name}, your loan ${v.loan} with ${v.org} is ${v.days} days overdue. Amount pending: ${v.amount}. Please pay immediately or contact your branch today.`,
  },
  ta: {
    friendly: (v) =>
      `வணக்கம் ${v.name}, ${v.org} நினைவூட்டல். உங்கள் கடன் எண் ${v.loan}-க்கு ${v.amount} செலுத்த வேண்டியுள்ளது. தயவுசெய்து செலுத்தவும். நன்றி.`,
    firm: (v) =>
      `அன்புள்ள ${v.name}, ${v.org} கடன் எண் ${v.loan} ${v.days} நாட்களாக நிலுவையில் உள்ளது. நிலுவைத் தொகை: ${v.amount}. இன்றே செலுத்தவும்.`,
    final: (v) =>
      `அன்புள்ள ${v.name}, ${v.org} கடன் எண் ${v.loan} ${v.days} நாட்களாக நிலுவையில் உள்ளது. நிலுவைத் தொகை: ${v.amount}. உடனே செலுத்தவும் அல்லது இன்றே கிளையைத் தொடர்பு கொள்ளவும்.`,
  },
  tanglish: {
    friendly: (v) =>
      `Vanakkam ${v.name}, ${v.org} la irundhu oru reminder. Unga loan ${v.loan} ku ${v.amount} kattanum. Seekiram kattunga. Nandri.`,
    firm: (v) =>
      `${v.name}, unga ${v.org} loan ${v.loan} ${v.days} naala pending la irukku. Balance: ${v.amount}. Indhaikke kattunga.`,
    final: (v) =>
      `${v.name}, unga ${v.org} loan ${v.loan} ${v.days} naala pending. Balance: ${v.amount}. Udane kattunga, illana indhaikke branch-a contact pannunga.`,
  },
};

const FALLBACK_NAME: Record<NudgeLang, string> = { en: 'Customer', ta: 'வாடிக்கையாளர்', tanglish: 'Customer' };

export function generateNudge(input: NudgeInput, band: RiskBand): Nudge {
  if (!Number.isSafeInteger(input.amountMinor) || input.amountMinor <= 0) {
    throw new RangeError('A reminder needs an amount above zero');
  }
  const tone = toneFor(band, input.dpd);
  const vars: Vars = {
    name: safeName(input.borrowerName, FALLBACK_NAME[input.lang]),
    org: safeName(input.orgName, 'VSM Finance', 60),
    loan: safeLoanNo(input.loanNo),
    amount: formatRs(input.amountMinor),
    days: String(Math.max(0, Math.trunc(input.dpd))),
  };
  return { lang: input.lang, tone, text: TEMPLATES[input.lang][tone](vars) };
}

/** wa.me deep link; null when the number cannot be a real mobile. */
export function whatsappLink(phone: string, text: string): string | null {
  const digits = normalisePhone(phone);
  return digits ? `https://wa.me/${digits}?text=${encodeURIComponent(text)}` : null;
}
