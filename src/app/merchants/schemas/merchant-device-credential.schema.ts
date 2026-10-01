import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

export type MerchantDeviceCredentialDocument =
  HydratedDocument<MerchantDeviceCredential>;

/**
 * Fingerprint / Face ID sign-in for one phone. The phone holds a random
 * secret in its keychain, readable only after the OS biometric check; the
 * server keeps only its SHA-256. Each sign-in replaces the secret, so a
 * copied one works at most once. Switched off by "Not you?", a password
 * reset, removal from the team, or a wrong secret.
 */
@Schema({
  timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' },
  collection: 'merchant_device_credentials',
})
export class MerchantDeviceCredential {
  @Prop({ required: true, index: true })
  staff_id: string;

  @Prop({ required: true })
  merchant_id: string;

  @Prop({ required: true, select: false })
  secret_hash: string;

  /** What the phone called itself, e.g. "iPhone 15". */
  @Prop({ type: String, required: false, nullable: true, default: null })
  device_name: string | null;

  @Prop({ type: Date, required: false, nullable: true, default: null })
  last_used_at: Date | null;

  @Prop({
    type: Date,
    required: false,
    nullable: true,
    default: null,
    index: true,
  })
  revoked_at: Date | null;

  @Prop({ type: String, required: false, nullable: true, default: null })
  revoke_reason: string | null;

  created_at: Date;
  updated_at: Date;
}

export const MerchantDeviceCredentialSchema = SchemaFactory.createForClass(
  MerchantDeviceCredential,
);
