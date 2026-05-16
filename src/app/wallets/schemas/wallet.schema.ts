import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

export type WalletDocument = HydratedDocument<Wallet>;

@Schema({
  timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' },
  collection: 'wallets',
})
export class Wallet {
  /** References User._id (as string). */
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

  /** Accumulated referral commissions (kobo). Withdrawn separately to main balance. */
  @Prop({ required: true, default: 0 })
  commission_balance: number;

  /** Total lifetime commission earned (kobo) — for record-keeping. */
  @Prop({ required: true, default: 0 })
  total_commission_earned: number;

  /** SafeHaven account_id linked to this wallet (if provisioned). */
  @Prop({ required: false, nullable: true, default: null })
  account_id?: string;

  /** Managed automatically by Mongoose timestamps option. */
  created_at: Date;
  updated_at: Date;
}

export const WalletSchema = SchemaFactory.createForClass(Wallet);
