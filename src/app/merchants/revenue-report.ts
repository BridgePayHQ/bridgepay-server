/**
 * BridgePay's fee income, as it reaches the revenue account: what the
 * admin revenue page shows. The figures are gathered by
 * RevenueReportService.
 *
 * "Collected" always means a sweep SafeHaven completed: money that is in
 * the revenue account, with a reference to find it on the statement.
 */
export type RevenueSource = 'customer' | 'bill' | 'business';

/** Money collected into the revenue account over one period. */
export interface RevenuePeriod {
  /** Fees on customers' transfers (one sweep per transfer). */
  customer_kobo: number;
  customer_count: number;
  /** BridgePay's share of the commission on airtime, data and other bills. */
  bills_kobo: number;
  bills_count: number;
  /** Fees swept from organisations' accounts (MerchantFeeSweepService). */
  business_kobo: number;
  business_count: number;
  total_kobo: number;
}

export interface RevenueBusinessRow {
  id: string;
  name: string;
  /** Fees BridgePay earned from this organisation, ever. */
  earned_kobo: number;
  collected_kobo: number;
  /** Earned, still in the organisation's account. */
  waiting_kobo: number;
}

/** Commission on completed bills (airtime, data, cable TV, electricity), ever. */
export interface RevenueBills {
  /** Completed bills. */
  count: number;
  /** What SafeHaven left undebited: the whole commission. */
  commission_kobo: number;
  /** The customers' part of it, kept as cashback. */
  cashback_kobo: number;
  /** BridgePay's part of it. */
  bridgepay_kobo: number;
  /** BridgePay's part that has reached the revenue account. */
  collected_kobo: number;
  /** Completed bills whose commission SafeHaven's record never showed. */
  unrecorded_count: number;
}

export interface RevenueCollection {
  source: RevenueSource;
  /** SafeHaven's payment reference: search the statement for this. */
  reference: string;
  amount_kobo: number;
  status: string;
  /** Organisation name, or the bill ("Airtime · MTN"); null for a transfer fee. */
  name: string | null;
  at: string;
}

export interface RevenueReport {
  generated_at: string;
  /** Last four digits of the account the money lands in; null if unset. */
  revenue_account_last4: string | null;
  last_24h: RevenuePeriod;
  last_7d: RevenuePeriod;
  last_30d: RevenuePeriod;
  all_time: RevenuePeriod;
  waiting: {
    /** Organisations' earned fees not yet swept. */
    business_kobo: number;
    /** A sweep collects an organisation only from this amount upward. */
    business_minimum_kobo: number;
    /** Customer fee sweeps recorded but not completed yet. */
    customer_kobo: number;
    customer_count: number;
    /** Bill commission sweeps recorded but not completed yet. */
    bills_kobo: number;
    bills_count: number;
    /** Sweeps with no definite answer from SafeHaven: a person checks them. */
    needs_review_count: number;
  };
  bills: RevenueBills;
  businesses: RevenueBusinessRow[];
  /** Newest first. */
  recent: RevenueCollection[];
}

export function emptyPeriod(): RevenuePeriod {
  return {
    customer_kobo: 0,
    customer_count: 0,
    bills_kobo: 0,
    bills_count: 0,
    business_kobo: 0,
    business_count: 0,
    total_kobo: 0,
  };
}
