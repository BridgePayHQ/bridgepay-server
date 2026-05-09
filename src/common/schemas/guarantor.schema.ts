import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';

@Schema({ timestamps: true })
export class Guarantor {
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

  @Prop({ required: false })
  address?: string;
}

export const GuarantorSchema = SchemaFactory.createForClass(Guarantor);
