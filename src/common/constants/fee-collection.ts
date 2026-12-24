/**
 * BridgePay's fees are collected once a night: at 1:00 am Lagos time every
 * fee on a payment COMPLETED by then moves from the customer's (or
 * organisation's) SafeHaven sub-account to the revenue account. Until then
 * the fee is owed: held in the sub-account, never spendable, never shown.
 */
export const NIGHTLY_COLLECTION_CRON = '0 1 * * *';
export const COLLECTION_TIME_ZONE = 'Africa/Lagos';

const DAY_MS = 24 * 60 * 60 * 1_000;

/**
 * When the latest nightly collection was due. Lagos is UTC+1 all year (no
 * daylight saving), so 1:00 am in Lagos is always midnight UTC.
 */
export function lastNightlyRun(now = new Date()): Date {
  return new Date(Math.floor(now.getTime() / DAY_MS) * DAY_MS);
}

/**
 * Fired by an operator's "Collect now" for everyone, so the
 * organisations' fees (MerchantFeeSweepService) are collected too.
 */
export const REVENUE_COLLECT_NOW_EVENT = 'revenue.collect_now';
