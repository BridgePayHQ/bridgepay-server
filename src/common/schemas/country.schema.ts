import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Types } from 'mongoose';

@Schema({ timestamps: true })
export class Country {
  @Prop({ required: true, unique: true, type: String })
  id: string;

  @Prop({ required: true })
  name: string;

  @Prop({ required: true, minlength: 2, maxlength: 2 })
  code: string;

  @Prop({ required: true })
  currency_id: string;

  @Prop({ required: true })
  phone_code: string;
}

export const CountrySchema = SchemaFactory.createForClass(Country);
