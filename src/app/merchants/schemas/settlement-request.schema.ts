import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';
import mongoosePaginate from 'mongoose-paginate-v2';

export type SettlementRequestDocument = HydratedDocument<SettlementRequest>;

/**
 * A Super Admin asking for payouts to go to an account. Two checks:
 *  - automatic, at once: the bank's name for the account must be the CAC
 *    name (settlement-name-match.ts). A mismatch is DECLINED there and then.
 *  - by a person: BridgePay operations APPROVE or REJECT what passed.
 * Only an approved request becomes the settlement account. Every request
 * is kept, whatever happened to it, for compliance.
 */
export enum SettlementRequestStatus {
  /** Passed the automatic check; waiting for operations. */
  PENDING_REVIEW = 'pending_review',
  /** Failed the automatic check: the names don't match. */
  DECLINED = 'declined',
  APPROVED = 'approved',
  /** Operations said no. */
  REJECTED = 'rejected',
  /** The Super Admin withdrew it, or asked for another account. */
  CANCELLED = 'cancelled',
}

/** The automatic check, as it ran. */
export interface SettlementAutoCheck {
  matched: boolean;
  reason: string;
  /** The organisation's name at CAC (its BridgePay account name). */
  cac_name: string | null;
  account_words: string[];
  cac_words: string[];
  checked_at: Date;
}

@Schema({
  timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' },
  collection: 'merchant_settlement_requests',
})
export class SettlementRequest {
  @Prop({ required: true, index: true })
  merchant_id: string;

  @Prop({ required: true })
  bank_code: string;

  @Prop({ required: true })
  bank_name: string;

  @Prop({ required: true })
  account_number: string;

  /** The bank's name for the account, from name enquiry. */
  @Prop({ required: true })
  account_name: string;

  @Prop({ type: String, default: null })
  name_enquiry_reference: string | null;

  @Prop({ type: Object, required: true })
  auto_check: SettlementAutoCheck;

  @Prop({
    type: String,
    enum: Object.values(SettlementRequestStatus),
    required: true,
    index: true,
  })
  status: SettlementRequestStatus;

  /** The staff member who asked. */
  @Prop({ required: true })
  requested_by: string;

  /** The settlement account this would replace, if there was one (last 4 digits). */
  @Prop({ type: String, default: null })
  replaces_last4: string | null;

  /** Operations' second look, or the Super Admin's cancellation. */
  @Prop({ type: String, default: null })
  reviewed_by: string | null;

  @Prop({ type: Date, default: null })
  reviewed_at: Date | null;

  @Prop({ type: String, default: null })
  review_note: string | null;

  /** The bank's name for the account when operations approved it. */
  @Prop({ type: String, default: null })
  approval_account_name: string | null;

  created_at: Date;
  updated_at: Date;
}

export const SettlementRequestSchema =
  SchemaFactory.createForClass(SettlementRequest);
SettlementRequestSchema.index({ merchant_id: 1, created_at: -1 });
SettlementRequestSchema.index({ status: 1, created_at: 1 });
// At most one request waiting for operations per organisation.
SettlementRequestSchema.index(
  { merchant_id: 1 },
  {
    unique: true,
    partialFilterExpression: { status: SettlementRequestStatus.PENDING_REVIEW },
    name: 'one_pending_per_merchant',
  },
);
SettlementRequestSchema.plugin(mongoosePaginate);
