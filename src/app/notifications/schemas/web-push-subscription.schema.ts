import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

export type WebPushSubscriptionDocument = HydratedDocument<WebPushSubscription>;

/**
 * One browser's Web Push subscription (VAPID), for a user (bridgepay-client)
 * or a payment assistant (bridgepay-assistant). A person has one per browser
 * they enabled notifications in. The endpoint is unique: subscribing again in
 * the same browser (or after another account signs in there) moves it.
 */
@Schema({ timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' } })
export class WebPushSubscription {
  @Prop({ required: true, index: true })
  owner_id: string;

  @Prop({ required: true, enum: ['user', 'assistant'] })
  owner_type: 'user' | 'assistant';

  /** The push service URL; identifies the browser subscription. */
  @Prop({ required: true, unique: true })
  endpoint: string;

  @Prop({ required: true })
  p256dh: string;

  @Prop({ required: true })
  auth: string;

  @Prop()
  user_agent?: string;

  @Prop()
  last_success_at?: Date;
}

export const WebPushSubscriptionSchema = SchemaFactory.createForClass(WebPushSubscription);
