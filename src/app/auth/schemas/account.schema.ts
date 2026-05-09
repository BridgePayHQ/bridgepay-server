import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

export type AccountDocument = HydratedDocument<Account>;

/**
 * A bank account record linked to a user's wallet.
 * Created during registration when a SafeHaven virtual account is provisioned.
 */
@Schema({ timestamps: true, collection: 'accounts' })
export class Account {
  /** References User._id (as string). */
  @Prop({ required: true, index: true })
  user_id: string;

  /** References Wallet._id (as string). */
  @Prop({ required: true })
  wallet_id: string;

  /** Unique reference used when creating the sub-account at the provider. */
  @Prop({ required: true, unique: true })
  reference: string;

  /** Payment provider that owns this account (e.g. 'safeheaven'). */
  @Prop({ required: true })
  provider: string;

  @Prop({ required: true, unique: true })
  account_number: string;

  @Prop({ required: true })
  name: string;

  @Prop({ required: true })
  bank: string;

  /** SafeHaven's internal `_id` for this sub-account. */
  @Prop({ type: String, default: null })
  safehaven_id: string | null;
}

export const AccountSchema = SchemaFactory.createForClass(Account);
