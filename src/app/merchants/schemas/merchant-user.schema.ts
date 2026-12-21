import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';
import mongoosePaginate from 'mongoose-paginate-v2';
import { UserRole } from '@common/enums/roles.enum';
import { UserStatus } from '@common/enums/status.enum';
import { IdentityType } from '../../auth/schemas/registration-session.schema';
import type { MerchantPhone } from './merchant.schema';

export type MerchantUserDocument = HydratedDocument<MerchantUser>;

/** SRD §5.5 role matrix. */
export enum MerchantRole {
  OWNER = 'owner',
  ADMIN = 'admin',
  TREASURER = 'treasurer',
  APPROVER = 'approver',
}

/**
 * A staff member of an organisation. The first one is the director whose
 * BVN/NIN was verified at registration (SafeHaven needs one verified
 * director for a corporate sub-account); the rest are invited later.
 */
@Schema({
  timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' },
  collection: 'merchant_users',
})
export class MerchantUser {
  @Prop({ required: true, index: true })
  merchant_id: string;

  @Prop({
    required: true,
    unique: true,
    index: true,
    lowercase: true,
    trim: true,
  })
  email: string;

  /** Excluded from query results by default — use `.select('+password')`. */
  @Prop({ required: true, select: false })
  password: string;

  @Prop({ required: true })
  firstname: string;

  @Prop()
  middlename?: string;

  @Prop({ required: true })
  lastname: string;

  /** From the BVN/NIN record, DD-MM-YYYY (same convention as users). */
  @Prop({ required: false })
  dob?: string;

  @Prop({
    type: String,
    required: false,
    enum: ['MALE', 'FEMALE', 'OTHER'],
    nullable: true,
    default: null,
  })
  gender: string | null;

  /** Phone from the BVN/NIN record. */
  @Prop({ type: Object, required: false })
  phone?: MerchantPhone;

  @Prop({ type: String, enum: Object.values(IdentityType), required: false })
  identity_type?: IdentityType;

  @Prop({ required: false, select: false })
  identity_number?: string;

  /** SafeHaven's `_id` for the identity record (the corporate account's `identityId`). */
  @Prop({ required: false })
  safehaven_identity_id?: string;

  @Prop({ type: String, enum: Object.values(MerchantRole), required: true })
  role: MerchantRole;

  /** Always `[UserRole.MERCHANT]`; what the JWT carries and the guard checks. */
  @Prop({
    type: [String],
    enum: Object.values(UserRole),
    default: [UserRole.MERCHANT],
  })
  roles: UserRole[];

  @Prop({
    type: String,
    enum: Object.values(UserStatus),
    default: UserStatus.ACTIVE,
  })
  status: UserStatus;

  @Prop({ default: false })
  is_deactivated: boolean;

  /** When the person deleted their account (or their organisation closed). */
  @Prop({ type: Date, required: false, nullable: true, default: null })
  deleted_at: Date | null;

  /**
   * End of the grace period: until then operations can restore the login;
   * after it the email is released (kept in archived_email).
   */
  @Prop({
    type: Date,
    required: false,
    nullable: true,
    default: null,
    index: true,
  })
  deletion_scheduled_for: Date | null;

  /** The email the person signed up with, kept after it was released. */
  @Prop({
    type: String,
    required: false,
    nullable: true,
    default: null,
    select: false,
  })
  archived_email: string | null;

  @Prop({ type: Date, required: false, nullable: true, default: null })
  login_released_at: Date | null;

  /**
   * When the identity details (name, phone, BVN/NIN, date of birth) are
   * anonymised: the end of the AML record-keeping period after deletion.
   */
  @Prop({
    type: Date,
    required: false,
    nullable: true,
    default: null,
    index: true,
  })
  records_purge_after: Date | null;

  @Prop({ type: Date, required: false, nullable: true, default: null })
  purged_at: Date | null;

  // ─── Transaction passcode (MER-23) ──────────────────────────────────────────

  /** bcrypt hash of the 4-digit passcode that confirms withdrawals. */
  @Prop({ required: false, select: false })
  transaction_pin?: string;

  @Prop({ default: 0, select: false })
  transaction_pin_attempts: number;

  /** Expo push tokens of the phones this person is signed in on. */
  @Prop({ type: [String], default: [] })
  push_tokens: string[];

  // ─── Invitation (staff added by the owner) ──────────────────────────────────

  /** When the owner invited them; null for the director who registered. */
  @Prop({ type: Date, required: false, nullable: true, default: null })
  invited_at: Date | null;

  /** The staff member who sent the invitation. */
  @Prop({ type: String, required: false, nullable: true, default: null })
  invited_by: string | null;

  /**
   * When they set their password from the invitation link. Until then they
   * show as "Invited" and cannot sign in.
   */
  @Prop({ type: Date, required: false, nullable: true, default: null })
  invite_accepted_at: Date | null;

  // ─── Password reset (emailed link) ──────────────────────────────────────────

  /** SHA-256 of the single-use token in the reset link. */
  @Prop({ required: false, select: false })
  password_reset_token_hash?: string;

  @Prop({ required: false, select: false })
  password_reset_expires_at?: Date;

  @Prop({ required: false })
  last_login?: Date;

  /** Wrong passwords since the last successful sign-in; cleared on success. */
  @Prop({ default: 0, select: false })
  failed_login_attempts: number;

  /** Sign-in refused until this passes (set after too many wrong passwords). */
  @Prop({ type: Date, required: false, select: false })
  login_locked_until?: Date;

  /** IPs that have completed a login, for new-device notices. */
  @Prop({ type: [String], default: [] })
  ip_addresses: string[];

  created_at: Date;
  updated_at: Date;
}

export const MerchantUserSchema = SchemaFactory.createForClass(MerchantUser);
MerchantUserSchema.plugin(mongoosePaginate);
// Duplicate checks at sign-up (identity-duplicates): one BVN/NIN, one phone.
MerchantUserSchema.index({ identity_number: 1 }, { sparse: true });
MerchantUserSchema.index({ 'phone.phone_number': 1 }, { sparse: true });
