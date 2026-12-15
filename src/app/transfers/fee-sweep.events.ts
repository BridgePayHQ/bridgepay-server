/**
 * Fired once BridgePay's revenue on a customer's transaction is final (a
 * bill's commission share, a gift's fee), so ConsumerFeeSweepService moves
 * it to the revenue account at once instead of waiting for its backfill.
 */
export const FEE_COLLECTED_EVENT = 'fees.consumer.collected';

export interface FeeCollectedPayload {
  transaction_id: string;
}
