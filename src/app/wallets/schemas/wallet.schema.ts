import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

export type WalletDocument = HydratedDocument<Wallet>;

@Schema({ timestamps: true, collection: 'wallets' })
export class Wallet {
  /** Application-level unique ID (ULID). */
  @Prop({ required: true, unique: true, index: true })
  id: string;

  /** References User.id (not MongoDB _id). */
  @Prop({ required: true, index: true })
  user_id: string;

  @Prop({ required: true })
  wallet_name: string;

  /** ISO currency code, e.g. 'NGN'. (Mapping to currency_id in backend) */
  @Prop({ required: true, default: 'NGN' })
  currency_code: string;

  /** Balance in the smallest currency unit (kobo for NGN). */
  @Prop({ required: true, default: 0 })
  balance: number;

  @Prop({ required: false, nullable: true, default: null })
  account_id?: string;

  @Prop({ required: true, default: () => new Date() })
  created_at: Date;

  @Prop({ required: true, default: Date.now })
  updated_at: Date;
}

export const WalletSchema = SchemaFactory.createForClass(Wallet);
