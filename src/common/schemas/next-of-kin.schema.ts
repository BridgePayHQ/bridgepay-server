import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Types } from 'mongoose';

@Schema({ timestamps: true })
export class NextOfKin {
  @Prop({ required: true, type: Types.ObjectId, ref: 'User' })
  user_id: Types.ObjectId;

  @Prop({ required: true })
  first_name: string;

  @Prop({ required: true })
  last_name: string;

  @Prop({ required: true })
  relationship: string;

  @Prop({ required: true, unique: true })
  phone_number: string;

  @Prop({ required: true, unique: true })
  email: string;

  @Prop({ required: true })
  address: string;

  @Prop({ default: null })
  city?: string;

  @Prop({ type: Number, ref: 'State', default: null })
  state_id?: number;

  @Prop({ type: Number, ref: 'LGA', default: null })
  lga_id?: number;
}

export type NextOfKinDocument = NextOfKin & Document;
export const NextOfKinSchema = SchemaFactory.createForClass(NextOfKin);
