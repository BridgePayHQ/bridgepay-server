import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';
import mongoosePaginate from 'mongoose-paginate-v2';

export type PaymentRequestDocument = HydratedDocument<PaymentRequest>;

export enum PaymentRequestStatus {
  PENDING = 'PENDING',
  FUNDING_INITIATED = 'FUNDING_INITIATED',
  FUNDED = 'FUNDED',
  PROCESSING = 'PROCESSING',
  AWAITING_CONFIRMATION = 'AWAITING_CONFIRMATION',
  DISPUTED = 'DISPUTED',
  COMPLETED = 'COMPLETED',
  CANCELLED = 'CANCELLED',
}

export enum FundingMethod {
  WALLET = 'WALLET',
  BANK_TRANSFER = 'BANK_TRANSFER',
}

export interface EncryptedCredentials {
  encrypted_data: string;
  iv: string;
}

export interface CardUsed {
  first_6: string;
  last_4: string;
  card_id?: string;
  bank_name?: string;
  cardholder_name?: string;
}

@Schema({
  timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' },
  collection: 'payment_requests',
  toJSON: { virtuals: true },
  toObject: { virtuals: true },
})
export class PaymentRequest {
  @Prop({ required: true, type: String, index: true })
  user_id: string;

  @Prop({ required: true, unique: true, type: String, index: true })
  idempotency_key: string;

  @Prop({ required: true, type: String })
  website_name: string;

  @Prop({ required: true, type: String })
  website_url: string;

  @Prop({ required: true, type: Boolean, default: false })
  is_checkout_session: boolean;

  @Prop({ type: Object, required: false, select: false })
  encrypted_credentials?: EncryptedCredentials;

  @Prop({ required: false, type: String, maxlength: 1000 })
  comments?: string;

  @Prop({ required: true, type: Number })
  target_amount: number;

  @Prop({ required: true, type: String })
  target_currency: string;

  @Prop({ required: true, type: Number })
  fx_rate_used: number;

  @Prop({ required: true, type: Number })
  equivalent_ngn_amount: number;

  @Prop({ required: true, type: Number })
  service_fee_ngn: number;

  /** The service fee as charged, in USD (the fee tiers are in USD). Null on requests from before it was recorded. */
  @Prop({ type: Number, default: null })
  service_fee_usd: number | null;

  /** ₦ per USD used to turn the USD fee into naira. Null on older requests. */
  @Prop({ type: Number, default: null })
  usd_rate_used: number | null;

  @Prop({ required: true, type: Number, default: 0 })
  vat_ngn: number;

  @Prop({ required: false, type: String, enum: Object.values(FundingMethod) })
  funding_method?: FundingMethod;

  /**
   * The wallet funding's BPT-PR- reference. Set when a wallet funding
   * starts (the claim: one funding at a time), cleared if it definitely
   * failed.
   */
  @Prop({ required: false, type: String, index: true })
  safehaven_debit_reference?: string;

  /** The refund's BPT-REF- reference: set once, so a request is refunded once. */
  @Prop({ required: false, type: String, default: null })
  refund_reference?: string | null;

  @Prop({ required: false, type: String, index: true })
  transaction_id?: string;

  @Prop({ required: false, type: Date })
  funding_confirmed_at?: Date;

  @Prop({
    required: true,
    type: String,
    enum: Object.values(PaymentRequestStatus),
    default: PaymentRequestStatus.PENDING,
    index: true,
  })
  status: PaymentRequestStatus;

  @Prop({ required: false, type: String, index: true })
  assigned_assistant_id?: string;

  @Prop({ type: Object, required: false })
  card_used?: CardUsed;

  @Prop({ required: false, type: String, maxlength: 1000 })
  cancellation_reason?: string;

  /** Commission amount owed to the assistant (kobo). Calculated when assistant marks complete. */
  @Prop({ required: false, type: Number, default: null })
  commission_kobo?: number;

  /** Timestamp when the assistant marked this request as complete. */
  @Prop({ required: false, type: Date })
  assistant_completed_at?: Date;

  /** Timestamp when the user confirmed receipt and commission was released. */
  @Prop({ required: false, type: Date })
  commission_paid_at?: Date;

  /**
   * The commission payout in flight (ASST-COM-…): the claim. Set before the
   * transfer is sent, so the user confirming, the 24-hour auto-complete and
   * an admin can never pay it twice. Cleared only when SafeHaven definitely
   * did not pay it, so it can be sent again.
   */
  @Prop({ required: false, type: String, default: null, index: true })
  commission_reference?: string | null;

  @Prop({ required: false, type: Number, default: 0 })
  commission_attempts?: number;

  /** After a refused payout: not before this. */
  @Prop({ required: false, type: Date, default: null })
  commission_next_attempt_at?: Date | null;

  /** Reason provided by the user when disputing the request. */
  @Prop({ required: false, type: String, maxlength: 1000 })
  dispute_reason?: string;

  @Prop({ required: false, type: Date })
  disputed_at?: Date;

  @Prop({ required: false, type: Date })
  processed_at?: Date;

  @Prop({ required: false, type: Date })
  completed_at?: Date;

  @Prop({ required: false, type: Date })
  cancelled_at?: Date;

  /** Timestamp when the 30-minute reminder was sent to the user. Used to prevent duplicate reminders. */
  @Prop({ required: false, type: Date })
  confirmation_reminder_sent_at?: Date;

  /** Timestamp when the 60-minute (second) reminder was sent to the user. */
  @Prop({ required: false, type: Date })
  second_confirmation_reminder_sent_at?: Date;

  /** True when the cron job auto-completed this request after the 1-hour window. */
  @Prop({ required: false, type: Boolean, default: false })
  auto_completed?: boolean;

  /** When this assistant picked up (assigned themselves to) the request. */
  @Prop({ required: false, type: Date })
  assigned_at?: Date;

  /**
   * When the assistants were alerted that this request is in the queue. Set
   * once per time it enters the queue (cleared when dropped back), and the
   * claim that keeps several server instances from alerting twice.
   */
  @Prop({ required: false, type: Date })
  queue_alerted_at?: Date;

  /**
   * Set when BridgePay staff created the request for the customer (e.g. at a
   * support desk). The customer still approves it with their PIN; staff then
   * confirm completion with the customer instead of the customer doing it.
   */
  @Prop({ required: false, type: String, default: null, index: true })
  created_by_admin_id?: string | null;

  /** The staff member who marked a staff-created request completed. */
  @Prop({ required: false, type: String, default: null })
  admin_confirmed_by?: string | null;

  /** Assistant's internal note about processing this request (max 200 chars). */
  @Prop({ required: false, type: String, maxlength: 200 })
  assistant_note?: string;

  /** Managed automatically by Mongoose timestamps option. */
  created_at: Date;
  updated_at: Date;
}

export const PaymentRequestSchema = SchemaFactory.createForClass(PaymentRequest);

// Virtual for dynamically calculating the total NGN amount
PaymentRequestSchema.virtual('total_ngn_amount').get(function (this: PaymentRequest) {
  return (this.equivalent_ngn_amount || 0) + (this.service_fee_ngn || 0) + (this.vat_ngn || 0);
});

// Virtual for calculating the estimated commission upfront
PaymentRequestSchema.virtual('estimated_commission_ngn').get(function (this: PaymentRequest) {
  return (this.service_fee_ngn || 0) * 0.25;
});

PaymentRequestSchema.plugin(mongoosePaginate);
