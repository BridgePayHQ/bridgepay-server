import {
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { InjectModel } from '@nestjs/mongoose';
import { Cron, CronExpression } from '@nestjs/schedule';
import { FilterQuery, Model, Types } from 'mongoose';
import type { PaginateModel } from 'mongoose';
import { ulid } from 'ulid';
import { SafeHavenService } from '@common/http/safehaven/safehaven.service';
import { TransactionStatus } from '@common/schemas/status.schema';
import { CustomException } from '@common/exceptions/custom.exception';
import { ErrorCodes } from '@common/exceptions/error-codes.enum';
import { koboToNaira } from '@common/utils/money.util';
import {
  COLLECTION_TIME_ZONE,
  NIGHTLY_COLLECTION_CRON,
} from '@common/constants/fee-collection';
import { Account, AccountDocument } from '../../auth/schemas/account.schema';
import {
  Transaction,
  TransactionDocument,
  TransactionMode,
} from '../../transactions/schemas/transaction.schema';
import {
  SafeHavenAuditLogService,
  SafeHavenOperationType,
} from '../../audit/safehaven-audit-log.service';
import { classifyProviderFailure } from '../../merchants/provider-outcome';
import {
  ReferralEvents,
  type ReferralTransactionCompletedPayload,
} from '../../referral/events/referral.events';
import {
  ConsumerFeeSweep,
  ConsumerFeeSweepDocument,
  ConsumerFeeSweepStatus,
} from '../schemas/consumer-fee-sweep.schema';
import {
  FeeCollection,
  FeeCollectionDocument,
  FeeCollectionTrigger,
} from '../schemas/fee-collection.schema';
import { WalletLedgerService } from '../../wallets/services/wallet-ledger.service';
import {
  NOT_FOUND_RELEASE_AFTER_MS,
  TransferLookupService,
} from '../../wallets/services/transfer-lookup.service';
import {
  HoldStatus,
  OPEN_HOLD_STATUSES,
} from '../../wallets/schemas/balance-hold.schema';
import { REVIEW_AFTER_MS } from '../../../common/constants/time';
import { nextRetryAt } from './consumer-fee-sweep.service';

const Status = ConsumerFeeSweepStatus;
const OPEN = [Status.PENDING, Status.PROCESSING];
/** A collection still pending after this was interrupted mid-request. */
const STALE_PENDING_MS = 30 * 60 * 1_000;
/** A collection in review is asked about again at most this often. */
const REVIEW_RECHECK_MS = 60 * 60 * 1_000;
/** A claim with no collection after this was interrupted: the fee is owed again. */
const INTERRUPTED_CLAIM_MS = 30 * 60 * 1_000;
/** Users collected per run of the query (the run loops until none are left). */
const USERS_PER_PAGE = 200;
/** Holds that still cover a payment (its fee is not owed yet). */
const STILL_HELD = [HoldStatus.PENDING, ...OPEN_HOLD_STATUSES];

/** One transaction whose fee is owed and due. */
interface DueFee {
  _id: Types.ObjectId;
  reference: string;
  fee_kobo?: { total_bridgepay?: number } | null;
  meta?: { bill_bridgepay_share_kobo?: number; bill?: unknown } | null;
}

export interface CollectionRunResult {
  /** False when another run was already going: nothing was done. */
  started: boolean;
  users: number;
  collections: number;
  amount_kobo: number;
  retried: number;
}

/** BridgePay's revenue on a transaction: its fee, or its bill commission share. */
export function revenueOn(tx: Pick<DueFee, 'fee_kobo' | 'meta'>): number {
  return (
    (tx.fee_kobo?.total_bridgepay ?? 0) ||
    (tx.meta?.bill_bridgepay_share_kobo ?? 0)
  );
}

/**
 * Collects BridgePay's fees from customers once a night (1:00 am Lagos).
 *
 * Until then a fee is owed: it stays in the customer's SafeHaven
 * sub-account, in the wallet's owed_kobo (so never spendable, never shown),
 * from the payment's capture. Only payments COMPLETED when the run starts
 * are collected; a pending or processing payment's fee is still inside its
 * hold. For each customer, every due fee moves in ONE transfer (a
 * FeeCollection), with a line per transaction (ConsumerFeeSweep with its
 * collection_id), all recorded before the transfer is asked for.
 *
 * Each fee is claimed on its transaction first (`meta.fee_state:
 * 'collecting'`), by the same conditional write a reversal uses to cancel
 * it (`'cancelled'`, WalletLedgerService.cancelOwedFee), so a fee is never
 * both refunded and collected.
 *
 * A refusal is retried the same day (10 minutes, doubling); anything
 * SafeHaven doesn't answer clearly goes to review and is asked about again
 * hourly. Operators can "Collect now" for everyone or one customer, which
 * also retries failed collections at once; running it twice is harmless.
 */
@Injectable()
export class FeeCollectionService {
  private readonly logger = new Logger(FeeCollectionService.name);
  private collecting = false;
  private chasing = false;

  constructor(
    @InjectModel(FeeCollection.name)
    private readonly collectionModel: PaginateModel<FeeCollectionDocument>,
    @InjectModel(ConsumerFeeSweep.name)
    private readonly lineModel: PaginateModel<ConsumerFeeSweepDocument>,
    @InjectModel(Transaction.name)
    private readonly transactionModel: Model<TransactionDocument>,
    @InjectModel(Account.name)
    private readonly accountModel: Model<AccountDocument>,
    private readonly configService: ConfigService,
    private readonly safeHavenService: SafeHavenService,
    private readonly safeHavenAuditLog: SafeHavenAuditLogService,
    private readonly ledger: WalletLedgerService,
    private readonly transferLookup: TransferLookupService,
    private readonly eventEmitter: EventEmitter2,
  ) {}

  // ─── Scheduled ────────────────────────────────────────────────────────────

  @Cron(NIGHTLY_COLLECTION_CRON, { timeZone: COLLECTION_TIME_ZONE })
  async nightly(): Promise<void> {
    const result = await this.collect({
      trigger: FeeCollectionTrigger.NIGHTLY,
    });
    this.logger.log(
      `Nightly fee collection: ${result.collections} collections from ${result.users} customers, ${result.amount_kobo} kobo; ${result.retried} failed ones retried`,
    );
  }

  /** Repairs interrupted claims, retries refusals, chases open collections. */
  @Cron(CronExpression.EVERY_10_MINUTES)
  async runDue(): Promise<void> {
    if (this.chasing) return;
    this.chasing = true;
    try {
      await this.markLegacySwept();
      await this.repairInterrupted();
      await this.retryFailed();
      await this.pollOpen();
      await this.settleCompletedInLedger();
    } catch (err) {
      this.logger.error('Fee collection follow-up run failed', err);
    } finally {
      this.chasing = false;
    }
  }

  // ─── Collecting ───────────────────────────────────────────────────────────

  /**
   * Collects every due fee now: for everyone, or one customer. Failed
   * collections in scope are retried at once too. One run at a time.
   */
  async collect(opts: {
    trigger: FeeCollectionTrigger;
    userId?: string;
    by?: string | null;
  }): Promise<CollectionRunResult> {
    const result: CollectionRunResult = {
      started: false,
      users: 0,
      collections: 0,
      amount_kobo: 0,
      retried: 0,
    };
    if (this.collecting) return result;
    this.collecting = true;
    result.started = true;
    try {
      // Failed ones first: they are older debts.
      const failed = await this.collectionModel.find({
        status: Status.FAILED,
        ...(opts.userId && { user_id: opts.userId }),
      });
      for (const c of failed) {
        await this.retry(c, opts.by ?? null);
        result.retried++;
      }
      // Users already done this run are skipped, so the loop ends even if
      // some fees can't be claimed.
      const done = new Set<string>();
      for (;;) {
        const groups = await this.due(opts.userId, [...done]);
        if (groups.length === 0) break;
        for (const g of groups) {
          done.add(g._id);
          try {
            const c = await this.collectForUser(
              g._id,
              g.txs,
              opts.trigger,
              opts.by ?? null,
            );
            if (c) {
              result.users++;
              result.collections++;
              result.amount_kobo += c.amount_kobo;
            }
          } catch (err) {
            this.logger.error(`Fee collection for user ${g._id} failed`, err);
          }
        }
        if (opts.userId) break;
      }
    } finally {
      this.collecting = false;
    }
    return result;
  }

  /**
   * Customers with fees due, and those fees: completed tracked payments with
   * BridgePay revenue, not yet claimed or cancelled, not swept by the older
   * per-transfer sweep, whose hold is captured (an open hold still covers
   * the fee, which is not owed yet).
   */
  async due(
    userId?: string,
    skipUsers: string[] = [],
  ): Promise<{ _id: string; txs: DueFee[]; kobo: number }[]> {
    return this.transactionModel.aggregate([
      {
        $match: {
          mode: TransactionMode.DEBIT,
          status: TransactionStatus.COMPLETED,
          'meta.fee_sweep_tracked': true,
          'meta.fee_state': { $exists: false },
          $or: [
            { 'fee_kobo.total_bridgepay': { $gt: 0 } },
            { 'meta.bill_bridgepay_share_kobo': { $gt: 0 } },
          ],
          ...(userId
            ? { user_id: userId }
            : skipUsers.length
              ? { user_id: { $nin: skipUsers } }
              : {}),
        },
      },
      {
        $lookup: {
          from: this.lineModel.collection.name,
          localField: 'reference',
          foreignField: 'source_reference',
          as: 'swept',
        },
      },
      { $match: { 'swept.0': { $exists: false } } },
      {
        $lookup: {
          from: 'balance_holds',
          let: { ref: '$reference' },
          pipeline: [
            {
              $match: {
                $expr: { $eq: ['$reference', '$$ref'] },
                status: { $in: STILL_HELD },
              },
            },
            { $limit: 1 },
          ],
          as: 'held',
        },
      },
      { $match: { 'held.0': { $exists: false } } },
      {
        $group: {
          _id: '$user_id',
          txs: {
            $push: {
              _id: '$_id',
              reference: '$reference',
              fee_kobo: '$fee_kobo',
              meta: {
                bill_bridgepay_share_kobo: '$meta.bill_bridgepay_share_kobo',
                bill: '$meta.bill',
              },
            },
          },
          kobo: {
            $sum: {
              $cond: [
                { $gt: [{ $ifNull: ['$fee_kobo.total_bridgepay', 0] }, 0] },
                '$fee_kobo.total_bridgepay',
                { $ifNull: ['$meta.bill_bridgepay_share_kobo', 0] },
              ],
            },
          },
        },
      },
      { $sort: { _id: 1 } },
      { $limit: USERS_PER_PAGE },
    ]);
  }

  /** Claims, records and sends one customer's collection. */
  private async collectForUser(
    userId: string,
    txs: DueFee[],
    trigger: FeeCollectionTrigger,
    by: string | null,
  ): Promise<FeeCollectionDocument | null> {
    const collectionId = new Types.ObjectId();
    const now = new Date();
    // 1. Claim each fee on its transaction: a reversal can no longer cancel it.
    const claimed: DueFee[] = [];
    for (const tx of txs) {
      const res = await this.transactionModel.updateOne(
        {
          _id: tx._id,
          status: TransactionStatus.COMPLETED,
          'meta.fee_state': { $exists: false },
        },
        {
          $set: {
            'meta.fee_state': 'collecting',
            'meta.fee_claimed_at': now,
            'meta.fee_collection_id': String(collectionId),
          },
        },
      );
      if (res.modifiedCount === 1) claimed.push(tx);
    }
    // 2. A line per fee, then the collection: recorded before money moves.
    const lines: { tx: DueFee; amount: number }[] = [];
    for (const tx of claimed) {
      const amount = revenueOn(tx);
      try {
        await this.lineModel.create({
          user_id: userId,
          source_reference: tx.reference,
          transaction_id: String(tx._id),
          collection_id: String(collectionId),
          reference: `BPT-SWP-${ulid()}`,
          amount_kobo: amount,
          status: Status.PENDING,
          attempts: 1,
        });
        lines.push({ tx, amount });
      } catch (err) {
        // Already has a sweep (taken before): leave it marked as taken.
        if ((err as { code?: number })?.code !== 11000) throw err;
      }
    }
    if (lines.length === 0) return null;
    const amount = lines.reduce((s, l) => s + l.amount, 0);
    const billsKobo = lines
      .filter((l) => !(l.tx.fee_kobo?.total_bridgepay ?? 0))
      .reduce((s, l) => s + l.amount, 0);
    const collection = await this.collectionModel.create({
      _id: collectionId,
      user_id: userId,
      reference: `BPT-SWP-${ulid()}`,
      amount_kobo: amount,
      item_count: lines.length,
      fees_kobo: amount - billsKobo,
      bills_kobo: billsKobo,
      trigger,
      triggered_by: by,
      status: Status.PENDING,
      attempts: 1,
      events: [
        {
          at: now,
          action:
            trigger === FeeCollectionTrigger.NIGHTLY
              ? 'created (nightly)'
              : 'created (collect now)',
          by,
          note: `${lines.length} fees, ${amount} kobo`,
        },
      ],
    });
    await this.send(collection);
    return collection;
  }

  // ─── Follow-up ────────────────────────────────────────────────────────────

  /**
   * A run interrupted between claiming fees and recording the collection:
   * lines with no collection are removed and their fees are owed again
   * (fee_state cleared), so the next run collects them.
   */
  async repairInterrupted(now = new Date()): Promise<void> {
    const before = new Date(now.getTime() - INTERRUPTED_CLAIM_MS);
    const claims = await this.transactionModel
      .find({
        'meta.fee_state': 'collecting',
        'meta.fee_claimed_at': {
          $lt: before,
          $gt: new Date(now.getTime() - 3 * 24 * 60 * 60 * 1_000),
        },
      })
      .select('_id reference meta.fee_collection_id')
      .limit(500)
      .lean<
        {
          _id: Types.ObjectId;
          reference: string;
          meta?: { fee_collection_id?: string };
        }[]
      >();
    const ids = [
      ...new Set(claims.map((c) => c.meta?.fee_collection_id).filter(Boolean)),
    ] as string[];
    if (ids.length === 0) return;
    const existing = new Set(
      (
        await this.collectionModel
          .find({
            _id: { $in: ids.filter((id) => Types.ObjectId.isValid(id)) },
          })
          .select('_id')
          .lean()
      ).map((c) => String(c._id)),
    );
    for (const id of ids) {
      if (existing.has(id)) continue;
      const refs = claims.filter((c) => c.meta?.fee_collection_id === id);
      await this.lineModel.deleteMany({
        collection_id: id,
        status: Status.PENDING,
      });
      await this.transactionModel.updateMany(
        {
          _id: { $in: refs.map((r) => r._id) },
          'meta.fee_state': 'collecting',
          'meta.fee_collection_id': id,
        },
        {
          $unset: {
            'meta.fee_state': 1,
            'meta.fee_claimed_at': 1,
            'meta.fee_collection_id': 1,
          },
        },
      );
      this.logger.warn(
        `Fee collection ${id} was interrupted before it was recorded; ${refs.length} fees are owed again`,
      );
    }
  }

  /**
   * Fees swept per transfer before nightly collections have a sweep record
   * but no fee_state: mark them 'swept' so they are never seen as owed (and
   * the owed queries stay small). Runs until none are left.
   */
  async markLegacySwept(): Promise<number> {
    const rows = await this.transactionModel.aggregate<{ _id: Types.ObjectId }>(
      [
        {
          $match: {
            mode: TransactionMode.DEBIT,
            'meta.fee_sweep_tracked': true,
            'meta.fee_state': { $exists: false },
          },
        },
        {
          $lookup: {
            from: this.lineModel.collection.name,
            localField: 'reference',
            foreignField: 'source_reference',
            as: 'swept',
          },
        },
        { $match: { 'swept.0': { $exists: true } } },
        { $limit: 1000 },
        { $project: { _id: 1 } },
      ],
    );
    if (rows.length === 0) return 0;
    const res = await this.transactionModel.updateMany(
      {
        _id: { $in: rows.map((r) => r._id) },
        'meta.fee_state': { $exists: false },
      },
      { $set: { 'meta.fee_state': 'swept' } },
    );
    return res.modifiedCount;
  }

  async retryFailed(): Promise<void> {
    const due = await this.collectionModel
      .find({
        status: Status.FAILED,
        next_attempt_at: { $ne: null, $lte: new Date() },
      })
      .limit(100);
    for (const c of due) await this.retry(c, null);
  }

  /** Completed collections not yet taken off owed/master (a crash after completion). */
  async settleCompletedInLedger(): Promise<void> {
    const done = await this.collectionModel
      .find({ status: Status.COMPLETED, ledger_settled_at: null })
      .select('_id user_id')
      .limit(200)
      .lean();
    for (const c of done) await this.settleInLedger(c.user_id, String(c._id));
  }

  async pollOpen(): Promise<void> {
    const stale = await this.collectionModel.find({
      status: Status.PENDING,
      updated_at: { $lt: new Date(Date.now() - STALE_PENDING_MS) },
    });
    for (const c of stale) {
      await this.settle(
        c,
        Status.NEEDS_REVIEW,
        'Left pending: check with SafeHaven whether it was sent',
      );
    }
    const open = await this.collectionModel.find({
      $or: [
        { status: Status.PROCESSING },
        {
          status: Status.NEEDS_REVIEW,
          updated_at: { $lt: new Date(Date.now() - REVIEW_RECHECK_MS) },
        },
      ],
    });
    for (const c of open) {
      if (
        c.status === Status.PROCESSING &&
        Date.now() - c.updated_at.getTime() > REVIEW_AFTER_MS
      ) {
        await this.settle(
          c,
          Status.NEEDS_REVIEW,
          'No final status from SafeHaven within 24 hours',
        );
        continue;
      }
      try {
        const found = await this.transferLookup.lookup({
          reference: c.reference,
          sessionId: c.provider_session_id,
          userId: c.user_id,
          side: 'Debit',
          at: c.last_sent_at ?? c.created_at,
          until: new Date(),
        });
        if (found.sessionId && found.sessionId !== c.provider_session_id) {
          await this.collectionModel.updateOne(
            { _id: c._id },
            { $set: { provider_session_id: found.sessionId } },
          );
        }
        if (found.status === 'not_found') {
          if (
            Date.now() - (c.last_sent_at ?? c.updated_at).getTime() >=
            NOT_FOUND_RELEASE_AFTER_MS
          ) {
            await this.settle(c, Status.FAILED, found.detail);
          }
        } else {
          await this.applyStatus(c, found.status);
        }
      } catch (err) {
        this.logger.warn(
          `Status query failed for fee collection ${c.reference}: ${err instanceof Error ? err.message : String(err)}`,
        );
      } finally {
        await this.collectionModel.updateOne(
          { _id: c._id },
          { $inc: { status_checks: 1 } },
        );
      }
    }
  }

  // ─── Admin ────────────────────────────────────────────────────────────────

  async list(query: {
    status?: ConsumerFeeSweepStatus;
    user_id?: string;
    trigger?: FeeCollectionTrigger;
    from?: Date;
    to?: Date;
    page?: number;
    limit?: number;
  }) {
    const filter: FilterQuery<FeeCollectionDocument> = {};
    if (query.status) filter.status = query.status;
    if (query.user_id) filter.user_id = query.user_id;
    if (query.trigger) filter.trigger = query.trigger;
    if (query.from || query.to) {
      filter.created_at = {
        ...(query.from && { $gte: query.from }),
        ...(query.to && { $lte: query.to }),
      };
    }
    return this.collectionModel.paginate(filter, {
      page: query.page ?? 1,
      limit: Math.min(query.limit ?? 20, 100),
      sort: { created_at: -1 },
      lean: true,
    });
  }

  /**
   * Fees owed now (on completed payments, not yet collected), newest
   * first, with totals: what the next collection will take.
   */
  async owed(query: {
    user_id?: string;
    source?: 'transfer' | 'bill' | 'gift';
    from?: Date;
    to?: Date;
    page?: number;
    limit?: number;
  }) {
    const page = Math.max(1, query.page ?? 1);
    const limit = Math.min(query.limit ?? 20, 100);
    const sourceMatch =
      query.source === 'bill'
        ? { 'meta.bill_bridgepay_share_kobo': { $gt: 0 } }
        : query.source === 'gift'
          ? { 'meta.donation': true, 'fee_kobo.total_bridgepay': { $gt: 0 } }
          : query.source === 'transfer'
            ? {
                'meta.donation': { $ne: true },
                'fee_kobo.total_bridgepay': { $gt: 0 },
              }
            : {
                $or: [
                  { 'fee_kobo.total_bridgepay': { $gt: 0 } },
                  { 'meta.bill_bridgepay_share_kobo': { $gt: 0 } },
                ],
              };
    const revenue = {
      $cond: [
        { $gt: [{ $ifNull: ['$fee_kobo.total_bridgepay', 0] }, 0] },
        '$fee_kobo.total_bridgepay',
        { $ifNull: ['$meta.bill_bridgepay_share_kobo', 0] },
      ],
    };
    const [result] = await this.transactionModel.aggregate<{
      rows: Record<string, unknown>[];
      totals: { kobo: number; count: number; users: string[] }[];
    }>([
      {
        $match: {
          mode: TransactionMode.DEBIT,
          status: TransactionStatus.COMPLETED,
          'meta.fee_sweep_tracked': true,
          'meta.fee_state': { $exists: false },
          ...sourceMatch,
          ...(query.user_id && { user_id: query.user_id }),
          ...((query.from || query.to) && {
            updated_at: {
              ...(query.from && { $gte: query.from }),
              ...(query.to && { $lte: query.to }),
            },
          }),
        },
      },
      {
        $lookup: {
          from: this.lineModel.collection.name,
          localField: 'reference',
          foreignField: 'source_reference',
          as: 'swept',
        },
      },
      { $match: { 'swept.0': { $exists: false } } },
      {
        $facet: {
          rows: [
            { $sort: { updated_at: -1 } },
            { $skip: (page - 1) * limit },
            { $limit: limit },
            {
              $project: {
                _id: 0,
                transaction_id: { $toString: '$_id' },
                user_id: 1,
                reference: 1,
                description: 1,
                type: 1,
                amount_kobo: '$amount',
                fee_kobo: revenue,
                source: {
                  $cond: [
                    {
                      $gt: [
                        { $ifNull: ['$meta.bill_bridgepay_share_kobo', 0] },
                        0,
                      ],
                    },
                    'bill',
                    {
                      $cond: [
                        { $eq: ['$meta.donation', true] },
                        'gift',
                        'transfer',
                      ],
                    },
                  ],
                },
                completed_at: '$updated_at',
              },
            },
          ],
          totals: [
            {
              $group: {
                _id: null,
                kobo: { $sum: revenue },
                count: { $sum: 1 },
                users: { $addToSet: '$user_id' },
              },
            },
          ],
        },
      },
    ]);
    const totals = result?.totals[0];
    const total = totals?.count ?? 0;
    return {
      total_kobo: totals?.kobo ?? 0,
      users: totals?.users.length ?? 0,
      docs: result?.rows ?? [],
      totalDocs: total,
      limit,
      page,
      totalPages: Math.max(1, Math.ceil(total / limit)),
      hasPrevPage: page > 1,
      hasNextPage: page * limit < total,
      prevPage: page > 1 ? page - 1 : null,
      nextPage: page * limit < total ? page + 1 : null,
    };
  }

  /** One collection with the transactions it covered. */
  async detail(id: string): Promise<Record<string, unknown>> {
    const c = Types.ObjectId.isValid(id)
      ? await this.collectionModel.findById(id).lean()
      : null;
    if (!c) throw new NotFoundException('Fee collection not found');
    const lines = await this.lineModel
      .find({ collection_id: id })
      .select('source_reference transaction_id amount_kobo status')
      .lean();
    return { ...(c as unknown as Record<string, unknown>), lines };
  }

  /** An operator retries a failed collection now, whatever its attempt count. */
  async retryNow(id: string, by: string) {
    const c = Types.ObjectId.isValid(id)
      ? await this.collectionModel.findById(id)
      : null;
    if (!c) throw new NotFoundException('Fee collection not found');
    if (c.status !== Status.FAILED) {
      throw new CustomException(
        `Only a failed collection can be retried; this one is ${c.status}.`,
        HttpStatus.BAD_REQUEST,
        ErrorCodes.INVALID_TRANSACTION,
      );
    }
    await this.retry(c, by);
    return this.collectionModel.findById(c._id).lean();
  }

  // ─── Sending ──────────────────────────────────────────────────────────────

  /** Claims a FAILED collection back to PENDING with a fresh reference, then sends it. */
  private async retry(
    c: FeeCollectionDocument,
    by: string | null,
  ): Promise<void> {
    const claimed = await this.collectionModel.findOneAndUpdate(
      { _id: c._id, status: Status.FAILED },
      {
        $set: {
          status: Status.PENDING,
          reference: `BPT-SWP-${ulid()}`,
          provider_session_id: null,
          next_attempt_at: null,
        },
        $push: {
          previous_references: c.reference,
          events: { at: new Date(), action: 'retried', by, note: null },
        },
        $inc: { attempts: 1 },
      },
      { new: true },
    );
    if (!claimed) return;
    await this.lineModel.updateMany(
      { collection_id: String(c._id) },
      { $set: { status: Status.PENDING } },
    );
    await this.send(claimed);
  }

  private async send(c: FeeCollectionDocument): Promise<void> {
    const revenueAccount = this.revenueAccount();
    const account = await this.accountModel
      .findOne({ user_id: c.user_id })
      .lean();
    if (!revenueAccount || !account?.account_number) {
      await this.settle(
        c,
        Status.FAILED,
        revenueAccount
          ? 'The user has no SafeHaven account number'
          : 'No revenue account configured (SAFEHAVEN_REVENUE_ACCOUNT)',
      );
      return;
    }
    const bankCode =
      this.configService.get<string>('SAFEHAVEN_BANK_CODE') || '999240';
    let requested = false;
    let raw: Record<string, unknown> | undefined;
    let error: unknown = null;
    try {
      const enquiry = await this.safeHavenService.transfers().nameEnquiry({
        bankCode,
        accountNumber: revenueAccount,
      });
      requested = true;
      await this.collectionModel.updateOne(
        { _id: c._id },
        { $set: { last_sent_at: new Date() } },
      );
      const response = await this.safeHavenService.transfers().transfer({
        nameEnquiryReference: enquiry.sessionId,
        debitAccountNumber: account.account_number,
        beneficiaryAccountNumber: revenueAccount,
        beneficiaryAccountName: enquiry.accountName,
        beneficiaryBankCode: bankCode,
        amount: c.amount_kobo / 100,
        narration: `BridgePay Fee Sweep: ${c.item_count} fee${c.item_count === 1 ? '' : 's'}`,
        paymentReference: c.reference,
        saveBeneficiary: false,
      });
      raw = response as unknown as Record<string, unknown>;
      await this.collectionModel.updateOne(
        { _id: c._id, status: Status.PENDING },
        {
          $set: {
            status: Status.PROCESSING,
            provider_session_id: response.sessionId ?? null,
          },
        },
      );
      await this.lineModel.updateMany(
        { collection_id: String(c._id), status: Status.PENDING },
        { $set: { status: Status.PROCESSING } },
      );
      c.status = Status.PROCESSING;
      await this.applyStatus(c, response.status ?? 'pending');
    } catch (err) {
      error = err;
      const reason = err instanceof Error ? err.message : String(err);
      const nothingMoved =
        !requested || classifyProviderFailure(err) !== 'unknown';
      await this.settle(
        c,
        nothingMoved ? Status.FAILED : Status.NEEDS_REVIEW,
        reason,
      );
    } finally {
      this.safeHavenAuditLog.log({
        user_id: c.user_id,
        operation_type: SafeHavenOperationType.TRANSFER,
        request_payload: {
          amount: c.amount_kobo / 100,
          debit: account.account_number,
          credit: revenueAccount,
          fee_collection: String(c._id),
          items: c.item_count,
        },
        raw_response: raw,
        outcome:
          error || (raw?.status as string | undefined) === 'Failed'
            ? 'failed'
            : 'success',
        error_message: error instanceof Error ? error.message : null,
        reference: c.reference,
      });
    }
  }

  private async applyStatus(
    c: FeeCollectionDocument,
    status: string,
  ): Promise<void> {
    const s = status.toLowerCase();
    if (s === 'completed') {
      await this.settle(c, Status.COMPLETED, null);
    } else if (['failed', 'reversed', 'canceled', 'cancelled'].includes(s)) {
      await this.settle(c, Status.FAILED, `SafeHaven reported ${status}`);
    }
  }

  /**
   * Moves an open collection (or one in review, on SafeHaven's answer) to
   * a final or review state, once, and copies it onto its lines.
   * COMPLETED: the amount leaves owed and master in the wallet ledger.
   */
  private async settle(
    c: FeeCollectionDocument,
    status: ConsumerFeeSweepStatus,
    reason: string | null,
  ): Promise<void> {
    const failed = status === Status.FAILED;
    const retryAt = failed ? nextRetryAt(c.attempts) : null;
    const from =
      status === Status.NEEDS_REVIEW ? OPEN : [...OPEN, Status.NEEDS_REVIEW];
    const completedAt = status === Status.COMPLETED ? new Date() : null;
    const res = await this.collectionModel.updateOne(
      { _id: c._id, status: { $in: from } },
      {
        $set: {
          status,
          failure_reason: reason,
          next_attempt_at: retryAt,
          ...(completedAt && { completed_at: completedAt }),
        },
        $push: {
          events: { at: new Date(), action: status, by: null, note: reason },
        },
      },
    );
    if (res.modifiedCount === 0) return;
    await this.lineModel.updateMany(
      { collection_id: String(c._id) },
      {
        $set: {
          status,
          failure_reason: reason,
          ...(completedAt && { completed_at: completedAt }),
        },
      },
    );
    if (status === Status.COMPLETED) {
      await this.settleInLedger(c.user_id, String(c._id));
      await this.announceCollected(String(c._id));
      this.logger.log(
        `Fee collection ${c.reference}: ${c.amount_kobo} kobo (${c.item_count} fees) from user ${c.user_id}`,
      );
    } else if (status === Status.NEEDS_REVIEW) {
      this.logger.error(
        `Fee collection ${c.reference} for user ${c.user_id} needs review: ${reason}`,
      );
    } else if (failed && !retryAt) {
      this.logger.error(
        `Fee collection ${c.reference} for user ${c.user_id} failed ${c.attempts} times and needs a person: ${reason}`,
      );
    } else if (failed) {
      this.logger.warn(
        `Fee collection ${c.reference} failed (${reason}); retrying at ${retryAt?.toISOString()}`,
      );
    }
  }

  private async settleInLedger(
    userId: string,
    collectionId: string,
  ): Promise<void> {
    try {
      const ok = await this.ledger.settleFeeCollection(userId, collectionId);
      if (ok) {
        await this.collectionModel.updateOne(
          { _id: collectionId, ledger_settled_at: null },
          { $set: { ledger_settled_at: new Date() } },
        );
      }
    } catch (err) {
      this.logger.error(
        `Fee collection ${collectionId} completed but the ledger wasn't updated; the next run retries`,
        err,
      );
    }
  }

  /**
   * Tells the referral programme each transfer's fee is in the revenue
   * account, which is when its commission may be paid. Bills pay none.
   * Runs once per collection: settle() lets one caller through.
   */
  private async announceCollected(collectionId: string): Promise<void> {
    try {
      const lines = await this.lineModel
        .find({ collection_id: collectionId })
        .select('transaction_id amount_kobo')
        .lean();
      const txs = await this.transactionModel
        .find({ _id: { $in: lines.map((l) => l.transaction_id) } })
        .select('_id user_id amount meta.bill')
        .lean();
      const byId = new Map(txs.map((t) => [String(t._id), t]));
      for (const line of lines) {
        const tx = byId.get(line.transaction_id);
        if (!tx || tx.meta?.bill) continue;
        this.eventEmitter.emit(ReferralEvents.FEE_COLLECTED, {
          user_id: String(tx.user_id),
          transaction_id: line.transaction_id,
          bridgepay_fee_naira: koboToNaira(line.amount_kobo),
          amount_kobo: tx.amount,
        } satisfies ReferralTransactionCompletedPayload);
      }
    } catch (err) {
      this.logger.error(
        `Fee collection ${collectionId} completed but the referral programme wasn't told`,
        err,
      );
    }
  }

  private revenueAccount(): string | null {
    return (
      this.configService.get<string>('SAFEHAVEN_REVENUE_ACCOUNT') ||
      this.configService.get<string>('SAFEHAVEN_DEBIT_ACCOUNT') ||
      null
    );
  }
}
