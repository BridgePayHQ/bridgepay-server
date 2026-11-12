import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Model } from 'mongoose';
import mongoosePaginate from 'mongoose-paginate-v2';
import { WHOLE_KOBO } from '../../merchants/schemas/whole-kobo';

export type ConsumerPendingCreditDocument =
  HydratedDocument<ConsumerPendingCredit>;

export enum ConsumerCreditStatus {
  /** Announced by a webhook; not yet seen on the SafeHaven statement. */
  PENDING = 'pending',
  /** Seen on the statement and credited to the wallet. */
  CONFIRMED = 'confirmed',
  /** Never appeared on the statement within 24 hours: nothing was credited. */
  UNCONFIRMED = 'unconfirmed',
  /**
   * The statement line was already credited, under another claim or by the
   * transfer that sent it (a book transfer's `BPT-CR-` record): not credited
   * again.
   */
  DUPLICATE = 'duplicate',
  /**
   * A booking was interrupted (its transaction exists but never completed),
   * so whether the wallet was credited is unknown. Operations check it.
   */
  NEEDS_REVIEW = 'needs_review',
}

/** Statuses operations are alerted about. */
export const CONSUMER_CREDIT_OPEN_FOR_OPS: ConsumerCreditStatus[] = [
  ConsumerCreditStatus.UNCONFIRMED,
  ConsumerCreditStatus.NEEDS_REVIEW,
];

/**
 * A credit a SafeHaven webhook says reached a user's sub-account, kept
 * until the statement confirms it (merchants/credit-verification.ts, plan
 * P0.6). The webhook's figures are only a claim; the wallet is credited with
 * what SafeHaven's statement shows.
 */
@Schema({
  timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' },
  collection: 'consumer_pending_credits',
})
export class ConsumerPendingCredit {
  @Prop({ required: true, index: true })
  user_id: string;

  @Prop({ type: String, required: false, nullable: true, default: null })
  account_number: string | null;

  /** The transaction reference the credit is booked under (unique). */
  @Prop({ required: true })
  reference: string;

  /** sha256 of the webhook's idempotency key, copied to the transaction. */
  @Prop({ type: String, required: false, nullable: true, default: null })
  idempotency_key: string | null;

  /** The identifiers looked for on the statement. */
  @Prop({ type: String, required: false, nullable: true, default: null })
  payment_reference: string | null;

  @Prop({ type: String, required: false, nullable: true, default: null })
  session_id: string | null;

  /** SafeHaven's id for the transaction (webhook `data._id`). */
  @Prop({ type: String, required: false, nullable: true, default: null })
  safehaven_tx_id: string | null;

  /** What the webhook claimed (gross); logged against what SafeHaven shows. */
  @Prop({ required: true, validate: WHOLE_KOBO })
  claimed_amount_kobo: number;

  /** The webhook's SafeHaven charges, in naira as SafeHaven sends them. */
  @Prop({ type: Object, default: () => ({ fees: 0, vat: 0, stamp_duty: 0 }) })
  claimed_charges: { fees: number; vat: number; stamp_duty: number };

  @Prop({ type: String, required: false, nullable: true, default: null })
  narration: string | null;

  @Prop({ type: String, required: false, nullable: true, default: null })
  sender_name: string | null;

  @Prop({ type: String, required: false, nullable: true, default: null })
  sender_account_number: string | null;

  @Prop({ type: String, required: false, nullable: true, default: null })
  recipient_name: string | null;

  @Prop({ type: String, required: false, nullable: true, default: null })
  event_type: string | null;

  /** SafeHaven flagged it as money coming back (isReversed / reversalReference). */
  @Prop({ default: false })
  is_reversal: boolean;

  /**
   * Our own outgoing transfer this credit returns money for (a reversal:
   * same user, our reference or session id). It is credited only once that
   * transfer is COMPLETED; while it is held the credit waits, and once it
   * has FAILED (refunded by TransferSettlementService) it is dropped, so a
   * failed transfer is never paid back twice.
   */
  @Prop({ type: String, required: false, nullable: true, default: null })
  own_transfer_id: string | null;

  @Prop({
    type: String,
    enum: Object.values(ConsumerCreditStatus),
    default: ConsumerCreditStatus.PENDING,
    index: true,
  })
  status: ConsumerCreditStatus;

  @Prop({ default: 0 })
  attempts: number;

  @Prop({ type: Date, required: true, index: true })
  next_check_at: Date;

  @Prop({ type: String, required: false, nullable: true, default: null })
  last_error: string | null;

  /**
   * The statement line this credit was matched to. Unique: one line credits
   * the wallet once, however many webhooks (or forged ones) name it.
   */
  @Prop({ type: String, required: false, nullable: true, default: null })
  statement_entry_id: string | null;

  /** Gross amount from the statement. */
  @Prop({
    type: Number,
    required: false,
    nullable: true,
    default: null,
    validate: WHOLE_KOBO,
  })
  confirmed_amount_kobo: number | null;

  /** SafeHaven's fee on the credit; the wallet got amount − fee. */
  @Prop({
    type: Number,
    required: false,
    nullable: true,
    default: null,
    validate: WHOLE_KOBO,
  })
  confirmed_fee_kobo: number | null;

  @Prop({ type: Date, required: false, nullable: true, default: null })
  confirmed_at: Date | null;

  /** Our transaction that booked it. */
  @Prop({ type: String, required: false, nullable: true, default: null })
  transaction_id: string | null;

  created_at: Date;
  updated_at: Date;
}

export const ConsumerPendingCreditSchema = SchemaFactory.createForClass(
  ConsumerPendingCredit,
);
ConsumerPendingCreditSchema.plugin(mongoosePaginate);
// One claim per credit, however many times SafeHaven re-delivers it.
ConsumerPendingCreditSchema.index({ reference: 1 }, { unique: true });
ConsumerPendingCreditSchema.index(
  { statement_entry_id: 1 },
  {
    unique: true,
    partialFilterExpression: { statement_entry_id: { $type: 'string' } },
  },
);
ConsumerPendingCreditSchema.index({ status: 1, next_check_at: 1 });

/**
 * Claimed credits for a user still waiting for the statement. They may
 * already be in the SafeHaven balance, so the dashboard sync must not raise
 * the wallet for them: it would be credited twice once confirmed.
 */
export async function pendingCreditsKobo(
  model: Model<ConsumerPendingCreditDocument>,
  userId: string,
): Promise<number> {
  const [row] = await model.aggregate<{ total: number }>([
    { $match: { user_id: userId, status: ConsumerCreditStatus.PENDING } },
    { $group: { _id: null, total: { $sum: '$claimed_amount_kobo' } } },
  ]);
  return row?.total ?? 0;
}
