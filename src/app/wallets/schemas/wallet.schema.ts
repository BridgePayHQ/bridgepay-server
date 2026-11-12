import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';

export type WalletDocument = HydratedDocument<Wallet>;

/**
 * A user's NGN wallet. The money itself is in the user's one SafeHaven
 * sub-account; this document splits it (WALLET_BALANCE_MODEL.md):
 *
 *   balance (available) = master_balance − saved_kobo − held_kobo − owed_kobo
 *
 * `master_balance` is a copy of SafeHaven's balance, never a running total
 * of our own credits and debits. Every money field here is written only by
 * WalletLedgerService, and `balance` only by recomputing it from the
 * components in the same atomic update that changes one of them.
 */
@Schema({
  timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' },
  collection: 'wallets',
})
export class Wallet {
  /** References User._id (as string). */
  @Prop({ required: true, index: true })
  user_id: string;

  @Prop({ required: true })
  wallet_name: string;

  /** ISO currency code, e.g. 'NGN'. */
  @Prop({ required: true, default: 'NGN' })
  currency_code: string;

  /**
   * AVAILABLE (spendable) balance in kobo: master − saved − held − owed.
   * Derived; may be negative when SafeHaven holds less than the user's
   * savings, holds and fees owed (an ops alert; the apps show 0).
   */
  @Prop({ required: true, default: 0 })
  balance: number;

  /** Copy of the SafeHaven sub-account balance (kobo), from getAccount. */
  @Prop({ default: 0 })
  master_balance: number;

  /** When master_balance was last read from SafeHaven. */
  @Prop({ type: Date, default: null })
  master_synced_at: Date | null;

  /**
   * Bumped on every write to master_balance (sync, capture, sweep). A sync
   * writes only if the version is still the one it read before fetching,
   * so a stale SafeHaven read never overwrites a newer local change.
   */
  @Prop({ default: 0 })
  master_version: number;

  /** Σ savings goal balances (kobo), moved in the same update as the goal's money. */
  @Prop({ default: 0 })
  saved_kobo: number;

  /** Σ active holds (kobo): outgoing money SafeHaven hasn't confirmed yet. */
  @Prop({ default: 0 })
  held_kobo: number;

  /** BridgePay's money in the sub-account not yet swept: fees and penalties (kobo). */
  @Prop({ default: 0 })
  owed_kobo: number;

  /** References of active holds (the wallet side of each balance_holds record). */
  @Prop({ type: [String], default: [] })
  active_holds: string[];

  /**
   * Markers of one-off ledger changes already applied (sweeps settled,
   * mock credits), newest last, kept to the last 200. A replay finds its
   * marker and changes nothing.
   */
  @Prop({ type: [String], default: [] })
  ledger_ops: string[];

  /**
   * Set once the components were first filled in (migration script or the
   * first sync). Until then `balance` is the old running total and no
   * ledger operation runs on this wallet.
   */
  @Prop({ type: Date, default: null })
  ledger_initialised_at: Date | null;

  /** SafeHaven account status/flags from the last sync (dashboard). */
  @Prop({ type: String, default: null })
  master_account_status: string | null;

  @Prop({ type: Boolean, default: null })
  master_can_debit: boolean | null;

  @Prop({ type: Boolean, default: null })
  master_can_credit: boolean | null;

  /** Accumulated referral commissions (kobo). Withdrawn separately to main balance. */
  @Prop({ required: true, default: 0 })
  commission_balance: number;

  /** Total lifetime commission earned (kobo) — for record-keeping. */
  @Prop({ required: true, default: 0 })
  total_commission_earned: number;

  /** SafeHaven account_id linked to this wallet (if provisioned). */
  @Prop({ required: false, nullable: true, default: null })
  account_id?: string;

  /**
   * The wallet side of in-flight savings move markers (`<moveId>:out|in`),
   * so a replayed step never moves the money twice (SavingsMovesService).
   */
  @Prop({ type: [String], default: [] })
  pending_savings_moves: string[];

  /** Managed automatically by Mongoose timestamps option. */
  created_at: Date;
  updated_at: Date;
}

export const WalletSchema = SchemaFactory.createForClass(Wallet);
WalletSchema.index({ updated_at: 1 });
