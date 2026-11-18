import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';
import { WHOLE_KOBO } from '../../merchants/schemas/whole-kobo';

export type BalanceHoldDocument = HydratedDocument<BalanceHold>;

export enum HoldStatus {
  /** Recorded; the wallet may or may not have been held yet. */
  PENDING = 'pending',
  /** In the wallet's held_kobo. */
  ACTIVE = 'active',
  /** Being released (failure): the wallet step may not have run yet. */
  RELEASING = 'releasing',
  /** Being captured (SafeHaven confirmed): the wallet step may not have run yet. */
  CAPTURING = 'capturing',
  RELEASED = 'released',
  CAPTURED = 'captured',
  /** Never held: the available balance was short. May be tried again. */
  REJECTED = 'rejected',
}

/** Holds still in (or about to leave) the wallet's held_kobo. */
export const OPEN_HOLD_STATUSES = [
  HoldStatus.ACTIVE,
  HoldStatus.RELEASING,
  HoldStatus.CAPTURING,
];

export enum HoldKind {
  TRANSFER = 'transfer',
  GIFT = 'gift',
  PAYMENT_REQUEST = 'payment_request',
  BILL = 'bill',
  /** Created by the migration for money held under the old model. */
  LEGACY = 'legacy',
}

/**
 * Money reserved out of a user's available balance for an outgoing payment
 * SafeHaven hasn't confirmed yet (WALLET_BALANCE_MODEL.md). One record per
 * payment `reference` (unique), so the same payment can never be held
 * twice. The record is written first; the wallet side is the reference in
 * `wallet.active_holds`, added in the same update that raises held_kobo, so
 * a crash between the two is recoverable (WalletLedgerService.recoverHolds).
 */
@Schema({
  timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' },
  collection: 'balance_holds',
})
export class BalanceHold {
  @Prop({ required: true, index: true })
  user_id: string;

  @Prop({ required: true })
  wallet_id: string;

  /** The payment's reference (BPT-DR-…, BPD-…, BPT-PR-…). */
  @Prop({ required: true, unique: true })
  reference: string;

  @Prop({ required: true, validate: WHOLE_KOBO })
  amount_kobo: number;

  @Prop({ type: String, enum: Object.values(HoldKind), required: true })
  kind: HoldKind;

  @Prop({
    type: String,
    enum: Object.values(HoldStatus),
    default: HoldStatus.PENDING,
    index: true,
  })
  status: HoldStatus;

  /**
   * What a capture takes off master and adds to owed when SafeHaven's own
   * answer doesn't say (e.g. the recovery job captures it): the expected
   * amount leaving the sub-account and the BridgePay fee that stays in it.
   */
  @Prop({ default: 0, validate: WHOLE_KOBO })
  planned_taken_kobo: number;

  @Prop({ default: 0, validate: WHOLE_KOBO })
  planned_owed_kobo: number;

  /** What the capture actually took off master / added to owed. */
  @Prop({ type: Number, default: null, validate: WHOLE_KOBO })
  captured_taken_kobo: number | null;

  @Prop({ type: Number, default: null, validate: WHOLE_KOBO })
  captured_owed_kobo: number | null;

  @Prop({ type: String, default: null })
  reason: string | null;

  @Prop({ type: Date, default: null })
  settled_at: Date | null;

  created_at: Date;
  updated_at: Date;
}

export const BalanceHoldSchema = SchemaFactory.createForClass(BalanceHold);
BalanceHoldSchema.index({ status: 1, updated_at: 1 });
BalanceHoldSchema.index({ user_id: 1, status: 1 });
