import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

export type RegistrationSessionDocument = HydratedDocument<RegistrationSession>;

/**
 * Tracks where a user is in the multi-step registration flow.
 * Documents automatically expire 1 hour after creation via the TTL index.
 */
export enum RegistrationStep {
  /** Step 1 complete: email OTP has been sent. */
  EMAIL_OTP_PENDING = 1,
  /** Step 2 complete: email OTP verified, session token issued. */
  EMAIL_VERIFIED = 2,
  /** Step 3 complete: SafeHaven identity initiation triggered, phone OTP sent. */
  IDENTITY_SUBMITTED = 3,
  /** Step 4 complete: phone OTP validated, identity data confirmed. */
  IDENTITY_VERIFIED = 4,
}

export enum IdentityType {
  BVN = 'BVN',
  NIN = 'NIN',
}

export enum AccountType {
  PERSONAL = 'PERSONAL',
  BUSINESS = 'BUSINESS',
}

/** Identity data returned by SafeHaven after successful OTP validation. */
export interface VerifiedIdentity {
  firstName: string;
  middleName?: string;
  lastName: string;
  /** Normalised to YYYY-MM-DD. */
  dob: string;
  /** Phone number linked to the BVN/NIN. */
  phone: string;
  /** Mapped from SafeHaven gender ("m" → "MALE", "f" → "FEMALE"). */
  gender?: string;
  address?: {
    street?: string;
    city?: string;
    lga?: string;
    state?: string;
  };
}

@Schema({ collection: 'registration_sessions' })
export class RegistrationSession {
  /** One active session per email at a time. */
  @Prop({ required: true, unique: true, index: true })
  email: string;

  @Prop()
  referral_code?: string;

  // ─── Step 1-2: Email OTP ────────────────────────────────────────────────────

  @Prop()
  email_otp: string;

  @Prop({ required: true })
  email_otp_expires_at: Date;

  /** Wrong guesses since the code was issued; the code is voided at the cap. */
  @Prop({ default: 0 })
  email_otp_attempts: number;

  // ─── Step tracking ──────────────────────────────────────────────────────────

  @Prop({
    type: Number,
    enum: Object.values(RegistrationStep).filter((v) => typeof v === 'number'),
    default: RegistrationStep.EMAIL_OTP_PENDING,
  })
  step: RegistrationStep;

  // ─── Step 3: Identity submission ────────────────────────────────────────────

  @Prop({ type: String, enum: Object.values(AccountType) })
  account_type?: AccountType;

  /**
   * Set when an invited payment assistant is signing up through these
   * steps, so the duplicate BVN/NIN check looks at assistants, not users.
   */
  @Prop({ default: false })
  is_assistant?: boolean;

  @Prop({ type: String, enum: Object.values(IdentityType) })
  identity_type?: IdentityType;

  @Prop()
  identity_number?: string;

  /** Date of birth entered by the user (YYYY-MM-DD). Compared against SafeHaven data. */
  @Prop()
  entered_dob?: string;

  /** `_id` returned by SafeHaven's initiate endpoint. Used for validate + createSubAccount. */
  @Prop()
  safehaven_identity_id?: string;

  /** Paid SafeHaven lookups made in this session (capped; see IdentityLookupLimitsService). */
  @Prop({ default: 0 })
  identity_lookups?: number;

  /** Wrong identity codes since the last lookup; a new lookup is needed at the cap. */
  @Prop({ default: 0 })
  identity_otp_failures?: number;

  // ─── Step 4: Verified identity data ─────────────────────────────────────────

  @Prop({ type: Object })
  verified_identity?: VerifiedIdentity;

  // ─── TTL ─────────────────────────────────────────────────────────────────────

  /**
   * MongoDB TTL index: document is deleted when this timestamp is reached.
   * Set to `now + 1 hour` on creation; never updated.
   */
  @Prop({
    type: Date,
    expires: 0,
    default: () => new Date(Date.now() + 60 * 60 * 1000),
  })
  expires_at: Date;
}

export const RegistrationSessionSchema =
  SchemaFactory.createForClass(RegistrationSession);
