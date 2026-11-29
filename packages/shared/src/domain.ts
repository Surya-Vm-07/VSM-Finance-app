import type { Uuid } from './ids';
import type { Minor } from './money';
import type { IsoDate, IsoTimestamp } from './time';

export const ROLES = ['OWNER', 'BRANCH_MANAGER', 'COLLECTION_AGENT'] as const;
export type Role = (typeof ROLES)[number];

export const LOAN_FREQUENCIES = ['DAILY', 'WEEKLY', 'MONTHLY', 'BULLET'] as const;
export type LoanFrequency = (typeof LOAN_FREQUENCIES)[number];

export const LOAN_STATUSES = ['ACTIVE', 'CLOSED', 'WRITTEN_OFF', 'CANCELLED'] as const;
export type LoanStatus = (typeof LOAN_STATUSES)[number];

/**
 * PAYMENT    money collected from the borrower (always CREDIT).
 * REVERSAL   cancels exactly one earlier entry (opposite direction, same amount).
 * ADJUSTMENT explicit correction: waiver (CREDIT) or penalty/charge (DEBIT).
 */
export const LEDGER_KINDS = ['PAYMENT', 'REVERSAL', 'ADJUSTMENT'] as const;
export type LedgerKind = (typeof LEDGER_KINDS)[number];

/** CREDIT reduces what the borrower owes; DEBIT increases it. */
export const DIRECTIONS = ['CREDIT', 'DEBIT'] as const;
export type Direction = (typeof DIRECTIONS)[number];

export const PAYMENT_MODES = ['CASH', 'UPI', 'BANK'] as const;
export type PaymentMode = (typeof PAYMENT_MODES)[number];

export interface Org {
  id: Uuid;
  name: string;
  countryCode: string;
  currency: 'INR';
}

export interface Branch {
  id: Uuid;
  orgId: Uuid;
  name: string;
  code: string;
  city: string | null;
}

export interface Membership {
  orgId: Uuid;
  userId: Uuid;
  role: Role;
  /** null for OWNER (all branches). */
  branchId: Uuid | null;
  displayName: string;
}

export interface Borrower {
  id: Uuid;
  orgId: Uuid;
  branchId: Uuid;
  displayName: string;
  occupation: string | null;
  nativePlace: string | null;
  address: string | null;
  phone: string | null;
  notes: string | null;
  createdBy: Uuid;
  deviceId: Uuid;
  createdAt: IsoTimestamp;
  updatedAt: IsoTimestamp;
}

export interface Loan {
  id: Uuid;
  orgId: Uuid;
  branchId: Uuid;
  borrowerId: Uuid;
  loanNo: string;
  frequency: LoanFrequency;
  principalMinor: Minor;
  /** Total flat interest/charges for the term. 0 for principal-only daily cards. */
  interestMinor: Minor;
  installmentMinor: Minor;
  installmentsCount: number;
  startDate: IsoDate;
  firstDueDate: IsoDate;
  graceDays: number;
  skipSundays: boolean;
  status: LoanStatus;
  assignedAgentId: Uuid | null;
  createdBy: Uuid;
  deviceId: Uuid;
  createdAt: IsoTimestamp;
  updatedAt: IsoTimestamp;
}

export interface GeoTag {
  lat: number;
  lng: number;
  accuracyM: number;
}

export interface LedgerEntry {
  id: Uuid;
  orgId: Uuid;
  branchId: Uuid;
  loanId: Uuid;
  /** 0-based position in this loan's hash chain. */
  chainIndex: number;
  kind: LedgerKind;
  direction: Direction;
  amountMinor: Minor;
  principalMinor: Minor;
  interestMinor: Minor;
  mode: PaymentMode | null;
  receiptNo: string | null;
  /** Business day the entry counts for. */
  valueDate: IsoDate;
  /** Instant it was recorded on the device. */
  occurredAt: IsoTimestamp;
  parentTxnId: Uuid | null;
  reason: string | null;
  geo: GeoTag | null;
  collectorId: Uuid;
  deviceId: Uuid;
  clientMutationId: Uuid;
  prevHash: string;
  entryHash: string;
  /** Server-assigned sync sequence; null until the server accepted the entry. */
  serverSeq: number | null;
}

/** Signed effect of an entry on the outstanding balance (+ owes more, − owes less). */
export function outstandingEffect(e: Pick<LedgerEntry, 'direction' | 'amountMinor'>): Minor {
  return (e.direction === 'CREDIT' ? -e.amountMinor : e.amountMinor) as Minor;
}
