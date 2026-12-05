import type { StatementEntry } from '@common/http/safehaven/resources/accounts/accounts.resource';
import { PAY_LINK_FORWARD_REFERENCE } from './pay-link-payment';

/**
 * A webhook only tells us a credit *may* have arrived. Before an
 * organisation is credited, the credit is looked up on the sub-account's
 * SafeHaven statement and only what SafeHaven shows is booked: a forged or
 * altered webhook cannot create money. SafeHaven documents no webhook
 * signature, so this lookup is the check.
 */

/** What a credit webhook claims, as identifiers to look for. */
/**
 * The sending bank's institution code from a NIP session id: the first six
 * of its 30 digits. Null for anything else (internal ids, test references).
 */
export function payerBankCodeFrom(
  sessionId: string | null | undefined,
): string | null {
  return sessionId && /^\d{30}$/.test(sessionId) ? sessionId.slice(0, 6) : null;
}

export interface CreditClaim {
  reference?: string | null;
  sessionId?: string | null;
  transactionId?: string | null;
}

/**
 * The statement line for a claimed credit, or null. A line matches when its
 * payment reference, session id or own id is one of the claim's
 * identifiers, or one of the "|"-separated parts of its narration is (our
 * own references travel in the narration). Only credits count; reversals
 * never do.
 */
export function matchStatementCredit(
  entries: readonly (StatementEntry & { isReversal?: boolean })[],
  claim: CreditClaim,
): StatementEntry | null {
  const keys = new Set(
    [claim.reference, claim.sessionId, claim.transactionId]
      .map((k) => k?.trim())
      .filter((k): k is string => Boolean(k)),
  );
  if (keys.size === 0) return null;
  for (const entry of entries) {
    if ((entry.type ?? '').toLowerCase() !== 'credit') continue;
    if (entry.isReversal) continue;
    const ids = [entry.paymentReference, entry.sessionId, entry._id];
    if (ids.some((id) => id && keys.has(id))) return entry;
    const parts = (entry.narration ?? '').split('|').map((p) => p.trim());
    if (parts.some((p) => p && keys.has(p))) return entry;
  }
  return null;
}

/** A gift made in the BridgePay app: `BPD-` and a ULID. */
const GIFT_REFERENCE = /^BPD-[0-9A-HJKMNP-TV-Z]{26}$/;
/** One of our own payouts or fee sweeps: `BPW-`/`BPS-` and a ULID. */
const OWN_TRANSFER_REFERENCE = /^BP[WS]-[0-9A-HJKMNP-TV-Z]{26}$/;

/**
 * How a matched statement line is booked. A webhook's own reference is
 * only a claim, and several different claims can point at one line, so the
 * booking is keyed on the line itself (SafeHaven's id): one line, one
 * credit, however many webhooks name it. A line carrying one of our app
 * gift references is the BridgePay app's to book (with the donor's chosen
 * purpose and the app fee); the webhook path leaves it alone.
 */
/** A referral commission paid from BridgePay's revenue account. */
const COMMISSION_REFERENCE = /^BPT-COM-/;

export function statementBooking(entry: StatementEntry): {
  bookingKey: string;
  giftReference: string | null;
  /** Money coming back from one of our transfers: never a payment. */
  returnedTransfer: string | null;
  /** A referral commission BridgePay paid the organisation (BPT-COM-…). */
  commissionReference: string | null;
  /** A share-link payment BridgePay collected and sent on (BPL-FWD-…). */
  payLinkReference: string | null;
} {
  const candidates = [
    entry.paymentReference,
    ...(entry.narration ?? '').split('|'),
  ].map((p) => p?.trim() ?? '');
  return {
    bookingKey: `SH:${entry._id}`,
    giftReference: candidates.find((p) => GIFT_REFERENCE.test(p)) ?? null,
    returnedTransfer:
      candidates.find((p) => OWN_TRANSFER_REFERENCE.test(p)) ?? null,
    commissionReference:
      candidates.find((p) => COMMISSION_REFERENCE.test(p)) ?? null,
    payLinkReference:
      candidates.find((p) => PAY_LINK_FORWARD_REFERENCE.test(p)) ?? null,
  };
}

/** YYYY-MM-DD in UTC, as the statement query wants it. */
const day = (d: Date) => d.toISOString().slice(0, 10);

/**
 * The statement dates to search for a credit announced at `at`: from two
 * days before (a webhook can lag the posting) to a day after (time zones).
 * SafeHaven returns nothing without dates.
 */
export function statementWindow(at: Date): {
  fromDate: string;
  toDate: string;
} {
  const DAY = 24 * 60 * 60 * 1_000;
  return {
    fromDate: day(new Date(at.getTime() - 2 * DAY)),
    toDate: day(new Date(at.getTime() + DAY)),
  };
}

/** Minutes to wait before each further look, then hourly. */
const BACKOFF_MINUTES = [1, 2, 5, 10, 15, 30];

export function nextCreditCheck(attempts: number, now = new Date()): Date {
  const minutes = BACKOFF_MINUTES[attempts] ?? 60;
  return new Date(now.getTime() + minutes * 60 * 1_000);
}

/**
 * After this long without SafeHaven showing the credit, stop looking and
 * leave it for operations: either it never happened (a forged webhook) or
 * something is badly delayed. Nothing is credited either way.
 */
export const CREDIT_CONFIRM_DEADLINE_MS = 24 * 60 * 60 * 1_000;

/**
 * Statement lines fetched per page when confirming a credit, and pages at
 * most. The same depth for a business's credits and a customer's.
 */
export const STATEMENT_PAGE_SIZE = 100;
export const STATEMENT_MAX_PAGES = 10;
