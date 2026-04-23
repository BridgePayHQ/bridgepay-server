import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document } from 'mongoose';

@Schema({ collection: 'pre_verified_emails', timestamps: true })
export class PreVerifiedEmail extends Document {
  @Prop({ required: true, unique: true, lowercase: true })
  email: string;

  @Prop({ required: true, default: false })
  is_verified: boolean;

  @Prop()
  verified_at?: Date;

  @Prop({ required: true, default: Date.now })
  created_at: Date;

  @Prop({ required: true, default: Date.now })
  updated_at: Date;
}

export const PreVerifiedEmailSchema = SchemaFactory.createForClass(PreVerifiedEmail);
