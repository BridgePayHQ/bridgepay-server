import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

export enum ReferralStatus {
  PENDING = 'pending',
  ACTIVE = 'active',
  STEPPED_DOWN = 'stepped_down',
  EXPIRED = 'expired',
}

export enum ReferrerTier {
  INDIVIDUAL = 'individual',
  INSTITUTION = 'institution',
}

export type ReferralDocument = HydratedDocument<Referral>;

@Schema({
  timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' },
  collection: 'referrals',
})
export class Referral {
  /** User who shared the referral code. */
  @Prop({ required: true, index: true })
  referrer_id: string;

  /** User who signed up using the referral code. */
  @Prop({ required: true, unique: true, index: true })
  referee_id: string;

  /** The code that was used (denormalised for audit trail). */
  @Prop({ required: true })
  referral_code: string;

  @Prop({
    required: true,
    enum: Object.values(ReferrerTier),
    default: ReferrerTier.INDIVIDUAL,
  })
  referrer_tier: ReferrerTier;

  @Prop({
    required: true,
    enum: Object.values(ReferralStatus),
    default: ReferralStatus.PENDING,
  })
  status: ReferralStatus;

  /** Set when the referee completes their first transaction. */
  @Prop({ type: Date, required: false, nullable: true, default: null })
  activated_at: Date | null;

  /** activated_at + 12 months — rate steps down after this. */
  @Prop({ type: Date, required: false, nullable: true, default: null })
  step_down_at: Date | null;

  /** activated_at + 24 months — commissions stop after this. */
  @Prop({ type: Date, required: false, nullable: true, default: null })
  expires_at: Date | null;

  /** Running total of all commissions credited to the referrer (in kobo). */
  @Prop({ required: true, default: 0 })
  total_earnings_kobo: number;

  created_at: Date;
  updated_at: Date;
}

export const ReferralSchema = SchemaFactory.createForClass(Referral);
