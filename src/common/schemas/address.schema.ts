import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document } from 'mongoose';

@Schema({ _id: false })
export class Address {
  @Prop({ required: false, default: '' })
  street: string;

  @Prop({ required: false, default: '' })
  city: string;

  @Prop({ required: false, default: '' })
  lga: string;

  @Prop({ required: false, default: '' })
  state: string;

  @Prop({ required: false, default: 'NG' })
  country: string;

  @Prop({ required: false, default: '' })
  postal_code: string;
}

export const AddressSchema = SchemaFactory.createForClass(Address);
