import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document } from 'mongoose';

@Schema({ collection: 'user_activity_logs', timestamps: true })
export class UserActivity {
  @Prop({ required: true, index: true })
  user_id: string;

  @Prop({ required: true })
  activity_type: string;

  @Prop({ required: false })
  description?: string;

  @Prop({ type: Object, default: {} })
  metadata: Record<string, any>;

  @Prop({ required: true, default: Date.now })
  created_at: Date;

  @Prop({ required: true, default: Date.now })
  updated_at: Date;
}

export type UserActivityDocument = UserActivity & Document;
export const UserActivitySchema = SchemaFactory.createForClass(UserActivity);
