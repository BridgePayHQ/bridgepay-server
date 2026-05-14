import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

export type NextOfKinDocument = HydratedDocument<NextOfKin>;

@Schema({ timestamps: true })
export class NextOfKin {
  /** References User._id (as string). */
  @Prop({ required: true })
  user_id: string;

  @Prop({ required: true })
  firstname: string;

  @Prop({ required: true })
  lastname: string;

  @Prop({ required: true })
  relationship: string;

  @Prop({ required: true })
  phone: string;

  @Prop({ required: false })
  email?: string;

  /** References Address._id (as string). */
  @Prop({ required: false, type: String, nullable: true, default: null })
  address_id?: string;
}

export const NextOfKinSchema = SchemaFactory.createForClass(NextOfKin);
