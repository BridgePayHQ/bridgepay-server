import { HttpStatus, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { koboToNaira } from '@common/utils/money.util';
import { EventEmitter2, OnEvent } from '@nestjs/event-emitter';
import {
  FEE_COLLECTED_EVENT,
  type FeeCollectedPayload,
} from '../fee-sweep.events';
import {
  ReferralEvents,
  type ReferralTransactionCompletedPayload,
} from '../../referral/events/referral.events';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { Cron, CronExpression } from '@nestjs/schedule';
import { FilterQuery, Model, Types } from 'mongoose';
import type { PaginateModel } from 'mongoose';
import { ulid } from 'ulid';
import { SafeHavenService } from '@common/http/safehaven/safehaven.service';
import { TransactionStatus } from '@common/schemas/status.schema';
import { CustomException } from '@common/exceptions/custom.exception';
import { ErrorCodes } from '@common/exceptions/error-codes.enum';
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
  ConsumerFeeSweep,
  ConsumerFeeSweepDocument,
  ConsumerFeeSweepStatus,
} from '../schemas/consumer-fee-sweep.schema';
import { WalletLedgerService } from '../../wallets/services/wallet-ledger.service';
import {
  NOT_FOUND_RELEASE_AFTER_MS,
  TransferLookupService,
} from '../../wallets/services/transfer-lookup.service';
import { REVIEW_AFTER_MS } from '../../../common/constants/time';

const OPEN = [ConsumerFeeSweepStatus.PENDING, ConsumerFeeSweepStatus.PROCESSING];
/** Attempts before a refused sweep waits for a person. */
export const MAX_FEE_SWEEP_ATTEMPTS = 6;
/** First retry after 10 minutes, doubling, at most 6 hours apart. */
const RETRY_BASE_MS = 10 * 60 * 1_000;
const RETRY_MAX_MS = 6 * 60 * 60 * 1_000;
/** A pending sweep older than this was interrupted mid-request. */
const STALE_PENDING_MS = 30 * 60 * 1_000;
/** A sweep in review is asked about again at most this often. */
const REVIEW_RECHECK_MS = 60 * 60 * 1_000;
/** A completed transfer with no sweep record after this gets one. */
const BACKFILL_AFTER_MS = 2 * 60 * 1_000;

export function nextRetryAt(attempts: number, now = new Date()): Date | null {
  if (attempts >= MAX_FEE_SWEEP_ATTEMPTS) return null;
  const wait = Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** (attempts - 1));
  return new Date(now.getTime() + wait);
}

/** The parts of a transfer the sweep needs. */
export interface SweepSource {
  _id: Types.ObjectId | string;
  user_id: string;
  reference: string;
  fee_kobo?: { total_bridgepay?: number } | null;
  /** Bills: BridgePay's share of the network's commission (not a fee). */
  meta?: { bill_bridgepay_share_kobo?: number } | null;
}

/** What BridgePay is owed on a transaction: its fee, or its bill commission share. */
export function sweepAmountKobo(tx: Pick<SweepSource, 'fee_kobo' | 'meta'>): number {
  return (tx.fee_kobo?.total_bridgepay ?? 0) || (tx.meta?.bill_bridgepay_share_kobo ?? 0);
}

/**
 * Moves the BridgePay fee on each completed consumer transfer from the
 * user's SafeHaven sub-account to BridgePay's revenue account (P0.7).
 * Replaces the old fire-and-forget sweep: record first, then the transfer,
 * then the status query; a refusal is retried with backoff, anything
 * unclear goes to review. Copies MerchantFeeSweepService, but sweeps per
 * transfer, straight away, as the old code did.
 *
 * The fee is in the wallet's owed_kobo from the transfer's capture until
 * its sweep COMPLETES: then WalletLedgerService.settleSweep takes it off
 * owed and master together (once). A sweep in review keeps the fee owed
 * (never show BridgePay's money as the user's) and is asked about again
 * hourly by status query.
 *
 * Only transfers marked `meta.fee_sweep_tracked` are swept (and counted as
 * owed): older transfers were swept by the old code with no record.
 *
 * Always on.
 */
@Injectable()
export class ConsumerFeeSweepService {
  private readonly logger = new Logger(ConsumerFeeSweepService.name);
  private running = false;

  constructor(
    @InjectModel(ConsumerFeeSweep.name)
    private readonly sweepModel: PaginateModel<ConsumerFeeSweepDocument>,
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

  // ─── Per transfer ─────────────────────────────────────────────────────────

  /**
   * Records the sweep for one completed transfer and sends it. Safe to call
   * twice: the second call finds the record and does nothing. Never throws.
   */
  async sweepForTransaction(tx: SweepSource): Promise<void> {
    const amountKobo = sweepAmountKobo(tx);
    if (amountKobo <= 0) return;
    let sweep: ConsumerFeeSweepDocument;
    try {
      // Record first: money never moves without a record of it.
      sweep = await this.sweepModel.create({
        user_id: tx.user_id,
        source_reference: tx.reference,
        transaction_id: String(tx._id),
        reference: `BPT-SWP-${ulid()}`,
        amount_kobo: amountKobo,
        status: ConsumerFeeSweepStatus.PENDING,
        attempts: 1,
      });
    } catch (err) {
      if ((err as { code?: number })?.code === 11000) return; // already recorded
      this.logger.error(
        `Could not record the fee sweep for ${tx.reference}; the backfill will retry`,
        err,
      );
      return;
    }
    await this.send(sweep);
  }

  /**
   * Revenue on a bill or a gift: swept the moment it is final, like a
   * transfer's fee. The 10-minute run only catches what this missed.
   */
  @OnEvent(FEE_COLLECTED_EVENT, { async: true })
  async onFeeCollected(payload: FeeCollectedPayload): Promise<void> {
    try {
      if (!Types.ObjectId.isValid(payload.transaction_id)) return;
      const tx = await this.transactionModel
        .findOne({
          _id: payload.transaction_id,
          mode: TransactionMode.DEBIT,
          status: TransactionStatus.COMPLETED,
          'meta.fee_sweep_tracked': true,
        })
        .select('_id user_id reference fee_kobo meta.bill_bridgepay_share_kobo')
        .lean<SweepSource>();
      if (tx) await this.sweepForTransaction(tx);
    } catch (err) {
      this.logger.error(
        `Could not sweep the fee on ${payload.transaction_id} at once; the backfill will retry`,
        err,
      );
    }
  }

  // ─── Scheduled ────────────────────────────────────────────────────────────

  /** Backfills missing records, retries refusals, chases open sweeps. */
  @Cron(CronExpression.EVERY_10_MINUTES)
  async runDue(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      await this.backfill();
      await this.retryFailed();
      await this.pollOpen();
      await this.settleCompletedInLedger();
    } catch (err) {
      this.logger.error('Consumer fee sweep run failed', err);
    } finally {
      this.running = false;
    }
  }

  /** Completed tracked transfers with a fee and no sweep record (a crash between the two). */
  async backfill(): Promise<void> {
    const missing = await this.transactionModel.aggregate<SweepSource>([
      {
        $match: {
          mode: TransactionMode.DEBIT,
          status: TransactionStatus.COMPLETED,
          'meta.fee_sweep_tracked': true,
          $or: [
            { 'fee_kobo.total_bridgepay': { $gt: 0 } },
            { 'meta.bill_bridgepay_share_kobo': { $gt: 0 } },
          ],
          updated_at: { $lt: new Date(Date.now() - BACKFILL_AFTER_MS) },
        },
      },
      {
        $lookup: {
          from: this.sweepModel.collection.name,
          localField: 'reference',
          foreignField: 'source_reference',
          as: 'sweeps',
        },
      },
      { $match: { 'sweeps.0': { $exists: false } } },
      { $limit: 100 },
      {
        $project: {
          _id: 1,
          user_id: 1,
          reference: 1,
          fee_kobo: 1,
          'meta.bill_bridgepay_share_kobo': 1,
        },
      },
    ]);
    for (const tx of missing) await this.sweepForTransaction(tx);
  }

  async retryFailed(): Promise<void> {
    const due = await this.sweepModel
      .find({
        status: ConsumerFeeSweepStatus.FAILED,
        next_attempt_at: { $ne: null, $lte: new Date() },
      })
      .limit(100);
    for (const sweep of due) await this.retry(sweep);
  }

  /** Completed sweeps not yet taken off owed/master (a crash after completion). */
  async settleCompletedInLedger(): Promise<void> {
    const done = await this.sweepModel
      .find({ status: ConsumerFeeSweepStatus.COMPLETED, ledger_settled_at: null })
      .select('_id')
      .limit(200)
      .lean();
    for (const sweep of done) {
      try {
        await this.ledger.settleSweep('fee', String(sweep._id));
      } catch (err) {
        this.logger.error(`Settling fee sweep ${String(sweep._id)} in the ledger failed`, err);
      }
    }
  }

  async pollOpen(): Promise<void> {
    const stale = await this.sweepModel.find({
      status: ConsumerFeeSweepStatus.PENDING,
      updated_at: { $lt: new Date(Date.now() - STALE_PENDING_MS) },
    });
    for (const sweep of stale) {
      await this.settle(
        sweep,
        ConsumerFeeSweepStatus.NEEDS_REVIEW,
        'Left pending: check with SafeHaven whether it was sent',
      );
    }
    // In review: still owed; ask SafeHaven again now and then.
    const open = await this.sweepModel.find({
      $or: [
        { status: ConsumerFeeSweepStatus.PROCESSING },
        {
          status: ConsumerFeeSweepStatus.NEEDS_REVIEW,
          updated_at: { $lt: new Date(Date.now() - REVIEW_RECHECK_MS) },
        },
      ],
    });
    for (const sweep of open) {
      if (
        sweep.status === ConsumerFeeSweepStatus.PROCESSING &&
        Date.now() - sweep.updated_at.getTime() > REVIEW_AFTER_MS
      ) {
        await this.settle(
          sweep,
          ConsumerFeeSweepStatus.NEEDS_REVIEW,
          'No final status from SafeHaven within 24 hours',
        );
        continue;
      }
      try {
        // By session id, or via the user's statement when the answer was lost
        // (live SafeHaven can't find a transfer by our reference).
        const found = await this.transferLookup.lookup({
          reference: sweep.reference,
          sessionId: sweep.provider_session_id,
          userId: sweep.user_id,
          side: 'Debit',
          at: sweep.created_at,
          until: new Date(),
        });
        if (found.sessionId && found.sessionId !== sweep.provider_session_id) {
          await this.sweepModel.updateOne({ _id: sweep._id }, { $set: { provider_session_id: found.sessionId } });
        }
        if (found.status === 'not_found') {
          // Never left the account: fail it so the retry schedule sends it again.
          if (Date.now() - (sweep.last_sent_at ?? sweep.updated_at).getTime() >= NOT_FOUND_RELEASE_AFTER_MS) {
            await this.settle(sweep, ConsumerFeeSweepStatus.FAILED, found.detail);
          }
        } else {
          await this.applyStatus(sweep, found.status);
        }
      } catch (err) {
        this.logger.warn(
          `Status query failed for fee sweep ${sweep.reference}: ${err instanceof Error ? err.message : String(err)}`,
        );
      } finally {
        await this.sweepModel.updateOne(
          { _id: sweep._id },
          { $inc: { status_checks: 1 } },
        );
      }
    }
  }

  // ─── Operations ───────────────────────────────────────────────────────────

  async list(query: {
    status?: ConsumerFeeSweepStatus;
    user_id?: string;
    page?: number;
    limit?: number;
  }) {
    const filter: FilterQuery<ConsumerFeeSweepDocument> = {};
    if (query.status) filter.status = query.status;
    if (query.user_id) filter.user_id = query.user_id;
    return this.sweepModel.paginate(filter, {
      page: query.page ?? 1,
      limit: query.limit ?? 20,
      sort: { created_at: -1 },
      lean: true,
    });
  }

  /** Operations: try a FAILED sweep again now, whatever its attempt count. */
  async retryNow(id: string) {
    const sweep = Types.ObjectId.isValid(id)
      ? await this.sweepModel.findById(id)
      : null;
    if (!sweep) throw new NotFoundException('Fee sweep not found');
    if (sweep.status !== ConsumerFeeSweepStatus.FAILED) {
      throw new CustomException(
        `Only a failed sweep can be retried; this one is ${sweep.status}.`,
        HttpStatus.BAD_REQUEST,
        ErrorCodes.INVALID_TRANSACTION,
      );
    }
    await this.retry(sweep);
    return this.sweepModel.findById(sweep._id).lean();
  }

  // ─── Sending ──────────────────────────────────────────────────────────────

  /** Claims a FAILED sweep back to PENDING with a fresh reference, then sends it. */
  private async retry(sweep: ConsumerFeeSweepDocument): Promise<void> {
    const reference = `BPT-SWP-${ulid()}`;
    const claimed = await this.sweepModel.findOneAndUpdate(
      { _id: sweep._id, status: ConsumerFeeSweepStatus.FAILED },
      {
        $set: {
          status: ConsumerFeeSweepStatus.PENDING,
          reference,
          provider_session_id: null,
          next_attempt_at: null,
        },
        $push: { previous_references: sweep.reference },
        $inc: { attempts: 1 },
      },
      { new: true },
    );
    if (claimed) await this.send(claimed);
  }

  private async send(sweep: ConsumerFeeSweepDocument): Promise<void> {
    const revenueAccount = this.revenueAccount();
    const account = await this.accountModel
      .findOne({ user_id: sweep.user_id })
      .lean();
    if (!revenueAccount || !account?.account_number) {
      await this.settle(
        sweep,
        ConsumerFeeSweepStatus.FAILED,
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
      await this.sweepModel.updateOne({ _id: sweep._id }, { $set: { last_sent_at: new Date() } });
      const response = await this.safeHavenService.transfers().transfer({
        nameEnquiryReference: enquiry.sessionId,
        debitAccountNumber: account.account_number,
        beneficiaryAccountNumber: revenueAccount,
        beneficiaryAccountName: enquiry.accountName,
        beneficiaryBankCode: bankCode,
        amount: sweep.amount_kobo / 100,
        narration: `BridgePay Fee Sweep: ${sweep.source_reference}`,
        paymentReference: sweep.reference,
        saveBeneficiary: false,
      });
      raw = response as unknown as Record<string, unknown>;
      await this.sweepModel.updateOne(
        { _id: sweep._id, status: ConsumerFeeSweepStatus.PENDING },
        {
          $set: {
            status: ConsumerFeeSweepStatus.PROCESSING,
            provider_session_id: response.sessionId ?? null,
          },
        },
      );
      sweep.status = ConsumerFeeSweepStatus.PROCESSING;
      await this.applyStatus(sweep, response.status ?? 'pending');
    } catch (err) {
      error = err;
      const reason = err instanceof Error ? err.message : String(err);
      // The name enquiry failing, or a definite refusal: nothing moved.
      const nothingMoved =
        !requested || classifyProviderFailure(err) !== 'unknown';
      await this.settle(
        sweep,
        nothingMoved
          ? ConsumerFeeSweepStatus.FAILED
          : ConsumerFeeSweepStatus.NEEDS_REVIEW,
        reason,
      );
    } finally {
      this.safeHavenAuditLog.log({
        user_id: sweep.user_id,
        operation_type: SafeHavenOperationType.TRANSFER,
        request_payload: {
          amount: sweep.amount_kobo / 100,
          debit: account.account_number,
          credit: revenueAccount,
          source_reference: sweep.source_reference,
        },
        raw_response: raw,
        outcome:
          error || (raw?.status as string | undefined) === 'Failed'
            ? 'failed'
            : 'success',
        error_message: error instanceof Error ? error.message : null,
        reference: sweep.reference,
      });
    }
  }

  private async applyStatus(
    sweep: ConsumerFeeSweepDocument,
    status: string,
  ): Promise<void> {
    const s = status.toLowerCase();
    if (s === 'completed') {
      await this.settle(sweep, ConsumerFeeSweepStatus.COMPLETED, null);
    } else if (['failed', 'reversed', 'canceled', 'cancelled'].includes(s)) {
      await this.settle(
        sweep,
        ConsumerFeeSweepStatus.FAILED,
        `SafeHaven reported ${status}`,
      );
    }
  }

  /**
   * Moves an open sweep (or one in review, on SafeHaven's answer) to a
   * final (or review) state, once. COMPLETED: the fee leaves owed and
   * master in the wallet ledger.
   */
  private async settle(
    sweep: ConsumerFeeSweepDocument,
    status: ConsumerFeeSweepStatus,
    reason: string | null,
  ): Promise<void> {
    const failed = status === ConsumerFeeSweepStatus.FAILED;
    const retryAt = failed ? nextRetryAt(sweep.attempts) : null;
    const from =
      status === ConsumerFeeSweepStatus.NEEDS_REVIEW
        ? OPEN
        : [...OPEN, ConsumerFeeSweepStatus.NEEDS_REVIEW];
    const res = await this.sweepModel.updateOne(
      { _id: sweep._id, status: { $in: from } },
      {
        $set: {
          status,
          failure_reason: reason,
          next_attempt_at: retryAt,
          ...(status === ConsumerFeeSweepStatus.COMPLETED && {
            completed_at: new Date(),
          }),
        },
      },
    );
    if (res.modifiedCount === 0) return;
    if (status === ConsumerFeeSweepStatus.COMPLETED) {
      await this.announceCollected(sweep);
      try {
        await this.ledger.settleSweep('fee', String(sweep._id));
      } catch (err) {
        this.logger.error(
          `Fee sweep ${sweep.reference} completed but the ledger wasn't updated; the next run retries`,
          err,
        );
      }
    }
    if (status === ConsumerFeeSweepStatus.NEEDS_REVIEW) {
      this.logger.error(
        `Fee sweep ${sweep.reference} (${sweep.source_reference}) for user ${sweep.user_id} needs review: ${reason}`,
      );
    } else if (failed && !retryAt) {
      this.logger.error(
        `Fee sweep for ${sweep.source_reference} (user ${sweep.user_id}) failed ${sweep.attempts} times and needs a person: ${reason}`,
      );
    } else if (failed) {
      this.logger.warn(
        `Fee sweep ${sweep.reference} for ${sweep.source_reference} failed (${reason}); retrying at ${retryAt?.toISOString()}`,
      );
    } else if (status === ConsumerFeeSweepStatus.COMPLETED) {
      this.logger.log(
        `Fee sweep successful: ref=${sweep.reference}, ${sweep.amount_kobo} kobo from ${sweep.source_reference}`,
      );
    }
  }

  /**
   * Tells the referral programme a transfer's fee is in the revenue account,
   * which is when its commission may be paid. Bills pay no referral
   * commission. Runs once per sweep: settle() lets one caller through.
   */
  private async announceCollected(sweep: ConsumerFeeSweepDocument): Promise<void> {
    try {
      const tx = await this.transactionModel
        .findById(sweep.transaction_id)
        .select('user_id amount meta.bill')
        .lean();
      if (!tx || tx.meta?.bill) return;
      this.eventEmitter.emit(ReferralEvents.FEE_COLLECTED, {
        user_id: String(tx.user_id),
        transaction_id: String(sweep.transaction_id),
        bridgepay_fee_naira: koboToNaira(sweep.amount_kobo),
        amount_kobo: tx.amount,
      } satisfies ReferralTransactionCompletedPayload);
    } catch (err) {
      this.logger.error(
        `Fee sweep ${sweep.reference} completed but the referral programme wasn't told`,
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
