import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Schema as MongooseSchema, Types } from 'mongoose';

export type RefreshTokenDocument = HydratedDocument<RefreshToken>;

@Schema({
  timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' },
  collection: 'refresh_tokens',
})
export class RefreshToken {
  _id?: Types.ObjectId;

  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'User', required: true, index: true })
  user_id: string;

  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'Session', required: true, index: true })
  session_id: string;

  @Prop({ required: true, unique: true })
  token_hash: string;

  @Prop({ required: true })
  expires_at: Date;

  @Prop({ default: false, index: true })
  is_revoked: boolean;
}

export const RefreshTokenSchema = SchemaFactory.createForClass(RefreshToken);

// Create indexes
RefreshTokenSchema.index({ token_hash: 1, is_revoked: 1 });
RefreshTokenSchema.index({ user_id: 1, is_revoked: 1 });
RefreshTokenSchema.index({ session_id: 1, is_revoked: 1 });
