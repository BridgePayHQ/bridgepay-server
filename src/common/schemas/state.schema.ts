import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document } from 'mongoose';

@Schema({ timestamps: true })
export class State {
  @Prop({ required: true, unique: true, type: String })
  id: string;

  @Prop({ required: true })
  name: string;

  @Prop({ required: true })
  country_id: string;

  @Prop({ required: false })
  code?: string;
}

export const StateSchema = SchemaFactory.createForClass(State);
