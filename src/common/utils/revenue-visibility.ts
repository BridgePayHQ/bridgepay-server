import { REVENUE_ROLES, UserRole } from '@common/enums/roles.enum';

/**
 * BridgePay's revenue (its fees, its share of bill commissions, net revenue,
 * commissions paid) is for Super Admins, Admins and Finance Analysts only.
 * Other staff who may open the same lists (Customer Support) get it as null.
 */
export function canSeeRevenue(roles: UserRole[] | undefined): boolean {
  return (roles ?? []).some((r) => REVENUE_ROLES.includes(r));
}

/** What a bill payment's meta says about BridgePay's commission. */
const BILL_REVENUE_META = [
  'bill_bridgepay_share_kobo',
  'provider_commission',
  'provider_commission_kobo',
  'provider_debited_kobo',
  'provider_amounts',
] as const;

/** A transaction without BridgePay's commission on it (bills); others are unchanged. */
export function withoutBillRevenue<T extends { meta?: unknown }>(tx: T): T {
  if (!tx.meta || typeof tx.meta !== 'object') return tx;
  const meta = { ...(tx.meta as Record<string, unknown>) };
  for (const key of BILL_REVENUE_META) delete meta[key];
  return { ...tx, meta };
}
