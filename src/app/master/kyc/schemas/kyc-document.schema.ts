import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document } from 'mongoose';
import * as mongoose from 'mongoose';
import mongoosePaginate from 'mongoose-paginate-v2';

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
  SELFIE = 'SELFIE',
  // Address proof
  UTILITY_BILL = 'UTILITY_BILL',
  HOME_ADDRESS = 'HOME_ADDRESS',
  // Social Media
  SOCIAL_MEDIA_PROFILE = 'SOCIAL_MEDIA_PROFILE',
  // Tier 3
  ENHANCED_DUE_DILIGENCE = 'ENHANCED_DUE_DILIGENCE',
  PROOF_OF_FUNDS = 'PROOF_OF_FUNDS',
  // Business — Level 1
  UTILITY_BILL_BUSINESS = 'UTILITY_BILL_BUSINESS',
  // Business — Level 2
  BUSINESS_REGISTRATION = 'BUSINESS_REGISTRATION',
  TIN = 'TIN',
  // Business — Level 3
  CAC_CERTIFICATE = 'CAC_CERTIFICATE',
  MEMORANDUM_AND_ARTICLES = 'MEMORANDUM_AND_ARTICLES',
  BOARD_RESOLUTION = 'BOARD_RESOLUTION',
  DIRECTORS_ID = 'DIRECTORS_ID',
  REFERENCE_LETTER = 'REFERENCE_LETTER',
}

/**
 * What a personal proof of address (a UTILITY_BILL document) is, sent as
 * metadata.proof_type so the reviewer knows what they are looking at.
 * Documents sent before this have none and were utility bills.
 */
export const PROOF_OF_ADDRESS_TYPES = {
  UTILITY_BILL: 'Utility Bill',
  BANK_STATEMENT: 'Bank Statement',
  RENTAL_AGREEMENT: 'Rental Agreement',
  PROPERTY_TAX_RECEIPT: 'Property Tax Receipt',
  GOVERNMENT_LETTER: 'Government Letter',
  OTHER: 'Other Proof of Address',
} as const;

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

  /** What the customer should do after a rejection. */
  @Prop()
  next_step?: string;

  @Prop()
  verified_at?: Date;

  @Prop()
  verified_by?: string;

  @Prop({ type: mongoose.Schema.Types.Mixed })
  metadata?: Record<string, any>;
}

export const KYCDocumentSchema = SchemaFactory.createForClass(KYCDocument);
KYCDocumentSchema.plugin(mongoosePaginate);
