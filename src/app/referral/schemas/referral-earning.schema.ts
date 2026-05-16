import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

export enum CommissionPeriod {
  HOT = 'hot',
  LOYALTY = 'loyalty',
}

export type ReferralEarningDocument = HydratedDocument<ReferralEarning>;

@Schema({
  timestamps: { createdAt: 'created_at' },
  collection: 'referral_earnings',
})
export class ReferralEarning {
  @Prop({ required: true, index: true })
  referral_id: string;

  @Prop({ required: true, index: true })
  referrer_id: string;

  @Prop({ required: true })
  referee_id: string;

  /** Unique — prevents double-processing the same transaction. */
  @Prop({ required: true, unique: true, index: true })
  transaction_id: string;

  @Prop({ required: true })
  transaction_amount_kobo: number;

  @Prop({ required: true })
  bridgepay_fee_kobo: number;

  /** Decimal rate applied: 0.10, 0.05, 0.15, or 0.07. */
  @Prop({ required: true })
  rate: number;

  @Prop({ required: true })
  commission_kobo: number;

  @Prop({ required: true, enum: Object.values(CommissionPeriod) })
  period: CommissionPeriod;

  created_at: Date;
}

export const ReferralEarningSchema = SchemaFactory.createForClass(ReferralEarning);
