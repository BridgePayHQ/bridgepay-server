import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { Cron, CronExpression } from '@nestjs/schedule';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Model, Types } from 'mongoose';
import type { PaginateModel } from 'mongoose';
import { koboToNaira, nairaToKobo } from '@common/utils/money.util';
import { TransactionStatus } from '@common/schemas/status.schema';
import { SafeHavenService } from '@common/http/safehaven/safehaven.service';
import type { StatementEntry } from '@common/http/safehaven/resources/accounts/accounts.resource';
import { Account, AccountDocument } from '../../auth/schemas/account.schema';
import { WalletLedgerService } from '../../wallets/services/wallet-ledger.service';
import {
  Transaction,
  TransactionDocument,
  TransactionMode,
  TransactionType,
} from '../../transactions/schemas/transaction.schema';
import { NotificationService } from '../../notifications/notification.service';
import { NotificationActivityType } from '../../notifications/schemas/notification.schema';
import type { WalletCreditedEvent } from '../../payment-requests/services/payment-requests.service';
import {
  CREDIT_CONFIRM_DEADLINE_MS,
  matchStatementCredit,
  nextCreditCheck,
  statementWindow,
} from '../../merchants/credit-verification';
import { isSafeHavenMocked } from '../../merchants/safehaven-mock';
import {
  SETTLED_TYPES,
  TransferSettlementService,
} from '../../transfers/services/transfer-settlement.service';
import {
  ConsumerCreditStatus,
  ConsumerPendingCredit,
  ConsumerPendingCreditDocument,
  pendingCreditsKobo,
} from '../schemas/consumer-pending-credit.schema';
import { STATEMENT_MAX_PAGES, STATEMENT_PAGE_SIZE } from '../../merchants/credit-verification';
import {
  BILL_REVERSAL_CREDIT_EVENT,
  type BillReversalCreditPayload,
} from '../../bills/bill.events';

/** A bill refund with no reference of ours is matched only this recently. */
const BILL_REFUND_MATCH_MS = 7 * 24 * 60 * 60 * 1_000;
/** SafeHaven debits a bill less its commission; none is anywhere near this. */
const BILL_MAX_COMMISSION = 0.2;

/** Credits looked at per cron run. */
const RETRY_BATCH = 50;
/** A booking reads SafeHaven again only if master is older than this. */
const BOOKING_SYNC_INTERVAL_MS = 10_000;

/** What a credit webhook for a user's sub-account claims. */
export interface ConsumerCreditClaim {
  userId: string;
  accountNumber: string | null;
  /** The sub-account's SafeHaven id, whose statement is searched. */
  safehavenAccountId: string | null;
  /** The transaction reference the credit is booked under. */
  reference: string;
  /** Hashed; stored on the transaction (unique). */
  idempotencyKey: string | null;
  paymentReference: string | null;
  sessionId: string | null;
  safehavenTxId: string | null;
  amountNaira: number;
  feesNaira: number;
  vatNaira: number;
  stampDutyNaira: number;
  narration: string | null;
  senderName: string | null;
  senderAccountNumber: string | null;
  recipientName: string | null;
  creditAccountNumber: string | null;
  eventType: string | null;
  isReversal: boolean;
  /** SafeHaven's `reversalReference`: the transfer the money comes back from. */
  reversalReference?: string | null;
}

/** Whether a credit that returns money for one of our transfers gets a row. */
type ReversalGate =
  /** Not a reversal of ours, or its transfer COMPLETED (the money really came back). */
  | 'book'
  /** Its transfer is still held: wait for TransferSettlementService. */
  | 'hold'
  /**
   * Its transfer failed and its hold was released: the user was told the
   * money is back, so a "received" row would say it twice.
   */
  | 'released';

type Booking = {
  claim: ConsumerCreditClaim;
  grossKobo: number;
  feeKobo: number;
  /** How the amount was established. */
  verifiedBy: 'statement' | 'mock' | 'unverified';
  statementEntryId: string | null;
  pendingCreditId: string | null;
};

type BookResult =
  | { outcome: 'booked'; transactionId: string }
  /** Our own earlier booking already finished (crash before the pending was marked). */
  | { outcome: 'already_booked'; transactionId: string }
  /** Booked under this reference by someone else (e.g. the book transfer itself). */
  | { outcome: 'duplicate'; transactionId: string };

/**
 * The history row and notification for money arriving in a user's
 * sub-account (plan P0.6, audit C4). The BALANCE never comes from here:
 * every credit webhook makes SafeHavenWebhookService sync master from
 * SafeHaven (WALLET_BALANCE_MODEL.md), so a forged webhook changes nothing.
 * What the statement check still gates is the "received ₦X" row and
 * notification: the claim is held as pending and booked only once the
 * sub-account's SafeHaven statement shows it, for the amount the statement
 * shows (less SafeHaven's fee). Not yet on the statement: looked for again
 * with backoff for 24 hours, then left `unconfirmed` for operations. With
 * SafeHaven mocked (development) there is no SafeHaven balance, so the
 * claim is booked as it is and its amount added to master (once).
 */
@Injectable()
export class ConsumerCreditsService {
  private readonly logger = new Logger(ConsumerCreditsService.name);
  private retrying = false;

  constructor(
    @InjectModel(ConsumerPendingCredit.name)
    private readonly pendingModel: PaginateModel<ConsumerPendingCreditDocument>,
    @InjectModel(Account.name)
    private readonly accountModel: Model<AccountDocument>,
    @InjectModel(Transaction.name)
    private readonly transactionModel: Model<TransactionDocument>,
    private readonly configService: ConfigService,
    private readonly safeHavenService: SafeHavenService,
    private readonly notificationService: NotificationService,
    private readonly eventEmitter: EventEmitter2,
    private readonly transferSettlement: TransferSettlementService,
    private readonly walletLedger: WalletLedgerService,
  ) {}

  // ─── Incoming ─────────────────────────────────────────────────────────────

  /**
   * A completed credit webhook for a user's sub-account. Returns what
   * became of it now; a pending credit is finished by the retry job.
   */
  async receive(claim: ConsumerCreditClaim): Promise<ConsumerCreditStatus> {
    const grossKobo = nairaToKobo(claim.amountNaira);
    if (grossKobo <= 0) {
      this.logger.warn(
        `Credit webhook ${claim.reference} for user ${claim.userId} has no amount; ignored`,
      );
      return ConsumerCreditStatus.UNCONFIRMED;
    }

    // Already recorded under this reference (a book transfer records its
    // recipient's row itself, and writes BPT-CR- first): nothing to hold.
    if (await this.transactionModel.exists({ reference: claim.reference })) {
      this.logger.log(
        `Credit webhook ${claim.reference}: already recorded; skipping`,
      );
      return ConsumerCreditStatus.DUPLICATE;
    }

    const own = await this.ownTransferFor(claim, grossKobo);

    const verify = this.verificationEnabled();
    if (!verify) {
      // Development (mock) or verification switched off: booked on the
      // webhook's word, except that a reversal of a held or released
      // transfer of ours gets no row (see reversalGate).
      if (own && (await this.reversalGate(String(own._id))) !== 'book') {
        return ConsumerCreditStatus.DUPLICATE;
      }
      const feeKobo = Math.min(grossKobo, nairaToKobo(claim.feesNaira));
      const result = await this.book({
        claim,
        grossKobo,
        feeKobo,
        verifiedBy: isSafeHavenMocked(this.configService)
          ? 'mock'
          : 'unverified',
        statementEntryId: null,
        pendingCreditId: null,
      });
      return result.outcome === 'booked'
        ? ConsumerCreditStatus.CONFIRMED
        : ConsumerCreditStatus.DUPLICATE;
    }

    let pending: ConsumerPendingCreditDocument | null;
    try {
      pending = await this.pendingModel.findOneAndUpdate(
        { reference: claim.reference },
        {
          $setOnInsert: {
            user_id: claim.userId,
            account_number: claim.accountNumber,
            reference: claim.reference,
            idempotency_key: claim.idempotencyKey,
            payment_reference: claim.paymentReference,
            session_id: claim.sessionId,
            safehaven_tx_id: claim.safehavenTxId,
            claimed_amount_kobo: grossKobo,
            claimed_charges: {
              fees: claim.feesNaira,
              vat: claim.vatNaira,
              stamp_duty: claim.stampDutyNaira,
            },
            narration: claim.narration,
            sender_name: claim.senderName,
            sender_account_number: claim.senderAccountNumber,
            recipient_name: claim.recipientName,
            event_type: claim.eventType,
            is_reversal: claim.isReversal,
            own_transfer_id: own ? String(own._id) : null,
            status: ConsumerCreditStatus.PENDING,
            attempts: 0,
            next_check_at: new Date(),
          },
        },
        { upsert: true, new: true },
      );
    } catch (err) {
      // Two deliveries racing: the unique index lets one insert win.
      if ((err as { code?: number })?.code !== 11000) throw err;
      pending = await this.pendingModel.findOne({ reference: claim.reference });
    }
    if (pending?.status !== ConsumerCreditStatus.PENDING) {
      return pending?.status ?? ConsumerCreditStatus.PENDING;
    }
    return this.confirm(pending, claim.safehavenAccountId);
  }

  /**
   * Looks for one held credit on the user's SafeHaven statement. Found:
   * books its row for the statement's amount less SafeHaven's fee. Not
   * found or unreadable: tries again later, and after 24 hours gives up
   * without a row (the balance is SafeHaven's either way). `manual` (an admin recheck) looks once more
   * at an unconfirmed credit without changing its schedule.
   */
  async confirm(
    pending: ConsumerPendingCreditDocument,
    safehavenAccountId?: string | null,
    manual = false,
  ): Promise<ConsumerCreditStatus> {
    const open = [
      ConsumerCreditStatus.PENDING,
      ConsumerCreditStatus.UNCONFIRMED,
    ];
    let problem: string;
    let gate = await this.reversalGate(pending.own_transfer_id);
    // A bill refund is checked on the statement even while the bill is
    // processing: once the money is provably back, the bill is reversed.
    const bill = await this.isBill(pending.own_transfer_id);
    if (bill && gate === 'hold') gate = 'book';
    if (gate === 'released') {
      await this.pendingModel.updateOne(
        { _id: pending._id, status: { $in: open } },
        {
          $set: {
            status: ConsumerCreditStatus.DUPLICATE,
            last_error:
              'Money back from one of our transfers that failed and whose hold was released; no second row',
          },
        },
      );
      this.logger.warn(
        `Credit ${pending.reference} for user ${pending.user_id} returns money for transfer ${pending.own_transfer_id}, already released; no row`,
      );
      return ConsumerCreditStatus.DUPLICATE;
    }
    if (gate === 'hold') {
      problem =
        'returns money for a transfer still held: waiting for SafeHaven to settle the transfer';
    } else {
      try {
        const accountId =
          safehavenAccountId ?? (await this.safehavenIdFor(pending.user_id));
        if (!accountId) throw new Error('user has no SafeHaven account');
        const match = await this.findOnStatement(accountId, pending);
        if (match && nairaToKobo(match.amount) > 0) {
          // Money back for one of the customer's bills: the bill is marked
          // reversed (one entry in the history), not a second "received" row.
          if (
            bill &&
            (await this.billRefund(pending.own_transfer_id!, {
              reference: pending.reference,
              amountKobo: nairaToKobo(match.amount),
              confirmed: true,
            }))
          ) {
            await this.pendingModel.updateOne(
              { _id: pending._id, status: { $in: open } },
              {
                $set: {
                  status: ConsumerCreditStatus.CONFIRMED,
                  confirmed_amount_kobo: nairaToKobo(match.amount),
                  statement_entry_id: match._id,
                  last_error: `Booked as the refund of bill ${pending.own_transfer_id} (no separate credit row)`,
                },
              },
            );
            return ConsumerCreditStatus.CONFIRMED;
          }
          // Money back for one of our transfers that had COMPLETED: SafeHaven
          // reversed it. The transfer is marked reversed (one entry in the
          // history), not a second "received" row.
          if (
            pending.own_transfer_id &&
            (await this.transferSettlement.reverseCompleted(pending.own_transfer_id, {
              reference: pending.reference,
              amountKobo: nairaToKobo(match.amount),
            }))
          ) {
            await this.pendingModel.updateOne(
              { _id: pending._id, status: { $in: open } },
              {
                $set: {
                  status: ConsumerCreditStatus.CONFIRMED,
                  confirmed_amount_kobo: nairaToKobo(match.amount),
                  statement_entry_id: match._id,
                  last_error: `Booked as the reversal of transfer ${pending.own_transfer_id} (no separate credit row)`,
                },
              },
            );
            return ConsumerCreditStatus.CONFIRMED;
          }
          return await this.bookMatch(pending, match, open);
        }
        problem = match
          ? 'statement shows a zero amount'
          : 'not on the SafeHaven statement yet';
      } catch (err) {
        problem = `statement unavailable: ${err instanceof Error ? err.message : String(err)}`;
      }
    }

    if (manual) {
      await this.pendingModel.updateOne(
        { _id: pending._id },
        { $set: { last_error: problem } },
      );
      return pending.status;
    }
    const attempts = pending.attempts + 1;
    const expired =
      Date.now() - pending.created_at.getTime() > CREDIT_CONFIRM_DEADLINE_MS;
    await this.pendingModel.updateOne(
      { _id: pending._id, status: ConsumerCreditStatus.PENDING },
      {
        $set: {
          attempts,
          last_error: problem,
          next_check_at: nextCreditCheck(attempts),
          ...(expired && { status: ConsumerCreditStatus.UNCONFIRMED }),
        },
      },
    );
    if (expired) {
      this.logger.error(
        `Credit ${pending.reference} of ${pending.claimed_amount_kobo} kobo for user ${pending.user_id} never appeared on SafeHaven's statement (${problem}); no row was written (the balance follows SafeHaven). Check it with SafeHaven.`,
      );
      return ConsumerCreditStatus.UNCONFIRMED;
    }
    return ConsumerCreditStatus.PENDING;
  }

  /** Every held credit due another look (each minute). */
  async retryDue(now = new Date()): Promise<number> {
    const due = await this.pendingModel
      .find({
        status: ConsumerCreditStatus.PENDING,
        next_check_at: { $lte: now },
      })
      .sort({ next_check_at: 1 })
      .limit(RETRY_BATCH);
    for (const pending of due) {
      try {
        await this.confirm(pending);
      } catch (err) {
        this.logger.error(
          `Confirming held credit ${pending.reference} failed`,
          err,
        );
      }
    }
    return due.length;
  }

  @Cron(CronExpression.EVERY_MINUTE)
  async retryDueCron(): Promise<void> {
    if (!this.verificationEnabled() || this.retrying) return;
    this.retrying = true;
    try {
      await this.retryDue();
    } catch (err) {
      this.logger.error('Confirming held consumer credits failed', err);
    } finally {
      this.retrying = false;
    }
  }

  /** Claimed credits still waiting for the statement (see pendingCreditsKobo). */
  pendingKobo(userId: string): Promise<number> {
    return pendingCreditsKobo(this.pendingModel, userId);
  }

  // ─── Admin ────────────────────────────────────────────────────────────────

  async list(query: {
    status?: ConsumerCreditStatus;
    user_id?: string;
    page?: number;
    limit?: number;
  }) {
    const filter: Record<string, unknown> = {};
    if (query.status) filter.status = query.status;
    if (query.user_id) filter.user_id = query.user_id;
    return this.pendingModel.paginate(filter, {
      page: query.page ?? 1,
      limit: query.limit ?? 20,
      sort: { created_at: -1 },
      lean: true,
    });
  }

  /**
   * Looks at the statement again now, for a pending or unconfirmed credit
   * (e.g. after SafeHaven confirms a late posting). Credits it if found.
   */
  async recheck(id: string, adminId: string) {
    if (!Types.ObjectId.isValid(id))
      throw new NotFoundException('Credit not found');
    const pending = await this.pendingModel.findById(id);
    if (!pending) throw new NotFoundException('Credit not found');
    if (
      pending.status === ConsumerCreditStatus.PENDING ||
      pending.status === ConsumerCreditStatus.UNCONFIRMED
    ) {
      this.logger.log(
        `Admin ${adminId} rechecking held credit ${pending.reference}`,
      );
      await this.confirm(
        pending,
        null,
        pending.status === ConsumerCreditStatus.UNCONFIRMED,
      );
    }
    return this.pendingModel.findById(id).lean();
  }

  // ─── Booking ──────────────────────────────────────────────────────────────

  private async bookMatch(
    pending: ConsumerPendingCreditDocument,
    match: StatementEntry,
    open: ConsumerCreditStatus[],
  ): Promise<ConsumerCreditStatus> {
    const grossKobo = nairaToKobo(match.amount);
    if (grossKobo !== pending.claimed_amount_kobo) {
      this.logger.warn(
        `Credit ${pending.reference} for user ${pending.user_id}: webhook claimed ${pending.claimed_amount_kobo} kobo, SafeHaven shows ${grossKobo}; crediting SafeHaven's amount`,
      );
    }
    // SafeHaven's fee: from the statement line when it carries one, else
    // the webhook's figure; never more than the credit.
    const lineFees = (match as StatementEntry & { fees?: unknown }).fees;
    const feeKobo = Math.max(
      0,
      Math.min(
        grossKobo,
        typeof lineFees === 'number'
          ? nairaToKobo(lineFees)
          : nairaToKobo(pending.claimed_charges?.fees),
      ),
    );

    const settle = (
      status: ConsumerCreditStatus,
      set: Record<string, unknown> = {},
    ) =>
      this.pendingModel.updateOne(
        { _id: pending._id, status: { $in: open } },
        {
          $set: {
            status,
            confirmed_amount_kobo: grossKobo,
            confirmed_fee_kobo: feeKobo,
            ...set,
          },
        },
      );

    // Credited before credits were held (or by the transfer that sent it)?
    const earlier = await this.transactionModel
      .findOne({
        user_id: pending.user_id,
        mode: TransactionMode.CREDIT,
        'meta.pending_credit_id': { $ne: String(pending._id) },
        $or: [
          { 'meta.statement_entry_id': match._id },
          { 'meta.safehaven_tx_id': match._id },
          ...(match.sessionId ? [{ 'meta.session_id': match.sessionId }] : []),
        ],
      })
      .select('_id reference')
      .lean();
    if (earlier) {
      await settle(ConsumerCreditStatus.DUPLICATE, {
        statement_entry_id: null,
        transaction_id: String(earlier._id),
        last_error: `Statement line ${match._id} was already booked (${earlier.reference}); not booked again`,
      });
      this.logger.warn(
        `Credit ${pending.reference}: statement line ${match._id} already credited as ${earlier.reference}`,
      );
      return ConsumerCreditStatus.DUPLICATE;
    }

    // Claim the statement line: one line credits one wallet once.
    try {
      await this.pendingModel.updateOne(
        { _id: pending._id, status: { $in: open } },
        { $set: { statement_entry_id: match._id } },
      );
    } catch (err) {
      if ((err as { code?: number })?.code !== 11000) throw err;
      await settle(ConsumerCreditStatus.DUPLICATE, {
        last_error: `Statement line ${match._id} is claimed by another credit; not booked again`,
      });
      this.logger.warn(
        `Credit ${pending.reference}: statement line ${match._id} is another credit's`,
      );
      return ConsumerCreditStatus.DUPLICATE;
    }

    const result = await this.book({
      claim: this.claimFrom(pending),
      grossKobo,
      feeKobo,
      verifiedBy: 'statement',
      statementEntryId: match._id,
      pendingCreditId: String(pending._id),
    });

    switch (result.outcome) {
      case 'booked':
      case 'already_booked':
        await settle(ConsumerCreditStatus.CONFIRMED, {
          confirmed_at: new Date(),
          transaction_id: result.transactionId,
          last_error: null,
        });
        return ConsumerCreditStatus.CONFIRMED;
      case 'duplicate':
        await settle(ConsumerCreditStatus.DUPLICATE, {
          transaction_id: result.transactionId,
          last_error: `Already booked under ${pending.reference}; not booked again`,
        });
        return ConsumerCreditStatus.DUPLICATE;
    }
  }

  /**
   * Writes the CREDIT history row (unique reference: the idempotency claim)
   * and tells the user. The balance is not touched here: real SafeHaven,
   * the webhook already synced master (synced again if stale); mocked, the
   * amount is added to master once (marker per reference).
   */
  private async book(b: Booking): Promise<BookResult> {
    const { claim } = b;
    const netKobo = b.grossKobo - b.feeKobo;
    const wallet = this.walletLedger.mocked()
      ? await this.walletLedger.creditReceived(claim.userId, claim.reference, netKobo)
      : (
          await this.walletLedger.syncMaster(claim.userId, {
            minIntervalMs: BOOKING_SYNC_INTERVAL_MS,
            reason: `credit ${claim.reference}`,
          })
        ).wallet;
    if (!wallet) throw new Error(`no NGN wallet for user ${claim.userId}`);

    let tx: TransactionDocument;
    try {
      tx = await this.transactionModel.create({
        user_id: claim.userId,
        amount: b.grossKobo,
        fee: {
          bridgepay_fee: 0,
          vat: 0,
          total_bridgepay: 0,
          // stripSensitive: a CREDIT's charges are total_bridgepay +
          // safehaven_fee, so total_amount = what the account received.
          safehaven_fee: koboToNaira(b.feeKobo),
          safehaven_vat: claim.vatNaira,
          safehaven_stamp_duty: claim.stampDutyNaira,
        },
        balance: wallet.balance,
        currency_code: 'NGN',
        description: claim.narration?.trim() || 'Inbound bank transfer',
        reference: claim.reference,
        type: TransactionType.BANK_TRANSFER,
        mode: TransactionMode.CREDIT,
        status: TransactionStatus.COMPLETED,
        transaction_status: TransactionStatus.COMPLETED,
        ...(claim.idempotencyKey && { idempotency_key: claim.idempotencyKey }),
        meta: {
          provider: 'safehaven',
          safehaven_tx_id: claim.safehavenTxId,
          credit_account_number: claim.creditAccountNumber,
          sender_name: claim.senderName,
          sender_account_number: claim.senderAccountNumber,
          recipient_name: claim.recipientName || 'BridgePay User',
          recipient_account_number: claim.accountNumber,
          recipient_bank_name: 'BridgePay',
          session_id: claim.sessionId,
          amount_naira: koboToNaira(b.grossKobo),
          fees_naira: koboToNaira(b.feeKobo),
          event_type: claim.eventType,
          verified_by: b.verifiedBy,
          statement_entry_id: b.statementEntryId,
          pending_credit_id: b.pendingCreditId,
          ...(claim.isReversal && { is_reversal: true }),
        },
      });
    } catch (err) {
      if ((err as { code?: number })?.code !== 11000) throw err;
      return this.existingBooking(b);
    }

    // The row is written; nothing below may undo it.
    try {
      await this.announce(claim.userId, tx, b, wallet.balance);
    } catch (err) {
      this.logger.warn(
        `Credit ${claim.reference}: booked, but the user wasn't notified`,
        err,
      );
    }
    this.logger.log(
      `Credit ${claim.reference}: ${netKobo} kobo booked for user ${claim.userId} (${b.verifiedBy}); available ${wallet.balance} kobo`,
    );
    return { outcome: 'booked', transactionId: String(tx._id) };
  }

  private async existingBooking(b: Booking): Promise<BookResult> {
    const existing = await this.transactionModel
      .findOne({
        $or: [
          { reference: b.claim.reference },
          ...(b.claim.idempotencyKey
            ? [{ idempotency_key: b.claim.idempotencyKey }]
            : []),
        ],
      })
      .lean();
    if (!existing)
      throw new Error(
        `duplicate key on ${b.claim.reference}, but no transaction found`,
      );
    const transactionId = String(existing._id);
    const ours =
      b.pendingCreditId !== null &&
      existing.meta?.pending_credit_id === b.pendingCreditId;
    if (!ours) return { outcome: 'duplicate', transactionId };
    return { outcome: 'already_booked', transactionId };
  }

  private async announce(
    userId: string,
    tx: TransactionDocument,
    b: Booking,
    balance: number,
  ): Promise<void> {
    const fmt = (kobo: number) =>
      koboToNaira(kobo).toLocaleString('en-NG', {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      });
    const feeNote =
      b.feeKobo > 0
        ? ` (₦${fmt(b.grossKobo)} received minus ₦${fmt(b.feeKobo)} transfer fee)`
        : '';
    await this.notificationService.enqueueNotification({
      receiver_id: userId,
      activity_type: NotificationActivityType.CREDIT,
      title: 'Wallet Credited',
      message: `Your wallet has been credited with ₦${fmt(b.grossKobo - b.feeKobo)}${feeNote}.`,
      reference_id: tx._id.toString(),
      reference_type: 'transaction',
      metadata: { balance: Math.max(0, balance) },
    });
    this.notificationService.emitBalanceUpdate(userId, Math.max(0, balance));
    // PaymentRequestsService auto-funds any FUNDING_INITIATED request.
    this.eventEmitter.emit('wallet.credited', {
      user_id: userId,
      balance_kobo: balance,
    } satisfies WalletCreditedEvent);
  }

  // ─── Reversals of our own transfers ───────────────────────────────────────

  /**
   * The user's own outgoing bank or book transfer (or gift) this credit
   * returns money for: a credit to the SENDER carrying the transfer's
   * reference or session id can only be SafeHaven paying it back. (A book
   * transfer's recipient gets the same reference; the user check keeps that
   * apart.) A held transfer is checked with SafeHaven at once, so a failed
   * one is released by TransferSettlementService and this credit gets no
   * row (the money itself reaches master by the sync, once).
   */
  private async ownTransferFor(
    claim: ConsumerCreditClaim,
    grossKobo: number,
  ): Promise<TransactionDocument | null> {
    const refs = [claim.paymentReference, claim.reversalReference].filter(
      (r): r is string => Boolean(r),
    );
    const or: Record<string, unknown>[] = [];
    if (refs.length) or.push({ reference: { $in: refs } });
    if (claim.sessionId) {
      or.push(
        { 'meta.safehaven_session_id': claim.sessionId },
        { 'meta.provider_session_id': claim.sessionId },
      );
    }
    if (refs.length) {
      // A bill's refund may carry SafeHaven's id for the bill, not ours.
      or.push(
        { 'meta.bill': true, 'meta.provider_reference': { $in: refs } },
        { 'meta.bill': true, 'meta.provider_id': { $in: refs } },
      );
    }
    const own =
      (or.length
        ? await this.transactionModel.findOne({
            user_id: claim.userId,
            mode: TransactionMode.DEBIT,
            type: { $in: [...SETTLED_TYPES, TransactionType.BILL_PAYMENT] },
            $or: or,
          })
        : null) ?? (await this.processingBillRefundedBy(claim, grossKobo));
    if (!own) return null;

    this.logger.warn(
      `Credit ${claim.reference} for user ${claim.userId} returns money for our transfer ${own.reference} (${own.status})`,
    );
    await this.transactionModel.updateOne(
      { _id: own._id },
      {
        $set: {
          'meta.reversal_credit': {
            reference: claim.reference,
            claimed_kobo: grossKobo,
            received_at: new Date().toISOString(),
          },
        },
      },
    );
    if (own.meta?.bill) {
      // Ask SafeHaven about the bill now; the statement check that follows
      // reverses it once the refund is confirmed.
      await this.billRefund(String(own._id), {
        reference: claim.reference,
        amountKobo: grossKobo,
        confirmed: false,
      });
      return (await this.transactionModel.findById(own._id)) ?? own;
    }
    if (own.status === TransactionStatus.PROCESSING && !own.meta?.donation) {
      try {
        await this.transferSettlement.checkWithProvider(
          own,
          'reversed',
          'reversal credit webhook',
        );
      } catch (err) {
        this.logger.warn(
          `Settling transfer ${own.reference} after its reversal credit failed; the recovery job retries`,
          err,
        );
      }
    }
    return own;
  }

  /**
   * A refund with no reference of ours (SafeHaven's reversal narration names
   * the bill, e.g. "Reversal Airtime-0803…"): the customer's most recent
   * bill still processing whose amount fits (SafeHaven may refund only what
   * it debited, the bill less its commission) and, when the narration has a
   * number, whose customer number is in it.
   */
  private async processingBillRefundedBy(
    claim: ConsumerCreditClaim,
    grossKobo: number,
  ): Promise<TransactionDocument | null> {
    if (!claim.isReversal) return null;
    const candidates = await this.transactionModel
      .find({
        user_id: claim.userId,
        mode: TransactionMode.DEBIT,
        type: TransactionType.BILL_PAYMENT,
        status: TransactionStatus.PROCESSING,
        amount: {
          $gte: grossKobo,
          $lte: Math.ceil(grossKobo / (1 - BILL_MAX_COMMISSION)),
        },
        created_at: { $gte: new Date(Date.now() - BILL_REFUND_MATCH_MS) },
        'meta.reversal_credit': { $exists: false },
      })
      .sort({ created_at: -1 })
      .limit(10);
    const narration = (claim.narration ?? '').replace(/\s+/g, '');
    const named = candidates.find((b) => {
      const number = (b.meta as Record<string, unknown> | undefined)?.customer_number;
      return typeof number === 'string' && number.length > 0 && narration.includes(number);
    });
    if (named) return named;
    // Without a number to go on, only an unambiguous match counts.
    return candidates.length === 1 && !/\d{10,}/.test(narration) ? candidates[0] : null;
  }

  /** BillSettlementService's answer: true when the bill is reversed or failed. */
  private async billRefund(
    billId: string,
    credit: { reference: string; amountKobo: number; confirmed: boolean },
  ): Promise<boolean> {
    try {
      const results: unknown[] = await this.eventEmitter.emitAsync(
        BILL_REVERSAL_CREDIT_EVENT,
        {
          transaction_id: billId,
          reference: credit.reference,
          amount_kobo: credit.amountKobo,
          confirmed: credit.confirmed,
        } satisfies BillReversalCreditPayload,
      );
      return results.some((r) => r === true);
    } catch (err) {
      this.logger.warn(`Settling bill ${billId} after its refund credit failed`, err);
      return false;
    }
  }

  private async isBill(id: string | null | undefined): Promise<boolean> {
    if (!id) return false;
    return Boolean(
      await this.transactionModel.exists({ _id: id, 'meta.bill': true }),
    );
  }

  /**
   * Whether a credit returning money for our transfer `ownTransferId` gets
   * a history row. Release-once: TransferSettlementService releases only a
   * PROCESSING transfer (flipping it to FAILED in the same write), and this
   * books only for a COMPLETED one; both states are final. The balance is
   * SafeHaven's either way, so nothing can be paid twice. Gifts follow the
   * same states (GivingRecoveryService).
   */
  private async reversalGate(
    ownTransferId: string | null | undefined,
  ): Promise<ReversalGate> {
    if (!ownTransferId) return 'book';
    const tx = await this.transactionModel
      .findById(ownTransferId)
      .select('status')
      .lean();
    if (!tx) return 'hold'; // can't tell: leave it to operations
    if (tx.status === TransactionStatus.COMPLETED) return 'book';
    if (
      tx.status === TransactionStatus.PROCESSING ||
      tx.status === TransactionStatus.PENDING
    ) {
      return 'hold';
    }
    return 'released';
  }

  // ─── Helpers ──────────────────────────────────────────────────────────────

  /** Statement checks are skipped only when SafeHaven is mocked. */
  private verificationEnabled(): boolean {
    return !isSafeHavenMocked(this.configService);
  }

  private async safehavenIdFor(userId: string): Promise<string | null> {
    const account = await this.accountModel
      .findOne({ user_id: userId })
      .select('safehaven_id')
      .lean();
    return account?.safehaven_id ?? null;
  }

  private async findOnStatement(
    safehavenAccountId: string,
    pending: ConsumerPendingCredit,
  ): Promise<StatementEntry | null> {
    const window = statementWindow(pending.created_at);
    for (let page = 0; page < STATEMENT_MAX_PAGES; page++) {
      const rows = await this.safeHavenService
        .accounts()
        .getStatement(safehavenAccountId, {
          page,
          limit: STATEMENT_PAGE_SIZE,
          type: 'Credit',
          ...window,
        });
      const match = matchStatementCredit(rows, {
        reference: pending.payment_reference,
        sessionId: pending.session_id,
        transactionId: pending.safehaven_tx_id,
      });
      if (match) return match;
      if (rows.length < STATEMENT_PAGE_SIZE) return null;
    }
    return null;
  }

  private claimFrom(p: ConsumerPendingCredit): ConsumerCreditClaim {
    return {
      userId: p.user_id,
      accountNumber: p.account_number,
      safehavenAccountId: null,
      reference: p.reference,
      idempotencyKey: p.idempotency_key,
      paymentReference: p.payment_reference,
      sessionId: p.session_id,
      safehavenTxId: p.safehaven_tx_id,
      amountNaira: koboToNaira(p.claimed_amount_kobo),
      feesNaira: p.claimed_charges?.fees ?? 0,
      vatNaira: p.claimed_charges?.vat ?? 0,
      stampDutyNaira: p.claimed_charges?.stamp_duty ?? 0,
      narration: p.narration,
      senderName: p.sender_name,
      senderAccountNumber: p.sender_account_number,
      recipientName: p.recipient_name,
      creditAccountNumber: p.account_number,
      eventType: p.event_type,
      isReversal: p.is_reversal,
    };
  }
}
