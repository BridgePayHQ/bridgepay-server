import {
  ForbiddenException,
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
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
import { formatKobo } from '@common/utils/money.util';
import { Account, AccountDocument } from '../../auth/schemas/account.schema';
import {
  Transaction,
  TransactionDocument,
  TransactionMode,
} from '../../transactions/schemas/transaction.schema';
import { recordRefund } from '../../transactions/refund-record';
import {
  SafeHavenAuditLogService,
  SafeHavenOperationType,
} from '../../audit/safehaven-audit-log.service';
import { classifyProviderFailure } from '../../merchants/provider-outcome';
import { NotificationService } from '../../notifications/notification.service';
import { WalletLedgerService } from '../../wallets/services/wallet-ledger.service';
import { TransferLookupService } from '../../wallets/services/transfer-lookup.service';
import {
  FeeRefund,
  FeeRefundDocument,
  FeeRefundStatus,
} from '../schemas/fee-refund.schema';
import { REVIEW_AFTER_MS } from '../../../common/constants/time';

/** A refund in review is asked about again at most this often. */
const REVIEW_RECHECK_MS = 60 * 60 * 1_000;

interface DueRow {
  _id: Types.ObjectId;
  user_id: string;
  reference: string;
  description?: string;
  amount: number;
  type: string;
  updated_at: Date;
  meta?: Record<string, unknown>;
}

/**
 * Refunds of BridgePay's fee on payments reversed after the nightly
 * collection took it (FeeRefund). Request (Finance Manager, Admin, Super
 * Admin) → approve or reject (Admin, Super Admin; never the requester) →
 * transfer from the revenue account to the customer → on SafeHaven's
 * confirmation, a "Fee refund" history row and the customer's balance
 * synced. A refusal can be retried by an Admin; an unclear answer is
 * asked about again until SafeHaven gives one.
 */
@Injectable()
export class FeeRefundService {
  private readonly logger = new Logger(FeeRefundService.name);
  private polling = false;

  constructor(
    @InjectModel(FeeRefund.name)
    private readonly refundModel: PaginateModel<FeeRefundDocument>,
    @InjectModel(Transaction.name)
    private readonly transactionModel: Model<TransactionDocument>,
    @InjectModel(Account.name)
    private readonly accountModel: Model<AccountDocument>,
    private readonly configService: ConfigService,
    private readonly safeHavenService: SafeHavenService,
    private readonly safeHavenAuditLog: SafeHavenAuditLogService,
    private readonly ledger: WalletLedgerService,
    private readonly transferLookup: TransferLookupService,
    private readonly notificationService: NotificationService,
  ) {}

  // ─── Due ──────────────────────────────────────────────────────────────────

  /**
   * Reversed payments whose collected fee is due back and not yet refunded,
   * with the open request on each, if any.
   */
  async due(query: { user_id?: string; page?: number; limit?: number }) {
    const page = Math.max(1, query.page ?? 1);
    const limit = Math.min(query.limit ?? 20, 100);
    const filter: FilterQuery<TransactionDocument> = {
      mode: TransactionMode.DEBIT,
      status: TransactionStatus.REVERSED,
      'meta.fee_refund_due_kobo': { $gt: 0 },
      'meta.fee_refunded_at': { $exists: false },
      ...(query.user_id && { user_id: query.user_id }),
    };
    const [rows, total] = await Promise.all([
      this.transactionModel
        .find(filter)
        .sort({ updated_at: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .select('_id user_id reference description amount type updated_at meta')
        .lean<DueRow[]>(),
      this.transactionModel.countDocuments(filter),
    ]);
    const requests = await this.refundModel
      .find({
        transaction_id: { $in: rows.map((r) => String(r._id)) },
        active: true,
      })
      .lean();
    const byTx = new Map(requests.map((r) => [r.transaction_id, r]));
    const docs = rows.map((r) => ({
      transaction_id: String(r._id),
      user_id: r.user_id,
      reference: r.reference,
      description: r.description ?? null,
      type: r.type,
      amount_kobo: r.amount,
      fee_kobo: Number(r.meta?.fee_refund_due_kobo ?? 0),
      source: r.meta?.bill ? 'bill' : 'transfer',
      reversed_at: (r.meta?.reversed_at as string | undefined) ?? null,
      request: byTx.get(String(r._id)) ?? null,
    }));
    return {
      docs,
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

  async list(query: {
    status?: FeeRefundStatus;
    user_id?: string;
    page?: number;
    limit?: number;
  }) {
    const filter: FilterQuery<FeeRefundDocument> = {};
    if (query.status) filter.status = query.status;
    if (query.user_id) filter.user_id = query.user_id;
    return this.refundModel.paginate(filter, {
      page: query.page ?? 1,
      limit: Math.min(query.limit ?? 20, 100),
      sort: { created_at: -1 },
      lean: true,
    });
  }

  // ─── Request / decide ─────────────────────────────────────────────────────

  async request(transactionId: string, by: string, note?: string | null) {
    const tx = Types.ObjectId.isValid(transactionId)
      ? await this.transactionModel.findById(transactionId).lean()
      : null;
    if (!tx) throw new NotFoundException('Transaction not found');
    const feeKobo = Number(tx.meta?.fee_refund_due_kobo ?? 0);
    if (tx.status !== TransactionStatus.REVERSED || !(feeKobo > 0)) {
      throw new CustomException(
        'This transaction has no collected fee due back.',
        HttpStatus.BAD_REQUEST,
        ErrorCodes.INVALID_TRANSACTION,
      );
    }
    if (tx.meta?.fee_refunded_at) {
      throw new CustomException(
        'The fee on this transaction was already refunded.',
        HttpStatus.CONFLICT,
        ErrorCodes.RESOURCE_ALREADY_EXISTS,
      );
    }
    try {
      const refund = await this.refundModel.create({
        user_id: tx.user_id,
        transaction_id: String(tx._id),
        transaction_reference: tx.reference,
        source: tx.meta?.bill ? 'bill' : 'transfer',
        amount_kobo: feeKobo,
        status: FeeRefundStatus.REQUESTED,
        active: true,
        requested_by: by,
        request_note: note?.trim() || null,
        events: [
          {
            at: new Date(),
            action: 'requested',
            by,
            note: note?.trim() || null,
          },
        ],
      });
      this.logger.log(
        `Fee refund of ${feeKobo} kobo on ${tx.reference} requested by ${by}`,
      );
      return refund.toObject();
    } catch (err) {
      if ((err as { code?: number })?.code === 11000) {
        throw new CustomException(
          'A fee refund is already open for this transaction.',
          HttpStatus.CONFLICT,
          ErrorCodes.RESOURCE_ALREADY_EXISTS,
        );
      }
      throw err;
    }
  }

  /** An Admin or Super Admin approves (never their own request); the fee is sent. */
  async approve(id: string, by: string, note?: string | null) {
    const refund = await this.find(id);
    this.assertNotRequester(refund, by, 'approve');
    const claimed = await this.refundModel.findOneAndUpdate(
      {
        _id: refund._id,
        status: FeeRefundStatus.REQUESTED,
        requested_by: { $ne: by },
      },
      {
        $set: {
          status: FeeRefundStatus.PROCESSING,
          decided_by: by,
          decided_at: new Date(),
          decision_note: note?.trim() || null,
          reference: `BPT-FRF-${ulid()}`,
          attempts: 1,
        },
        $push: {
          events: {
            at: new Date(),
            action: 'approved',
            by,
            note: note?.trim() || null,
          },
        },
      },
      { new: true },
    );
    if (!claimed) throw this.notInState(refund, 'approved');
    this.logger.log(`Fee refund ${String(refund._id)} approved by ${by}`);
    await this.send(claimed);
    return this.refundModel.findById(refund._id).lean();
  }

  async reject(id: string, by: string, note: string) {
    const refund = await this.find(id);
    this.assertNotRequester(refund, by, 'reject');
    const updated = await this.refundModel.findOneAndUpdate(
      {
        _id: refund._id,
        status: FeeRefundStatus.REQUESTED,
        requested_by: { $ne: by },
      },
      {
        $set: {
          status: FeeRefundStatus.REJECTED,
          active: null,
          decided_by: by,
          decided_at: new Date(),
          decision_note: note.trim(),
        },
        $push: {
          events: { at: new Date(), action: 'rejected', by, note: note.trim() },
        },
      },
      { new: true },
    );
    if (!updated) throw this.notInState(refund, 'rejected');
    this.logger.log(
      `Fee refund ${String(refund._id)} rejected by ${by}: ${note}`,
    );
    return updated.toObject();
  }

  /** An Admin sends a FAILED refund again (nothing moved last time). */
  async retry(id: string, by: string) {
    const refund = await this.find(id);
    const claimed = await this.refundModel.findOneAndUpdate(
      { _id: refund._id, status: FeeRefundStatus.FAILED },
      {
        $set: {
          status: FeeRefundStatus.PROCESSING,
          reference: `BPT-FRF-${ulid()}`,
          provider_session_id: null,
          failure_reason: null,
        },
        $push: {
          previous_references: refund.reference,
          events: { at: new Date(), action: 'retried', by, note: null },
        },
        $inc: { attempts: 1 },
      },
      { new: true },
    );
    if (!claimed) throw this.notInState(refund, 'retried');
    await this.send(claimed);
    return this.refundModel.findById(refund._id).lean();
  }

  // ─── Follow-up ────────────────────────────────────────────────────────────

  /** Asks SafeHaven about refunds sent without a final answer. */
  @Cron(CronExpression.EVERY_10_MINUTES)
  async pollOpen(): Promise<void> {
    if (this.polling) return;
    this.polling = true;
    try {
      const open = await this.refundModel.find({
        $or: [
          { status: FeeRefundStatus.PROCESSING, last_sent_at: { $ne: null } },
          {
            status: FeeRefundStatus.NEEDS_REVIEW,
            updated_at: { $lt: new Date(Date.now() - REVIEW_RECHECK_MS) },
          },
        ],
      });
      for (const refund of open) {
        if (
          refund.status === FeeRefundStatus.PROCESSING &&
          Date.now() - (refund.last_sent_at ?? refund.updated_at).getTime() >
            REVIEW_AFTER_MS
        ) {
          await this.settle(
            refund,
            FeeRefundStatus.NEEDS_REVIEW,
            'No final status from SafeHaven within 24 hours',
          );
          continue;
        }
        try {
          const found = await this.transferLookup.lookup({
            reference: refund.reference ?? '',
            sessionId: refund.provider_session_id,
            userId: refund.user_id,
            side: 'Credit',
            at: refund.last_sent_at ?? refund.updated_at,
            until: new Date(),
          });
          if (found.status !== 'not_found')
            await this.applyStatus(refund, found.status);
        } catch (err) {
          this.logger.warn(
            `Status query failed for fee refund ${refund.reference}: ${err instanceof Error ? err.message : String(err)}`,
          );
        }
      }
    } finally {
      this.polling = false;
    }
  }

  // ─── Sending ──────────────────────────────────────────────────────────────

  private async send(refund: FeeRefundDocument): Promise<void> {
    const revenueAccount = this.revenueAccount();
    const account = await this.accountModel
      .findOne({ user_id: refund.user_id })
      .lean();
    if (!revenueAccount || !account?.account_number) {
      await this.settle(
        refund,
        FeeRefundStatus.FAILED,
        revenueAccount
          ? 'The customer has no SafeHaven account number'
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
        accountNumber: account.account_number,
      });
      requested = true;
      await this.refundModel.updateOne(
        { _id: refund._id },
        { $set: { last_sent_at: new Date() } },
      );
      const response = await this.safeHavenService.transfers().transfer({
        nameEnquiryReference: enquiry.sessionId,
        debitAccountNumber: revenueAccount,
        beneficiaryAccountNumber: account.account_number,
        beneficiaryAccountName: enquiry.accountName,
        beneficiaryBankCode: bankCode,
        amount: refund.amount_kobo / 100,
        narration: `BridgePay fee refund: ${refund.transaction_reference}`,
        paymentReference: refund.reference ?? `BPT-FRF-${ulid()}`,
        saveBeneficiary: false,
      });
      raw = response as unknown as Record<string, unknown>;
      await this.refundModel.updateOne(
        { _id: refund._id },
        { $set: { provider_session_id: response.sessionId ?? null } },
      );
      await this.applyStatus(refund, response.status ?? 'pending');
    } catch (err) {
      error = err;
      const reason = err instanceof Error ? err.message : String(err);
      const nothingMoved =
        !requested || classifyProviderFailure(err) !== 'unknown';
      await this.settle(
        refund,
        nothingMoved ? FeeRefundStatus.FAILED : FeeRefundStatus.NEEDS_REVIEW,
        reason,
      );
    } finally {
      this.safeHavenAuditLog.log({
        user_id: refund.user_id,
        operation_type: SafeHavenOperationType.TRANSFER,
        request_payload: {
          amount: refund.amount_kobo / 100,
          debit: revenueAccount,
          credit: account.account_number,
          fee_refund: String(refund._id),
          transaction: refund.transaction_reference,
        },
        raw_response: raw,
        outcome:
          error || (raw?.status as string | undefined) === 'Failed'
            ? 'failed'
            : 'success',
        error_message: error instanceof Error ? error.message : null,
        reference: refund.reference,
      });
    }
  }

  private async applyStatus(
    refund: FeeRefundDocument,
    status: string,
  ): Promise<void> {
    const s = status.toLowerCase();
    if (s === 'completed') {
      await this.settle(refund, FeeRefundStatus.COMPLETED, null);
    } else if (['failed', 'reversed', 'canceled', 'cancelled'].includes(s)) {
      await this.settle(
        refund,
        FeeRefundStatus.FAILED,
        `SafeHaven reported ${status}`,
      );
    }
  }

  /** Moves a sent refund to a final (or review) state, once. */
  private async settle(
    refund: FeeRefundDocument,
    status: FeeRefundStatus,
    reason: string | null,
  ): Promise<void> {
    const from =
      status === FeeRefundStatus.NEEDS_REVIEW
        ? [FeeRefundStatus.PROCESSING]
        : [FeeRefundStatus.PROCESSING, FeeRefundStatus.NEEDS_REVIEW];
    const res = await this.refundModel.updateOne(
      { _id: refund._id, status: { $in: from } },
      {
        $set: {
          status,
          failure_reason: reason,
          ...(status === FeeRefundStatus.COMPLETED && {
            completed_at: new Date(),
          }),
        },
        $push: {
          events: { at: new Date(), action: status, by: null, note: reason },
        },
      },
    );
    if (res.modifiedCount === 0) return;
    if (status === FeeRefundStatus.COMPLETED) {
      await this.completed(refund);
    } else if (status === FeeRefundStatus.NEEDS_REVIEW) {
      this.logger.error(
        `Fee refund ${refund.reference} for user ${refund.user_id} needs review: ${reason}`,
      );
    } else {
      this.logger.warn(
        `Fee refund ${refund.reference} for user ${refund.user_id} failed: ${reason}`,
      );
    }
  }

  /** The fee is back with the customer: history row, transaction marked, balance synced. */
  private async completed(refund: FeeRefundDocument): Promise<void> {
    const tx = await this.transactionModel.findOneAndUpdate(
      { _id: refund.transaction_id },
      {
        $set: {
          'meta.fee_refunded_at': new Date().toISOString(),
          'meta.fee_refund_id': String(refund._id),
          'meta.needs_review': false,
        },
        $unset: { 'meta.review_reason': 1 },
      },
      { new: true },
    );
    const synced = await this.ledger
      .syncMaster(refund.user_id, { reason: `fee refund ${refund.reference}` })
      .catch(() => null);
    const balance = synced?.wallet?.balance ?? null;
    if (tx) {
      const row = await recordRefund(this.transactionModel, tx, {
        amountKobo: refund.amount_kobo,
        reason: `BridgePay refunded its fee of ${formatKobo(refund.amount_kobo)} on the reversed payment`,
        balanceKobo: balance,
        fee: true,
      });
      if (row) {
        await this.refundModel.updateOne(
          { _id: refund._id },
          { $set: { history_transaction_id: String(row._id) } },
        );
      }
    }
    if (balance !== null)
      this.notificationService.emitBalanceUpdate(refund.user_id, balance);
    this.logger.log(
      `Fee refund ${refund.reference}: ${refund.amount_kobo} kobo back to user ${refund.user_id} for ${refund.transaction_reference}`,
    );
  }

  // ─── Helpers ──────────────────────────────────────────────────────────────

  private async find(id: string): Promise<FeeRefundDocument> {
    const refund = Types.ObjectId.isValid(id)
      ? await this.refundModel.findById(id)
      : null;
    if (!refund) throw new NotFoundException('Fee refund not found');
    return refund;
  }

  private assertNotRequester(
    refund: FeeRefundDocument,
    by: string,
    action: string,
  ): void {
    if (refund.requested_by === by) {
      throw new ForbiddenException(
        `You cannot ${action} a fee refund you requested.`,
      );
    }
  }

  private notInState(
    refund: FeeRefundDocument,
    action: string,
  ): CustomException {
    return new CustomException(
      `This fee refund is ${refund.status} and cannot be ${action}.`,
      HttpStatus.BAD_REQUEST,
      ErrorCodes.INVALID_TRANSACTION,
    );
  }

  private revenueAccount(): string | null {
    return (
      this.configService.get<string>('SAFEHAVEN_REVENUE_ACCOUNT') ||
      this.configService.get<string>('SAFEHAVEN_DEBIT_ACCOUNT') ||
      null
    );
  }
}
