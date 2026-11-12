import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';
import mongoosePaginate from 'mongoose-paginate-v2';
import { WHOLE_KOBO } from '../../merchants/schemas/whole-kobo';
import { FeeSweepStatus } from '../../merchants/schemas/merchant-fee-sweep.schema';

export type ConsumerFeeSweepDocument = HydratedDocument<ConsumerFeeSweep>;

export { FeeSweepStatus as ConsumerFeeSweepStatus };

/** Sweeps that took, or may have taken, money: they count as swept. */
export const CONSUMER_FEE_SWEEP_TAKEN = [
  FeeSweepStatus.PENDING,
  FeeSweepStatus.PROCESSING,
  FeeSweepStatus.COMPLETED,
  FeeSweepStatus.NEEDS_REVIEW,
];

/**
 * One move of the BridgePay fee on a consumer transfer out of the user's
 * SafeHaven sub-account into BridgePay's revenue account (P0.7). One record
 * per transfer (`source_reference` is unique), recorded before the sweep is
 * requested so money never moves without a record. A refused attempt is
 * FAILED and retried with a fresh `reference`; until a sweep takes it, the
 * fee counts as "unswept" in the savings ledger rule. Copies
 * MerchantFeeSweep.
 */
@Schema({
  timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' },
  collection: 'fee_sweeps',
})
export class ConsumerFeeSweep {
  @Prop({ required: true, index: true })
  user_id: string;

  /** The transfer the fee was charged on (its BPT-DR-… reference). */
  @Prop({ required: true, unique: true })
  source_reference: string;

  @Prop({ required: true })
  transaction_id: string;

  /**
   * BPT-SWP-<ulid>: SafeHaven's paymentReference for the current attempt
   * (the SafeHaven webhook skips this prefix). Changes on each retry.
   */
  @Prop({ required: true, unique: true })
  reference: string;

  /** Earlier attempts' references, oldest first. */
  @Prop({ type: [String], default: [] })
  previous_references: string[];

  @Prop({ required: true, validate: WHOLE_KOBO })
  amount_kobo: number;

  @Prop({
    type: String,
    enum: Object.values(FeeSweepStatus),
    default: FeeSweepStatus.PENDING,
    index: true,
  })
  status: FeeSweepStatus;

  @Prop({ default: 1 })
  attempts: number;

  /** When a FAILED sweep may be tried again. */
  @Prop({ type: Date, default: null })
  next_attempt_at: Date | null;

  @Prop({ type: String, default: null })
  provider_session_id: string | null;

  @Prop({ type: String, default: null })
  failure_reason: string | null;

  /** When the current attempt's transfer request was sent. */
  @Prop({ type: Date, default: null })
  last_sent_at: Date | null;

  @Prop({ default: 0 })
  status_checks: number;

  @Prop({ type: Date, default: null })
  completed_at: Date | null;

  /**
   * When this completed sweep was taken off the wallet's owed_kobo and
   * master_balance (WalletLedgerService.settleSweep). Set once.
   */
  @Prop({ type: Date, default: null })
  ledger_settled_at: Date | null;

  created_at: Date;
  updated_at: Date;
}

export const ConsumerFeeSweepSchema =
  SchemaFactory.createForClass(ConsumerFeeSweep);
ConsumerFeeSweepSchema.plugin(mongoosePaginate);
ConsumerFeeSweepSchema.index({ status: 1, next_attempt_at: 1 });
