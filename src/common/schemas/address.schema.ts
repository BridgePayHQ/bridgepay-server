import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Types } from 'mongoose';

@Schema({ timestamps: true })
export class Address {
  @Prop({ required: true, type: Types.ObjectId, ref: 'User' })
  user_id: Types.ObjectId;

  @Prop({ required: true })
  street: string;

  @Prop({ required: true, type: Number, ref: 'LGA' })
  lga_id: number;

  @Prop({ required: true })
  city: string;

  @Prop({ required: true, type: Number, ref: 'State' })
  state_id: number;

  @Prop({ required: true, type: Types.ObjectId, ref: 'Country', default: null })
  country_id: Types.ObjectId;

  @Prop({ required: false, match: /^\d{5,10}$/ })
  postal_code?: string;
}

export type AddressDocument = Address & Document;
export const AddressSchema = SchemaFactory.createForClass(Address);
