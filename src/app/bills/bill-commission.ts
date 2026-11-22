import type { VasCommission } from '@common/http/safehaven/resources/vas/vas.resource';

/**
 * How a bill's commission is shared between the customer (cashback) and
 * BridgePay. Kept in the `bill_commission_split` setting:
 *
 *   { enabled: false, customer_share: 0.5,
 *     overrides: { "airtime": 0.4, "airtime:MTN": 0.3 } }
 *
 * `customer_share` is the customer's part of the commission (0–1); the rest
 * is BridgePay's. Overrides are by bill type, or bill type and provider
 * identifier (the more specific one wins). Off until an admin turns it on.
 */
export interface BillCommissionSplit {
  enabled: boolean;
  customer_share: number;
  overrides: Record<string, number>;
}

export const BILL_COMMISSION_SPLIT_KEY = 'bill_commission_split';

export const DEFAULT_BILL_COMMISSION_SPLIT: BillCommissionSplit = {
  enabled: false,
  customer_share: 0.5,
  overrides: {},
};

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
  return { enabled: v.enabled === true, customer_share: share, overrides };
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
  const cashbackKobo = Math.floor(c * clampShare(customerShare, 0));
  return { cashbackKobo, bridgepayKobo: c - cashbackKobo };
}
