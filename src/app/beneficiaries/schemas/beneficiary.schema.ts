import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

export type BeneficiaryDocument = HydratedDocument<Beneficiary>;

export enum BeneficiaryKind {
  /** Another BridgePay user (book transfer). */
  BRIDGEPAY = 'bridgepay',
  /** An account at another bank (NIP transfer). */
  BANK = 'bank',
}

/**
 * Someone a user has sent money to, saved automatically on every transfer
 * so the next one can start from a tap ("Recents"). The user can pin any of
 * them as a favourite. The account is still confirmed by name enquiry on
 * every transfer, so a stale name here is never used to send money.
 */
@Schema({
  timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' },
  collection: 'beneficiaries',
})
export class Beneficiary {
  @Prop({ required: true })
  user_id: string;

  @Prop({ required: true, enum: BeneficiaryKind })
  kind: BeneficiaryKind;

  @Prop({ required: true })
  account_number: string;

  /** As name enquiry (bank) or the recipient's profile (BridgePay) gave it on the last transfer. */
  @Prop({ required: true })
  account_name: string;

  /** NIP bank code; empty for BridgePay recipients. */
  @Prop({ default: '' })
  bank_code: string;

  @Prop({ default: '' })
  bank_name: string;

  /** BridgePay recipients only. */
  @Prop({ default: null, type: String })
  recipient_user_id: string | null;

  @Prop({ default: null, type: String })
  recipient_username: string | null;

  @Prop({ default: false })
  is_favourite: boolean;

  @Prop({ default: null, type: Date })
  favourited_at: Date | null;

  /** Null when the beneficiary was favourited before any transfer was recorded. */
  @Prop({ default: null, type: Date })
  last_sent_at: Date | null;

  @Prop({ default: 0 })
  transfer_count: number;

  created_at: Date;
  updated_at: Date;
}

export const BeneficiarySchema = SchemaFactory.createForClass(Beneficiary);
BeneficiarySchema.index(
  { user_id: 1, kind: 1, bank_code: 1, account_number: 1 },
  { unique: true },
);
BeneficiarySchema.index({ user_id: 1, kind: 1, last_sent_at: -1 });
BeneficiarySchema.index({ user_id: 1, kind: 1, is_favourite: 1, favourited_at: -1 });
