import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document } from 'mongoose';

@Schema({ timestamps: true })
export class LGA {
  @Prop({ required: true, unique: true, type: String })
  id: string;

  @Prop({ required: true })
  name: string;

  @Prop({ required: true })
  state_id: string;
}

export const LGASchema = SchemaFactory.createForClass(LGA);
