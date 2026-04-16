import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document } from 'mongoose';

@Schema({ timestamps: true })
export class State {
  @Prop({ required: true, unique: true })
  id: number;

  @Prop({ required: true, unique: true })
  name: string;

  @Prop({ required: true, unique: true })
  short_code: string;

  @Prop({ required: true, default: Date.now })
  created_at: Date;
}

export type StateDocument = State & Document;
export const StateSchema = SchemaFactory.createForClass(State);
