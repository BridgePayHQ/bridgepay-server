import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document } from 'mongoose';

export enum VerificationStatus {
  PENDING = 'PENDING',
  APPROVED = 'APPROVED',
  REJECTED = 'REJECTED',
}

export enum KYCDocumentType {
  BVN = 'BVN',
  NIN = 'NIN',
  DRIVERS_LICENSE = 'DRIVERS_LICENSE',
  PASSPORT = 'PASSPORT',
  VOTERS_CARD = 'VOTERS_CARD',
  UTILITY_BILL = 'UTILITY_BILL',
}

@Schema({ collection: 'kyc_documents', timestamps: true })
export class KYCDocument extends Document {
  @Prop({ required: true, index: true })
  user_id: string;

  @Prop({ required: true, enum: KYCDocumentType })
  type: KYCDocumentType;

  @Prop({ required: true })
  document_number: string;

  @Prop({ required: true })
  file_url: string;

  @Prop({
    required: true,
    enum: VerificationStatus,
    default: VerificationStatus.PENDING,
  })
  status: VerificationStatus;

  @Prop()
  rejection_reason?: string;

  @Prop()
  verified_at?: Date;

  @Prop()
  verified_by?: string; // Admin user ID

  @Prop({ type: Object })
  metadata?: Record<string, any>;
}

export const KYCDocumentSchema = SchemaFactory.createForClass(KYCDocument);
