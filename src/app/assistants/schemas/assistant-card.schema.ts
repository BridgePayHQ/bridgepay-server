import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

export type AssistantCardDocument = HydratedDocument<AssistantCard>;

export type CardBrand = 'visa' | 'mastercard' | 'amex' | 'other';
export type CardType = 'bank' | 'virtual';

@Schema({
  timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' },
  collection: 'assistant_cards',
})
export class AssistantCard {
  @Prop({ required: true, index: true })
  assistant_id: string;

  /** First 6 digits of the card (BIN) */
  @Prop({ required: true, length: 6 })
  first_6: string;

  /** Last 4 digits of the card */
  @Prop({ required: true, length: 4 })
  last_4: string;

  @Prop({ required: true })
  cardholder_name: string;

  @Prop({ required: true, length: 2 })
  expiry_month: string;

  @Prop({ required: true, length: 2 })
  expiry_year: string;

  @Prop({ required: true, enum: ['visa', 'mastercard', 'amex', 'other'], default: 'other' })
  card_brand: CardBrand;

  /** 'bank' = external bank/foreign card used to process payments; 'virtual' = BridgePay-issued */
  @Prop({ required: true, enum: ['bank', 'virtual'], default: 'bank' })
  card_type: CardType;

  @Prop({ required: false })
  bank_name?: string;

  @Prop({ required: false })
  nickname?: string;

  created_at: Date;
  updated_at: Date;
}

export const AssistantCardSchema = SchemaFactory.createForClass(AssistantCard);
