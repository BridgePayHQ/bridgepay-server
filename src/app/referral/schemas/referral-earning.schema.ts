import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document } from 'mongoose';
import mongoosePaginate from 'mongoose-paginate-v2';

export enum CommissionPeriod {
  HOT = 'hot',
  LOYALTY = 'loyalty',
}

/** Records from before this field have none, and were all paid. */
export enum CommissionPayoutStatus {
  /** Claimed; the transfer is being sent. */
  PENDING = 'pending',
  PAID = 'paid',
  /** No definite answer from SafeHaven: never retried automatically. */
  UNCONFIRMED = 'unconfirmed',
}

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

  @Prop({ type: String, enum: Object.values(CommissionPayoutStatus) })
  payout_status?: CommissionPayoutStatus;

  created_at: Date;
}

export type ReferralEarningDocument = ReferralEarning & Document;
export const ReferralEarningSchema = SchemaFactory.createForClass(ReferralEarning);

ReferralEarningSchema.plugin(mongoosePaginate);
