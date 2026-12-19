import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';
import mongoosePaginate from 'mongoose-paginate-v2';
import { WHOLE_KOBO } from './whole-kobo';

export type PayLinkPaymentDocument = HydratedDocument<PayLinkPayment>;

export enum PayLinkPaymentStatus {
  /** Recorded; SafeHaven has not given the account number yet. */
  CREATING = 'creating',
  /** The payer has the account number; nothing has arrived. */
  AWAITING = 'awaiting_payment',
  /** SafeHaven confirms the money is in BridgePay's collection account. */
  RECEIVED = 'received',
  /** Being sent on to the organisation's account. */
  FORWARDING = 'forwarding',
  /** In the organisation's account. */
  COMPLETED = 'completed',
  /** The account number ran out of time with nothing paid. */
  EXPIRED = 'expired',
  /** SafeHaven gave no account number: nothing could be paid. */
  FAILED = 'failed',
  /** Money is in the collection account and a person must move it on. */
  NEEDS_REVIEW = 'needs_review',
}

/**
 * BridgePay's part of a payment (`bridgepay_kobo`) on its way from the
 * collection account to the revenue account. Null: not started (or nothing
 * to move).
 */
export enum PayLinkRevenueStatus {
  /** Recorded and requested (or about to be); no final answer yet. */
  SENDING = 'sending',
  /** In the revenue account. */
  COMPLETED = 'completed',
  /** Refused outright: nothing moved; tried again at `revenue_next_at`. */
  FAILED = 'failed',
  /** No final answer in 24 hours, or refused too often: a person checks. */
  NEEDS_REVIEW = 'needs_review',
}

/** What a person did about a payment in review. */
export enum PayLinkReviewAction {
  /** SafeHaven showed the last attempt had gone through after all. */
  FOUND_SENT = 'found_sent',
  /** Sent on again, under a new reference. */
  SENT_AGAIN = 'sent_again',
  /** Someone transferred the money from the dashboard and closed it here. */
  SETTLED_BY_HAND = 'settled_by_hand',
}

export interface PayLinkReviewEntry {
  at: Date;
  /** The admin's user id. */
  by: string;
  action: PayLinkReviewAction;
  note: string | null;
}

/** Money has arrived for these, whatever happened next. */
export const PAY_LINK_PAID = [
  PayLinkPaymentStatus.RECEIVED,
  PayLinkPaymentStatus.FORWARDING,
  PayLinkPaymentStatus.COMPLETED,
  PayLinkPaymentStatus.NEEDS_REVIEW,
];

/**
 * One payment through a pocket's share link, paid to a temporary account
 * number of its own (pay-link-payment.ts). SafeHaven settles that account
 * into BridgePay's collection account, never the organisation's, so each
 * payment is two moves: in (the payer's transfer) and on (ours, to the
 * organisation). Recorded before SafeHaven is asked for anything, so money
 * never arrives without a record of whose it is.
 */
@Schema({
  timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' },
  collection: 'pay_link_payments',
})
export class PayLinkPayment {
  @Prop({ required: true, index: true })
  merchant_id: string;

  /** The pocket the link belongs to: where the money is booked. */
  @Prop({ required: true })
  purpose_id: string;

  /** BPL-<ulid>: ours, sent to SafeHaven as the account's externalReference. */
  @Prop({ required: true, unique: true })
  reference: string;

  /** What the payer is paying the organisation, which receives it in full. */
  @Prop({ required: true, validate: WHOLE_KOBO })
  amount_kobo: number;

  /**
   * The fee the payer pays on top (pay-link-payment.ts). The account
   * accepts only amount_kobo + payer_fee_kobo. 0 on payments made before
   * the fee: those passed on what arrived less SafeHaven's charge.
   */
  @Prop({ default: 0, validate: WHOLE_KOBO })
  payer_fee_kobo: number;

  /**
   * The part of payer_fee_kobo that is the bank partner's estimated charge
   * (VAT included); the rest is BridgePay's fee. Absent on older payments.
   */
  @Prop({ type: Number, required: false, validate: WHOLE_KOBO })
  payer_bank_fee_kobo?: number;

  @Prop({
    type: String,
    enum: Object.values(PayLinkPaymentStatus),
    default: PayLinkPaymentStatus.CREATING,
    index: true,
  })
  status: PayLinkPaymentStatus;

  // ─── The temporary account ────────────────────────────────────────────────

  /** SafeHaven's `_id` for the virtual account. */
  @Prop({ type: String, default: null, index: true })
  va_id: string | null;

  @Prop({ type: String, default: null, index: true })
  va_account_number: string | null;

  /** The name the payer's bank shows ("BridgePay Checkout"). */
  @Prop({ type: String, default: null })
  va_account_name: string | null;

  @Prop({ type: Date, default: null })
  expires_at: Date | null;

  /** When the account was closed to further payments, after its one payment. */
  @Prop({ type: Date, default: null })
  va_closed_at: Date | null;

  // ─── The payment in ───────────────────────────────────────────────────────

  /** The payer's transfer, as SafeHaven confirmed it. One payment, one record. */
  @Prop({ type: String })
  session_id?: string;

  @Prop({ type: Number, default: null, validate: WHOLE_KOBO })
  received_kobo: number | null;

  /** SafeHaven's charge on the payment (fees, VAT, stamp duty). */
  @Prop({ type: Number, default: null, validate: WHOLE_KOBO })
  charge_kobo: number | null;

  @Prop({ type: String, default: null })
  payer_name: string | null;

  @Prop({ type: String, default: null })
  payer_narration: string | null;

  @Prop({ type: Date, default: null })
  received_at: Date | null;

  /** When SafeHaven was last asked whether the money has arrived. */
  @Prop({ type: Date, default: null })
  last_checked_at: Date | null;

  // ─── The payment on ───────────────────────────────────────────────────────

  /** What the organisation gets: its amount, out of what arrived. */
  @Prop({ type: Number, default: null, validate: WHOLE_KOBO })
  forward_kobo: number | null;

  /**
   * BridgePay's part: what is left of the payer's fee after SafeHaven's
   * charge. Once the payment is forwarded it is moved from the collection
   * account to the revenue account (the `revenue_*` fields below).
   */
  @Prop({ type: Number, default: null, validate: WHOLE_KOBO })
  bridgepay_kobo: number | null;

  /**
   * BPL-FWD-<ulid>: the paymentReference of the current attempt to send the
   * money on. A refused attempt is retried under a new one.
   */
  @Prop({ type: String })
  forward_reference?: string;

  @Prop({ type: [String], default: [] })
  previous_forward_references: string[];

  @Prop({ type: String, default: null })
  forward_session_id: string | null;

  @Prop({ default: 0 })
  forward_attempts: number;

  /** When a refused forward may be tried again; null means now. */
  @Prop({ type: Date, default: null })
  next_forward_at: Date | null;

  @Prop({ type: Date, default: null })
  forward_started_at: Date | null;

  @Prop({ type: Date, default: null })
  forwarded_at: Date | null;

  /** When the money was handed to the ledger to book into the pocket. */
  @Prop({ type: Date, default: null })
  booked_at: Date | null;

  @Prop({ type: String, default: null })
  failure_reason: string | null;

  /**
   * In review, whether the last attempt is known not to have left the
   * collection account (refused outright, or never requested). False when
   * it got no final answer: it may have been paid, so sending again could
   * pay twice.
   */
  @Prop({ default: false })
  forward_unsent: boolean;

  /** Paid to the organisation from the dashboard, outside this record's forward. */
  @Prop({ default: false })
  settled_by_hand: boolean;

  // ─── BridgePay's part, to the revenue account ─────────────────────────────

  @Prop({
    type: String,
    enum: Object.values(PayLinkRevenueStatus),
    default: null,
    index: true,
  })
  revenue_status: PayLinkRevenueStatus | null;

  /**
   * BPL-REV-<ulid>: the paymentReference of the current attempt, recorded
   * before it is requested. A refused attempt is retried under a new one.
   */
  @Prop({ type: String })
  revenue_reference?: string;

  @Prop({ type: [String], default: [] })
  previous_revenue_references: string[];

  @Prop({ type: String, default: null })
  revenue_session_id: string | null;

  @Prop({ default: 0 })
  revenue_attempts: number;

  @Prop({ type: Date, default: null })
  revenue_started_at: Date | null;

  /** When a refused attempt may be tried again; null means now. */
  @Prop({ type: Date, default: null })
  revenue_next_at: Date | null;

  @Prop({ type: Date, default: null })
  revenue_swept_at: Date | null;

  @Prop({ type: String, default: null })
  revenue_failure_reason: string | null;

  /** Every answer a person gave while this was in review, oldest first. */
  @Prop({
    type: [
      {
        _id: false,
        at: { type: Date, required: true },
        by: { type: String, required: true },
        action: {
          type: String,
          enum: Object.values(PayLinkReviewAction),
          required: true,
        },
        note: { type: String, default: null },
      },
    ],
    default: [],
  })
  review_actions: PayLinkReviewEntry[];

  created_at: Date;
  updated_at: Date;
}

export const PayLinkPaymentSchema = SchemaFactory.createForClass(PayLinkPayment);
PayLinkPaymentSchema.plugin(mongoosePaginate);
PayLinkPaymentSchema.index(
  { session_id: 1 },
  { unique: true, partialFilterExpression: { session_id: { $type: 'string' } } },
);
PayLinkPaymentSchema.index(
  { forward_reference: 1 },
  {
    unique: true,
    partialFilterExpression: { forward_reference: { $type: 'string' } },
  },
);
PayLinkPaymentSchema.index(
  { revenue_reference: 1 },
  {
    unique: true,
    partialFilterExpression: { revenue_reference: { $type: 'string' } },
  },
);
PayLinkPaymentSchema.index({ status: 1, expires_at: 1 });
PayLinkPaymentSchema.index({ previous_forward_references: 1 });
