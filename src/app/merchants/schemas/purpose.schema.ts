import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';
import mongoosePaginate from 'mongoose-paginate-v2';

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

  /** What the purpose currently holds — donations in minus withdrawals out. */
  @Prop({ default: 0 })
  balance_kobo: number;

  @Prop({
    type: String,
    enum: Object.values(PurposeStatus),
    default: PurposeStatus.ACTIVE,
    index: true,
  })
  status: PurposeStatus;

  @Prop({ type: Date, required: false, nullable: true, default: null })
  deleted_at: Date | null;

  created_at: Date;
  updated_at: Date;
}

export const PurposeSchema = SchemaFactory.createForClass(Purpose);
PurposeSchema.index({ merchant_id: 1, status: 1 });
PurposeSchema.plugin(mongoosePaginate);
