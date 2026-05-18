import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Schema as MongooseSchema, Types } from 'mongoose';
import * as mongoosePaginate from 'mongoose-paginate-v2';

export type SessionDocument = HydratedDocument<Session>;

@Schema({
  timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' },
  collection: 'user_sessions',
})
export class Session {
  _id?: Types.ObjectId;

  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'User', required: true, index: true })
  user_id: string;

  @Prop({ required: true })
  ip_address: string;

  @Prop({ required: true })
  user_agent: string;

  @Prop()
  browser: string;

  @Prop()
  os: string;

  @Prop()
  device: string;

  @Prop()
  location: string;

  @Prop({ default: false })
  is_revoked: boolean;

  @Prop({ default: Date.now })
  last_active: Date;

  @Prop()
  expires_at: Date;

  created_at: Date;
  updated_at: Date;
}

export const SessionSchema = SchemaFactory.createForClass(Session);

SessionSchema.plugin(mongoosePaginate);
SessionSchema.index({ user_id: 1, is_revoked: 1 });
