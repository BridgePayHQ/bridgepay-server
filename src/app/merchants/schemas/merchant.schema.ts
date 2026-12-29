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
  /**
   * Compliance hold: the organisation can still sign in, see its money and
   * upload documents, but nothing leaves it (no transfers or withdrawals)
   * until operations lift the hold. Used while a CAC record or document is
   * being re-checked.
   */
  UNDER_REVIEW = 'UNDER_REVIEW',
  SUSPENDED = 'SUSPENDED',
  DEACTIVATED = 'DEACTIVATED',
}

/**
 * The two kinds of organisation. What it actually is ("Church", "Retail
 * shop") is the organisation's own wording, kept in `type_detail`.
 */
export enum OrganisationType {
  BUSINESS = 'business',
  NON_PROFIT = 'non_profit',
}

/** Display names — the single source both apps read (GET /organisation-types). */
export const ORGANISATION_TYPE_LABELS: Record<OrganisationType, string> = {
  [OrganisationType.BUSINESS]: 'Profit / Business',
  [OrganisationType.NON_PROFIT]: 'Non-profit / Religious organisation',
};

/** Examples shown in the "specify" field once a type is picked. */
const ORGANISATION_TYPE_DETAIL_PLACEHOLDERS: Record<OrganisationType, string> =
  {
    [OrganisationType.BUSINESS]: 'e.g. Retail shop, Restaurant, Logistics',
    [OrganisationType.NON_PROFIT]: 'e.g. Church, Mosque, NGO, Foundation',
  };

export const TYPE_DETAIL_MIN_LENGTH = 2;
export const TYPE_DETAIL_MAX_LENGTH = 60;

export interface OrganisationTypeOption {
  value: OrganisationType;
  label: string;
  detail_placeholder: string;
}

/** In the order the registration picker shows them. */
export const ORGANISATION_TYPE_OPTIONS: OrganisationTypeOption[] =
  Object.values(OrganisationType).map((value) => ({
    value,
    label: ORGANISATION_TYPE_LABELS[value],
    detail_placeholder: ORGANISATION_TYPE_DETAIL_PLACEHOLDERS[value],
  }));

/**
 * The six types used before 30 Sep 2026, mapped to the wording that becomes
 * their `type_detail`. All of them were giving organisations, so they move to
 * NON_PROFIT (see organisation-type.migration.ts).
 */
export const LEGACY_ORGANISATION_TYPE_DETAILS: Record<string, string> = {
  church: 'Church',
  mosque: 'Mosque',
  ngo: 'NGO',
  foundation: 'Foundation',
  school: 'School',
  other: 'Other',
};

export interface MerchantAddress {
  state: string;
  lga: string;
  city: string;
  street: string;
  /** Codes from the place lists (src/app/locations); absent on older records. */
  country?: string;
  country_code?: string | null;
  state_code?: string | null;
  lga_code?: string | null;
  city_code?: string | null;
}

/** Another place the organisation works from, besides its registered address. */
export interface MerchantBranch extends MerchantAddress {
  id: string;
  /** "Lekki branch", "Ibadan parish". */
  name: string;
}

/**
 * What the organisation does, where and at what size, in its own words and
 * the fixed lists of merchant-profile.catalogue.ts. Filled in from Settings
 * → Business profile after sign-up; every field is optional until then.
 */
export interface MerchantProfile {
  description: string | null;
  /** A sector code, e.g. "food". */
  sector: string | null;
  /** A sub-category code under it, e.g. "food.restaurant". */
  sub_sector: string | null;
  founded_year: number | null;
  staff_band: string | null;
  /** Money coming in each month, as a band. */
  monthly_volume_band: string | null;
  website: string | null;
  /** Handles, without @ or the site's address. */
  instagram: string | null;
  facebook: string | null;
  x: string | null;
  /** E.164, e.g. +2348012345678. */
  whatsapp: string | null;
  branches: MerchantBranch[];
  updated_at: Date | null;
  updated_by: string | null;
  /** When every required field was first filled in. */
  completed_at: Date | null;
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
  /** Set when it came from a Super Admin's request (SettlementAccountService). */
  request_id?: string | null;
  approved_by?: string | null;
  approved_at?: Date | null;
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

  /** What the organisation is, in its own words: "Church", "Retail shop". */
  @Prop({
    type: String,
    required: false,
    nullable: true,
    default: null,
    trim: true,
    maxlength: TYPE_DETAIL_MAX_LENGTH,
  })
  type_detail: string | null;

  /** CAC RC/BN number — SafeHaven's `companyRegistrationNumber`. */
  @Prop({
    required: true,
    unique: true,
    index: true,
    uppercase: true,
    trim: true,
  })
  registration_number: string;

  /** Corrections an admin made to the CAC number, oldest first. */
  @Prop({
    type: [
      {
        from: String,
        to: String,
        reason: String,
        admin_id: String,
        at: Date,
        _id: false,
      },
    ],
    default: [],
  })
  registration_number_changes: {
    from: string;
    to: string;
    reason: string;
    admin_id: string;
    at: Date;
  }[];

  @Prop({ type: Object, required: true })
  address: MerchantAddress;

  /** Settings → Business profile (MerchantProfileService); null until first saved. */
  @Prop({ type: Object, required: false, default: null })
  profile: MerchantProfile | null;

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

  /**
   * Tries at asking SafeHaven for the collection account, the last one's
   * time and SafeHaven's error. Sign-up asks once; if that fails,
   * MerchantRegistrationService.retryMissingCollectionAccounts asks again.
   */
  @Prop({ type: Number, default: 0 })
  account_provision_attempts: number;

  @Prop({ type: Date, required: false, nullable: true, default: null })
  account_provision_attempted_at: Date | null;

  @Prop({ type: String, required: false, nullable: true, default: null })
  account_provision_error: string | null;

  // ─── Payouts & preferences ──────────────────────────────────────────────────

  @Prop({ type: Object, required: false, nullable: true, default: null })
  settlement_account: SettlementAccount | null;

  @Prop({ default: true })
  push_notifications: boolean;

  /**
   * The sub-account's KYC level at SafeHaven (1–3), from name enquiry on
   * its own account number. Decides the transfer limits; re-read daily.
   */
  @Prop({ type: Number, required: false, nullable: true, default: null })
  safehaven_kyc_level: number | null;

  /**
   * This organisation's own referral code, shared to refer people or other
   * businesses (same codes as the personal app's). Set at sign-up, or by an
   * admin for organisations from before referrals.
   */
  @Prop({ type: String, required: false, default: undefined })
  referral_code?: string;

  /** Who referred this organisation at sign-up, if anyone. */
  @Prop({ type: String, required: false, default: null })
  referred_by_id?: string | null;

  /** 'user' or 'merchant'. */
  @Prop({ type: String, required: false, default: null })
  referred_by_type?: string | null;

  @Prop({ type: String, required: false, default: null })
  referred_by_code?: string | null;

  @Prop({ type: Date, required: false, nullable: true, default: null })
  kyc_level_checked_at: Date | null;

  @Prop({ type: Date, required: false, nullable: true, default: null })
  approved_at: Date | null;

  /**
   * The current compliance hold (status UNDER_REVIEW), or null. The reason
   * is for operations only; the organisation is told its account is being
   * reviewed, not why. `previous_status` is what lifting the hold restores.
   */
  @Prop({
    type: {
      reason: String,
      by: String,
      at: Date,
      previous_status: String,
      _id: false,
    },
    required: false,
    default: null,
  })
  review_hold: {
    reason: string;
    by: string;
    at: Date;
    previous_status: MerchantStatus;
  } | null;

  /**
   * Held while a fee sweep runs for this organisation (merchant-fee-sweep):
   * one sweep at a time, whoever starts it. Expires on its own after a crash.
   */
  @Prop({ type: Date, required: false, nullable: true, default: null })
  fee_sweep_lock_until: Date | null;

  /**
   * Held while a payout's daily-limit check and its record are written
   * (withdrawals.service), so two payouts at the same moment can't both
   * pass a limit only one of them fits. Expires on its own.
   */
  @Prop({ type: Date, required: false, nullable: true, default: null })
  payout_lock_until: Date | null;

  /** The owner asked to close the organisation (Settings → Delete account). */
  @Prop({ type: Date, required: false, nullable: true, default: null })
  closure_requested_at: Date | null;

  @Prop({ type: String, required: false, nullable: true, default: null })
  closure_requested_by: string | null;

  @Prop({ type: String, required: false, nullable: true, default: null })
  closure_reason: string | null;

  /** Operations confirmed the closure; the organisation is DEACTIVATED. */
  @Prop({ type: Date, required: false, nullable: true, default: null })
  closed_at: Date | null;

  created_at: Date;
  updated_at: Date;
}

export const MerchantSchema = SchemaFactory.createForClass(Merchant);
// One code, one owner: unique across organisations (users are checked too).
MerchantSchema.index({ referral_code: 1 }, { unique: true, sparse: true });
MerchantSchema.plugin(mongoosePaginate);
// Admin filters on the business profile (GET /admin/merchants).
MerchantSchema.index({ 'profile.sector': 1 }, { sparse: true });
