import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

export type MerchantBeneficiaryDocument = HydratedDocument<MerchantBeneficiary>;

/**
 * An account the organisation has sent money to, saved automatically so
 * the next transfer can start from it. Shared by the organisation's staff.
 */
@Schema({
  timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' },
  collection: 'merchant_beneficiaries',
})
export class MerchantBeneficiary {
  @Prop({ required: true })
  merchant_id: string;

  @Prop({ required: true })
  bank_code: string;

  @Prop({ required: true })
  bank_name: string;

  @Prop({ required: true })
  account_number: string;

  /** As the bank's name enquiry returned it on the last transfer. */
  @Prop({ required: true })
  account_name: string;

  @Prop({ required: true })
  last_sent_at: Date;

  @Prop({ default: 0 })
  transfer_count: number;

  created_at: Date;
  updated_at: Date;
}

export const MerchantBeneficiarySchema =
  SchemaFactory.createForClass(MerchantBeneficiary);
MerchantBeneficiarySchema.index(
  { merchant_id: 1, bank_code: 1, account_number: 1 },
  { unique: true },
);
MerchantBeneficiarySchema.index({ merchant_id: 1, last_sent_at: -1 });
