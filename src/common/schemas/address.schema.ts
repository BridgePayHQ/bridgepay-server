import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

export type AddressDocument = HydratedDocument<Address>;

@Schema({ timestamps: true })
export class Address {
  @Prop({ required: false, default: '' })
  street: string;

  @Prop({ required: false, default: '' })
  city: string;

  @Prop({ required: false, default: '' })
  lga: string;

  @Prop({ required: false, default: '' })
  state: string;

  @Prop({ required: false, default: 'Nigeria' })
  country: string;

  @Prop({ required: false, default: '' })
  postal_code: string;
}

export const AddressSchema = SchemaFactory.createForClass(Address);
