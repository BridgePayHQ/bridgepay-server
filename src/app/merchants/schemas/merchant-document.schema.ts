import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';
import { MerchantDocumentKind, MerchantDocumentStatus } from '../documents';

export type MerchantKycDocumentDocument = HydratedDocument<MerchantKycDocument>;

/**
 * One uploaded registration document (CAC certificate, proof of address…).
 * The file itself is private (MerchantDocumentStore); only operations can
 * open it, through the admin API.
 */
@Schema({
  timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' },
  collection: 'merchant_documents',
})
export class MerchantKycDocument {
  @Prop({ required: true, index: true })
  merchant_id: string;

  @Prop({
    type: String,
    enum: Object.values(MerchantDocumentKind),
    required: true,
  })
  kind: MerchantDocumentKind;

  @Prop({
    type: String,
    enum: Object.values(MerchantDocumentStatus),
    default: MerchantDocumentStatus.IN_REVIEW,
    index: true,
  })
  status: MerchantDocumentStatus;

  /** Where MerchantDocumentStore keeps the file. Never sent to the app. */
  @Prop({ required: true })
  storage_key: string;

  @Prop({ required: true })
  file_name: string;

  @Prop({ required: true })
  mime_type: string;

  @Prop({ required: true })
  size_bytes: number;

  @Prop({ required: true })
  uploaded_by: string;

  @Prop({ type: String, required: false, nullable: true, default: null })
  reviewed_by: string | null;

  @Prop({ type: Date, required: false, nullable: true, default: null })
  reviewed_at: Date | null;

  /** Shown to the organisation when a document is rejected. */
  @Prop({ type: String, required: false, nullable: true, default: null })
  rejection_reason: string | null;

  /** What the organisation should do after a rejection. */
  @Prop({ type: String, required: false, nullable: true, default: null })
  next_step: string | null;

  created_at: Date;
  updated_at: Date;
}

export const MerchantKycDocumentSchema =
  SchemaFactory.createForClass(MerchantKycDocument);
MerchantKycDocumentSchema.index({ merchant_id: 1, kind: 1, created_at: -1 });
