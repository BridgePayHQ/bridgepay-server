import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';
import { UserRole } from '@common/enums/roles.enum';

export type UserDocument = HydratedDocument<User> & { id: string };

export interface UserPhone {
  phone_country_code: string;
  phone_number: string;
}

@Schema({ timestamps: true, collection: 'users' })
export class User {
  /** Application-level unique ID (ULID). Separate from MongoDB's `_id`. */
  @Prop({ required: true, unique: true, index: true })
  id: string;

  @Prop({ required: true, unique: true, index: true, lowercase: true })
  email: string;

  /** Excluded from query results by default — use `.select('+password')` when needed. */
  @Prop({ required: true, select: false })
  password: string;

  @Prop({ required: true })
  firstname: string;

  @Prop()
  middlename?: string;

  @Prop({ required: true })
  lastname: string;

  /** Date of birth sourced from BVN/NIN verification (YYYY-MM-DD). */
  @Prop({ required: true })
  dob: string;

  @Prop({ enum: ['M', 'F', 'OTHER'] })
  gender?: string;

  /** Phone number from BVN/NIN identity verification. */
  @Prop({ type: Object, required: true })
  phone: UserPhone;

  /** The identity type used during registration. */
  @Prop({ required: true, enum: ['BVN', 'NIN'] })
  identity_type: string;

  /** The BVN or NIN number provided during registration. */
  @Prop({ required: true })
  identity_number: string;

  /** SafeHaven's `_id` for the identity verification record. */
  @Prop()
  safehaven_identity_id?: string;

  /** SafeHaven's sub-account ID (populated after sub-account creation). */
  @Prop()
  safehaven_id?: string;

  @Prop({
    type: [String],
    enum: Object.values(UserRole),
    default: [UserRole.USER],
  })
  roles: UserRole[];

  /** KYC tier level (0 = unverified, increases with KYC completion). */
  @Prop({ type: Number, default: 0 })
  tier: number;

  @Prop({ type: Number, default: 0 })
  kyc_level: number;

  /** True once admin or system verification is complete. */
  @Prop({ default: false })
  is_verified: boolean;

  @Prop({ default: false })
  is_email_verified: boolean;

  @Prop({ select: false })
  login_otp?: string;

  @Prop({ select: false })
  login_otp_expires_at?: Date;

  @Prop()
  last_login?: Date;
}

export const UserSchema = SchemaFactory.createForClass(User);
