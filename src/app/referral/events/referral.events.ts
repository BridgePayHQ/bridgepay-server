export const ReferralEvents = {
  CODE_APPLIED: 'referral.code.applied',
  TRANSACTION_COMPLETED: 'referral.transaction.completed',
} as const;

export interface ReferralCodeAppliedPayload {
  new_user_id: string;
  referral_code: string;
}

export interface ReferralTransactionCompletedPayload {
  user_id: string;
  transaction_id: string;
  /** BridgePay net fee in naira (from FeeBreakdown.total_bridgepay). */
  bridgepay_fee_naira: number;
  amount_kobo: number;
}
