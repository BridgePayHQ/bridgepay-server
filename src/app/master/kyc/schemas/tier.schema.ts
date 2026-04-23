import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document } from 'mongoose';

@Schema({ collection: 'tiers', timestamps: true })
export class Tier extends Document {
  @Prop({ required: true, unique: true })
  level: number;

  @Prop({ required: true })
  name: string;

  @Prop({ required: true, type: Object })
  limits: {
    daily_limit: number;
    monthly_limit: number;
    max_balance: number;
  };

  @Prop({ required: true, type: [String] })
  required_documents: string[];
}

export const TierSchema = SchemaFactory.createForClass(Tier);
