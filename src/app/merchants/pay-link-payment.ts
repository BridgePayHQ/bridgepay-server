/**
 * Paying a share link without a narration: the payer says how much, and
 * gets an account number made for that one payment (a SafeHaven virtual
 * account). Whatever arrives there belongs to that link's pocket.
 *
 * SafeHaven settles a virtual account only into one of BridgePay's own
 * accounts (verified in production, 3 Dec 2026: an organisation's
 * sub-account is refused as the settlement account). So the money lands
 * in BridgePay's collection account and is sent on to the organisation at
 * once (PayLinkPaymentsService).
 *
 * The payer bears the cost: they are asked to transfer the amount plus a
 * fee (payLinkFeeKobo), and the organisation receives the amount in full.
 * SafeHaven takes its charge out of what arrives; what is left of the fee
 * is BridgePay's, and stays in the collection account.
 */

import {
  DEFAULT_SCHEDULE,
  inflowPartnerFeeKobo,
  type PricingSchedule,
  type RateBand,
} from '../pricing/pricing-schedule';

/** Whole naira only: SafeHaven takes the expected amount as an integer. */
export const PAY_LINK_MIN_KOBO = 100; // ₦1: any whole naira amount
export const PAY_LINK_MAX_KOBO = 500_000_000; // ₦5,000,000

/** VAT on the bank partner's charge: 7.5%. */
export const BANK_PARTNER_VAT_BPS = 750;

/**
 * The fee the payer pays on top of the amount, in two parts:
 *  - the bank partner's charge on money received, estimated: the Pricing
 *    page's `inflow.bank_partner_notice` (the sheet: ₦5, then 0.5%, at
 *    most ₦50) plus 7.5% VAT on it. SafeHaven takes its real charge out
 *    of what arrives; this is only what the payer is asked to cover.
 *  - BridgePay's fee: the Pricing page's `payment_links.ngn_transfer`
 *    (the sheet: 1.2%, at most ₦1,000).
 * The organisation receives the amount in full; whatever is left of the
 * fee after SafeHaven's real charge goes to the revenue account.
 */
export interface PayLinkFee {
  /** BridgePay's part. Hundredths of a percent: 120 = 1.2%. */
  bps: number;
  min_kobo: number;
  /** Null = no cap. */
  max_kobo: number | null;
  flat_kobo: number;
  /** The bank partner's estimated charge, by amount band, before VAT. */
  partner_bands: RateBand[];
  /** VAT on the bank partner's charge, in hundredths of a percent. */
  partner_vat_bps: number;
}

export function payLinkFeeTerms(
  schedule: PricingSchedule = DEFAULT_SCHEDULE,
): PayLinkFee {
  const p = schedule.payment_links.ngn_transfer;
  return {
    bps: p.rate_bps,
    min_kobo: p.min_minor,
    max_kobo: p.cap_minor,
    flat_kobo: p.flat_minor,
    partner_bands: schedule.inflow.bank_partner_notice,
    partner_vat_bps: BANK_PARTNER_VAT_BPS,
  };
}

/** Up to the next whole naira. */
const wholeNaira = (kobo: number) => Math.ceil(kobo / 100) * 100;

/**
 * The bank partner's estimated charge on a payment, VAT included, in whole
 * naira (rounded up).
 */
export function payLinkBankFeeKobo(
  amountKobo: number,
  schedule: PricingSchedule = DEFAULT_SCHEDULE,
): number {
  const charge = inflowPartnerFeeKobo(amountKobo, schedule);
  return wholeNaira(charge + (charge * BANK_PARTNER_VAT_BPS) / 10_000);
}

/** BridgePay's fee on a payment, in whole naira (rounded up). */
export function payLinkServiceFeeKobo(
  amountKobo: number,
  schedule: PricingSchedule = DEFAULT_SCHEDULE,
): number {
  const p = schedule.payment_links.ngn_transfer;
  const percent =
    Math.ceil((amountKobo * p.rate_bps) / 1_000_000) * 100 + p.flat_minor;
  const atLeast = Math.max(p.min_minor, percent);
  return p.cap_minor === null ? atLeast : Math.min(p.cap_minor, atLeast);
}

/** The whole fee on a payment: the bank partner's estimate and BridgePay's. */
export function payLinkFeeBreakdown(
  amountKobo: number,
  schedule: PricingSchedule = DEFAULT_SCHEDULE,
): { bank_fee_kobo: number; service_fee_kobo: number; fee_kobo: number } {
  const bank = payLinkBankFeeKobo(amountKobo, schedule);
  const service = payLinkServiceFeeKobo(amountKobo, schedule);
  return { bank_fee_kobo: bank, service_fee_kobo: service, fee_kobo: bank + service };
}

/** The fee the payer pays on top of `amountKobo`. */
export function payLinkFeeKobo(
  amountKobo: number,
  schedule: PricingSchedule = DEFAULT_SCHEDULE,
): number {
  return payLinkFeeBreakdown(amountKobo, schedule).fee_kobo;
}

/**
 * How what arrived is shared out. `netKobo` is what SafeHaven left after
 * its charge. With a fee, the organisation gets its amount (or all there
 * is, should the charge ever be more than the fee) and BridgePay the rest.
 * Without one (payments made before the fee), the organisation gets it all.
 */
export function sharePayLinkPayment(
  amountKobo: number,
  payerFeeKobo: number,
  netKobo: number,
): { forwardKobo: number; bridgepayKobo: number } {
  const net = Math.max(0, netKobo);
  if (payerFeeKobo <= 0) return { forwardKobo: net, bridgepayKobo: 0 };
  const forwardKobo = Math.min(amountKobo, net);
  return { forwardKobo, bridgepayKobo: net - forwardKobo };
}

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
