import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';
import mongoosePaginate from 'mongoose-paginate-v2';

export type MerchantNotificationDocument =
  HydratedDocument<MerchantNotification>;

export enum MerchantNotificationType {
  /** A gift landed in a purpose. */
  DONATION = 'donation',
  /** A payout completed or failed. */
  WITHDRAWAL = 'withdrawal',
  /** Operations approved (or suspended) the organisation. */
  ACCOUNT = 'account',
  /** Sign-in from a new device, passcode changes… */
  SECURITY = 'security',
  SYSTEM = 'system',
}

/**
 * In-app notifications for an organisation's staff. Organisation-wide
 * notices (donations, payouts, approval) have `staff_id: null`; personal
 * ones (a new-device sign-in) name the staff member. Read state is per
 * notification, so an organisation-wide notice is read once for everyone —
 * good enough for the small teams the SRD describes.
 */
@Schema({
  timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' },
  collection: 'merchant_notifications',
})
export class MerchantNotification {
  @Prop({ required: true, index: true })
  merchant_id: string;

  @Prop({
    type: String,
    required: false,
    nullable: true,
    default: null,
    index: true,
  })
  staff_id: string | null;

  @Prop({
    type: String,
    enum: Object.values(MerchantNotificationType),
    required: true,
  })
  type: MerchantNotificationType;

  @Prop({ required: true, trim: true })
  title: string;

  @Prop({ required: true, trim: true })
  message: string;

  /** What the app opens on tap: a donation, a withdrawal, or nothing. */
  @Prop({
    type: String,
    enum: ['donation', 'withdrawal'],
    required: false,
    nullable: true,
    default: null,
  })
  reference_type: 'donation' | 'withdrawal' | 'transfer_request' | null;

  @Prop({ type: String, required: false, nullable: true, default: null })
  reference_id: string | null;

  @Prop({ type: Date, required: false, nullable: true, default: null })
  read_at: Date | null;

  /**
   * Staff who cleared this notice from their list. Clearing hides it for
   * that person only: an organisation-wide notice stays for everyone else.
   */
  @Prop({ type: [String], default: [] })
  cleared_by: string[];

  created_at: Date;
  updated_at: Date;
}

export const MerchantNotificationSchema =
  SchemaFactory.createForClass(MerchantNotification);
MerchantNotificationSchema.index({ merchant_id: 1, created_at: -1 });
MerchantNotificationSchema.index({ merchant_id: 1, read_at: 1 });
MerchantNotificationSchema.plugin(mongoosePaginate);
