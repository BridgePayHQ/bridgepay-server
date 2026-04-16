import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Types } from 'mongoose';

@Schema({ timestamps: true })
export class UserAuditLog {
  @Prop({ required: true, type: Types.ObjectId, ref: 'User' })
  user_id: Types.ObjectId;

  @Prop({ required: true })
  action: string;

  @Prop({ required: true })
  description: string;

  @Prop({ required: true, default: Date.now })
  timestamp: Date;

  @Prop({ required: true, type: String })
  ip_address: string;

  @Prop({ required: true, type: String })
  user_agent: string;
}

export type UserAuditLogDocument = UserAuditLog & Document;
export const UserAuditLogSchema = SchemaFactory.createForClass(UserAuditLog);
