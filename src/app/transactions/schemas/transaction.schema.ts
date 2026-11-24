import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document } from 'mongoose';
import mongoosePaginate from 'mongoose-paginate-v2';
import { TransactionStatus } from '@common/schemas/status.schema';
import type { FeeKobo } from '@common/utils/money.util';
import { feeToKobo, koboToNaira } from '@common/utils/money.util';

export enum TransactionType {
  CHARGE = 'charge',
  CARD = 'card',
  ACCOUNT = 'account',
  PAYMENT_REQUEST = 'payment-request',
  BANK_TRANSFER = 'bank-transfer',
  BOOK_TRANSFER = 'book-transfer',
  REFUND = 'refund',
  COMMISSION_WITHDRAWAL = 'commission-withdrawal',
  REFERRAL_COMMISSION = 'referral-commission',
  PAYMENT_REQUEST_COMMISSION = 'payment-request-commission',
  /** Wallet → savings plan (manual top-up or auto-save). DEBIT. */
  SAVINGS_DEPOSIT = 'savings-deposit',
  /** Savings plan → wallet (withdrawal, maturity payout, close). CREDIT. */
  SAVINGS_WITHDRAWAL = 'savings-withdrawal',
  /** Locked plan broken early: plan → wallet less the penalty. CREDIT. */
  SAVINGS_BREAK = 'savings-break',
  /** Electricity, airtime, data or cable TV paid from the wallet. DEBIT. */
  BILL_PAYMENT = 'bill-payment',
}

/**
 * Moves between a user's own wallet and their savings plans. No money
 * enters or leaves the user's account, so every total that measures
 * spending, income, limits or platform volume must exclude these.
 */
export const SAVINGS_TRANSACTION_TYPES: TransactionType[] = [
  TransactionType.SAVINGS_DEPOSIT,
  TransactionType.SAVINGS_WITHDRAWAL,
  TransactionType.SAVINGS_BREAK,
];

export enum TransactionMode {
  CREDIT = 'CREDIT',
  DEBIT = 'DEBIT',
}

@Schema({ timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' } })
export class Transaction {
  @Prop({ required: true, type: String, index: true })
  user_id: string;

  @Prop({ required: true, type: Number })
  amount: number;

  @Prop({
    required: true,
    type: Object,
    default: () => ({
      bridgepay_fee: 0,
      vat: 0,
      safehaven_fee: 0,
      safehaven_vat: 0,
      safehaven_stamp_duty: 0,
      total_bridgepay: 0,
    }),
  })
  fee: {
    bridgepay_fee: number;
    vat: number;
    safehaven_fee: number;
    safehaven_vat: number;
    safehaven_stamp_duty: number;
    total_bridgepay: number;
  };

  /**
   * Whole-kobo mirror of `fee` (which is naira, kept for API backward
   * compatibility). Filled automatically from `fee` on every save — see the
   * pre('validate') hook below. Aggregations should read this, not `fee`.
   */
  @Prop({ required: false, type: Object, default: undefined })
  fee_kobo?: FeeKobo;

  @Prop({ required: false, type: Number, default: null })
  balance?: number;

  @Prop({ required: false, type: Number, default: null })
  previous_balance?: number;

  @Prop({ required: true, type: String })
  currency_code: string;

  @Prop({ required: false, type: String, maxlength: 255 })
  description?: string;

  @Prop({ required: true, unique: true, type: String })
  reference: string;

  @Prop({ required: true, type: String, enum: TransactionType })
  type: TransactionType;

  @Prop({ required: true, type: String, enum: TransactionMode })
  mode: TransactionMode;

  @Prop({ required: true, type: String, enum: TransactionStatus })
  status: TransactionStatus;

  @Prop({ required: false, type: String })
  transaction_status?: string;

  @Prop({ type: Object, default: {} })
  meta: Record<string, any>;

  @Prop({
    required: false,
    type: String,
    unique: true,
    sparse: true,
    index: true,
    select: false,
  })
  idempotency_key?: string;

  @Prop({ required: false, type: String, index: true })
  recipient_id?: string;

  @Prop({ type: Object, required: false })
  safehaven_request?: Record<string, unknown>;

  @Prop({ type: Object, required: false })
  safehaven_response?: Record<string, unknown>;

  /** Managed automatically by Mongoose timestamps option. */
  created_at: Date;
  updated_at: Date;
}

export type TransactionDocument = Transaction & Document;
export const TransactionSchema = SchemaFactory.createForClass(Transaction);

TransactionSchema.plugin(mongoosePaginate);

// Strip idempotency_key from every serialization path.
// toObject() is used by service return values; toJSON() by JSON.stringify / express res.json.
// This is defense-in-depth on top of select:false — create() returns the full document
// even when select:false is set, so the transform is the last line of defense.
interface SerializedTransaction {
  idempotency_key?: string;
  mode?: string;
  amount?: number;
  balance?: number | null;
  previous_balance?: number | null;
  meta?: Record<string, unknown>;
  fee?: Partial<FeeKobo>;
  fee_kobo?: Partial<FeeKobo>;
  total_charges?: number;
  total_amount?: number;
}

/** Bill figures that are BridgePay's business, never sent to the apps. */
const BRIDGEPAY_ONLY_META = [
  'provider_commission',
  'provider_amounts',
  'provider_debited_kobo',
  'provider_commission_kobo',
  'bill_bridgepay_share_kobo',
  'safehaven_debit_kobo',
  'safehaven_debit_reference',
  'safehaven_debit_matched',
] as const;

const stripSensitive = (_doc: any, ret: any): void => {
  const transaction = ret as SerializedTransaction & Record<string, unknown>;
  delete transaction.idempotency_key;

  // All arithmetic in whole kobo; total_charges / total_amount are exposed in
  // naira for API consumers. fee_kobo is preferred; legacy rows fall back to
  // converting fee (naira).
  const feeKobo: FeeKobo = transaction.fee_kobo
    ? { ...feeToKobo(null), ...transaction.fee_kobo }
    : feeToKobo(transaction.fee);

  const isDebit = transaction.mode === 'DEBIT';
  const totalChargesKobo =
    feeKobo.total_bridgepay +
    feeKobo.safehaven_fee +
    (isDebit ? feeKobo.safehaven_vat + feeKobo.safehaven_stamp_duty : 0);

  const amountKobo = Number(transaction.amount || 0);
  transaction.total_charges = koboToNaira(totalChargesKobo);
  transaction.total_amount = koboToNaira(
    isDebit ? amountKobo + totalChargesKobo : amountKobo - totalChargesKobo,
  );

  if (transaction.balance != null) {
    // The wallet moved by total_amount: a debit took amount + charges, a
    // credit added amount − charges (an incoming transfer's SafeHaven fee, or
    // a savings break's penalty).
    const balanceKobo = Number(transaction.balance);
    transaction.previous_balance = isDebit
      ? balanceKobo + amountKobo + totalChargesKobo
      : balanceKobo - (amountKobo - totalChargesKobo);
  }

  // Normalize meta.account_number so the client always reads one consistent key.
  // Different transaction paths store the account under different names:
  //   DEBIT  → recipient_account_number (bank/book transfers out)
  //   CREDIT → sender_account_number   (SafeHaven inbound webhook)
  const meta = transaction.meta;
  if (meta) {
    // BridgePay's side of a bill: the customer sees only their cashback.
    for (const key of BRIDGEPAY_ONLY_META) delete meta[key];
  }
  if (
    meta &&
    (typeof meta.channel !== 'string' || meta.channel.trim().length === 0)
  ) {
    // Bank names describe the counterparty and belong in sender/recipient
    // details. The transaction itself is funded through the BridgePay wallet.
    meta.channel = 'BridgePay Wallet';
  }
  if (meta && !meta.account_number) {
    meta.account_number =
      transaction.mode === 'DEBIT'
        ? meta.recipient_account_number
        : meta.sender_account_number;
  }
};
TransactionSchema.set('toObject', { transform: stripSensitive });
TransactionSchema.set('toJSON', { transform: stripSensitive });

// Keep fee_kobo in sync with fee on every document save/create. Updates that
// bypass documents (updateOne / findOneAndUpdate with $set on fee) must set
// fee_kobo themselves — none exist today.
TransactionSchema.pre('validate', function (next) {
  if (this.isNew || this.isModified('fee') || !this.fee_kobo) {
    this.fee_kobo = feeToKobo(this.fee);
  }
  next();
});

TransactionSchema.pre('save', function (next) {
  if (this.status) {
    this.transaction_status = this.status;
  }
  next();
});
