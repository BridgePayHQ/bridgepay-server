import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import type { HydratedDocument } from 'mongoose';
import type { PricingSchedule } from '../pricing-schedule';

export enum PricingVersionStatus {
  /** Proposed; waits for a second admin to approve or reject it. */
  PENDING = 'pending',
  /** In force from `effective_from` until a later approved version's. */
  APPROVED = 'approved',
  REJECTED = 'rejected',
  /** Withdrawn before it took effect. */
  CANCELLED = 'cancelled',
}

export interface PricingActor {
  id: string;
  email: string | null;
}

/**
 * One version of BridgePay's fee schedule. Never edited once approved: a
 * change is a new version, so every charge can be traced to the prices it
 * was made under (`pricing_version` on fee breakdowns).
 */
@Schema({
  collection: 'pricing_versions',
  timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' },
  // Keep empty objects (no provider overrides yet) as they were approved.
  minimize: false,
})
export class PricingVersion {
  /** 1, 2, 3… */
  @Prop({ required: true, unique: true })
  version: number;

  @Prop({
    type: String,
    enum: Object.values(PricingVersionStatus),
    required: true,
    index: true,
  })
  status: PricingVersionStatus;

  @Prop({ type: Object, required: true })
  schedule: PricingSchedule;

  /** When it takes effect; set on approval (never in the past). */
  @Prop({ type: Date, default: null })
  effective_from: Date | null;

  /** Why it changes, from the proposer. */
  @Prop({ type: String, default: null })
  note: string | null;

  @Prop({ type: Object, required: true })
  proposed_by: PricingActor;

  @Prop({ type: Object, default: null })
  decided_by: PricingActor | null;

  @Prop({ type: Date, default: null })
  decided_at: Date | null;

  @Prop({ type: String, default: null })
  decision_reason: string | null;

  created_at: Date;
  updated_at: Date;
}

export type PricingVersionDocument = HydratedDocument<PricingVersion>;
export const PricingVersionSchema =
  SchemaFactory.createForClass(PricingVersion);
PricingVersionSchema.index({ status: 1, effective_from: -1 });
