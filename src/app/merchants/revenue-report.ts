/**
 * BridgePay's fee income, as it reaches the revenue account: what the
 * report holds and how the email reads. The figures are gathered by
 * RevenueReportService.
 *
 * "Collected" always means a sweep SafeHaven completed: money that is in
 * the revenue account, with a reference to find it on the statement.
 */
import { naira } from './ops-alerts';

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

const escapeHtml = (s: string) =>
  s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

const plural = (n: number, one: string, many: string) =>
  `${n} ${n === 1 ? one : many}`;

export interface RevenueEmail {
  subject: string;
  text: string;
  html: string;
}

/**
 * The email for a report. `weekly` leads with the last 7 days (the Monday
 * summary); otherwise with the last 24 hours.
 */
export function buildRevenueEmail(
  report: RevenueReport,
  options: { weekly: boolean; adminUrl?: string | null },
): RevenueEmail {
  const lead = options.weekly ? report.last_7d : report.last_24h;
  const span = options.weekly ? 'in the last 7 days' : 'in the last 24 hours';
  const account = report.revenue_account_last4
    ? `revenue account ending ${report.revenue_account_last4}`
    : 'revenue account';
  const subject = `BridgePay revenue: ${naira(lead.total_kobo)} collected ${span}`;

  const lines: string[] = [
    `${naira(lead.total_kobo)} reached the ${account} ${span}.`,
    '',
    `Customer transfer fees: ${naira(lead.customer_kobo)} (${plural(lead.customer_count, 'transfer', 'transfers')})`,
    `Business fees: ${naira(lead.business_kobo)} (${plural(lead.business_count, 'collection', 'collections')})`,
    '',
    `Last 7 days: ${naira(report.last_7d.total_kobo)}`,
    `Last 30 days: ${naira(report.last_30d.total_kobo)}`,
    `All time: ${naira(report.all_time.total_kobo)}`,
    '',
    `Earned from businesses, not collected yet: ${naira(report.waiting.business_kobo)} (a business is collected once it owes ${naira(report.waiting.business_minimum_kobo)})`,
  ];
  if (report.waiting.customer_count > 0) {
    lines.push(
      `Customer fees still being collected: ${naira(report.waiting.customer_kobo)} (${report.waiting.customer_count})`,
    );
  }
  if (report.waiting.needs_review_count > 0) {
    lines.push(
      `Needs a person: ${plural(report.waiting.needs_review_count, 'collection has', 'collections have')} no definite answer from SafeHaven.`,
    );
  }

  const since = Date.parse(report.generated_at) - (options.weekly ? 7 : 1) * 86_400_000;
  const businessCollections = report.recent.filter(
    (c) =>
      c.source === 'business' &&
      c.status === 'completed' &&
      Date.parse(c.at) >= since,
  );
  if (businessCollections.length > 0) {
    lines.push('', 'Business collections (search the statement for the reference):');
    for (const c of businessCollections) {
      lines.push(`- ${naira(c.amount_kobo)} from ${c.name ?? 'an organisation'} (${c.reference})`);
    }
  }

  const link = options.adminUrl
    ? `${options.adminUrl.replace(/\/+$/, '')}/revenue`
    : null;
  if (link) lines.push('', `Details: ${link}`);

  const text = lines.join('\n');
  const html =
    `<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:22px;color:#0e121b">` +
    lines
      .map((l) =>
        l === ''
          ? '<br>'
          : link && l === `Details: ${link}`
            ? `<p style="margin:0"><a href="${escapeHtml(link)}">Open the revenue page</a></p>`
            : `<p style="margin:0">${escapeHtml(l)}</p>`,
      )
      .join('') +
    `</div>`;
  return { subject, text, html };
}
