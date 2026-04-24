import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document } from 'mongoose';
import mongoosePaginate from 'mongoose-paginate-v2';

export enum TransactionType {
  CHARGE = 'charge',
  CARD = 'card',
  ACCOUNT = 'account',
  PAYMENT_REQUEST = 'payment-request',
  BANK_TRANSFER = 'bank-transfer',
  REFUND = 'refund',
}

export enum TransactionMode {
  CREDIT = 'CREDIT',
  DEBIT = 'DEBIT',
}

@Schema({ timestamps: true })
export class Transaction {
  @Prop({ required: true, type: String, index: true })
  user_id: string;

  @Prop({ required: true, type: Number })
  amount: number;

  @Prop({ required: true, type: Number, default: 0 })
  fee: number;

  @Prop({ required: false, type: Number, default: null })
  balance?: number;

  @Prop({ required: true, type: String })
  currency_code: string;

  @Prop({ required: false, type: String, maxlength: 255 })
  description?: string;

  @Prop({ required: true, unique: true, type: String })
  reference: string;

  @Prop({ required: true, type: String, enum: TransactionType })
  type: string;

  @Prop({ required: true, type: String, enum: TransactionMode })
  mode: string;

  @Prop({ required: true, type: String })
  status: string;

  @Prop({ required: false, type: String })
  transaction_status?: string;

  @Prop({ type: Object, default: {} })
  meta: Record<string, any>;

  @Prop({ required: true, default: () => new Date() })
  created_at: Date;

  @Prop({ required: true, default: Date.now })
  updated_at: Date;
}

export type TransactionDocument = Transaction & Document;
export const TransactionSchema = SchemaFactory.createForClass(Transaction);

TransactionSchema.plugin(mongoosePaginate);

TransactionSchema.pre('save', function (next) {
  if (!this.transaction_status && this.status) {
    this.transaction_status = this.status;
  }
  next();
});
