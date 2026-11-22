/**
 * SafeHaven's charge on money received from another bank (pricing sheet,
 * "Fund BridgePay Wallet With Bank Transfer"): ₦5 up to ₦1,000, 0.5% up to
 * ₦10,000, ₦50 above. An estimate for telling a customer how much to send;
 * the real charge always comes from SafeHaven's own answer.
 */
export const INFLOW_FLAT_FEE_NAIRA = 5;
export const INFLOW_FLAT_UP_TO_NAIRA = 1_000;
export const INFLOW_FEE_RATE = 0.005;
export const INFLOW_FEE_CAP_NAIRA = 50;

/** Naira, rounded up to the kobo so a customer never sends too little. */
export function inflowFeeNaira(amountNaira: number): number {
  if (!Number.isFinite(amountNaira) || amountNaira <= 0) return 0;
  if (amountNaira <= INFLOW_FLAT_UP_TO_NAIRA) return INFLOW_FLAT_FEE_NAIRA;
  const percentage = Math.ceil(amountNaira * INFLOW_FEE_RATE * 100) / 100;
  return Math.min(percentage, INFLOW_FEE_CAP_NAIRA);
}
