export const ReferralEvents = {
  CODE_APPLIED: 'referral.code.applied',
  /** A referee's transfer completed: starts the referral's clock. Pays nothing. */
  TRANSACTION_COMPLETED: 'referral.transaction.completed',
  /** That transfer's fee reached the revenue account: the commission is paid. */
  FEE_COLLECTED: 'referral.fee.collected',
} as const;

export interface ReferralCodeAppliedPayload {
  new_user_id: string;
  referral_code: string;
}

export interface ReferralTransactionCompletedPayload {
  user_id: string;
  transaction_id: string;
  /**
   * BridgePay's fee in naira: the transfer's fee on TRANSACTION_COMPLETED,
   * the amount actually collected on FEE_COLLECTED.
   */
  bridgepay_fee_naira: number;
  amount_kobo: number;
}
