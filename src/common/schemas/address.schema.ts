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

  // Codes from the place lists (src/app/locations): what reports group on,
  // so "lagos" and "Lagos State" are the same place. Null where the value
  // was typed (no list for that level, or "Other").

  /** ISO 3166-1 alpha-2, e.g. NG. */
  @Prop({ type: String, default: null, index: true })
  country_code: string | null;

  /** ISO 3166-2, e.g. NG-LA. */
  @Prop({ type: String, default: null, index: true })
  state_code: string | null;

  /** e.g. NG-LA-ALIMOSHO. */
  @Prop({ type: String, default: null, index: true })
  lga_code: string | null;

  /** e.g. NG-LA-ALIMOSHO-EGBE-IDIMU; null when typed. */
  @Prop({ type: String, default: null, index: true })
  city_code: string | null;

  /**
   * Part of it could not be matched to the lists (an address from before
   * the lists, or from BVN records): the customer is asked to confirm it.
   */
  @Prop({ type: Boolean, default: false })
  needs_confirmation: boolean;
}

export const AddressSchema = SchemaFactory.createForClass(Address);
