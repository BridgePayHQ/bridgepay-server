import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';
import { WHOLE_KOBO } from './whole-kobo';

export type PurposeMoveDocument = HydratedDocument<PurposeMove>;

export enum PurposeMoveStatus {
  /** Recorded; one or both legs may not have been applied yet. */
  PENDING = 'PENDING',
  /** Both legs applied; the markers on the two purposes are still to be cleared. */
  APPLIED = 'APPLIED',
  COMPLETED = 'COMPLETED',
  /** The source did not have the money; nothing moved. */
  FAILED = 'FAILED',
}

/** Statuses in which both the debit and the credit are in the balances. */
export const PURPOSE_MOVE_SETTLED = [
  PurposeMoveStatus.APPLIED,
  PurposeMoveStatus.COMPLETED,
];

/**
 * What a move leaves in a purpose's `pending_moves` while it is in flight.
 * `out` on the source means "debited", `in` on the destination means
 * "credited", `hold` on the destination means "money is on its way, do not
 * delete". All three are removed once the move is APPLIED.
 */
export function moveMarkers(moveId: string) {
  return {
    hold: `${moveId}:hold`,
    out: `${moveId}:out`,
    in: `${moveId}:in`,
  };
}

/**
 * Money moved from one of an organisation's purposes ("pockets", for a
 * business) to another. Nothing leaves the organisation and there is no fee.
 *
 * The database has no multi-document transactions here, so the move is
 * applied as two legs that are each safe to replay: a leg only changes a
 * balance if the purpose does not already carry this move's id in
 * `pending_moves` (see PurposeMovesService).
 */
@Schema({
  timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' },
  collection: 'merchant_purpose_moves',
})
export class PurposeMove {
  @Prop({ required: true, index: true })
  merchant_id: string;

  @Prop({ required: true, index: true })
  from_purpose_id: string;

  @Prop({ required: true, index: true })
  to_purpose_id: string;

  @Prop({ required: true, validate: WHOLE_KOBO })
  amount_kobo: number;

  /** The staff member who asked for it. */
  @Prop({ required: true })
  initiated_by: string;

  @Prop({
    type: String,
    enum: Object.values(PurposeMoveStatus),
    required: true,
    index: true,
  })
  status: PurposeMoveStatus;

  /**
   * Held by whoever is applying the move's legs, so a retry or the recovery
   * job can't apply them a second time alongside it. Expires on its own.
   */
  @Prop({ type: Date, required: false, nullable: true, default: null })
  lease_until: Date | null;

  /** BPM-<ulid>. */
  @Prop({ required: true, unique: true, index: true })
  reference: string;

  /** The client's X-Idempotency-Key; unique within the organisation. */
  @Prop({ required: true })
  idempotency_key: string;

  @Prop({ type: String, required: false, nullable: true, default: null })
  failure_reason: string | null;

  @Prop({ type: Date, required: false, nullable: true, default: null })
  completed_at: Date | null;

  created_at: Date;
  updated_at: Date;
}

export const PurposeMoveSchema = SchemaFactory.createForClass(PurposeMove);
PurposeMoveSchema.index(
  { merchant_id: 1, idempotency_key: 1 },
  { unique: true },
);
PurposeMoveSchema.index({ status: 1, created_at: 1 });
