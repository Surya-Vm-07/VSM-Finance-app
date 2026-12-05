/**
 * Deterministic, explainable collection-risk score (0–100).
 *
 * No model weights, no randomness, integer arithmetic only: the same inputs
 * give the same score on every device and on the server, and every point is
 * attributed to a named reason the agent can read.
 */
import {
  addDays, daysBetween, effectiveEntries, type EngineEntry, type IsoDate, type LoanPosition, type Minor,
} from '@vsm/shared';

export type RiskBand = 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
export type RiskReasonCode = 'DAYS_PAST_DUE' | 'OVERDUE_AMOUNT' | 'MISSED_COLLECTIONS' | 'NO_RECENT_PAYMENT' | 'REVERSALS';

export interface RiskFeatures {
  loanId: string;
  dpd: number;
  graceDays: number;
  overdueMinor: Minor;
  outstandingMinor: Minor;
  installmentMinor: Minor;
  /** Installments that fell due in the look-back window. */
  expectedInWindow: number;
  /** Distinct days with a payment in force in the look-back window. */
  paidDaysInWindow: number;
  /** null = never paid. */
  daysSinceLastPayment: number | null;
  reversalsInWindow: number;
}

export interface RiskScore {
  loanId: string;
  score: number;
  band: RiskBand;
  reasons: { code: RiskReasonCode; points: number }[];
}

/** Maximum points per factor; they sum to 100. */
export const RISK_WEIGHTS = {
  DAYS_PAST_DUE: 42,
  OVERDUE_AMOUNT: 20,
  MISSED_COLLECTIONS: 15,
  NO_RECENT_PAYMENT: 15,
  REVERSALS: 8,
} as const satisfies Record<RiskReasonCode, number>;

export const RISK_WINDOW_DAYS = 30;

const clampInt = (n: number, hi: number) => Math.max(0, Math.min(hi, Math.trunc(n)));

export function bandFor(score: number): RiskBand {
  if (score >= 70) return 'CRITICAL';
  if (score >= 45) return 'HIGH';
  if (score >= 20) return 'MEDIUM';
  return 'LOW';
}

export function scoreRisk(f: RiskFeatures): RiskScore {
  if (f.outstandingMinor <= 0) return { loanId: f.loanId, score: 0, band: 'LOW', reasons: [] };

  // Within grace: a small nudge. Past grace: 10 base + 1 per day, capped.
  const dpdPts =
    f.dpd <= 0 ? 0 : f.dpd <= f.graceDays ? 5 : clampInt(10 + (f.dpd - f.graceDays), RISK_WEIGHTS.DAYS_PAST_DUE);
  // 4 points per installment's worth overdue.
  const overduePts =
    f.installmentMinor > 0 ? clampInt((f.overdueMinor * 4) / f.installmentMinor, RISK_WEIGHTS.OVERDUE_AMOUNT) : 0;
  const missed = Math.max(0, f.expectedInWindow - f.paidDaysInWindow);
  const missedPts =
    f.expectedInWindow > 0
      ? clampInt(Math.round((missed * RISK_WEIGHTS.MISSED_COLLECTIONS) / f.expectedInWindow), RISK_WEIGHTS.MISSED_COLLECTIONS)
      : 0;
  const recencyPts =
    f.daysSinceLastPayment === null ? 10 : clampInt(f.daysSinceLastPayment / 2, RISK_WEIGHTS.NO_RECENT_PAYMENT);
  // Reversals flag data-quality or collector problems, not lateness: they must
  // never outrank genuine arrears, so they stay a light signal.
  const reversalPts = clampInt(f.reversalsInWindow * 3, RISK_WEIGHTS.REVERSALS);

  const reasons = (
    [
      { code: 'DAYS_PAST_DUE', points: dpdPts },
      { code: 'OVERDUE_AMOUNT', points: overduePts },
      { code: 'MISSED_COLLECTIONS', points: missedPts },
      { code: 'NO_RECENT_PAYMENT', points: recencyPts },
      { code: 'REVERSALS', points: reversalPts },
    ] as const
  )
    .filter((r) => r.points > 0)
    .map((r) => ({ code: r.code, points: r.points }))
    .sort((a, b) => b.points - a.points || a.code.localeCompare(b.code));
  const score = Math.min(100, reasons.reduce((s, r) => s + r.points, 0));
  return { loanId: f.loanId, score, band: bandFor(score), reasons };
}

/**
 * Open loans first, highest risk first. Ties break on overdue amount, then DPD, then loan id,
 * so the agent's route list is stable across refreshes.
 */
export function rankByRisk(features: readonly RiskFeatures[]): (RiskScore & { overdueMinor: Minor; dpd: number; closed: boolean })[] {
  return features
    .map((f) => {
      const closed = f.outstandingMinor <= 0;
      // A closed loan's stale arrears figures must not lift it in the list.
      return { ...scoreRisk(f), overdueMinor: closed ? (0 as Minor) : f.overdueMinor, dpd: closed ? 0 : f.dpd, closed };
    })
    .sort(
      (a, b) =>
        Number(a.closed) - Number(b.closed) ||
        b.score - a.score ||
        b.overdueMinor - a.overdueMinor ||
        b.dpd - a.dpd ||
        (a.loanId < b.loanId ? -1 : a.loanId > b.loanId ? 1 : 0),
    );
}

/** Derive features from the loan engine's position and the loan's ledger. */
export function featuresFrom(args: {
  loanId: string;
  position: LoanPosition;
  installmentMinor: Minor;
  graceDays: number;
  /** Due dates of the schedule (any order). */
  dueDates: readonly IsoDate[];
  entries: readonly EngineEntry[];
}): RiskFeatures {
  const { position, entries } = args;
  const asOf = position.asOf;
  const windowStart = addDays(asOf, -RISK_WINDOW_DAYS); // exclusive
  const inWindow = (d: IsoDate) => d > windowStart && d <= asOf;
  const live = effectiveEntries(entries.filter((e) => e.valueDate <= asOf));
  const payDays = new Set(live.filter((e) => e.kind === 'PAYMENT').map((e) => e.valueDate));
  let last: IsoDate | null = null;
  for (const d of payDays) if (last === null || d > last) last = d;
  return {
    loanId: args.loanId,
    dpd: position.dpd,
    graceDays: args.graceDays,
    overdueMinor: position.overdueMinor,
    outstandingMinor: position.outstandingMinor,
    installmentMinor: args.installmentMinor,
    expectedInWindow: args.dueDates.filter((d) => inWindow(d) && d < asOf).length,
    paidDaysInWindow: [...payDays].filter(inWindow).length,
    daysSinceLastPayment: last === null ? null : daysBetween(asOf, last),
    reversalsInWindow: entries.filter((e) => e.kind === 'REVERSAL' && inWindow(e.valueDate)).length,
  };
}
