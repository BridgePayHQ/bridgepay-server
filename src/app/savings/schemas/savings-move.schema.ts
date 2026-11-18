import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';
import mongoosePaginate from 'mongoose-paginate-v2';
import { WHOLE_KOBO } from '../../merchants/schemas/whole-kobo';

export type SavingsMoveDocument = HydratedDocument<SavingsMove>;

export enum SavingsMoveKind {
  /** Wallet → plan, asked for by the user. */
  DEPOSIT = 'DEPOSIT',
  /** Wallet → plan, run by the auto-save job. */
  AUTO_SAVE = 'AUTO_SAVE',
  /** Plan → wallet: Flexible, or a matured Locked plan. */
  WITHDRAWAL = 'WITHDRAWAL',
  /** Locked plan → wallet before maturity, less the penalty. */
  BREAK = 'BREAK',
  /** Matured Locked plan → wallet, run by the maturity job. */
  MATURITY_PAYOUT = 'MATURITY_PAYOUT',
}

/** Kinds that move money from the wallet into the plan. */
export const INTO_PLAN_KINDS = [
  SavingsMoveKind.DEPOSIT,
  SavingsMoveKind.AUTO_SAVE,
];

export enum SavingsMoveStatus {
  /** Recorded; some steps may not have run yet. */
  PENDING = 'PENDING',
  /** Both legs are in the balances; the transaction row and markers may not be. */
  APPLIED = 'APPLIED',
  COMPLETED = 'COMPLETED',
  /** Nothing moved. */
  FAILED = 'FAILED',
}

/** Statuses in which both legs are in the balances. */
export const SAVINGS_MOVE_SETTLED = [
  SavingsMoveStatus.APPLIED,
  SavingsMoveStatus.COMPLETED,
];

export enum SavingsMoveInitiator {
  USER = 'user',
  CRON = 'cron',
  OPS = 'ops',
}

/** Why a move failed. Nothing moved in any of these cases. */
export enum SavingsMoveFailure {
  INSUFFICIENT_WALLET = 'Insufficient wallet balance',
  INSUFFICIENT_PLAN = 'Insufficient plan balance',
  PLAN_NOT_OPEN = 'The plan no longer accepts this move',
  BALANCE_CHANGED = 'The plan balance changed; get a new quote',
  EARLY_WITHDRAWAL_NOT_ALLOWED = 'Already used, or over the early-withdrawal limit',
  RESOLVED_BY_OPS = 'Closed by operations',
}

/**
 * What a move leaves in `plan.pending_moves` / `wallet.pending_savings_moves`
 * while it is in flight. `out` on the side debited, `in` on the side
 * credited, `hold` on a plan receiving money (so it can't be closed).
 */
export function savingsMoveMarkers(moveId: string) {
  return {
    hold: `${moveId}:hold`,
    out: `${moveId}:out`,
    in: `${moveId}:in`,
  };
}

/**
 * One move between a user's wallet and one of their savings plans. Ledger
 * only: SafeHaven isn't called and no fee is charged (a break's penalty is
 * owed to BridgePay and swept later by SavingsPenaltySweepService).
 */
@Schema({
  timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' },
  collection: 'savings_moves',
})
export class SavingsMove {
  @Prop({ required: true, index: true })
  user_id: string;

  @Prop({ required: true, index: true })
  plan_id: string;

  @Prop({ required: true })
  wallet_id: string;

  @Prop({ type: String, enum: Object.values(SavingsMoveKind), required: true })
  kind: SavingsMoveKind;

  /** Taken from the source (the wallet for deposits, the plan otherwise). */
  @Prop({ required: true, validate: WHOLE_KOBO })
  amount_kobo: number;

  /** BREAK only: kept by BridgePay; the wallet receives amount − penalty. */
  @Prop({ default: 0, validate: WHOLE_KOBO })
  penalty_kobo: number;

  @Prop({
    type: String,
    enum: Object.values(SavingsMoveStatus),
    required: true,
    index: true,
  })
  status: SavingsMoveStatus;

  @Prop({ type: String, default: null })
  failure_reason: string | null;

  /** BPV-<ulid>. Also the reference of the move's Transaction row. */
  @Prop({ required: true, unique: true })
  reference: string;

  /** The client's X-Idempotency-Key, or `auto:<planId>:<runDate>` / `maturity:<planId>`. */
  @Prop({ required: true })
  idempotency_key: string;

  @Prop({
    type: String,
    enum: Object.values(SavingsMoveInitiator),
    required: true,
  })
  initiated_by: SavingsMoveInitiator;

  /** Snapshots for the transaction row and history. */
  @Prop({ required: true })
  plan_name: string;

  @Prop({ required: true })
  plan_type: string;

  /** "Withdraw all & delete": close the plan once the move completes. */
  @Prop({ default: false })
  close_plan: boolean;

  /** Wallet balance right after the wallet leg, for the transaction row. */
  @Prop({ type: Number, default: null })
  wallet_balance_after: number | null;

  @Prop({ type: Date, default: null })
  lease_until: Date | null;

  @Prop({ type: Date, default: null })
  completed_at: Date | null;

  /** Set by an operator who settled a stuck move by hand. */
  @Prop({ type: Object, default: null })
  resolution: { by: string; note: string; at: Date; action: string } | null;

  created_at: Date;
  updated_at: Date;
}

export const SavingsMoveSchema = SchemaFactory.createForClass(SavingsMove);
SavingsMoveSchema.plugin(mongoosePaginate);
SavingsMoveSchema.index({ user_id: 1, idempotency_key: 1 }, { unique: true });
SavingsMoveSchema.index({ status: 1, created_at: 1 });
SavingsMoveSchema.index({ plan_id: 1, created_at: -1 });
