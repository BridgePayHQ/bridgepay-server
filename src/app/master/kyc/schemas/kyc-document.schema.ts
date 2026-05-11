import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document } from 'mongoose';

export enum VerificationStatus {
  PENDING = 'PENDING',
  APPROVED = 'APPROVED',
  REJECTED = 'REJECTED',
}

export enum KYCDocumentType {
  // Identity
  BVN = 'BVN',
  NIN = 'NIN',
  DRIVERS_LICENSE = 'DRIVERS_LICENSE',
  PASSPORT = 'PASSPORT',
  VOTERS_CARD = 'VOTERS_CARD',
  // Address proof
  UTILITY_BILL = 'UTILITY_BILL',
  // Business
  CAC_CERTIFICATE = 'CAC_CERTIFICATE',
  MEMORANDUM_AND_ARTICLES = 'MEMORANDUM_AND_ARTICLES',
  DIRECTORS_ID = 'DIRECTORS_ID',
}

@Schema({ collection: 'kyc_documents', timestamps: true })
export class KYCDocument extends Document {
  @Prop({ required: true, index: true })
  user_id: string;

  @Prop({ required: true, enum: KYCDocumentType })
  type: KYCDocumentType;

  @Prop()
  document_number?: string;

  @Prop({ required: true, type: [Object] })
  files: Record<string, any>[];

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
  verified_by?: string;

  @Prop({ type: Object })
  metadata?: Record<string, any>;
}

export const KYCDocumentSchema = SchemaFactory.createForClass(KYCDocument);
