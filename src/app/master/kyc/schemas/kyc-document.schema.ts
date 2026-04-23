import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document } from 'mongoose';

export enum VerificationStatus {
  PENDING = 'pending',
  APPROVED = 'approved',
  REJECTED = 'rejected',
}

@Schema({
  collection: 'kyc_documents',
  timestamps: true,
})
export class KYCDocument extends Document {
  @Prop({ required: true, index: true })
  user_id: string;

  @Prop({ required: true })
  document_type: string;

  @Prop({ required: true })
  document_url: string;

  @Prop()
  document_number: string;

  @Prop()
  expiry_date: Date;

  @Prop({
    type: String,
    enum: VerificationStatus,
    default: VerificationStatus.PENDING,
  })
  verification_status: string;

  @Prop()
  verified_by: string;

  @Prop()
  verified_at: Date;

  @Prop()
  rejection_reason: string;

  @Prop({ default: false })
  is_deleted: boolean;

  @Prop()
  created_at: Date;

  @Prop()
  updated_at: Date;

  @Prop({ type: Object })
  metadata?: Record<string, any>;
}

export const KYCDocumentSchema = SchemaFactory.createForClass(KYCDocument);

KYCDocumentSchema.pre('save', function (next) {
  if (!this.created_at) this.created_at = new Date();
  this.updated_at = new Date();
  next();
});
