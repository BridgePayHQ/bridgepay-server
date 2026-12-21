import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';
import { UserRole } from '@common/enums/roles.enum';
import { UserStatus } from '@common/enums/status.enum';
import mongoosePaginate from 'mongoose-paginate-v2';


export type UserDocument = HydratedDocument<User>;

export interface UserPhone {
  phone_country_code: string;
  phone_number: string;
}

export interface NotificationPreferences {
  mobile_push_enabled: boolean;
  push_enabled: boolean;
  email_enabled: boolean;
  product_updates: boolean;
  transaction_alerts: boolean;
}

export enum EmploymentStatus {
  EMPLOYED = 'EMPLOYED',
  SELF_EMPLOYED = 'SELF_EMPLOYED',
  UNEMPLOYED = 'UNEMPLOYED',
  STUDENT = 'STUDENT',
  RETIRED = 'RETIRED',
  UNKNOWN = 'UNKNOWN',
}

export enum AccountType {
  PERSONAL = 'PERSONAL',
  BUSINESS = 'BUSINESS',
}

@Schema({
  timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' },
  collection: 'users',
})
export class User {
  @Prop({ required: true, unique: true, index: true, lowercase: true })
  email: string;

  @Prop({
    required: false,
    unique: true,
    index: true,
    lowercase: true,
    trim: true,
    sparse: true,
  })
  username?: string;

  /** Excluded from query results by default — use `.select('+password')` when needed. */
  @Prop({ required: true, select: false })
  password: string;

  @Prop({ required: false })
  firstname: string;

  @Prop()
  middlename?: string;

  @Prop({ required: false })
  lastname: string;

  /** Date of birth sourced from BVN/NIN verification (DD-MM-YYYY). */
  @Prop({ required: false })
  dob: string;

  @Prop({
    required: false,
    enum: ['MALE', 'FEMALE', 'OTHER'],
    nullable: true,
    default: null,
  })
  gender: string;

  /** Phone number from BVN/NIN identity verification. */
  @Prop({ type: Object, required: false })
  phone: UserPhone;

  @Prop({ required: false, type: String, nullable: true, default: null })
  address_id?: string;

  @Prop({ required: false, default: 'Nigeria' })
  nationality: string;

  /** The identity type used during registration (BVN or NIN). */
  @Prop({ required: false, enum: ['BVN', 'NIN'] })
  identity_type: string;

  /** The BVN or NIN number provided during registration. */
  @Prop({ required: false })
  identity_number: string;

  /** SafeHaven's `_id` for the identity verification record. */
  @Prop({ required: false, nullable: true, default: null })
  safehaven_identity_id?: string;

  /** SafeHaven's sub-account `_id` (populated after sub-account creation). */
  @Prop({ required: false, nullable: true, default: null })
  safehaven_id?: string;

  @Prop({
    required: false,
    nullable: true,
    default: null,
    enum: Object.values(EmploymentStatus),
  })
  employment_status: EmploymentStatus;

  @Prop({
    required: false,
    nullable: true,
    default: AccountType.PERSONAL,
    enum: Object.values(AccountType),
  })
  account_type: AccountType;

  @Prop({ required: false, type: String, nullable: true, default: null })
  next_of_kin_id?: string;

  @Prop({
    type: [String],
    enum: Object.values(UserRole),
    default: [UserRole.USER],
  })
  roles: UserRole[];

  @Prop({
    type: String,
    enum: Object.values(UserStatus),
    default: UserStatus.ACTIVE,
  })
  status: UserStatus;

  /** KYC tier level (0 = unverified, increases with KYC completion). */
  @Prop({ default: 0 })
  tier: number;

  @Prop({ required: false, nullable: true, default: null })
  kyc_approved_on?: Date;

  @Prop({ required: false, nullable: true, default: null })
  kyc_tier_2_identity_type?: string;

  /** True once admin or system verification is complete. */
  @Prop({ default: false })
  is_verified: boolean;

  @Prop({ default: false })
  is_email_verified: boolean;

  @Prop({ default: false })
  is_deactivated: boolean;

  @Prop({ required: false, nullable: true, default: null })
  deactivated_at?: Date;

  /**
   * Set only by a user-initiated account deletion (POST /users/deactivate).
   * The account is kept in a recoverable, deactivated state until this date;
   * after it, AccountPurgeService anonymises the record. Admin-initiated
   * deactivation never sets this, so admin restrictions are not purged.
   */
  @Prop({ required: false, nullable: true, default: null, index: true })
  deletion_scheduled_for?: Date;

  /** Set once the purge job has anonymised this account. Irreversible. */
  @Prop({ required: false, nullable: true, default: null })
  purged_at?: Date;

  @Prop({ select: false })
  login_otp?: string;

  @Prop({ select: false })
  login_otp_expires_at?: Date;

  @Prop({ select: false, default: 0 })
  login_otp_attempts?: number;

  @Prop({ select: false })
  security_otp?: string;

  @Prop({ select: false })
  security_otp_expires_at?: Date;

  @Prop({ select: false, default: 0 })
  security_otp_attempts?: number;

  @Prop()
  last_login?: Date;

  // Card Counters
  @Prop({ required: true, default: 0 })
  total_cards_count: number;

  @Prop({ required: true, default: 0 })
  active_cards_count: number;

  @Prop({ required: true, default: 0 })
  frozen_cards_count: number;

  @Prop({ required: true, default: 0 })
  deleted_cards_count: number;

  /** Managed automatically by Mongoose timestamps option. */
  created_at: Date;
  updated_at: Date;

  @Prop({ required: false, nullable: true, default: null })
  account_officer?: string;

  @Prop({ type: [String], default: [] })
  custom_permissions?: string[];

  @Prop({ required: false, nullable: true, default: null, select: false })
  transaction_pin?: string;

  @Prop({ select: false, default: 0 })
  transaction_pin_attempts?: number;

  @Prop({ select: false })
  transaction_pin_locked_until?: Date;

  @Prop({ select: false, default: 0 })
  transaction_pin_lock_count?: number;

  @Prop({ select: false })
  totp_secret?: string;

  @Prop({ default: false })
  totp_enabled: boolean;

  @Prop({ select: false, type: [String], default: [] })
  totp_backup_codes: string[];

  @Prop({ required: false, nullable: true, default: null })
  totp_verified_at?: Date;

  /** List of trusted/successful login IP addresses. */
  @Prop({ type: [String], default: [] })
  ip_addresses: string[];

  /** Unique shareable referral code assigned at registration (e.g. bp3x9k). */
  @Prop({ required: false, unique: true, sparse: true, index: true })
  referral_code?: string;

  /** _id of the user whose referral code was used during signup. */
  @Prop({ required: false, nullable: true, default: null })
  referred_by_id?: string;

  /** The referral code string that was entered during signup. */
  @Prop({ required: false, nullable: true, default: null })
  referred_by_code?: string;

  @Prop({
    type: {
      mobile_push_enabled: { type: Boolean, default: false },
      push_enabled: { type: Boolean, default: true },
      email_enabled: { type: Boolean, default: true },
      product_updates: { type: Boolean, default: true },
      transaction_alerts: { type: Boolean, default: true },
    },
    default: () => ({
      mobile_push_enabled: false,
      push_enabled: true,
      email_enabled: true,
      product_updates: true,
      transaction_alerts: true,
    }),
  })
  notification_preferences: NotificationPreferences;

  // One Expo push token per registered device — a user can be signed in on
  // multiple devices simultaneously and all of them should receive pushes.
  @Prop({ type: [String], default: [] })
  fcmTokens: string[];

  @Prop({ type: Object, required: false, default: null })
  profilePicture?: Record<string, any>;
}

export const UserSchema = SchemaFactory.createForClass(User);
UserSchema.plugin(mongoosePaginate);
// Duplicate checks at sign-up (identity-duplicates): one BVN/NIN, one phone.
UserSchema.index({ identity_number: 1 });
UserSchema.index({ 'phone.phone_number': 1 });
