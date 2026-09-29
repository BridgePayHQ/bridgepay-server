import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';
import mongoosePaginate from 'mongoose-paginate-v2';

export type MerchantDocument = HydratedDocument<Merchant>;

/**
 * Lifecycle of an organisation. A merchant can sign in from the moment it
 * registers, but withdrawals stay locked until BridgePay operations approve
 * the organisation (SRD MER-03).
 */
export enum MerchantStatus {
  PENDING_APPROVAL = 'PENDING_APPROVAL',
  ACTIVE = 'ACTIVE',
  SUSPENDED = 'SUSPENDED',
  DEACTIVATED = 'DEACTIVATED',
}

export enum OrganisationType {
  CHURCH = 'church',
  MOSQUE = 'mosque',
  NGO = 'ngo',
  FOUNDATION = 'foundation',
  SCHOOL = 'school',
  OTHER = 'other',
}

/** Display names — the single source both apps read (GET /organisation-types). */
export const ORGANISATION_TYPE_LABELS: Record<OrganisationType, string> = {
  [OrganisationType.CHURCH]: 'Church',
  [OrganisationType.MOSQUE]: 'Mosque',
  [OrganisationType.NGO]: 'NGO',
  [OrganisationType.FOUNDATION]: 'Foundation',
  [OrganisationType.SCHOOL]: 'School',
  [OrganisationType.OTHER]: 'Other',
};

export interface OrganisationTypeOption {
  value: OrganisationType;
  label: string;
}

/** In the order the registration picker shows them. */
export const ORGANISATION_TYPE_OPTIONS: OrganisationTypeOption[] =
  Object.values(OrganisationType).map((value) => ({
    value,
    label: ORGANISATION_TYPE_LABELS[value],
  }));

export interface MerchantAddress {
  state: string;
  lga: string;
  city: string;
  street: string;
}

export interface MerchantPhone {
  phone_country_code: string;
  phone_number: string;
}

/**
 * Where payouts go. Set and verified by operations (NFR-27); the app never
 * accepts a free-form beneficiary.
 */
export interface SettlementAccount {
  bank_name: string;
  bank_code: string;
  account_number: string;
  account_name: string;
  verified: boolean;
}

@Schema({
  timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' },
  collection: 'merchants',
})
export class Merchant {
  @Prop({ required: true, trim: true })
  name: string;

  @Prop({ type: String, enum: Object.values(OrganisationType), required: true })
  type: OrganisationType;

  /** CAC RC/BN number — SafeHaven's `companyRegistrationNumber`. */
  @Prop({
    required: true,
    unique: true,
    index: true,
    uppercase: true,
    trim: true,
  })
  registration_number: string;

  @Prop({ type: Object, required: true })
  address: MerchantAddress;

  /** The owner's verified email at registration; used for SafeHaven too. */
  @Prop({ required: true, lowercase: true, trim: true })
  email: string;

  @Prop({ type: Object, required: true })
  phone: MerchantPhone;

  @Prop({ type: String, required: false, nullable: true, default: null })
  logo_url: string | null;

  @Prop({
    type: String,
    enum: Object.values(MerchantStatus),
    default: MerchantStatus.PENDING_APPROVAL,
    index: true,
  })
  status: MerchantStatus;

  /** The staff member who registered the organisation. */
  @Prop({ required: true, index: true })
  owner_id: string;

  // ─── SafeHaven collection account ───────────────────────────────────────────

  /** SafeHaven's `_id` for the corporate sub-account; null until provisioned. */
  @Prop({
    type: String,
    required: false,
    nullable: true,
    default: null,
    index: true,
  })
  safehaven_id: string | null;

  @Prop({
    type: String,
    required: false,
    nullable: true,
    default: null,
    index: true,
  })
  account_number: string | null;

  @Prop({ type: String, required: false, nullable: true, default: null })
  account_name: string | null;

  @Prop({ default: 'Safe Haven MFB' })
  bank: string;

  /** Idempotency reference sent as SafeHaven `externalReference`. */
  @Prop({ type: String, required: false, nullable: true, default: null })
  account_reference: string | null;

  // ─── Payouts & preferences ──────────────────────────────────────────────────

  @Prop({ type: Object, required: false, nullable: true, default: null })
  settlement_account: SettlementAccount | null;

  @Prop({ default: true })
  push_notifications: boolean;

  @Prop({ type: Date, required: false, nullable: true, default: null })
  approved_at: Date | null;

  created_at: Date;
  updated_at: Date;
}

export const MerchantSchema = SchemaFactory.createForClass(Merchant);
MerchantSchema.plugin(mongoosePaginate);
