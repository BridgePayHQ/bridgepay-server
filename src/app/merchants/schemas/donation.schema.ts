import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';
import type { TransferFeeBreakdown } from '../transfer-pricing';
import mongoosePaginate from 'mongoose-paginate-v2';
import { WHOLE_KOBO } from './whole-kobo';

export type DonationDocument = HydratedDocument<Donation>;

export enum DonationSource {
  /** Given inside the BridgePay consumer app (purpose chosen by the donor). */
  APP = 'APP',
  /** Bank transfer into the organisation's account (SafeHaven credit webhook). */
  TRANSFER = 'TRANSFER',
  /** A referral commission BridgePay paid this organisation (BPT-COM-…). */
  COMMISSION = 'COMMISSION',
}

/**
 * One gift, credited to one purpose. The organisation-paid fee model (SRD
 * §11): `net_kobo` is what the purpose receives. Donor identity is stored
 * already masked ("Ada O.") — the app never sees more than that (MER-10).
 */
@Schema({
  timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' },
  collection: 'merchant_donations',
})
export class Donation {
  @Prop({ required: true, index: true })
  merchant_id: string;

  @Prop({ required: true, index: true })
  purpose_id: string;

  /** BridgePay consumer who gave, when it came through the app. */
  @Prop({ type: String, required: false, nullable: true, default: null })
  donor_user_id: string | null;

  /** Masked display name, or null for an anonymous gift (NFR-24). */
  @Prop({ type: String, required: false, nullable: true, default: null })
  donor_name: string | null;

  /** Only kept with the donor's consent; exported to the organisation (MER-31). */
  @Prop({ type: String, required: false, nullable: true, default: null })
  donor_email: string | null;

  @Prop({ default: false })
  is_anonymous: boolean;

  @Prop({ required: true, validate: WHOLE_KOBO })
  amount_kobo: number;

  @Prop({ required: true, default: 0, validate: WHOLE_KOBO })
  fee_kobo: number;

  @Prop({ required: true, validate: WHOLE_KOBO })
  net_kobo: number;

  /** BridgePay donation reference shown to both sides (SHI-13): BPD-<ulid>. */
  @Prop({ required: true, unique: true, index: true })
  reference: string;

  /** SafeHaven paymentReference/sessionId; unique so a replayed webhook can't double-credit. */
  @Prop({ required: false, unique: true, sparse: true })
  provider_reference?: string;

  @Prop({ type: String, enum: Object.values(DonationSource), required: true })
  source: DonationSource;

  /** How fee_kobo was made up, from the pricing sheet; absent on older gifts. */
  @Prop({ type: Object, required: false, default: null })
  fee_breakdown?: TransferFeeBreakdown | null;

  @Prop({ type: String, required: false, nullable: true, default: null })
  narration: string | null;

  /**
   * The sending bank's code for a bank transfer, from its NIP session id, so
   * the app can show that bank's logo. Null when unknown or for app gifts.
   */
  @Prop({ type: String, required: false, nullable: true, default: null })
  payer_bank_code: string | null;

  /**
   * When net_kobo was added to the purpose balance. Null for the moment
   * between the record being written and the credit landing; a null older
   * than a couple of minutes means that moment was interrupted.
   */
  @Prop({ type: Date, required: false, nullable: true, default: null })
  credited_at: Date | null;

  /** Set by the recovery job when the credit cannot be confirmed; cleared on repair. */
  @Prop({ type: String, required: false, nullable: true, default: null })
  review_reason: string | null;

  created_at: Date;
  updated_at: Date;
}

export const DonationSchema = SchemaFactory.createForClass(Donation);
DonationSchema.index({ merchant_id: 1, created_at: -1, _id: -1 });
DonationSchema.index({ merchant_id: 1, purpose_id: 1, created_at: -1 });
DonationSchema.plugin(mongoosePaginate);
