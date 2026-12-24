import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

/**
 * Someone opened a referral link on a phone (GET /referral/go/:code). On an
 * iPhone the App Store can't carry the code through the install, so the app,
 * on its first launch, claims the newest unclaimed click from the same IP
 * address for its app (POST /referral/install-claim). Kept for 7 days.
 */
@Schema({ timestamps: { createdAt: 'created_at', updatedAt: false }, collection: 'referral_clicks' })
export class ReferralClick {
  @Prop({ required: true })
  code: string;

  /** Which app the link is for: 'personal' (BridgePay) or 'business' (BridgePay Business). */
  @Prop({ required: true, enum: ['personal', 'business'] })
  app: string;

  /** 'ios' | 'android' | 'other', from the browser's user agent. */
  @Prop({ required: true })
  platform: string;

  @Prop({ required: true, index: true })
  ip: string;

  @Prop({ type: Date, default: null })
  claimed_at: Date | null;

  created_at: Date;
}

export type ReferralClickDocument = HydratedDocument<ReferralClick>;
export const ReferralClickSchema = SchemaFactory.createForClass(ReferralClick);
ReferralClickSchema.index({ created_at: 1 }, { expireAfterSeconds: 7 * 24 * 3600 });
ReferralClickSchema.index({ ip: 1, app: 1, platform: 1, created_at: -1 });
