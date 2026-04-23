import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Types } from 'mongoose';

@Schema({ timestamps: true })
export class Currency {
  @Prop({ required: true, unique: true, type: String })
  id: string;

  @Prop({ required: true, unique: true })
  name: string;

  @Prop({ required: true, unique: true, minlength: 3, maxlength: 3 })
  code: string;

  @Prop({ required: true })
  symbol: string;

  @Prop({ required: true, default: 0 })
  precision: number;
}

export type CurrencyDocument = Currency & Document;
export const CurrencySchema = SchemaFactory.createForClass(Currency);
