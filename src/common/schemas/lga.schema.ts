import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document } from 'mongoose';

@Schema({ timestamps: true })
export class LocalGovernmentArea {
  @Prop({ required: true, unique: true })
  id: number;

  @Prop({ required: true })
  name: string;

  @Prop({ required: true, type: String })
  short_code: string;

  @Prop({ required: true, type: Number, ref: 'State' })
  state_id: number;

  @Prop({ required: true, default: Date.now })
  created_at: Date;

  @Prop({ required: true, default: Date.now })
  updated_at: Date;
}

export type LocalGovernmentAreaDocument = LocalGovernmentArea & Document;
export const LocalGovernmentAreaSchema =
  SchemaFactory.createForClass(LocalGovernmentArea);

// Same LGA name may exist in different states
LocalGovernmentAreaSchema.index({ name: 1, state_id: 1 }, { unique: true });
