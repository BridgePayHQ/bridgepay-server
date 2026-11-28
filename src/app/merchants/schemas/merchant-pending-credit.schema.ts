import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';
import { WHOLE_KOBO } from './whole-kobo';

export type MerchantPendingCreditDocument =
  HydratedDocument<MerchantPendingCredit>;

export enum PendingCreditStatus {
  /** Announced by a webhook; not yet seen on the SafeHaven statement. */
  PENDING = 'pending',
  /** Seen on the statement and booked as a gift or payment. */
  CONFIRMED = 'confirmed',
  /** Never appeared on the statement in 24 hours: nothing was credited. */
  UNCONFIRMED = 'unconfirmed',
  /**
   * On the statement, but it is money coming back from one of our own
   * transfers (a reversal), not a payment: nothing was booked. Operations
   * settle the transfer (resolve "reversed") instead.
   */
  NEEDS_REVIEW = 'needs_review',
}

/**
 * A credit a SafeHaven webhook says reached an organisation's sub-account,
 * kept until the statement confirms it (credit-verification.ts). The
 * webhook's own figures are only a claim; the booked amount is SafeHaven's.
 */
@Schema({
  timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' },
  collection: 'merchant_pending_credits',
})
export class MerchantPendingCredit {
  @Prop({ required: true, index: true })
  merchant_id: string;

  /** The webhook's payment reference (or session id): the gift's provider reference. */
  @Prop({ required: true })
  reference: string;

  @Prop({ type: String, required: false, nullable: true, default: null })
  session_id: string | null;

  /** SafeHaven's id for the transaction, when the webhook gave one. */
  @Prop({ type: String, required: false, nullable: true, default: null })
  transaction_id: string | null;

  /** What the webhook claimed; only logged against what SafeHaven shows. */
  @Prop({ required: true, validate: WHOLE_KOBO })
  claimed_amount_kobo: number;

  /** SafeHaven's fee on the credit as the webhook reported it (kobo). */
  @Prop({ type: Number, required: false, default: 0 })
  claimed_fee_kobo: number;

  @Prop({ type: String, required: false, nullable: true, default: null })
  payer_name: string | null;

  @Prop({ type: String, required: false, nullable: true, default: null })
  narration: string | null;

  @Prop({
    type: String,
    enum: Object.values(PendingCreditStatus),
    default: PendingCreditStatus.PENDING,
    index: true,
  })
  status: PendingCreditStatus;

  @Prop({ default: 0 })
  attempts: number;

  /** SafeHaven flagged it as a reversal (isReversed / reversalReference). */
  @Prop({ default: false })
  is_reversal: boolean;

  @Prop({ type: Date, required: true, index: true })
  next_check_at: Date;

  @Prop({ type: String, required: false, nullable: true, default: null })
  last_error: string | null;

  /** The amount booked, from the statement. */
  @Prop({
    type: Number,
    required: false,
    nullable: true,
    default: null,
    validate: WHOLE_KOBO,
  })
  confirmed_amount_kobo: number | null;

  @Prop({ type: Date, required: false, nullable: true, default: null })
  confirmed_at: Date | null;

  created_at: Date;
  updated_at: Date;
}

export const MerchantPendingCreditSchema = SchemaFactory.createForClass(
  MerchantPendingCredit,
);
// One claim per credit, however many times SafeHaven re-delivers it.
MerchantPendingCreditSchema.index(
  { merchant_id: 1, reference: 1 },
  { unique: true },
);
