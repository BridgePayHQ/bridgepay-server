import { Logger } from '@nestjs/common';
import type { Model } from 'mongoose';
import { TransactionStatus } from '@common/schemas/status.schema';
import { koboToNaira } from '@common/utils/money.util';
import {
  TransactionMode,
  TransactionType,
  type Transaction,
  type TransactionDocument,
} from './schemas/transaction.schema';

const logger = new Logger('RefundRecord');

/** The refund row's reference: one per refunded payment. */
export const refundReference = (originalReference: string): string =>
  `RFD-${originalReference}`;

/** The fee refund row's reference: one per payment whose fee was refunded. */
export const feeRefundReference = (originalReference: string): string =>
  `RFD-FEE-${originalReference}`;

/** What a refund row copies from the payment it refunds. */
export type RefundedPayment = Pick<
  Transaction,
  'user_id' | 'reference' | 'type' | 'description' | 'meta'
> & { _id: unknown };

/**
 * Writes the history row for money a failed or reversed payment gave back
 * (type REFUND, CREDIT, status REFUNDED), once per payment: its reference
 * is unique. Display only: it moves no money (the hold's release or
 * SafeHaven's refund already did, and the balance follows SafeHaven), and
 * it is never counted as income. Never throws: the refund itself has
 * already happened, so a missing row is logged, not fatal.
 */
export async function recordRefund(
  transactionModel: Model<TransactionDocument>,
  original: RefundedPayment,
  refund: {
    amountKobo: number;
    reason: string;
    balanceKobo?: number | null;
    /** A refund of BridgePay's fee, paid from the revenue account (FeeRefundService). */
    fee?: boolean;
  },
): Promise<TransactionDocument | null> {
  if (!(refund.amountKobo > 0)) return null;
  const meta = (original.meta ?? {}) as Record<string, unknown>;
  const reference = refund.fee
    ? feeRefundReference(original.reference)
    : refundReference(original.reference);
  try {
    return await transactionModel.create({
      user_id: original.user_id,
      amount: refund.amountKobo,
      currency_code: 'NGN',
      description: refund.fee
        ? `Fee refund: ${original.description || 'payment'}`
        : `Refund: ${original.description || 'payment'}`,
      reference,
      type: TransactionType.REFUND,
      mode: TransactionMode.CREDIT,
      status: TransactionStatus.REFUNDED,
      ...(refund.balanceKobo != null && { balance: refund.balanceKobo }),
      meta: {
        refund_of: String(original._id),
        refund_of_reference: original.reference,
        refund_of_type: original.type,
        refund_reason: refund.reason.slice(0, 200),
        ...(refund.fee ? { fee_refund: true } : {}),
        amount_naira: koboToNaira(refund.amountKobo),
        // Shown as the row's name and logo: who the money was going to.
        sender_name: meta.recipient_name ?? null,
        sender_bank_name: meta.bank_name ?? null,
        recipient_name: meta.recipient_name ?? null,
        ...(meta.bill ? {
          refund_bill: true,
          bill_type: meta.bill_type ?? null,
          bill_label: meta.bill_label ?? null,
          provider_identifier: meta.provider_identifier ?? null,
          provider_logo_url: meta.provider_logo_url ?? null,
          customer_number: meta.customer_number ?? null,
        } : {}),
        ...(meta.donation ? { refund_gift: true } : {}),
      },
    });
  } catch (err) {
    if ((err as { code?: number })?.code === 11000) return null; // already recorded
    logger.error(`Could not record the refund of ${original.reference}`, err);
    return null;
  }
}
