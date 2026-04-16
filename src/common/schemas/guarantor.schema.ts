import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Types } from 'mongoose';

@Schema({ timestamps: true })
export class Guarantor {
  @Prop({ required: true, type: Types.ObjectId, ref: 'PaymentAssistant' })
  payment_assistant_id: Types.ObjectId;

  @Prop({ required: true })
  first_name: string;

  @Prop({ required: true })
  last_name: string;

  @Prop({ required: true, unique: true })
  email: string;

  @Prop({ required: true, unique: true })
  phone_number: string;

  @Prop({ required: true })
  office_document_id: string;
}

export type GuarantorDocument = Guarantor & Document;
export const GuarantorSchema = SchemaFactory.createForClass(Guarantor);
