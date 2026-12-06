import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';
import mongoosePaginate from 'mongoose-paginate-v2';
import { WHOLE_KOBO } from './whole-kobo';

export type PurposeDocument = HydratedDocument<Purpose>;

/** Icon and colour keys the merchant app maps to visuals. */
export const PURPOSE_ICONS = [
  'chart',
  'building',
  'heart',
  'gift',
  'academic',
  'home',
  'sparkles',
  'globe',
  'users',
  'book',
] as const;
export type PurposeIcon = (typeof PURPOSE_ICONS)[number];

export const PURPOSE_COLORS = [
  'purple',
  'violet',
  'green',
  'forest',
  'orange',
  'gold',
  'red',
  'wine',
] as const;
export type PurposeColor = (typeof PURPOSE_COLORS)[number];

export enum PurposeStatus {
  ACTIVE = 'ACTIVE',
  DELETED = 'DELETED',
}

/** Name of the non-deletable purpose every organisation starts with (DON-13). */
export const DEFAULT_PURPOSE_NAME = 'General';

/**
 * A giving purpose (tithe, building fund, zakat…). Purposes are ledger
 * buckets inside the organisation's single SafeHaven collection account:
 * donations credit one purpose, withdrawals debit one purpose. All amounts
 * are integer kobo.
 */
@Schema({
  timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' },
  collection: 'merchant_purposes',
})
export class Purpose {
  @Prop({ required: true, index: true })
  merchant_id: string;

  @Prop({ required: true, trim: true })
  name: string;

  @Prop({
    type: String,
    enum: PURPOSE_ICONS,
    required: false,
    nullable: true,
    default: null,
  })
  icon: PurposeIcon | null;

  @Prop({
    type: String,
    enum: PURPOSE_COLORS,
    required: false,
    nullable: true,
    default: null,
  })
  color: PurposeColor | null;

  /** The General purpose: can't be renamed away or deleted (DON-13). */
  @Prop({ default: false })
  is_default: boolean;

  /**
   * What the purpose currently holds: money received, minus withdrawals and
   * transfers out, plus or minus moves between purposes.
   */
  @Prop({ default: 0, validate: WHOLE_KOBO })
  balance_kobo: number;

  /**
   * Markers of moves in flight that touch this purpose (see
   * purpose-move.schema.ts). Empty except for the moment a move is being
   * applied; a purpose cannot be deleted while it is not empty.
   */
  @Prop({ type: [String], default: [] })
  pending_moves: string[];

  @Prop({
    type: String,
    enum: Object.values(PurposeStatus),
    default: PurposeStatus.ACTIVE,
    index: true,
  })
  status: PurposeStatus;

  @Prop({ type: Date, required: false, nullable: true, default: null })
  deleted_at: Date | null;

  /**
   * The secret in the pocket's share link (purpose-share.ts); null until
   * someone first shares it. Never changes after that.
   */
  @Prop({ type: String, required: false, nullable: true, default: null })
  share_token: string | null;

  /**
   * The code a payer puts in a transfer's narration to reach this pocket
   * ("BP-7K2QXM"). Made with the token; unique within the organisation.
   */
  @Prop({ type: String, required: false, nullable: true, default: null })
  share_code: string | null;

  /**
   * Whether anyone holding the share link may see how much this pocket has
   * raised (the box an organisation embeds on its website). Off until the
   * organisation turns it on: a link alone never shows money.
   */
  @Prop({ default: false })
  progress_public: boolean;

  /** What the organisation hopes to raise, for the percentage; null for none. */
  @Prop({
    type: Number,
    required: false,
    nullable: true,
    default: null,
    validate: WHOLE_KOBO,
  })
  target_kobo: number | null;

  /** When the raising ends, for "days left"; null for no end. */
  @Prop({ type: Date, required: false, nullable: true, default: null })
  target_ends_at: Date | null;

  created_at: Date;
  updated_at: Date;
}

export const PurposeSchema = SchemaFactory.createForClass(Purpose);
PurposeSchema.index({ merchant_id: 1, status: 1 });
PurposeSchema.index(
  { share_token: 1 },
  { unique: true, partialFilterExpression: { share_token: { $type: 'string' } } },
);
PurposeSchema.index(
  { merchant_id: 1, share_code: 1 },
  { unique: true, partialFilterExpression: { share_code: { $type: 'string' } } },
);
PurposeSchema.plugin(mongoosePaginate);
