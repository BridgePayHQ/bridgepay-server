import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document } from 'mongoose';

export enum TierLevel {
  TIER_0 = 0,
  TIER_1 = 1,
  TIER_2 = 2,
  TIER_3 = 3,
  BUSINESS_1 = 4,
  BUSINESS_2 = 5,
  BUSINESS_3 = 6,
}

export enum TierAccountType {
  INDIVIDUAL = 'INDIVIDUAL',
  BUSINESS = 'BUSINESS',
}

@Schema({ collection: 'account_tiers', timestamps: true })
export class Tier extends Document {
  @Prop({ required: true, unique: true, enum: TierLevel })
  level: TierLevel;

  @Prop({ required: true })
  name: string;

  @Prop({ required: true })
  description: string;

  @Prop({ required: true, type: Object })
  limits: {
    daily_limit: number; // Max transfer per day (kobo)
    weekly_limit: number; // Max transfer per week (kobo); 0 = unlimited
    monthly_limit: number; // Max transfer per month (kobo)
    max_balance: number; // Max wallet balance (kobo)
    single_limit: number; // Max per single transaction (kobo)
    card_limit_per_day_usd: number; // Max card txn per day ($)
    card_limit_per_month_usd: number; // Max card txn per month ($)
    card_balance_limit_usd: number; // Max card balance ($)
  };

  @Prop({ required: true, enum: TierAccountType })
  account_type: TierAccountType;

  @Prop({ required: true, type: [{ label: String, is_met: Boolean }] })
  requirements: { label: string; is_met?: boolean }[];

  @Prop({
    type: {
      updatedBy: { type: String, default: null },
      updatedAt: { type: Date, default: Date.now },
    },
    default: {},
  })
  meta?: {
    updatedBy?: string;
    updatedAt?: Date;
  };

  @Prop({ default: true })
  is_active: boolean;
}

export const TierSchema = SchemaFactory.createForClass(Tier);
