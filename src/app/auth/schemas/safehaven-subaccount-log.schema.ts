/**
 * @deprecated Replaced by SafeHavenAuditLog (src/app/audit/schemas/safehaven-audit-log.schema.ts).
 * This schema is no longer written to. The collection safehaven_subaccount_logs can be
 * dropped once historical records are no longer needed.
 */
import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

export type SafeHavenSubAccountLogDocument =
  HydratedDocument<SafeHavenSubAccountLog>;

@Schema({
  timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' },
  collection: 'safehaven_subaccount_logs',
})
export class SafeHavenSubAccountLog {
  @Prop({ required: false, index: true })
  user_id: string;

  @Prop({ required: false })
  wallet_id: string;

  @Prop({ required: true, unique: true, index: true })
  external_reference: string;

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
}

export const SafeHavenSubAccountLogSchema = SchemaFactory.createForClass(
  SafeHavenSubAccountLog,
);
