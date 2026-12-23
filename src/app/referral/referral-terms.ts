import { TierLevel } from '../master/kyc/schemas/tier.schema';
import type { PricingSchedule } from '../pricing/pricing-schedule';

/**
 * Referral commission, from BridgePay's pricing sheet ("REFERRAL COMMISSION
 * SHEET"): a share of BridgePay's fee on the referred account's interbank
 * transfers, for referred individual and business accounts alike, and on
 * a referred person's payment assistance (a completed payment request's
 * service fee): "Commission applies for all interbank transfers and payment
 * assistance".
 *
 * - The rates and months are the Pricing page's `referral` section (the
 *   sheet of 15 Dec 2026: 10% for months 1–12, then 5% until month 24),
 *   fixed on a referral when it starts (the referee's first transfer). A
 *   price change applies to new referrals only.
 * - Only while the referred user is Tier 2 or 3 ("COMMISSION system only
 *   triggers for tier 2 and 3 users").
 *
 * Referrals started before then keep the terms they started on: 10% for 6
 * months, then 5% until 12 (their dates are already stored).
 */
export const HOT_RATE = 0.1;
export const LOYALTY_RATE = 0.05;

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

/** A new referral's terms, fixed from the schedule in force when it starts. */
export function referralTerms(
  activatedAt: Date,
  terms: PricingSchedule['referral'],
): {
  step_down_at: Date;
  expires_at: Date;
  first_rate: number;
  second_rate: number;
} {
  return {
    step_down_at: addMonths(activatedAt, terms.first_months),
    expires_at: addMonths(activatedAt, terms.ends_after_months),
    first_rate: terms.first_rate_bps / 10_000,
    second_rate: terms.second_rate_bps / 10_000,
  };
}
