import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

export type SafeHavenAuditLogDocument = HydratedDocument<SafeHavenAuditLog>;

export enum SafeHavenOperationType {
  IDENTITY_INITIATE = 'IDENTITY_INITIATE',
  IDENTITY_VALIDATE = 'IDENTITY_VALIDATE',
  SUBACCOUNT_CREATE = 'SUBACCOUNT_CREATE',
  ACCOUNT_FETCH     = 'ACCOUNT_FETCH',
  NAME_ENQUIRY      = 'NAME_ENQUIRY',
  TRANSFER          = 'TRANSFER',
  BILL_PAYMENT      = 'BILL_PAYMENT',
  WEBHOOK_RECEIVED  = 'WEBHOOK_RECEIVED',
}

@Schema({
  timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' },
  collection: 'safehaven_audit_logs',
})
export class SafeHavenAuditLog {
  /** user_id is null for pre-registration operations (identity initiate/validate) and webhook events for unresolved accounts. */
  @Prop({ required: false, index: true })
  user_id: string;

  @Prop({ required: true, enum: SafeHavenOperationType, index: true })
  operation_type: SafeHavenOperationType;

  @Prop({ required: true })
  environment: string;

  @Prop({ type: Object, required: false })
  request_payload: Record<string, unknown>;

  @Prop({ type: Object, required: false })
  raw_response: Record<string, unknown>;

  @Prop({ required: true })
  outcome: string;

  @Prop({ type: String, default: null })
  error_message: string | null;

  /** Contextual reference: identity ID, transfer reference, session ID, etc. */
  @Prop({ type: String, default: null, index: true })
  reference: string | null;
}

export const SafeHavenAuditLogSchema =
  SchemaFactory.createForClass(SafeHavenAuditLog);

SafeHavenAuditLogSchema.index({ user_id: 1, operation_type: 1 });
SafeHavenAuditLogSchema.index({ user_id: 1, created_at: -1 });
