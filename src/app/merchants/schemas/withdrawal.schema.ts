import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';
import mongoosePaginate from 'mongoose-paginate-v2';
import type { TransferFeeBreakdown } from '../transfer-pricing';
import { WHOLE_KOBO } from './whole-kobo';

export type WithdrawalDocument = HydratedDocument<Withdrawal>;
export type WithdrawalQuoteDocument = HydratedDocument<WithdrawalQuote>;

/** LDG-11 — the same vocabulary the merchant app renders. */
export enum WithdrawalStatus {
  PENDING_APPROVAL = 'PENDING_APPROVAL',
  /** Record written, purpose not yet debited. Lives for milliseconds unless the process dies. */
  PENDING_DEBIT = 'PENDING_DEBIT',
  PROCESSING = 'PROCESSING',
  COMPLETED = 'COMPLETED',
  FAILED = 'FAILED',
  REVERSED = 'REVERSED',
  /** No definitive outcome within the policy window; a person resolves it (see `review_reason`). */
  NEEDS_REVIEW = 'NEEDS_REVIEW',
}

/**
 * A withdrawal that has not finished: money is, or may still be, on its way
 * out. While one is open its pocket can't be closed and its account can't
 * be deleted.
 */
export const OPEN_WITHDRAWAL_STATUSES = [
  WithdrawalStatus.PENDING_APPROVAL,
  WithdrawalStatus.PENDING_DEBIT,
  WithdrawalStatus.PROCESSING,
  WithdrawalStatus.NEEDS_REVIEW,
];

/**
 * Where a payout goes. SETTLEMENT: the organisation's verified settlement
 * account. TRANSFER: any other account. Both are open to every organisation
 * type.
 */
export enum WithdrawalKind {
  SETTLEMENT = 'settlement',
  TRANSFER = 'transfer',
}

/** SafeHaven's own charges on one transfer, in kobo (provider-outcome.ts). */
export interface WithdrawalSafeHavenCharges {
  fee_kobo: number;
  vat_kobo: number;
  stamp_duty_kobo: number;
}

/** Snapshot of where the money went, so history survives settlement changes. */
export interface WithdrawalBeneficiary {
  bank_name: string;
  bank_code: string;
  account_number: string;
  account_name: string;
}

/**
 * A payout from one purpose: to the organisation's verified settlement
 * account (NFR-27) or a transfer to another account. The
 * purpose is debited `total_debit_kobo` when the record is created and
 * refunded if the bank transfer fails.
 */
@Schema({
  timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' },
  collection: 'merchant_withdrawals',
})
export class Withdrawal {
  @Prop({ required: true, index: true })
  merchant_id: string;

  @Prop({ required: true, index: true })
  purpose_id: string;

  /** The staff member whose passcode confirmed it (MER-23). */
  @Prop({ required: true })
  initiated_by: string;

  @Prop({ required: true, validate: WHOLE_KOBO })
  amount_kobo: number;

  @Prop({ required: true, validate: WHOLE_KOBO })
  fee_kobo: number;

  /** amount + fee — what left the purpose. */
  @Prop({ required: true, validate: WHOLE_KOBO })
  total_debit_kobo: number;

  @Prop({
    type: String,
    enum: Object.values(WithdrawalStatus),
    required: true,
    index: true,
  })
  status: WithdrawalStatus;

  /** BPW-<ulid>; also SafeHaven's paymentReference so the webhook can find it. */
  @Prop({ required: true, unique: true, index: true })
  reference: string;

  /** SafeHaven transfer reference, once the transfer is accepted. */
  @Prop({ type: String, required: false, nullable: true, default: null })
  provider_reference: string | null;

  /** SafeHaven sessionId — what the transaction status query (TQS) is keyed by. */
  @Prop({ type: String, required: false, nullable: true, default: null })
  provider_session_id: string | null;

  /** When the purpose was actually debited; null on a record that never got that far. */
  @Prop({ type: Date, required: false, nullable: true, default: null })
  debited_at: Date | null;

  /** Recovery bookkeeping: how many status queries have run, and when the last did. */
  @Prop({ default: 0 })
  status_checks: number;

  @Prop({ type: Date, required: false, nullable: true, default: null })
  last_status_check_at: Date | null;

  /** Why this withdrawal is NEEDS_REVIEW, for the operations screen. */
  @Prop({ type: String, required: false, nullable: true, default: null })
  review_reason: string | null;

  @Prop({ type: Object, required: true })
  beneficiary: WithdrawalBeneficiary;

  /** Records written before this field existed are settlement withdrawals. */
  @Prop({
    type: String,
    enum: Object.values(WithdrawalKind),
    default: WithdrawalKind.SETTLEMENT,
    index: true,
  })
  kind: WithdrawalKind;

  /** The sender's note on a transfer; null on settlement withdrawals. */
  @Prop({ type: String, required: false, nullable: true, default: null })
  narration: string | null;

  /** How fee_kobo was made up (transfer-pricing.ts); absent on older records. */
  @Prop({ type: Object, required: false, default: null })
  fee_breakdown?: TransferFeeBreakdown | null;

  /**
   * What SafeHaven actually charged on this transfer (its fee, VAT on it and
   * stamp duty), read from its answer to the transfer request or a status
   * query, for the receipt. SafeHaven takes these from the sub-account
   * itself. Null until an answer carries them (and on older records).
   */
  @Prop({ type: Object, required: false, default: null })
  safehaven_charges: WithdrawalSafeHavenCharges | null;

  /** The client's X-Idempotency-Key: the same key never pays out twice (BKD-03). */
  @Prop({ required: true, unique: true, index: true })
  idempotency_key: string;

  /**
   * The quote this payout was confirmed from. Unique: a quote pays out at
   * most once, even if two confirmations race (absent on older records).
   */
  @Prop({ type: String, required: false })
  quote_id?: string;

  @Prop({ type: String, required: false, nullable: true, default: null })
  failure_reason: string | null;

  @Prop({ type: Date, required: false, nullable: true, default: null })
  completed_at: Date | null;

  created_at: Date;
  updated_at: Date;
}

export const WithdrawalSchema = SchemaFactory.createForClass(Withdrawal);
WithdrawalSchema.index({ merchant_id: 1, created_at: -1 });
WithdrawalSchema.index({ quote_id: 1 }, { unique: true, sparse: true });
WithdrawalSchema.plugin(mongoosePaginate);

/**
 * A priced, name-enquiry-confirmed withdrawal the staff member reviews
 * before entering their passcode (MER-18/19). Expires after ten minutes.
 */
@Schema({
  timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' },
  collection: 'merchant_withdrawal_quotes',
})
export class WithdrawalQuote {
  @Prop({ required: true, index: true })
  merchant_id: string;

  @Prop({ required: true })
  purpose_id: string;

  @Prop({ required: true })
  staff_id: string;

  @Prop({ required: true, validate: WHOLE_KOBO })
  amount_kobo: number;

  @Prop({ required: true, validate: WHOLE_KOBO })
  fee_kobo: number;

  @Prop({ required: true, validate: WHOLE_KOBO })
  total_debit_kobo: number;

  @Prop({ type: Object, required: true })
  beneficiary: WithdrawalBeneficiary;

  /** A quote can only be confirmed through the endpoint of its own kind. */
  @Prop({
    type: String,
    enum: Object.values(WithdrawalKind),
    default: WithdrawalKind.SETTLEMENT,
  })
  kind: WithdrawalKind;

  @Prop({ type: String, required: false, nullable: true, default: null })
  narration: string | null;

  /** How fee_kobo was made up (transfer-pricing.ts); absent on older records. */
  @Prop({ type: Object, required: false, default: null })
  fee_breakdown?: TransferFeeBreakdown | null;

  /** SafeHaven name-enquiry session confirming the beneficiary (MER-19). */
  @Prop({ type: String, required: false, nullable: true, default: null })
  name_enquiry_reference: string | null;

  @Prop({ default: false })
  used: boolean;

  /**
   * Set when the quote prices an approver's transfer request for approval:
   * confirming it approves that request (TransferRequestsService).
   */
  @Prop({ type: String, required: false, nullable: true, default: null })
  request_id?: string | null;

  /** TTL: MongoDB deletes the quote once this passes. */
  @Prop({ type: Date, required: true, expires: 0 })
  expires_at: Date;

  created_at: Date;
  updated_at: Date;
}

export const WithdrawalQuoteSchema =
  SchemaFactory.createForClass(WithdrawalQuote);
