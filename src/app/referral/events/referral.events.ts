export const ReferralEvents = {
  CODE_APPLIED: 'referral.code.applied',
  /** A referee's transfer completed: starts the referral's clock. Pays nothing. */
  TRANSACTION_COMPLETED: 'referral.transaction.completed',
  /** That transfer's fee reached the revenue account: the commission is paid. */
  FEE_COLLECTED: 'referral.fee.collected',
  /**
   * A business's fees reached the revenue account: a fee sweep completed and
   * covered every fee it had earned before `covered_until`. Pays commission
   * on its transfers up to then, if someone referred it.
   */
  MERCHANT_FEES_COLLECTED: 'referral.merchant.fees.collected',
  /**
   * A referee's payment request (payment assistance) was completed: its
   * service fee is already in the payment-request revenue account, so this
   * starts the referral's clock (if not started) and pays the commission.
   */
  PAYMENT_REQUEST_COMPLETED: 'referral.payment_request.completed',
} as const;

/** What a commission is a share of: a transfer's fee, or a payment request's service fee. */
export type CommissionSource = 'transfer' | 'payment_request';

export interface MerchantFeesCollectedPayload {
  merchant_id: string;
  covered_until: Date;
}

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
  /** Absent = 'transfer'. For 'payment_request', transaction_id is the request's id. */
  source?: CommissionSource;
}
