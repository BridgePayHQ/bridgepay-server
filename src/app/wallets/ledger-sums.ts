import type { Model } from 'mongoose';
import { TransactionStatus } from '@common/schemas/status.schema';
import {
  TransactionMode,
  TransactionType,
} from '../transactions/schemas/transaction.schema';
import {
  SAVINGS_MOVE_SETTLED,
  SavingsMoveKind,
} from '../savings/schemas/savings-move.schema';
import { OPEN_HOLD_STATUSES } from './schemas/balance-hold.schema';

/**
 * Sums over our own records that each wallet component must equal
 * (WALLET_BALANCE_MODEL.md). Shared by WalletLedgerService (first fill of
 * a wallet), SavingsLedgerService, the daily reconciliation and the
 * migration script, so they all count the same things the same way.
 * Plain functions over models: no Nest dependencies.
 */

type AnyModel = Model<any>;

/** The transaction fields these sums read. */
interface TxRow {
  reference: string;
  status?: string;
  type?: string;
  amount?: number;
  fee_kobo?: { total_bridgepay?: number } | null;
  meta?: Record<string, unknown> | null;
}

/** Consumer transfer types settled by TransferSettlementService. */
const SETTLED_TRANSFER_TYPES = [
  TransactionType.BANK_TRANSFER,
  TransactionType.BOOK_TRANSFER,
];

/** Σ savings goal balances (every status: a closed goal is always empty). */
export async function plansKobo(planModel: AnyModel, userId: string): Promise<number> {
  const [row] = await planModel.aggregate<{ total: number }>([
    { $match: { user_id: userId } },
    { $group: { _id: null, total: { $sum: '$balance_kobo' } } },
  ]);
  return row?.total ?? 0;
}

/** Σ amounts of a user's open holds (balance_holds). */
export async function openHoldsKobo(holdModel: AnyModel, userId: string): Promise<number> {
  const [row] = await holdModel.aggregate<{ total: number }>([
    { $match: { user_id: userId, status: { $in: OPEN_HOLD_STATUSES } } },
    { $group: { _id: null, total: { $sum: '$amount_kobo' } } },
  ]);
  return row?.total ?? 0;
}

export interface LegacyHeld {
  reference: string;
  amount_kobo: number;
}

/**
 * Money the OLD model had already taken off the wallet for a payment
 * SafeHaven hadn't confirmed (a PROCESSING debit). Under the new model each
 * becomes a hold, so it stays reserved until the payment settles.
 */
export function legacyHeldKobo(tx: {
  type?: string;
  amount?: number;
  fee_kobo?: { total_bridgepay?: number } | null;
  meta?: Record<string, unknown> | null;
}): number {
  const meta = tx.meta ?? {};
  const isSettledTransfer =
    SETTLED_TRANSFER_TYPES.includes(tx.type as TransactionType) &&
    meta.settlement !== undefined &&
    !meta.donation;
  if (isSettledTransfer) {
    // Claimed by confirm but the wallet not yet debited: nothing held.
    return meta.debited_at ? Number(meta.held_kobo ?? 0) : 0;
  }
  if (typeof meta.held_kobo === 'number') return meta.held_kobo;
  return (tx.amount ?? 0) + (tx.fee_kobo?.total_bridgepay ?? 0);
}

export async function legacyHeld(txModel: AnyModel, userId: string): Promise<LegacyHeld[]> {
  const rows = await txModel
    .find({
      user_id: userId,
      mode: TransactionMode.DEBIT,
      status: TransactionStatus.PROCESSING,
    })
    .select('reference type amount fee_kobo meta')
    .lean<TxRow[]>();
  return rows
    .map((t) => ({ reference: t.reference, amount_kobo: legacyHeldKobo(t) }))
    .filter((h) => h.amount_kobo > 0);
}

export interface OwedBreakdown {
  /** BridgePay fees on settled consumer transfers not yet swept into the ledger. */
  fees_kobo: number;
  /** Savings break penalties not yet swept into the ledger. */
  penalties_kobo: number;
  total_kobo: number;
}

/**
 * What owed_kobo should be, from the records:
 *   fees (and bill commission shares) on completed tracked transactions
 *     (whose hold is no longer open: an open hold still covers its fee),
 *     and on reversed ones whose fee was collected before the reversal
 *     (a fee cancelled by the reversal was never taken)
 *   − fee sweeps settled in the ledger
 * + penalties on applied breaks − penalty sweeps settled in the ledger.
 * Transfers from before fee sweeps were recorded (no `fee_sweep_tracked`)
 * were swept with no record and are not counted.
 */
export async function expectedOwed(
  models: {
    transaction: AnyModel;
    feeSweep: AnyModel;
    move: AnyModel;
    penaltySweep: AnyModel;
    hold?: AnyModel;
  },
  userId: string,
  /**
   * Also count COMPLETED sweeps not yet flagged as settled (what filling in
   * a wallet will flag): the migration report reads before anything is written.
   */
  opts: { completedSweepsSettled?: boolean } = {},
): Promise<OwedBreakdown> {
  const settled = opts.completedSweepsSettled
    ? { $or: [{ ledger_settled_at: { $ne: null } }, { status: 'completed' }] }
    : { ledger_settled_at: { $ne: null } };
  const [tracked, feeSettled, penalties, penaltySettled, open] =
    await Promise.all([
      models.transaction
        .find({
          user_id: userId,
          mode: TransactionMode.DEBIT,
          'meta.fee_sweep_tracked': true,
          $and: [
            {
              $or: [
                { 'fee_kobo.total_bridgepay': { $gt: 0 } },
                { 'meta.bill_bridgepay_share_kobo': { $gt: 0 } },
              ],
            },
            {
              $or: [
                { status: TransactionStatus.COMPLETED },
                // Reversed after its fee was collected: the fee was owed, then taken.
                {
                  status: TransactionStatus.REVERSED,
                  'meta.fee_state': { $ne: 'cancelled' },
                },
              ],
            },
          ],
        })
        .select(
          'reference status fee_kobo.total_bridgepay meta.bill_bridgepay_share_kobo meta.fee_state',
        )
        .lean<TxRow[]>(),
      sumField(models.feeSweep, { user_id: userId, ...settled }, 'amount_kobo'),
      sumField(
        models.move,
        {
          user_id: userId,
          kind: SavingsMoveKind.BREAK,
          status: { $in: SAVINGS_MOVE_SETTLED },
        },
        'penalty_kobo',
      ),
      sumField(
        models.penaltySweep,
        { user_id: userId, ...settled },
        'amount_kobo',
      ),
      models.hold
        ? models.hold
            .find({ user_id: userId, status: { $in: OPEN_HOLD_STATUSES } })
            .select('reference')
            .lean<{ reference: string }[]>()
        : Promise.resolve([] as { reference: string }[]),
    ]);
  const openRefs = new Set(open.map((h) => h.reference));
  const reversedRefs = tracked
    .filter(
      (t) => t.status === TransactionStatus.REVERSED && !t.meta?.fee_state,
    )
    .map((t) => t.reference);
  const sweptRefs = new Set(
    reversedRefs.length
      ? (
          await models.feeSweep
            .find({ source_reference: { $in: reversedRefs } })
            .select('source_reference')
            .lean<{ source_reference: string }[]>()
        ).map((r) => r.source_reference)
      : [],
  );
  const feesOwed = tracked
    .filter((t) => !openRefs.has(t.reference))
    // A reversed payment counts only if its fee was actually collected
    // (fee_state 'collecting', or swept before nightly collections).
    .filter(
      (t) =>
        t.status !== TransactionStatus.REVERSED ||
        reversedFeeTaken(t, sweptRefs),
    )
    .reduce((s, t) => s + revenueKobo(t), 0);
  const fees = Math.max(0, feesOwed - feeSettled);
  const pens = Math.max(0, penalties - penaltySettled);
  return { fees_kobo: fees, penalties_kobo: pens, total_kobo: fees + pens };
}

/** BridgePay's revenue on a transaction: its fee, or its bill commission share. */
function revenueKobo(t: TxRow): number {
  return (
    (t.fee_kobo?.total_bridgepay ?? 0) ||
    Number(
      (t.meta as { bill_bridgepay_share_kobo?: number } | null)
        ?.bill_bridgepay_share_kobo ?? 0,
    )
  );
}

function reversedFeeTaken(t: TxRow, sweptRefs: Set<string>): boolean {
  const state = t.meta?.fee_state;
  return (
    state === 'collecting' ||
    state === 'swept' ||
    (!state && sweptRefs.has(t.reference))
  );
}

async function sumField(
  model: AnyModel,
  match: Record<string, unknown>,
  field: string,
): Promise<number> {
  const [row] = await model.aggregate<{ total: number }>([
    { $match: match },
    { $group: { _id: null, total: { $sum: `$${field}` } } },
  ]);
  return row?.total ?? 0;
}
