import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';
import { WHOLE_KOBO } from './whole-kobo';
import type { WithdrawalBeneficiary } from './withdrawal.schema';

export type TransferRequestDocument = HydratedDocument<TransferRequest>;

export enum TransferRequestStatus {
  /** Waiting for a Super Admin, admin or treasurer. */
  PENDING = 'pending',
  /** Someone is confirming it with their passcode right now. */
  APPROVING = 'approving',
  /** Approved and sent: `withdrawal_id` is the transfer. */
  APPROVED = 'approved',
  DECLINED = 'declined',
  /** Withdrawn by the person who asked. */
  CANCELLED = 'cancelled',
  /** Nobody decided within TRANSFER_REQUEST_TTL_MS. */
  EXPIRED = 'expired',
}

/**
 * A transfer an approver asked for and someone who can send money must
 * approve. Nothing is held or debited while it waits: approving prices it
 * again and sends it through the normal transfer path, under the
 * approving staff member's passcode.
 */
@Schema({
  timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' },
  collection: 'merchant_transfer_requests',
})
export class TransferRequest {
  @Prop({ required: true, index: true })
  merchant_id: string;

  @Prop({ required: true })
  purpose_id: string;

  /** The approver who asked. */
  @Prop({ required: true })
  requested_by: string;

  @Prop({ required: true, validate: WHOLE_KOBO })
  amount_kobo: number;

  /** As the bank named it when the request was made. */
  @Prop({ type: Object, required: true })
  beneficiary: WithdrawalBeneficiary;

  @Prop({ type: String, required: false, nullable: true, default: null })
  narration: string | null;

  /** Why the approver is asking; shown to whoever decides. */
  @Prop({ type: String, required: false, nullable: true, default: null })
  note: string | null;

  @Prop({
    type: String,
    enum: Object.values(TransferRequestStatus),
    default: TransferRequestStatus.PENDING,
    index: true,
  })
  status: TransferRequestStatus;

  /** Who approved or declined it. */
  @Prop({ type: String, required: false, nullable: true, default: null })
  decided_by: string | null;

  @Prop({ type: Date, required: false, nullable: true, default: null })
  decided_at: Date | null;

  @Prop({ type: String, required: false, nullable: true, default: null })
  decline_reason: string | null;

  /**
   * The X-Idempotency-Key of the confirmation that claimed it: a retry of
   * that same confirmation passes through to the transfer it made.
   */
  @Prop({ type: String, required: false, nullable: true, default: null })
  approval_key: string | null;

  @Prop({ type: Date, required: false, nullable: true, default: null })
  approving_at: Date | null;

  /** The transfer it became. */
  @Prop({ type: String, required: false, nullable: true, default: null })
  withdrawal_id: string | null;

  @Prop({ type: Date, required: true })
  expires_at: Date;

  created_at: Date;
  updated_at: Date;
}

export const TransferRequestSchema =
  SchemaFactory.createForClass(TransferRequest);
TransferRequestSchema.index({ merchant_id: 1, status: 1, created_at: -1 });
