import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';
import mongoosePaginate from 'mongoose-paginate-v2';
import { WHOLE_KOBO } from '../../merchants/schemas/whole-kobo';
import type { FeeCollectionEvent } from './fee-collection.schema';

export type FeeRefundDocument = HydratedDocument<FeeRefund>;

export enum FeeRefundStatus {
  /** Asked for by Finance; waiting for an Admin or Super Admin. */
  REQUESTED = 'requested',
  REJECTED = 'rejected',
  /** Approved; the transfer from the revenue account was asked for. */
  PROCESSING = 'processing',
  COMPLETED = 'completed',
  /** SafeHaven refused it: nothing moved. An Admin may retry. */
  FAILED = 'failed',
  /** No clear answer from SafeHaven: asked about again hourly. */
  NEEDS_REVIEW = 'needs_review',
}

/**
 * Giving back BridgePay's fee (or bill commission share) on a payment that
 * was reversed AFTER the nightly collection had taken the fee. A Finance
 * Manager (or Admin) requests it; an Admin or Super Admin who did not
 * request it approves or rejects it. On approval the fee is sent from the
 * revenue account to the customer's account, and on SafeHaven's
 * confirmation a "Fee refund" row (status REFUNDED) is written. Every step
 * is in `events`.
 */
@Schema({
  timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' },
  collection: 'fee_refunds',
})
export class FeeRefund {
  @Prop({ required: true, index: true })
  user_id: string;

  @Prop({ required: true })
  transaction_id: string;

  @Prop({ required: true })
  transaction_reference: string;

  /** 'transfer' (BridgePay fee) or 'bill' (BridgePay's commission share). */
  @Prop({ required: true })
  source: string;

  @Prop({ required: true, validate: WHOLE_KOBO })
  amount_kobo: number;

  @Prop({
    type: String,
    enum: Object.values(FeeRefundStatus),
    default: FeeRefundStatus.REQUESTED,
    index: true,
  })
  status: FeeRefundStatus;

  /**
   * True while the request may still pay out; unset once rejected. At
   * most one such request per transaction (partial unique index).
   */
  @Prop({ type: Boolean, default: true })
  active: boolean | null;

  @Prop({ required: true })
  requested_by: string;

  @Prop({ type: String, default: null })
  request_note: string | null;

  @Prop({ type: String, default: null })
  decided_by: string | null;

  @Prop({ type: Date, default: null })
  decided_at: Date | null;

  @Prop({ type: String, default: null })
  decision_note: string | null;

  /** BPT-FRF-<ulid>: SafeHaven's paymentReference for the current attempt (the webhook skips it). */
  @Prop({ type: String, default: null })
  reference: string | null;

  @Prop({ type: [String], default: [] })
  previous_references: string[];

  @Prop({ default: 0 })
  attempts: number;

  @Prop({ type: String, default: null })
  provider_session_id: string | null;

  @Prop({ type: String, default: null })
  failure_reason: string | null;

  @Prop({ type: Date, default: null })
  last_sent_at: Date | null;

  @Prop({ type: Date, default: null })
  completed_at: Date | null;

  /** The "Fee refund" row in the customer's history. */
  @Prop({ type: String, default: null })
  history_transaction_id: string | null;

  @Prop({ type: [Object], default: [] })
  events: FeeCollectionEvent[];

  created_at: Date;
  updated_at: Date;
}

export const FeeRefundSchema = SchemaFactory.createForClass(FeeRefund);
FeeRefundSchema.plugin(mongoosePaginate);
FeeRefundSchema.index(
  { transaction_id: 1 },
  {
    unique: true,
    partialFilterExpression: { active: true },
    name: 'one_open_refund_per_transaction',
  },
);
FeeRefundSchema.index(
  { reference: 1 },
  {
    unique: true,
    partialFilterExpression: { reference: { $type: 'string' } },
    name: 'unique_reference',
  },
);
FeeRefundSchema.index({ created_at: -1 });
