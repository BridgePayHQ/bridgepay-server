/**
 * Fired (with emitAsync) by ConsumerCreditsService when a credit to a
 * customer's sub-account returns money for one of their bills. The bill's
 * status is checked with SafeHaven; once the credit is `confirmed` on the
 * SafeHaven statement the bill is marked REVERSED even if SafeHaven's bill
 * status says nothing, because the money is provably back. The listener
 * answers true when the bill ends up reversed or failed (the credit then
 * gets no separate history row).
 */
export const BILL_REVERSAL_CREDIT_EVENT = 'bills.reversal_credit';

export interface BillReversalCreditPayload {
  transaction_id: string;
  /** The credit's reference. */
  reference: string;
  amount_kobo: number;
  /** True once the credit was found on the SafeHaven statement. */
  confirmed: boolean;
}
