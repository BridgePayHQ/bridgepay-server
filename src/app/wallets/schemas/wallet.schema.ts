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

  /** ISO currency code, e.g. 'NGN'. */
  @Prop({ required: true, default: 'NGN' })
  currency_code: string;

  /** Balance in the smallest currency unit (kobo for NGN). */
  @Prop({ required: true, default: 0 })
  balance: number;
}

export const WalletSchema = SchemaFactory.createForClass(Wallet);
