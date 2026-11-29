/**
 * Wrong-PIN escalation.
 *
 *   failures 1-4    retry immediately
 *   failures 5-9    30 s lock after each failure
 *   failures 10-14  5 min lock after each failure
 *   failure 15      wipe local data, require cloud sign-in again
 *
 * The hard cap is the real control: an attacker gets at most 14 guesses at a
 * 6-digit PIN (14 in 1,000,000) before the encryption key is destroyed, no
 * matter how they manipulate the device clock to skip the delays.
 */
export const PIN_LENGTH = 6;
export const WIPE_AT = 15;
const STEPS = [
  { from: 10, ms: 5 * 60_000 },
  { from: 5, ms: 30_000 },
] as const;

export interface LockoutState {
  failures: number;
  /** Epoch ms until which PIN entry is refused; 0 when not locked. */
  lockedUntil: number;
  /** Epoch ms when the current lock started (detects clock rollback). */
  lockedAt: number;
}

export const NO_LOCKOUT: LockoutState = { failures: 0, lockedUntil: 0, lockedAt: 0 };

export type FailureOutcome =
  | { kind: 'retry'; failures: number; attemptsBeforeDelay: number; attemptsBeforeWipe: number }
  | { kind: 'delay'; failures: number; ms: number; attemptsBeforeWipe: number }
  | { kind: 'wipe'; failures: number };

export function onFailure(state: LockoutState, now: number): { next: LockoutState; outcome: FailureOutcome } {
  const failures = state.failures + 1;
  if (failures >= WIPE_AT) {
    return { next: { failures, lockedUntil: 0, lockedAt: 0 }, outcome: { kind: 'wipe', failures } };
  }
  const step = STEPS.find((s) => failures >= s.from);
  if (step) {
    return {
      next: { failures, lockedUntil: now + step.ms, lockedAt: now },
      outcome: { kind: 'delay', failures, ms: step.ms, attemptsBeforeWipe: WIPE_AT - failures },
    };
  }
  return {
    next: { failures, lockedUntil: 0, lockedAt: 0 },
    outcome: { kind: 'retry', failures, attemptsBeforeDelay: 5 - failures, attemptsBeforeWipe: WIPE_AT - failures },
  };
}

/**
 * Remaining lock in ms. If the wall clock moved backwards past the moment the
 * lock started, the full step is enforced again from now.
 */
export function remainingLockMs(state: LockoutState, now: number): number {
  if (state.lockedUntil === 0) return 0;
  if (now < state.lockedAt) return state.lockedUntil - state.lockedAt;
  return Math.max(0, state.lockedUntil - now);
}

export function isValidPin(pin: string): boolean {
  return new RegExp(`^\\d{${PIN_LENGTH}}$`).test(pin);
}

/** Refuse PINs that are trivially guessed first. */
export function isWeakPin(pin: string): boolean {
  if (/^(\d)\1+$/.test(pin)) return true; // 000000, 111111
  const asc = '0123456789012345';
  const desc = '9876543210987654';
  if (asc.includes(pin) || desc.includes(pin)) return true; // 123456, 654321
  if (/^(\d{2})\1\1$/.test(pin) || /^(\d{3})\1$/.test(pin)) return true; // 121212, 123123
  return ['112233', '159753', '147258', '258369', '000123', '696969'].includes(pin);
}
