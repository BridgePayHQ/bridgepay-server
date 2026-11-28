import { TierLevel } from '../master/kyc/schemas/tier.schema';

/**
 * Referral commission, from BridgePay's pricing sheet ("REFERRAL COMMISSION
 * SHEET"): a share of BridgePay's fee on the referred account's interbank
 * transfers, for referred individual and business accounts alike.
 *
 * - 10% for the first 6 months after the referral starts (the referee's
 *   first transfer), then 5% until 12 months, then nothing.
 * - Only while the referred user is Tier 2 or 3 ("COMMISSION system only
 *   triggers for tier 2 and 3 users").
 *
 * These terms apply to every referral, including ones that started under
 * the earlier terms (12 + 12 months, 15% / 7% for institutions):
 * ReferralTermsMigration moves their dates on start-up.
 */
export const HOT_RATE = 0.1;
export const LOYALTY_RATE = 0.05;
export const STEP_DOWN_AFTER_MONTHS = 6;
export const EXPIRES_AFTER_MONTHS = 12;

const EARNING_TIERS = new Set<TierLevel>([
  TierLevel.TIER_2,
  TierLevel.TIER_3,
  TierLevel.BUSINESS_2,
  TierLevel.BUSINESS_3,
]);

/** Whether a referred user's transfers earn their referrer a commission. */
export function tierEarnsCommission(
  tier: TierLevel | null | undefined,
): boolean {
  return tier !== null && tier !== undefined && EARNING_TIERS.has(tier);
}

/** A business account's level at SafeHaven (1–3): Level 2 and 3 earn. */
export function levelEarnsCommission(
  level: number | null | undefined,
): boolean {
  return typeof level === 'number' && level >= 2;
}

/** A whole number of calendar months after `from` (UTC). */
export function addMonths(from: Date, months: number): Date {
  const d = new Date(from);
  d.setUTCMonth(d.getUTCMonth() + months);
  return d;
}

export function referralDates(activatedAt: Date): {
  step_down_at: Date;
  expires_at: Date;
} {
  return {
    step_down_at: addMonths(activatedAt, STEP_DOWN_AFTER_MONTHS),
    expires_at: addMonths(activatedAt, EXPIRES_AFTER_MONTHS),
  };
}
