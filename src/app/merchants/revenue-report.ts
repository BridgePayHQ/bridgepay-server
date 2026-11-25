/**
 * BridgePay's fee income, as it reaches the revenue account: what the
 * admin revenue page shows. The figures are gathered by
 * RevenueReportService.
 *
 * "Collected" always means a sweep SafeHaven completed: money that is in
 * the revenue account, with a reference to find it on the statement.
 */
export type RevenueSource = 'customer' | 'business';

/** Money collected into the revenue account over one period. */
export interface RevenuePeriod {
  /** Fees on customers' transfers (one sweep per transfer). */
  customer_kobo: number;
  customer_count: number;
  /** Fees swept from organisations' accounts (the 02:00 run). */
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

export interface RevenueCollection {
  source: RevenueSource;
  /** SafeHaven's payment reference: search the statement for this. */
  reference: string;
  amount_kobo: number;
  status: string;
  /** Organisation name; null for a customer's transfer fee. */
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
    /** Sweeps with no definite answer from SafeHaven: a person checks them. */
    needs_review_count: number;
  };
  businesses: RevenueBusinessRow[];
  /** Newest first. */
  recent: RevenueCollection[];
}

export function emptyPeriod(): RevenuePeriod {
  return {
    customer_kobo: 0,
    customer_count: 0,
    business_kobo: 0,
    business_count: 0,
    total_kobo: 0,
  };
}
