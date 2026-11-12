import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Types } from 'mongoose';
import mongoosePaginate from 'mongoose-paginate-v2';

export enum NotificationActivityType {
  TRANSFER = 'transfer',  // money sent by user
  CREDIT = 'credit',      // money received / wallet credited
  SECURITY = 'security',  // login, password, PIN events
  ACCOUNT = 'account',    // profile, registration, username, address
  KYC = 'kyc',           // identity verification, tier, document events
  SYSTEM = 'system',      // system-wide / fallback
  SAVINGS = 'savings',    // savings plans: deposits, auto-save, maturity, breaks
}

@Schema({ collection: 'notifications', timestamps: true })
export class Notification {
  @Prop({ type: String, required: true, index: true })
  receiver_id: string;

  @Prop({
    required: true,
    enum: NotificationActivityType,
    default: NotificationActivityType.SYSTEM,
  })
  activity_type: NotificationActivityType;

  @Prop({ required: true })
  title: string;

  @Prop({ required: true })
  message: string;

  @Prop({ type: Types.ObjectId, required: false })
  reference_id?: Types.ObjectId;

  @Prop({ required: false })
  reference_type?: string;

  @Prop({ default: false })
  is_read: boolean;

  @Prop({ type: Object, default: {} })
  metadata: Record<string, any>;

  @Prop({ type: String, enum: ['user', 'assistant'], default: 'user' })
  receiver_type: 'user' | 'assistant';
}

export type NotificationDocument = Notification & Document;
export const NotificationSchema = SchemaFactory.createForClass(Notification);
NotificationSchema.plugin(mongoosePaginate);

// Add indexes for common queries
NotificationSchema.index({ receiver_id: 1, is_read: 1 });
NotificationSchema.index({ createdAt: -1 });
// The dedup lookup in NotificationService.enqueueNotification.
NotificationSchema.index({ receiver_id: 1, reference_id: 1, activity_type: 1 });
