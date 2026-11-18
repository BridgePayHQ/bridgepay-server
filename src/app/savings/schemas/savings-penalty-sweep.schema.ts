import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';
import { WHOLE_KOBO } from '../../merchants/schemas/whole-kobo';
import { FeeSweepStatus } from '../../merchants/schemas/merchant-fee-sweep.schema';

export type SavingsPenaltySweepDocument = HydratedDocument<SavingsPenaltySweep>;

export { FeeSweepStatus as PenaltySweepStatus };

/** Sweeps that took, or may have taken, money: they count as swept. */
export const PENALTY_SWEEP_TAKEN = [
  FeeSweepStatus.PENDING,
  FeeSweepStatus.PROCESSING,
  FeeSweepStatus.COMPLETED,
  FeeSweepStatus.NEEDS_REVIEW,
];

/**
 * One move of early-break penalties out of a user's SafeHaven sub-account
 * into BridgePay's revenue account. Recorded before the transfer is
 * requested, so money never moves without a record. Copies MerchantFeeSweep.
 */
@Schema({
  timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' },
  collection: 'savings_penalty_sweeps',
})
export class SavingsPenaltySweep {
  @Prop({ required: true, index: true })
  user_id: string;

  /** BPT-SVP-<ulid>: SafeHaven's paymentReference (the webhook skips it). */
  @Prop({ required: true, unique: true })
  reference: string;

  @Prop({ required: true, validate: WHOLE_KOBO })
  amount_kobo: number;

  @Prop({
    type: String,
    enum: Object.values(FeeSweepStatus),
    default: FeeSweepStatus.PENDING,
    index: true,
  })
  status: FeeSweepStatus;

  /** Penalties the user owed BridgePay, ever, when this was sized. */
  @Prop({ required: true, validate: WHOLE_KOBO })
  owed_kobo: number;

  @Prop({ type: String, default: null })
  provider_session_id: string | null;

  @Prop({ type: String, default: null })
  failure_reason: string | null;

  @Prop({ default: 0 })
  status_checks: number;

  @Prop({ type: Date, default: null })
  completed_at: Date | null;

  /**
   * When this completed sweep was taken off the wallet's owed_kobo and
   * master_balance (WalletLedgerService.settleSweep). Set once.
   */
  @Prop({ type: Date, default: null })
  ledger_settled_at: Date | null;

  /**
   * The user id while the sweep is open (PENDING / PROCESSING), unset once
   * it settles. Unique, so one user can never have two open sweeps, even
   * with two servers running the job.
   */
  @Prop({ type: String, default: undefined })
  open_for_user?: string;

  created_at: Date;
  updated_at: Date;
}

export const SavingsPenaltySweepSchema =
  SchemaFactory.createForClass(SavingsPenaltySweep);
SavingsPenaltySweepSchema.index(
  { open_for_user: 1 },
  { unique: true, partialFilterExpression: { open_for_user: { $type: 'string' } } },
);
