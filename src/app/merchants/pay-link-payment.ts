/**
 * Paying a share link without a narration: the payer says how much, and
 * gets an account number made for that one payment (a SafeHaven virtual
 * account). Whatever arrives there belongs to that link's pocket.
 *
 * SafeHaven settles a virtual account only into one of BridgePay's own
 * accounts (verified in production, 3 Dec 2026: an organisation's
 * sub-account is refused as the settlement account). So the money lands
 * in BridgePay's collection account and is sent on to the organisation at
 * once (PayLinkPaymentsService). The organisation gets what was paid less
 * SafeHaven's charge on it; BridgePay takes nothing.
 */

/** Whole naira only: SafeHaven takes the expected amount as an integer. */
export const PAY_LINK_MIN_KOBO = 10_000; // ₦100
export const PAY_LINK_MAX_KOBO = 500_000_000; // ₦5,000,000

/** How long the payer has to make the transfer. */
export const PAY_LINK_VALID_SECONDS = 30 * 60;

/** Unpaid account numbers one organisation may have open at once. */
export const PAY_LINK_MAX_OPEN = 200;

/** Refused forwards before a person takes over. */
export const PAY_LINK_MAX_FORWARD_ATTEMPTS = 6;

/** Our reference for sending a payment on: travels to the organisation's statement. */
export const PAY_LINK_FORWARD_REFERENCE = /^BPL-FWD-[0-9A-HJKMNP-TV-Z]{26}$/;

/** What the public page is told; nothing about what happens after the money arrives. */
export type PublicPayLinkPaymentStatus =
  | 'awaiting'
  | 'received'
  | 'expired'
  | 'failed';

/** The amount, if it is one a link accepts; else why not. */
export function payLinkAmountProblem(amountKobo: unknown): string | null {
  if (typeof amountKobo !== 'number' || !Number.isInteger(amountKobo)) {
    return 'Enter an amount.';
  }
  if (amountKobo % 100 !== 0) return 'Enter a whole number of naira.';
  if (amountKobo < PAY_LINK_MIN_KOBO) {
    return `The least you can pay is ₦${PAY_LINK_MIN_KOBO / 100}.`;
  }
  if (amountKobo > PAY_LINK_MAX_KOBO) {
    return `The most you can pay at once is ₦${(PAY_LINK_MAX_KOBO / 100).toLocaleString('en-NG')}.`;
  }
  return null;
}

/** First retry after 2 minutes, doubling, at most an hour apart. */
export function nextForwardAt(attempts: number, now = new Date()): Date {
  const minutes = Math.min(60, 2 * 2 ** Math.max(0, attempts - 1));
  return new Date(now.getTime() + minutes * 60 * 1_000);
}

/** SafeHaven's record of the transfer received on a virtual account. */
export interface VirtualAccountTransfer {
  _id?: string;
  virtualAccount?: string | { _id?: string; externalReference?: string } | null;
  externalReference?: string | null;
  sessionId?: string | null;
  paymentReference?: string | null;
  isReversed?: boolean;
  debitAccountName?: string | null;
  narration?: string | null;
  /** Naira. */
  amount?: number;
  fees?: number;
  vat?: number;
  stampDuty?: number;
  responseCode?: string | null;
  status?: string | null;
}

export interface ReceivedPayment {
  sessionId: string;
  receivedKobo: number;
  chargeKobo: number;
  payerName: string | null;
  narration: string | null;
}

const kobo = (naira: unknown) => {
  const n = Number(naira);
  return Number.isFinite(n) && n > 0 ? Math.round(n * 100) : 0;
};

/**
 * Reads SafeHaven's transfer for one of our accounts. Null unless it is a
 * completed, unreversed payment on that very account, made for that very
 * payment (our reference comes back on it): anything else is not money we
 * can pass on.
 */
export function readReceivedPayment(
  transfer: VirtualAccountTransfer | null | undefined,
  expected: { vaId: string; reference: string },
): ReceivedPayment | null {
  if (!transfer) return null;
  if ((transfer.status ?? '').toLowerCase() !== 'completed') return null;
  if (transfer.responseCode != null && transfer.responseCode !== '00') return null;
  if (transfer.isReversed) return null;
  const account = transfer.virtualAccount;
  const vaId = typeof account === 'string' ? account : account?._id;
  if (vaId !== expected.vaId) return null;
  const reference =
    transfer.externalReference ??
    (typeof account === 'object' ? account?.externalReference : null);
  if (reference !== expected.reference) return null;
  const sessionId = transfer.sessionId ?? transfer.paymentReference;
  const receivedKobo = kobo(transfer.amount);
  if (!sessionId || receivedKobo <= 0) return null;
  return {
    sessionId,
    receivedKobo,
    chargeKobo: kobo(transfer.fees) + kobo(transfer.vat) + kobo(transfer.stampDuty),
    payerName: transfer.debitAccountName?.trim() || null,
    narration: transfer.narration?.trim() || null,
  };
}
