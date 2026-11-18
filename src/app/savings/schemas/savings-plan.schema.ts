import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';
import mongoosePaginate from 'mongoose-paginate-v2';
import { WHOLE_KOBO } from '../../merchants/schemas/whole-kobo';

export type SavingsPlanDocument = HydratedDocument<SavingsPlan>;

/** Customer-facing names: FLEXIBLE → "Flexible", FIXED → "Locked". */
export enum SavingsPlanType {
  FLEXIBLE = 'FLEXIBLE',
  FIXED = 'FIXED',
}

export enum SavingsPlanStatus {
  ACTIVE = 'ACTIVE',
  /** A fixed plan past its maturity date. Its money can be withdrawn. */
  MATURED = 'MATURED',
  /** A fixed plan broken early. Empty. */
  BROKEN = 'BROKEN',
  /** Deleted by the user. Empty; kept for history, never erased. */
  CLOSED = 'CLOSED',
}

export enum AutoSaveFrequency {
  DAILY = 'DAILY',
  WEEKLY = 'WEEKLY',
  MONTHLY = 'MONTHLY',
}

/** Statuses of a plan the user still has (for limits and the list). */
export const OPEN_PLAN_STATUSES = [
  SavingsPlanStatus.ACTIVE,
  SavingsPlanStatus.MATURED,
];

export interface AutoSave {
  enabled: boolean;
  amount_kobo: number;
  frequency: AutoSaveFrequency | null;
  /** WEEKLY: 0 (Sunday) – 6. MONTHLY: 1 – 28. DAILY: unused. */
  day: number | null;
  next_run_at: Date | null;
  last_run_at: Date | null;
  skipped_in_a_row: number;
  /** When the user (with their PIN) last turned it on or changed it. */
  consented_at: Date | null;
}

export interface BreakQuote {
  id: string;
  balance_kobo: number;
  penalty_kobo: number;
  expires_at: Date;
}

export const EMPTY_AUTO_SAVE: AutoSave = {
  enabled: false,
  amount_kobo: 0,
  frequency: null,
  day: null,
  next_run_at: null,
  last_run_at: null,
  skipped_in_a_row: 0,
  consented_at: null,
};

/**
 * A savings plan (a "Goal"): a labelled part of the user's own SafeHaven
 * sub-account balance. No separate bank account exists for it.
 *
 * The rule that must always hold, per user (WALLET_BALANCE_MODEL.md):
 *   wallet.saved_kobo = Σ plan balances
 *   wallet.balance (available) = master (SafeHaven) − saved − held − owed
 *
 * Balances only change through SavingsMovesService, one guarded,
 * replay-safe step at a time (see `pending_moves`).
 */
@Schema({
  timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' },
  collection: 'savings_plans',
})
export class SavingsPlan {
  @Prop({ required: true, index: true })
  user_id: string;

  @Prop({ required: true, trim: true, maxlength: 40 })
  name: string;

  @Prop({ type: String, default: null })
  icon: string | null;

  @Prop({ type: String, default: null })
  color: string | null;

  @Prop({ type: String, enum: Object.values(SavingsPlanType), required: true })
  type: SavingsPlanType;

  @Prop({ required: true, default: 0, validate: WHOLE_KOBO })
  balance_kobo: number;

  @Prop({ type: Number, default: null, validate: WHOLE_KOBO })
  target_kobo: number | null;

  @Prop({
    type: String,
    enum: Object.values(SavingsPlanStatus),
    default: SavingsPlanStatus.ACTIVE,
    index: true,
  })
  status: SavingsPlanStatus;

  @Prop({ required: true })
  start_at: Date;

  /** FIXED only: the start of the maturity day, Lagos time. */
  @Prop({ type: Date, default: null })
  maturity_at: Date | null;

  /** Early-break penalty, snapshotted at creation (basis points). */
  @Prop({ type: Number, default: null })
  penalty_bps: number | null;

  /** Minimum early-break penalty, snapshotted at creation (kobo). */
  @Prop({ type: Number, default: null, validate: WHOLE_KOBO })
  penalty_min_kobo: number | null;

  @Prop({ type: String, default: null })
  terms_version: string | null;

  @Prop({ type: Date, default: null })
  terms_accepted_at: Date | null;

  @Prop({ type: Object, default: () => ({ ...EMPTY_AUTO_SAVE }) })
  auto_save: AutoSave;

  @Prop({ type: Object, default: null })
  break_quote: BreakQuote | null;

  /**
   * In-flight move markers (`<moveId>:hold|out|in`). A step that changes
   * the balance pushes its marker in the same update and is skipped if the
   * marker is already there. A plan can't be closed while this is non-empty.
   */
  @Prop({ type: [String], default: [] })
  pending_moves: string[];

  @Prop({ type: Date, default: null })
  matured_at: Date | null;

  /** Legacy: whole-goal breaks before 14 Nov 2026. */
  @Prop({ type: Date, default: null })
  broken_at: Date | null;

  /** A Locked goal's one early withdrawal (up to 50%, no fee): when, and how much. */
  @Prop({ type: Date, default: null })
  early_withdrawn_at: Date | null;

  @Prop({ type: Number, default: null, validate: WHOLE_KOBO })
  early_withdrawn_kobo: number | null;

  @Prop({ type: Date, default: null })
  closed_at: Date | null;

  /** The X-Idempotency-Key of the create request: a retry returns this plan. */
  @Prop({ type: String, default: undefined, select: false })
  creation_idempotency_key?: string;

  created_at: Date;
  updated_at: Date;
}

export const SavingsPlanSchema = SchemaFactory.createForClass(SavingsPlan);
SavingsPlanSchema.plugin(mongoosePaginate);
SavingsPlanSchema.index({ user_id: 1, status: 1 });
SavingsPlanSchema.index({ status: 1, maturity_at: 1 });
SavingsPlanSchema.index(
  { user_id: 1, creation_idempotency_key: 1 },
  {
    unique: true,
    partialFilterExpression: { creation_idempotency_key: { $type: 'string' } },
  },
);
SavingsPlanSchema.index({
  'auto_save.enabled': 1,
  'auto_save.next_run_at': 1,
});
