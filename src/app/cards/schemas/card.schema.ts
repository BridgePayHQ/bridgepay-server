import * as moment from 'moment';
import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document } from 'mongoose';

@Schema({ timestamps: true })
export class Card {
  /** References User._id (as string). */
  @Prop({ required: true, type: String, index: true })
  user_id: string;

  /** References Wallet._id (as string). */
  @Prop({ required: true, type: String })
  wallet_id: string;

  @Prop({ required: true })
  card_name: string;

  @Prop({ required: true })
  card_type: string;

  @Prop({ required: true })
  card_number: string;

  @Prop({ required: true })
  expiry_month: string;

  @Prop({ required: true })
  expiry_year: string;

  @Prop({ required: true, select: false })
  cvv: string;

  @Prop({ required: true, default: 'ACTIVE' })
  status: string;

  @Prop({ required: true, default: () => moment.utc().toDate() })
  created_at: Date;

  @Prop({ required: true, default: Date.now })
  updated_at: Date;
}

export type CardDocument = Card & Document;
export const CardSchema = SchemaFactory.createForClass(Card);
