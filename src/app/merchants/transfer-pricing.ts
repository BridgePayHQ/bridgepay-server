import {
  DEFAULT_SCHEDULE,
  type FeeBand,
  type PricingSchedule,
} from '../pricing/pricing-schedule';

/**
 * What sending money costs, worked out from a fee schedule: the one in force
 * in the database (PricingService, edited on the admin dashboard's Pricing
 * page), or the code defaults in tests. One set of rules for both apps:
 * personal banking (FeeService, which collects the BridgePay part) and
 * business banking (merchant transfers and settlement payouts, which take
 * the whole fee from the purpose). All figures are kobo.
 *
 * Interbank: the bank partner's fee and VAT on it (an estimate of SafeHaven's
 * charge, by amount) plus BridgePay's fee (by the sender's tier and amount).
 * A personal user's tier is their KYC tier; a business's is its account's
 * KYC level at SafeHaven (1–3).
 *
 * BridgePay to BridgePay (book to book): free up to a limit, then a flat fee;
 * no bank partner fee and no VAT.
 */

export enum TransferPricingTier {
  TIER_1 = 'tier_1',
  TIER_2 = 'tier_2',
  TIER_3 = 'tier_3',
}

export interface TransferFeeBreakdown {
  /** Null for a BridgePay-to-BridgePay transfer, which has no tiers. */
  tier: TransferPricingTier | null;
  internal: boolean;
  bank_fee_kobo: number;
  vat_kobo: number;
  bridgepay_fee_kobo: number;
  total_kobo: number;
  /**
   * Money received only: the fee is the bank partner's own charge as SafeHaven
   * reported it (BridgePay takes nothing from inflows), so the fee sweep counts
   * none of it as BridgePay's. Absent on gifts booked before this pricing.
   */
  charged_by_bank?: boolean;
  /** The pricing version it was priced under (absent before versions existed). */
  pricing_version?: number;
}

function inBand<T extends { up_to_kobo: number | null }>(
  bands: T[],
  amountKobo: number,
): T {
  return (
    bands.find((b) => b.up_to_kobo === null || amountKobo <= b.up_to_kobo) ??
    bands[bands.length - 1]
  );
}

/** A KYC level (1–3) as a pricing tier; unknown or out of range → nearest. */
export function pricingTierForLevel(
  level: number | null | undefined,
): TransferPricingTier {
  if (level !== null && level !== undefined && level >= 3)
    return TransferPricingTier.TIER_3;
  if (level === 2) return TransferPricingTier.TIER_2;
  return TransferPricingTier.TIER_1;
}

/**
 * BridgePay's own fee (its revenue) on an interbank transfer. A tier whose
 * bands end below the amount uses Tier 3's bands for it.
 */
export function bridgepayInterbankFeeKobo(
  tier: TransferPricingTier,
  amountKobo: number,
  schedule: PricingSchedule = DEFAULT_SCHEDULE,
): number {
  const fees = schedule.interbank_bridgepay_fee;
  const own: FeeBand[] = fees[tier];
  const top = own[own.length - 1]?.up_to_kobo ?? null;
  const rows = top !== null && amountKobo > top ? fees.tier_3 : own;
  return inBand(rows, amountKobo).fee_kobo;
}

/** BridgePay to BridgePay: free up to the allowance, then a flat fee. */
export function bookTransferFeeKobo(
  amountKobo: number,
  schedule: PricingSchedule = DEFAULT_SCHEDULE,
): number {
  const book = schedule.book_transfer;
  return amountKobo > book.free_up_to_kobo ? book.fee_kobo : 0;
}

/** The bank partner's fee and VAT on a transfer to another bank (an estimate). */
export function bankChargeEstimate(
  amountKobo: number,
  schedule: PricingSchedule = DEFAULT_SCHEDULE,
): { fee_kobo: number; vat_kobo: number } {
  const band = inBand(schedule.bank_charge_estimate, amountKobo);
  return { fee_kobo: band.fee_kobo, vat_kobo: band.vat_kobo };
}

/**
 * The stamp duty SafeHaven is expected to take on a transfer, from the
 * schedule's `stamp_duty` (₦50 from ₦10,000 by default): only to another
 * bank, never BridgePay to BridgePay. An estimate for display: it is not part
 * of `priceTransfer`'s fee, and what SafeHaven actually took is read from its
 * answer (safehaven_charges on the withdrawal).
 */
export function stampDutyEstimateKobo(
  amountKobo: number,
  schedule: PricingSchedule = DEFAULT_SCHEDULE,
  options: { internal?: boolean } = {},
): number {
  if (options.internal) return 0;
  const { from_kobo, fee_kobo } = schedule.stamp_duty;
  return amountKobo >= from_kobo ? fee_kobo : 0;
}

export function priceTransfer(
  amountKobo: number,
  options: { internal: boolean; tier: TransferPricingTier },
  schedule: PricingSchedule = DEFAULT_SCHEDULE,
): TransferFeeBreakdown {
  if (options.internal) {
    const fee = bookTransferFeeKobo(amountKobo, schedule);
    return {
      tier: null,
      internal: true,
      bank_fee_kobo: 0,
      vat_kobo: 0,
      bridgepay_fee_kobo: fee,
      total_kobo: fee,
    };
  }

  const bank = bankChargeEstimate(amountKobo, schedule);
  const bridgepay = bridgepayInterbankFeeKobo(
    options.tier,
    amountKobo,
    schedule,
  );
  return {
    tier: options.tier,
    internal: false,
    bank_fee_kobo: bank.fee_kobo,
    vat_kobo: bank.vat_kobo,
    bridgepay_fee_kobo: bridgepay,
    total_kobo: bank.fee_kobo + bank.vat_kobo + bridgepay,
  };
}

/**
 * The donor's fee on a gift from the BridgePay app to an organisation: a
 * rate of the gift up to a cap, all of it BridgePay's. The organisation gets
 * the whole gift.
 */
export function giftFeeKobo(
  amountKobo: number,
  schedule: PricingSchedule = DEFAULT_SCHEDULE,
): number {
  if (amountKobo <= 0) return 0;
  const { rate_bps, cap_kobo } = schedule.gift;
  return Math.min(cap_kobo, Math.round((amountKobo * rate_bps) / 10_000));
}
