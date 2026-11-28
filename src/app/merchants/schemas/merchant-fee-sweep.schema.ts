import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';
import { WHOLE_KOBO } from './whole-kobo';

export type MerchantFeeSweepDocument = HydratedDocument<MerchantFeeSweep>;

export enum FeeSweepStatus {
  /** Recorded; the transfer hasn't been requested yet. */
  PENDING = 'pending',
  /** SafeHaven accepted it and hasn't confirmed it yet. */
  PROCESSING = 'processing',
  COMPLETED = 'completed',
  /** Refused before any money moved; the fees stay to be swept again. */
  FAILED = 'failed',
  /** No definite answer: held (counted as swept) until operations settle it. */
  NEEDS_REVIEW = 'needs_review',
}

/**
 * One move of BridgePay's earned fees out of an organisation's SafeHaven
 * sub-account into BridgePay's revenue account. Recorded before the
 * transfer is requested, so money never moves without a record of it.
 */
@Schema({
  timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' },
  collection: 'merchant_fee_sweeps',
})
export class MerchantFeeSweep {
  @Prop({ required: true, index: true })
  merchant_id: string;

  /** BPS-<ulid>: SafeHaven's paymentReference. */
  @Prop({ required: true, unique: true })
  reference: string;

  @Prop({ required: true, validate: WHOLE_KOBO })
  amount_kobo: number;

  @Prop({
    type: String,
    enum: Object.values(FeeSweepStatus),
    default: FeeSweepStatus.PENDING,
    index: true,
  })
  status: FeeSweepStatus;

  /** What the organisation had earned BridgePay in fees when this was sized. */
  @Prop({ required: true, validate: WHOLE_KOBO })
  earned_kobo: number;

  /**
   * The transfer whose completion prompted this sweep (BPW-…), so the fee can
   * be traced from the transfer to the revenue account. Null for the daily
   * catch-up run and an operator's "sweep now".
   */
  @Prop({
    type: String,
    required: false,
    nullable: true,
    default: null,
    index: true,
  })
  source_reference: string | null;

  @Prop({ type: String, required: false, nullable: true, default: null })
  provider_session_id: string | null;

  @Prop({ type: String, required: false, nullable: true, default: null })
  failure_reason: string | null;

  @Prop({ default: 0 })
  status_checks: number;

  @Prop({ type: Date, required: false, nullable: true, default: null })
  completed_at: Date | null;

  created_at: Date;
  updated_at: Date;
}

export const MerchantFeeSweepSchema =
  SchemaFactory.createForClass(MerchantFeeSweep);
