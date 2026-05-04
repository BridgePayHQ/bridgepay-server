import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';
import { UserRole } from '@common/enums/roles.enum';
import { UserStatus } from '@common/enums/status.enum';

import { Address, AddressSchema } from '@common/schemas/address.schema';

export type UserDocument = HydratedDocument<User> & { id: string };

export interface UserPhone {
  phone_country_code: string;
  phone_number: string;
}

export enum EmploymentStatus {
  EMPLOYED = 'EMPLOYED',
  SELF_EMPLOYED = 'SELF_EMPLOYED',
  UNEMPLOYED = 'UNEMPLOYED',
  UNKNOWN = 'UNKNOWN',
  RETIRED = 'RETIRED',
}

@Schema({
  timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' },
  collection: 'users',
})
export class User {
  /** Application-level unique ID (ULID). Separate from MongoDB's `_id`. */
  @Prop({ required: true, unique: true, index: true })
  id: string;

  @Prop({ required: false, type: String, nullable: true, default: null })
  sudo_id: string;

  @Prop({
    required: false,
    type: String,
    nullable: true,
    default: 'MAPLERAD_USER',
  })
  maplerad_id: string;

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

  @Prop({ required: false, type: AddressSchema, default: {} })
  address: Address;

  /** The identity type used during registration. */
  @Prop({ required: false, enum: ['BVN', 'NIN'] })
  identity_type: string;

  /** The BVN or NIN number provided during registration (identification_number). */
  @Prop({ required: false })
  identity_number: string;

  @Prop({ required: false, nullable: true, default: null })
  bvn?: string;

  @Prop({ required: false, nullable: true, default: null })
  identification_number?: string;

  /** SafeHaven's `_id` for the identity verification record (bvn_verification_id). */
  @Prop({ required: false, nullable: true, default: null })
  bvn_verification_id?: string;

  /** Deprecated/Secondary SafeHaven identity ID field. */
  @Prop()
  safehaven_identity_id?: string;

  /** SafeHaven's sub-account ID (populated after sub-account creation). */
  @Prop()
  safehaven_id?: string;

  @Prop({
    required: false,
    nullable: true,
    default: null,
    enum: Object.values(EmploymentStatus),
  })
  employment_status: EmploymentStatus;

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

  @Prop({ default: '0' })
  kyc_level: string;

  @Prop({ required: false, nullable: true, default: null })
  kyc_approved_on?: Date;

  @Prop({ required: false, nullable: true, default: null })
  kyc_tier_2_identity_type?: string;

  /** True once admin or system verification is complete. */
  @Prop({ default: false })
  is_verified: boolean;

  @Prop({ default: false })
  is_email_verified: boolean;

  @Prop({ select: false })
  login_otp?: string;

  @Prop({ select: false })
  login_otp_expires_at?: Date;

  @Prop({ select: false })
  security_otp?: string;

  @Prop({ select: false })
  security_otp_expires_at?: Date;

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

  @Prop({ required: true, default: false })
  mail_support: boolean;

  @Prop({ required: false, type: Boolean, default: false })
  is_product_notification_enabled: boolean;

  @Prop({ required: false, type: Boolean, default: false })
  is_alert_notification_enabled: boolean;

  @Prop({ required: false, nullable: true, default: null })
  account_officer?: string;

  @Prop({ type: [String], default: [] })
  custom_permissions?: string[];

  @Prop({ required: false, nullable: true, default: null, select: false })
  transaction_pin?: string;
}

export const UserSchema = SchemaFactory.createForClass(User);
