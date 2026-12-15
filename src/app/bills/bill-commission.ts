import type { VasCommission } from '@common/http/safehaven/resources/vas/vas.resource';
import type { PricingSchedule } from '../pricing/pricing-schedule';

/**
 * How a bill's commission is shared between the customer (cashback) and
 * BridgePay. Kept in the `bill_commission_split` setting:
 *
 *   { enabled: true, customer_share: 0.5,
 *     overrides: { "airtime": 0.4, "airtime:MTN": 0.3 },
 *     expected_rates: { "airtime": 3 } }
 *
 * `customer_share` is the customer's part of the commission (0–1); the rest
 * is BridgePay's. Overrides are by bill type, or bill type and provider
 * identifier (the more specific one wins). `expected_rates` (percent) is the
 * commission the pricing sheet expects, used only to estimate the cashback
 * on the confirm screen when SafeHaven publishes no terms; the payment
 * itself always splits what SafeHaven actually took.
 */
export interface BillCommissionSplit {
  enabled: boolean;
  customer_share: number;
  overrides: Record<string, number>;
  expected_rates: Record<string, number>;
}

export const BILL_COMMISSION_SPLIT_KEY = 'bill_commission_split';

/**
 * The pricing sheet ("Other product line", Bill Payment): commission from
 * the bank, then the customer's part of it.
 *   Airtime, Data: 3%, 2% to the customer (2/3), 1% BridgePay.
 *   Cable TV: 1.5%, 0.8% to the customer (8/15), 0.7% BridgePay.
 *   Electricity: 0.8–1.3%, half to the customer, half BridgePay.
 */
export const DEFAULT_BILL_COMMISSION_SPLIT: BillCommissionSplit = {
  enabled: true,
  customer_share: 0.5,
  overrides: { airtime: 2 / 3, data: 2 / 3, cable: 8 / 15, electricity: 0.5 },
  expected_rates: { airtime: 3, data: 3, cable: 1.5, electricity: 0.8 },
};

/**
 * True for the placeholder first shipped (off, half, nothing else), which
 * start-up replaces with the pricing sheet. Mongoose drops empty objects,
 * so it was stored without its empty `overrides`.
 */
export function isPlaceholderSplit(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false;
  const v = value as Record<string, unknown>;
  const empty = (o: unknown) => o == null || (typeof o === 'object' && Object.keys(o).length === 0);
  return (
    v.enabled === false &&
    v.customer_share === 0.5 &&
    empty(v.overrides) &&
    empty(v.expected_rates) &&
    Object.keys(v).every((k) => ['enabled', 'customer_share', 'overrides', 'expected_rates'].includes(k))
  );
}

/**
 * The cashback a customer gets on a bill, as a percent of its face value,
 * for showing before they pay ("2% cashback"). From SafeHaven's published
 * percentage, else the pricing sheet's expected rate. 0 while off.
 */
export function cashbackPercent(
  split: BillCommissionSplit,
  billType: string,
  identifier: string | null | undefined,
  terms: VasCommission | null | undefined,
): number {
  if (!split.enabled) return 0;
  const published = Number(terms?.percentageAmount ?? 0);
  const rate =
    Number.isFinite(published) && published > 0
      ? Math.min(published, 50)
      : (split.expected_rates[billType.toLowerCase()] ?? 0);
  return Math.round(rate * customerShareFor(split, billType, identifier) * 100) / 100;
}

const clampShare = (n: unknown, fallback: number) =>
  typeof n === 'number' && Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : fallback;

/** The setting's value, with anything missing or out of range made safe. */
export function readSplit(value: unknown): BillCommissionSplit {
  const v = (value ?? {}) as Partial<BillCommissionSplit>;
  const share = clampShare(v.customer_share, DEFAULT_BILL_COMMISSION_SPLIT.customer_share);
  const overrides: Record<string, number> = {};
  for (const [k, n] of Object.entries(v.overrides ?? {})) {
    if (typeof n === 'number' && Number.isFinite(n)) overrides[k.toLowerCase()] = clampShare(n, share);
  }
  const expected_rates: Record<string, number> = {};
  for (const [k, n] of Object.entries(v.expected_rates ?? {})) {
    // A percent of the bill; never more than half of it.
    if (typeof n === 'number' && Number.isFinite(n) && n > 0) expected_rates[k.toLowerCase()] = Math.min(n, 50);
  }
  return { enabled: v.enabled === true, customer_share: share, overrides, expected_rates };
}

/** The pricing sheet's expected commission on a bill, in kobo; 0 if none. */
export function expectedCommission(split: BillCommissionSplit, billType: string, faceKobo: number): number {
  const percent = split.expected_rates[billType.toLowerCase()] ?? 0;
  return Math.floor((faceKobo * percent) / 100);
}

/** The customer's share for a bill type and provider identifier. */
export function customerShareFor(
  split: BillCommissionSplit,
  billType: string,
  identifier?: string | null,
): number {
  const type = billType.toLowerCase();
  const id = identifier?.toLowerCase();
  if (id && split.overrides[`${type}:${id}`] !== undefined) return split.overrides[`${type}:${id}`];
  if (split.overrides[type] !== undefined) return split.overrides[type];
  return split.customer_share;
}

/**
 * The commission SafeHaven's published terms give on a bill, in kobo:
 * percentage of the face value plus any flat amount, within the caps.
 * SafeHaven doesn't document units; flat amounts and caps are read as naira.
 */
export function commissionFromTerms(faceKobo: number, terms: VasCommission | null | undefined): number {
  if (!terms) return 0;
  const percent = Number(terms.percentageAmount ?? 0);
  const flatKobo = Math.round(Number(terms.flatAmount ?? 0) * 100);
  let kobo = Math.round((faceKobo * (Number.isFinite(percent) ? percent : 0)) / 100) +
    (Number.isFinite(flatKobo) ? flatKobo : 0);
  const min = terms.minCap == null ? null : Math.round(Number(terms.minCap) * 100);
  const max = terms.maxCap == null ? null : Math.round(Number(terms.maxCap) * 100);
  if (min !== null && Number.isFinite(min) && kobo > 0) kobo = Math.max(kobo, min);
  if (max !== null && Number.isFinite(max)) kobo = Math.min(kobo, max);
  // Never more than half the bill: anything bigger is a figure we misread.
  return Math.max(0, Math.min(kobo, Math.floor(faceKobo / 2)));
}

/**
 * Shares a commission. The customer's cashback is rounded down, so
 * BridgePay's part plus the cashback is always exactly the commission and
 * the customer never pays more than the face value.
 */
export function splitCommission(
  commissionKobo: number,
  customerShare: number,
): { cashbackKobo: number; bridgepayKobo: number } {
  const c = Math.max(0, Math.round(commissionKobo));
  // The epsilon keeps 150 × 2/3 at 100, not 99.999….
  const cashbackKobo = Math.floor(c * clampShare(customerShare, 0) + 1e-9);
  return { cashbackKobo, bridgepayKobo: c - cashbackKobo };
}

/**
 * The split from the fee schedule (the Pricing page's Bills section), which
 * replaced the `bill_commission_split` setting on 15 Dec 2026. Off while
 * bills are marked coming soon or cashback is switched off.
 */
export function splitFromSchedule(bills: PricingSchedule['bills']): BillCommissionSplit {
  const overrides: Record<string, number> = {};
  const expected_rates: Record<string, number> = {};
  for (const [type, c] of Object.entries(bills.categories)) {
    overrides[type] = c.customer_share_bps / 10_000;
    if (c.expected_commission_bps > 0) expected_rates[type] = c.expected_commission_bps / 100;
  }
  for (const [key, bps] of Object.entries(bills.provider_overrides ?? {})) {
    overrides[key.toLowerCase()] = bps / 10_000;
  }
  return readSplit({
    enabled: bills.status === 'active' && bills.cashback_enabled,
    customer_share: bills.default_customer_share_bps / 10_000,
    overrides,
    expected_rates,
  });
}
