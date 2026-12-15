import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

export enum ReferralStatus {
  PENDING = 'pending',
  ACTIVE = 'active',
  STEPPED_DOWN = 'stepped_down',
  EXPIRED = 'expired',
}

/**
 * Who is on each side of a referral: a person (personal app, `users`) or a
 * business (business app, `merchants`). Either can refer either.
 */
export enum ReferralPartyType {
  USER = 'user',
  MERCHANT = 'merchant',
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
  /** Who shared the referral code (a user or a merchant id). */
  @Prop({ required: true, index: true })
  referrer_id: string;

  @Prop({
    type: String,
    enum: Object.values(ReferralPartyType),
    default: ReferralPartyType.USER,
  })
  referrer_type: ReferralPartyType;

  /** Who signed up using the code (a user or a merchant id). */
  @Prop({ required: true, unique: true, index: true })
  referee_id: string;

  @Prop({
    type: String,
    enum: Object.values(ReferralPartyType),
    default: ReferralPartyType.USER,
  })
  referee_type: ReferralPartyType;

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

  /** When the rate steps down: fixed at the start from the Pricing page (referral-terms.ts). */
  @Prop({ type: Date, required: false, nullable: true, default: null })
  step_down_at: Date | null;

  /** When commissions stop: fixed at the start from the Pricing page. */
  @Prop({ type: Date, required: false, nullable: true, default: null })
  expires_at: Date | null;

  /**
   * The rates fixed when it started (fractions: 0.1 = 10%), so a later
   * price change applies to new referrals only. Null on referrals started
   * before 15 Dec 2026: they keep 10% then 5%.
   */
  @Prop({ type: Number, default: null })
  first_rate: number | null;

  @Prop({ type: Number, default: null })
  second_rate: number | null;

  /** Running total of all commissions credited to the referrer (in kobo). */
  @Prop({ required: true, default: 0 })
  total_earnings_kobo: number;

  created_at: Date;
  updated_at: Date;
}

export const ReferralSchema = SchemaFactory.createForClass(Referral);
