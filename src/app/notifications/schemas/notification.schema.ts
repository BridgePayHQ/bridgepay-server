import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Types } from 'mongoose';
import mongoosePaginate from 'mongoose-paginate-v2';

export enum NotificationActivityType {
  ORDER = 'order',
  PAYOUT = 'payout',
  ACCOUNT = 'account',
  DOCUMENT = 'document',
  SYSTEM = 'system',
  KYC = 'kyc',
}

@Schema({ collection: 'notifications', timestamps: true })
export class Notification {
  @Prop({ type: Types.ObjectId, required: true, index: true })
  receiver_id: Types.ObjectId;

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
}

export type NotificationDocument = Notification & Document;
export const NotificationSchema = SchemaFactory.createForClass(Notification);
NotificationSchema.plugin(mongoosePaginate);

// Add indexes for common queries
NotificationSchema.index({ receiver_id: 1, is_read: 1 });
NotificationSchema.index({ createdAt: -1 });
