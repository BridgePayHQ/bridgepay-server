import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Types } from 'mongoose';

@Schema({ timestamps: true })
export class Country {
  @Prop({ required: true })
  name: string;

  @Prop({ required: true, minlength: 2, maxlength: 2, unique: true })
  code: string;

  // String ref — avoids cross-module schema dependency on Currency
  @Prop({ required: true, type: Types.ObjectId, ref: 'Currency' })
  currency_id: Types.ObjectId;

  @Prop({ required: true })
  phone_code: string;
}

export type CountryDocument = Country & Document;
export const CountrySchema = SchemaFactory.createForClass(Country);
