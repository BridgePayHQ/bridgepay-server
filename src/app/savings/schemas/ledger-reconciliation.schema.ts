import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';
import mongoosePaginate from 'mongoose-paginate-v2';

export type LedgerReconciliationDocument = HydratedDocument<LedgerReconciliation>;

export enum ReconciliationStatus {
  MATCH = 'match',
  MISMATCH = 'mismatch',
  /** Money was mid-move; checked again on the next run. */
  SKIPPED = 'skipped',
  /** SafeHaven couldn't be read. */
  ERROR = 'error',
}

/**
 * One user's daily check of the wallet ledger (WALLET_BALANCE_MODEL.md):
 *   master_balance = SafeHaven's balance        (difference_kobo)
 *   saved_kobo     = Σ goal balances            (saved_kobo vs plans_kobo)
 *   held_kobo      = Σ open balance holds       (held_kobo vs holds_kobo)
 *   owed_kobo      = unswept fees + penalties   (owed_kobo vs expected_owed_kobo)
 * Any difference is a mismatch and an ops alert; a master difference (a
 * missed webhook) is also corrected by a sync.
 */
@Schema({
  timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' },
  collection: 'ledger_reconciliations',
})
export class LedgerReconciliation {
  @Prop({ required: true, index: true })
  user_id: string;

  /** Lagos date of the run, YYYY-MM-DD ('adhoc-…' for an admin check). */
  @Prop({ required: true })
  run_date: string;

  @Prop({
    type: String,
    enum: Object.values(ReconciliationStatus),
    required: true,
  })
  status: ReconciliationStatus;

  @Prop({ type: Number, default: null })
  safehaven_kobo: number | null;

  /** The available balance (wallet.balance) when checked. */
  @Prop({ default: 0 })
  wallet_kobo: number;

  /** wallet.master_balance before the check's own sync. */
  @Prop({ type: Number, default: null })
  master_kobo: number | null;

  /** Σ goal balances from the plans (saved_kobo is the wallet's figure). */
  @Prop({ type: Number, default: null })
  plans_kobo: number | null;

  /** wallet.held_kobo. */
  @Prop({ type: Number, default: null })
  held_kobo: number | null;

  /** Σ open balance_holds records. */
  @Prop({ type: Number, default: null })
  holds_kobo: number | null;

  /** wallet.owed_kobo. */
  @Prop({ type: Number, default: null })
  owed_kobo: number | null;

  /** Unswept fees + penalties from the records. */
  @Prop({ type: Number, default: null })
  expected_owed_kobo: number | null;

  /** Master differed from SafeHaven and was synced by this check. */
  @Prop({ default: false })
  master_corrected: boolean;

  @Prop({ default: 0 })
  saved_kobo: number;

  @Prop({ default: 0 })
  unswept_penalties_kobo: number;

  /** Consumer transfer fees not yet swept (P0.7). */
  @Prop({ default: 0 })
  unswept_fees_kobo: number;

  @Prop({ default: 0 })
  in_flight_kobo: number;

  /**
   * Credits whose history row waits for SafeHaven's statement (P0.6,
   * claimed gross). Informational: the money is in master by the sync.
   */
  @Prop({ default: 0 })
  pending_credits_kobo: number;

  /** SafeHaven − master (before the sync). Positive: SafeHaven has more. */
  @Prop({ type: Number, default: null })
  difference_kobo: number | null;

  @Prop({ type: String, default: null })
  note: string | null;

  created_at: Date;
  updated_at: Date;
}

export const LedgerReconciliationSchema =
  SchemaFactory.createForClass(LedgerReconciliation);
LedgerReconciliationSchema.plugin(mongoosePaginate);
LedgerReconciliationSchema.index({ user_id: 1, run_date: 1 }, { unique: true });
LedgerReconciliationSchema.index({ run_date: 1, status: 1 });
LedgerReconciliationSchema.index({ status: 1, created_at: -1 });
