import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';
import mongoosePaginate from 'mongoose-paginate-v2';
import { WHOLE_KOBO } from '../../merchants/schemas/whole-kobo';
import { FeeSweepStatus } from '../../merchants/schemas/merchant-fee-sweep.schema';

export type FeeCollectionDocument = HydratedDocument<FeeCollection>;

export enum FeeCollectionTrigger {
  /** The 1:00 am run. */
  NIGHTLY = 'nightly',
  /** An operator's "Collect now" (everyone or one user). */
  MANUAL = 'manual',
}

/** Something that happened to a collection, for the audit trail. */
export class FeeCollectionEvent {
  at: Date;
  action: string;
  /** The staff member who did it; null for the system. */
  by: string | null;
  note: string | null;
}

/**
 * One move of a customer's owed BridgePay fees from their SafeHaven
 * sub-account to the revenue account: everything owed on transactions
 * COMPLETED when the run started, in one transfer. Its lines are the
 * ConsumerFeeSweep records with this `collection_id` (which transaction,
 * how much). Recorded, with its lines, before the transfer is requested.
 * A refusal is FAILED and retried the same day with a fresh `reference`;
 * an unclear answer is NEEDS_REVIEW and asked about again hourly.
 */
@Schema({
  timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' },
  collection: 'fee_collections',
})
export class FeeCollection {
  @Prop({ required: true, index: true })
  user_id: string;

  /** BPT-SWP-<ulid>: SafeHaven's paymentReference for the current attempt (the webhook skips it). */
  @Prop({ required: true, unique: true })
  reference: string;

  @Prop({ type: [String], default: [] })
  previous_references: string[];

  @Prop({ required: true, validate: WHOLE_KOBO })
  amount_kobo: number;

  /** How many transactions' fees this moves. */
  @Prop({ required: true })
  item_count: number;

  /** Fee on transfers / gifts, and BridgePay's share of bill commission. */
  @Prop({ default: 0 })
  fees_kobo: number;

  @Prop({ default: 0 })
  bills_kobo: number;

  @Prop({
    type: String,
    enum: Object.values(FeeCollectionTrigger),
    required: true,
  })
  trigger: FeeCollectionTrigger;

  /** Staff member who asked for a manual collection. */
  @Prop({ type: String, default: null })
  triggered_by: string | null;

  @Prop({
    type: String,
    enum: Object.values(FeeSweepStatus),
    default: FeeSweepStatus.PENDING,
    index: true,
  })
  status: FeeSweepStatus;

  @Prop({ default: 1 })
  attempts: number;

  @Prop({ type: Date, default: null })
  next_attempt_at: Date | null;

  @Prop({ type: String, default: null })
  provider_session_id: string | null;

  @Prop({ type: String, default: null })
  failure_reason: string | null;

  @Prop({ type: Date, default: null })
  last_sent_at: Date | null;

  @Prop({ default: 0 })
  status_checks: number;

  @Prop({ type: Date, default: null })
  completed_at: Date | null;

  /** When the amount came off the wallet's owed_kobo and master_balance. Set once. */
  @Prop({ type: Date, default: null })
  ledger_settled_at: Date | null;

  @Prop({ type: [Object], default: [] })
  events: FeeCollectionEvent[];

  created_at: Date;
  updated_at: Date;
}

export const FeeCollectionSchema = SchemaFactory.createForClass(FeeCollection);
FeeCollectionSchema.plugin(mongoosePaginate);
FeeCollectionSchema.index({ status: 1, next_attempt_at: 1 });
FeeCollectionSchema.index({ created_at: -1 });
