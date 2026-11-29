/**
 * How much of BridgePay's fee income can leave one organisation's
 * sub-account. Two limits, and the sweep takes the smaller:
 *
 *  - earned: fees BridgePay earned on its own ledger (gift fees, and the
 *    BridgePay part of each completed transfer fee) less what earlier
 *    sweeps already took. Never more than BridgePay is owed, so a credit
 *    that reached the account without a webhook (the organisation's money,
 *    not yet on the ledger) is never taken.
 *  - spare: what SafeHaven says the account holds, less everything owed
 *    to the organisation (its purposes) and to transfers still on their
 *    way out. Never more than is really there.
 */
export interface SweepInputs {
  /** SafeHaven's balance for the sub-account, in kobo. */
  accountBalanceKobo: number;
  /** Σ purpose balances. */
  purposesKobo: number;
  /** Σ total debited of transfers that left a purpose but not the account yet. */
  inFlightKobo: number;
  /** Fees BridgePay earned from this organisation, ever. */
  earnedKobo: number;
  /** Σ earlier sweeps that took (or may have taken) money. */
  sweptKobo: number;
}

export function sweepableKobo(inputs: SweepInputs): number {
  const owed = inputs.earnedKobo - inputs.sweptKobo;
  const spare =
    inputs.accountBalanceKobo - inputs.purposesKobo - inputs.inFlightKobo;
  return Math.max(0, Math.min(owed, spare));
}

/**
 * The least a sweep moves: anything owed. There was a ₦1,000 minimum; it
 * left small organisations' fees in their accounts for months, where
 * nobody could trace them.
 */
export const MIN_SWEEP_KOBO = 1;

/**
 * The BridgePay part of one transfer's fee. Since the pricing sheet, the
 * fee breakdown says it; older payouts charged BridgePay's fee only.
 */
export function bridgepayShareOfFee(w: {
  fee_kobo: number;
  fee_breakdown?: { bridgepay_fee_kobo?: number } | null;
}): number {
  return w.fee_breakdown?.bridgepay_fee_kobo ?? w.fee_kobo;
}
