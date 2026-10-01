import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

export type MerchantOpsAlertDocument = HydratedDocument<MerchantOpsAlert>;

/**
 * One row per item operations were emailed about, so each item is
 * announced once (MerchantOpsAlertsService). The morning summary lists
 * everything still open regardless.
 */
@Schema({
  timestamps: { createdAt: 'created_at', updatedAt: false },
  collection: 'merchant_ops_alerts',
})
export class MerchantOpsAlert {
  /** OpsAlertKind. */
  @Prop({ required: true })
  kind: string;

  /** The withdrawal, credit, sweep, gift or organisation id. */
  @Prop({ required: true })
  ref_id: string;

  @Prop({ required: true, index: true })
  merchant_id: string;

  created_at: Date;
}

export const MerchantOpsAlertSchema =
  SchemaFactory.createForClass(MerchantOpsAlert);
MerchantOpsAlertSchema.index({ kind: 1, ref_id: 1 }, { unique: true });
