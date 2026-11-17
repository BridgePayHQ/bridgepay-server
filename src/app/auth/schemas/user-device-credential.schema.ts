import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

export type UserDeviceCredentialDocument = HydratedDocument<UserDeviceCredential>;

/**
 * Fingerprint / Face ID sign-in for one phone (user app). Same design as
 * MerchantDeviceCredential: the phone keeps a random secret in its keychain,
 * readable only after the OS biometric check; the server keeps only its
 * SHA-256. Each sign-in replaces the secret, so a copied one works at most
 * once. Switched off by "Not you?", a password reset or change, or a wrong
 * secret.
 */
@Schema({
  timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' },
  collection: 'user_device_credentials',
})
export class UserDeviceCredential {
  @Prop({ required: true, index: true })
  user_id: string;

  @Prop({ required: true, select: false })
  secret_hash: string;

  /** What the phone called itself, e.g. "iPhone 15". */
  @Prop({ type: String, required: false, default: null })
  device_name: string | null;

  @Prop({ type: Date, required: false, default: null })
  last_used_at: Date | null;

  @Prop({ type: Date, required: false, default: null, index: true })
  revoked_at: Date | null;

  @Prop({ type: String, required: false, default: null })
  revoke_reason: string | null;

  created_at: Date;
  updated_at: Date;
}

export const UserDeviceCredentialSchema = SchemaFactory.createForClass(UserDeviceCredential);
