/**
 * What a merchant pays to send money, from BridgePay's pricing sheet
 * ("OUTFLOW - Interbank Transfer" and "Transfer BridgePay-to-BridgePay").
 * All figures are kobo.
 *
 * Interbank: the fee is the bank partner's fee, VAT on it (7.5%, rounded as
 * the sheet rounds it) and BridgePay's fee. Which row applies depends on the
 * organisation's tier, set by how many transfers it has sent this week, and
 * on the amount.
 *
 * BridgePay to BridgePay (book to book): free up to ₦1,000, then ₦5. There
 * is no bank partner fee and no VAT.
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
}

/** The sheet's "weekly volume count" bands, inclusive at the top. */
const TIER_1_MAX_WEEKLY = 100_000;
const TIER_2_MAX_WEEKLY = 500_000;

const NAIRA = 100;
const ONE_MILLION = 1_000_000 * NAIRA;

interface Row {
  /** Inclusive upper bound of the amount band; null = no upper bound. */
  upToKobo: number | null;
  bank: number;
  vat: number;
  bridgepay: number;
}

const ROWS: Record<TransferPricingTier, Row[]> = {
  [TransferPricingTier.TIER_1]: [
    { upToKobo: ONE_MILLION, bank: 1_000, vat: 75, bridgepay: 500 },
    // The sheet stops Tier 1 at ₦1M. Above that the Tier 2 "₦1M – Above"
    // row is the only one written down, so it applies here too.
    { upToKobo: null, bank: 1_500, vat: 113, bridgepay: 1_000 },
  ],
  [TransferPricingTier.TIER_2]: [
    { upToKobo: ONE_MILLION, bank: 1_000, vat: 75, bridgepay: 1_000 },
    { upToKobo: null, bank: 1_500, vat: 113, bridgepay: 1_000 },
  ],
  [TransferPricingTier.TIER_3]: [
    { upToKobo: 5_000 * NAIRA, bank: 1_000, vat: 75, bridgepay: 500 },
    { upToKobo: 10_000 * NAIRA, bank: 1_000, vat: 75, bridgepay: 1_000 },
    { upToKobo: null, bank: 1_000, vat: 75, bridgepay: 1_500 },
  ],
};

/** ₦1 – ₦1,000 is free between BridgePay accounts; above it, ₦5. */
const INTERNAL_FREE_UP_TO_KOBO = 1_000 * NAIRA;
const INTERNAL_FEE_KOBO = 500;

/**
 * The tier for an organisation that has already sent `sentThisWeek`
 * transfers this week; the one being priced is counted too.
 */
export function pricingTierFor(sentThisWeek: number): TransferPricingTier {
  const count = sentThisWeek + 1;
  if (count <= TIER_1_MAX_WEEKLY) return TransferPricingTier.TIER_1;
  if (count <= TIER_2_MAX_WEEKLY) return TransferPricingTier.TIER_2;
  return TransferPricingTier.TIER_3;
}

export function priceTransfer(
  amountKobo: number,
  options: { internal: boolean; sentThisWeek: number },
): TransferFeeBreakdown {
  if (options.internal) {
    const fee = amountKobo > INTERNAL_FREE_UP_TO_KOBO ? INTERNAL_FEE_KOBO : 0;
    return {
      tier: null,
      internal: true,
      bank_fee_kobo: 0,
      vat_kobo: 0,
      bridgepay_fee_kobo: fee,
      total_kobo: fee,
    };
  }

  const tier = pricingTierFor(options.sentThisWeek);
  const row =
    ROWS[tier].find((r) => r.upToKobo === null || amountKobo <= r.upToKobo) ??
    ROWS[tier][ROWS[tier].length - 1];
  return {
    tier,
    internal: false,
    bank_fee_kobo: row.bank,
    vat_kobo: row.vat,
    bridgepay_fee_kobo: row.bridgepay,
    total_kobo: row.bank + row.vat + row.bridgepay,
  };
}
