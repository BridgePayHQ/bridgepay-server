import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

export type AccountDocument = HydratedDocument<Account>;

/**
 * A bank account record linked to a user's wallet.
 * Created during registration when a SafeHaven virtual account is provisioned.
 */
@Schema({ timestamps: true, collection: 'accounts' })
export class Account {
  /** Application-level unique ID (ULID). */
  @Prop({ required: true, unique: true, index: true })
  id: string;

  /** References User.id. */
  @Prop({ required: true, index: true })
  user_id: string;

  /** References Wallet.id. */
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

  /** Legacy field to satisfy unique index 'number_1' in existing databases. */
  @Prop({ required: false, unique: true, sparse: true })
  number?: string;

  @Prop({ required: true })
  name: string;

  @Prop({ required: true })
  bank: string;

  /** SafeHaven's internal `_id` for this sub-account. Stored so we can call GET /accounts/{id} later (balance, status). */
  @Prop({ type: String, default: null })
  safehaven_id: string | null;
}

export const AccountSchema = SchemaFactory.createForClass(Account);
