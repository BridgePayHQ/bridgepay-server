import { createHash } from 'crypto';
import { HttpStatus, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { Cron, CronExpression } from '@nestjs/schedule';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { FilterQuery, Types } from 'mongoose';
import type { PaginateModel } from 'mongoose';
import { SafeHavenService } from '@common/http/safehaven/safehaven.service';
import { TransactionStatus } from '@common/schemas/status.schema';
import { CustomException } from '@common/exceptions/custom.exception';
import { ErrorCodes } from '@common/exceptions/error-codes.enum';
import { feeToKobo, formatKobo } from '@common/utils/money.util';
import {
  Transaction,
  TransactionDocument,
  TransactionMode,
  TransactionType,
} from '../../transactions/schemas/transaction.schema';
import { WalletLedgerService } from '../../wallets/services/wallet-ledger.service';
import { NotificationService } from '../../notifications/notification.service';
import { NotificationActivityType } from '../../notifications/schemas/notification.schema';
import {
  ReferralEvents,
  ReferralTransactionCompletedPayload,
} from '../../referral/events/referral.events';
import { nextStatusCheckAt } from '../../merchants/services/merchant-ledger-recovery.service';
import { isSafeHavenMocked } from '../../merchants/safehaven-mock';
import { chargesFromAnswer } from '../safehaven-charges';
import {
  NOT_FOUND_RELEASE_AFTER_MS,
  TransferLookup,
  TransferLookupService,
} from '../../wallets/services/transfer-lookup.service';
import { ConsumerFeeSweepService } from './consumer-fee-sweep.service';
import { REVIEW_AFTER_MS } from '../../../common/constants/time';
import { recordRefund } from '../../transactions/refund-record';

/** Consumer transfers settled here: the two the transfers flow sends. */
export const SETTLED_TYPES = [
  TransactionType.BANK_TRANSFER,
  TransactionType.BOOK_TRANSFER,
];
/** Leave a transfer alone this long: its own request may still be running. */
const QUIET_MS = 2 * 60 * 1_000;
/** A transfer stuck between two of its own writes this long was interrupted. */
const INTERRUPTED_MS = 10 * 60 * 1_000;

type Answer = Record<string, unknown> | null | undefined;

/**
 * Settles consumer bank and book transfers (P0.3, P0.4, P0.5) on the wallet
 * ledger (WALLET_BALANCE_MODEL.md).
 *
 * Once a transfer request has gone to SafeHaven, the money stays held (a
 * balance hold; status PROCESSING) until SafeHaven gives a definite answer:
 * completed (transfer response, status query, or a debit webhook confirmed
 * by a status query) -> capture: the hold goes, master drops by what
 * SafeHaven took, the BridgePay fee becomes owed; or failed -> release: the
 * hold goes and the money is available again (it never left master). An
 * unknown outcome is never released. A transfer in needs_review keeps its
 * hold.
 *
 * Released once, by one path (release-once). `failAndRelease` is the only
 * way a held transfer's money becomes available again; it acts only on a
 * PROCESSING transfer and flips it to FAILED in the same write, and the
 * ledger releases a hold once. Money SafeHaven sends back (a reversal
 * CREDIT webhook) only ever reaches the wallet through a master sync, so it
 * can't be counted twice; ConsumerCreditsService only decides whether it
 * gets a history row (not for a transfer that failed here: the user was
 * already told the money is back).
 *
 * The transfer's `meta` carries the markers this relies on:
 *   settlement            'open' until the post-completion work has run, then 'done'
 *   debit_started_at      set just before the hold
 *   debited_at, held_kobo the hold (amount + BridgePay fee + charge estimate)
 *   safehaven_charge_hold_kobo  the estimated SafeHaven charge held
 *   sent_at               set just before the transfer request
 *   fee_sweep_tracked     its BridgePay fee is swept by ConsumerFeeSweepService
 */
@Injectable()
export class TransferSettlementService {
  private readonly logger = new Logger(TransferSettlementService.name);
  private running = false;

  constructor(
    @InjectModel(Transaction.name)
    private readonly transactionModel: PaginateModel<TransactionDocument>,
    private readonly ledger: WalletLedgerService,
    private readonly notificationService: NotificationService,
    private readonly safeHavenService: SafeHavenService,
    private readonly eventEmitter: EventEmitter2,
    private readonly feeSweep: ConsumerFeeSweepService,
    private readonly configService: ConfigService,
    private readonly transferLookup: TransferLookupService,
  ) {}

  // ─── Outcomes ─────────────────────────────────────────────────────────────

  /**
   * SafeHaven confirmed the transfer. Marks it COMPLETED (once; the debit
   * webhook may have got there first), then runs the post-completion work.
   * Notifies the sender only if this call made it COMPLETED.
   */
  async complete(
    txId: Types.ObjectId | string,
    answer: Answer,
    source: string,
  ): Promise<TransactionDocument | null> {
    const won = await this.transactionModel.findOneAndUpdate(
      { _id: txId, status: TransactionStatus.PROCESSING },
      {
        $set: {
          status: TransactionStatus.COMPLETED,
          transaction_status: TransactionStatus.COMPLETED,
          'meta.provider_confirmed_at': new Date().toISOString(),
          'meta.confirmed_by': source,
          'meta.needs_review': false,
        },
      },
      { new: true },
    );
    await this.finalise(txId, answer);
    const tx = await this.transactionModel.findById(txId);
    if (won && tx) {
      this.logger.log(`Transfer ${tx.reference} completed via ${source}`);
      await this.notify(tx.user_id, {
        title: 'Transfer Successful',
        message: `Your transfer of ₦${tx.meta?.amount_naira} to ${tx.meta?.recipient_name} was successful.`,
        tx,
        balance: tx.balance,
      });
      this.notificationService.emitBalanceUpdate(tx.user_id, tx.balance ?? 0);
    }
    return tx;
  }

  /**
   * SafeHaven definitely did not pay (or the request never left): marks the
   * transfer FAILED and releases its hold, once (see the class comment: the
   * only release path for a held transfer). Nothing is credited: the money
   * never left master.
   */
  async failAndRelease(
    txId: Types.ObjectId | string,
    reason: string,
    opts: { recordRefund?: boolean } = {},
  ): Promise<boolean> {
    const tx = await this.transactionModel.findOneAndUpdate(
      { _id: txId, status: TransactionStatus.PROCESSING },
      {
        $set: {
          status: TransactionStatus.FAILED,
          transaction_status: TransactionStatus.FAILED,
          'meta.settlement': 'done',
          'meta.error': reason,
          'meta.needs_review': false,
        },
      },
      { new: true },
    );
    if (!tx) return false;
    const released = await this.ledger.release(tx.reference, reason);
    const heldKobo = released.done ? (released.hold?.amount_kobo ?? 0) : 0;
    const balance = released.wallet?.balance ?? null;
    await this.transactionModel.updateOne(
      { _id: tx._id },
      { $set: { 'meta.released_kobo': heldKobo, balance } },
    );
    this.logger.warn(
      `Transfer ${tx.reference} failed (${reason}); hold of ${heldKobo} kobo released`,
    );
    // The history shows the money coming back, unless the user's own
    // request failed and they were told so on the spot (opts.recordRefund false).
    if (opts.recordRefund !== false) {
      await recordRefund(this.transactionModel, tx, {
        amountKobo: heldKobo,
        reason,
        balanceKobo: balance,
      });
    }
    if (balance !== null) {
      this.notificationService.emitBalanceUpdate(tx.user_id, balance);
    }
    await this.notify(tx.user_id, {
      title: 'Transfer Failed',
      message:
        heldKobo > 0
          ? `Your transfer of ₦${tx.meta?.amount_naira} to ${tx.meta?.recipient_name} failed. The money is available in your wallet again.`
          : `Your transfer of ₦${tx.meta?.amount_naira} to ${tx.meta?.recipient_name} failed.`,
      tx,
    });
    return true;
  }

  /**
   * SafeHaven sent back the money of a transfer it had completed (a
   * reversal credit, confirmed on the statement). The transfer is marked
   * REVERSED, once, so the user's history says what happened instead of
   * showing a paid transfer plus an unexplained credit. The money itself
   * reaches the balance through the sync (master is SafeHaven's figure).
   *
   * The BridgePay fee: still owed (not yet taken by the nightly
   * collection), it is cancelled and is the user's again, and the refund
   * row includes it. Already collected: it is recorded as due back
   * (`meta.fee_refund_due_kobo`) for Finance to request and an Admin to
   * approve (FeeRefundService).
   */
  async reverseCompleted(
    txId: string,
    credit: { reference: string; amountKobo: number },
  ): Promise<boolean> {
    const tx = await this.transactionModel.findOne({
      _id: txId,
      mode: TransactionMode.DEBIT,
      type: { $in: SETTLED_TYPES },
      status: TransactionStatus.COMPLETED,
    });
    if (!tx || tx.meta?.donation) return false;
    const won = await this.transactionModel.findOneAndUpdate(
      { _id: tx._id, status: TransactionStatus.COMPLETED },
      {
        $set: {
          status: TransactionStatus.REVERSED,
          transaction_status: TransactionStatus.REVERSED,
          'meta.reversed_at': new Date().toISOString(),
          'meta.reversal_reference': credit.reference,
          'meta.reversed_kobo': credit.amountKobo,
        },
      },
      { new: true },
    );
    if (!won) return false;
    const feeKobo = tx.meta?.fee_sweep_tracked
      ? Number(tx.fee_kobo?.total_bridgepay ?? 0)
      : 0;
    const fee = await this.settleFeeOnReversal(won, feeKobo, 'transfer');
    this.logger.warn(
      `Transfer ${tx.reference} was reversed by SafeHaven after completing (credit ${credit.reference}, ${credit.amountKobo} kobo); fee ${fee}`,
    );
    const synced = await this.ledger
      .syncMaster(tx.user_id, { reason: `reversal of ${tx.reference}` })
      .catch(() => null);
    const balance = synced?.wallet?.balance ?? null;
    const refundedKobo =
      credit.amountKobo + (fee === 'cancelled' ? feeKobo : 0);
    await recordRefund(this.transactionModel, tx, {
      amountKobo: refundedKobo,
      reason: `SafeHaven reversed the transfer (credit ${credit.reference})${fee === 'cancelled' ? ' and the BridgePay fee was cancelled' : ''}`,
      balanceKobo: balance,
    });
    if (balance !== null) this.notificationService.emitBalanceUpdate(tx.user_id, balance);
    await this.notify(tx.user_id, {
      title: 'Transfer Reversed',
      message: `Your transfer of ₦${tx.meta?.amount_naira} to ${tx.meta?.recipient_name} was reversed by the bank. ${formatKobo(refundedKobo)} is back in your wallet.`,
      tx: won,
    });
    return true;
  }

  /**
   * A completed payment was reversed: cancel its owed fee, or, if the
   * nightly collection already took it, mark it due back for review.
   */
  private async settleFeeOnReversal(
    tx: TransactionDocument,
    feeKobo: number,
    what: string,
  ): Promise<'cancelled' | 'collected' | 'none'> {
    const outcome = await this.ledger.cancelOwedFee(tx, feeKobo);
    if (outcome === 'collected') {
      await this.transactionModel.updateOne(
        { _id: tx._id },
        {
          $set: {
            'meta.fee_refund_due_kobo': feeKobo,
            'meta.needs_review': true,
            'meta.review_reason': `SafeHaven reversed this ${what} after its BridgePay fee of ${formatKobo(feeKobo)} was collected; request a fee refund on the Revenue page`,
          },
        },
      );
    }
    return outcome;
  }

  /** Keeps the money held and puts the transfer in front of a person. */
  async markNeedsReview(
    txId: Types.ObjectId | string,
    reason: string,
  ): Promise<void> {
    const res = await this.transactionModel.updateOne(
      {
        _id: txId,
        status: TransactionStatus.PROCESSING,
        'meta.needs_review': { $ne: true },
      },
      { $set: { 'meta.needs_review': true, 'meta.review_reason': reason } },
    );
    if (res.modifiedCount > 0) {
      this.logger.error(`Transfer ${String(txId)} needs review: ${reason}`);
    }
  }

  /**
   * Post-completion work, once per transfer (claimed by `meta.settlement`):
   * capture the hold (with SafeHaven's real charge), credit a book
   * transfer's recipient, emit the referral event, sweep the BridgePay fee.
   * A crash after the claim leaves the hold active; WalletLedgerService's
   * recovery job captures it from the COMPLETED transfer.
   */
  async finalise(txId: Types.ObjectId | string, answer: Answer): Promise<void> {
    const tx = await this.transactionModel.findOneAndUpdate(
      {
        _id: txId,
        status: TransactionStatus.COMPLETED,
        'meta.settlement': 'open',
      },
      { $set: { 'meta.settlement': 'done' } },
      { new: true },
    );
    if (!tx) return;

    const balance = await this.captureHold(tx, answer);
    if (tx.type === TransactionType.BOOK_TRANSFER) {
      await this.creditBookRecipient(tx);
    }
    this.eventEmitter.emit(ReferralEvents.TRANSACTION_COMPLETED, {
      user_id: tx.user_id,
      transaction_id: tx._id.toString(),
      bridgepay_fee_naira: tx.fee?.total_bridgepay ?? 0,
      amount_kobo: tx.amount,
    } satisfies ReferralTransactionCompletedPayload);
    if (balance !== null) {
      this.notificationService.emitBalanceUpdate(tx.user_id, balance);
    }
    // The fee stays owed until the nightly collection (FeeCollectionService).
  }

  /**
   * Captures the transfer's hold: master drops by the amount plus
   * SafeHaven's real charge (from its answer, never from our table), and
   * the BridgePay fee becomes owed until swept. A charge above the estimate
   * lowers available by the difference (it really left SafeHaven); below
   * it, the unused estimate is simply no longer held. No charge in the
   * answer: the estimate is taken as the charge (flagged), and the sync
   * that follows the capture trues master up against SafeHaven.
   */
  private async captureHold(
    tx: TransactionDocument,
    answer: Answer,
  ): Promise<number | null> {
    const holdKobo = Number(tx.meta?.safehaven_charge_hold_kobo ?? 0);
    const charges =
      chargesFromAnswer(answer) ?? chargesFromAnswer(tx.safehaven_response);
    const chargeKobo = charges ? charges.total_kobo : holdKobo;
    const feeKobo = tx.meta?.fee_sweep_tracked
      ? (tx.fee_kobo?.total_bridgepay ?? 0)
      : 0;
    const captured = await this.ledger.capture(tx.reference, {
      takenKobo: tx.amount + chargeKobo,
      owedKobo: feeKobo,
    });
    const balance =
      captured.wallet?.balance ??
      (await this.ledger.findWallet(tx.user_id))?.balance ??
      null;
    if (!charges && holdKobo > 0) {
      this.logger.warn(
        `Transfer ${tx.reference}: SafeHaven reported no charge; the ${holdKobo} kobo estimate was taken and the sync trues it up`,
      );
    }
    const over = charges ? charges.total_kobo - holdKobo : 0;
    if (over > 0) {
      this.logger.warn(
        `Transfer ${tx.reference} for user ${tx.user_id}: SafeHaven charged ${charges?.total_kobo} kobo against a ${holdKobo} kobo estimate; the ${over} kobo more came off the available balance`,
      );
    }
    const fee = charges
      ? {
          ...tx.fee,
          safehaven_fee: charges.fees_naira,
          safehaven_vat: charges.vat_naira,
          safehaven_stamp_duty: charges.stamp_duty_naira,
        }
      : null;
    await this.transactionModel.updateOne(
      { _id: tx._id },
      {
        $set: {
          ...(fee && { fee, fee_kobo: feeToKobo(fee) }),
          balance,
          'meta.safehaven_charge_taken_kobo': chargeKobo,
          'meta.hold_captured': captured.done,
          ...(!charges && { 'meta.safehaven_charge_unconfirmed': true }),
          ...(over > 0 && { 'meta.safehaven_charge_over_estimate_kobo': over }),
        },
      },
    );
    return balance;
  }

  /**
   * P0.5: the recipient's BPT-CR-… record is the idempotency claim, written
   * BEFORE their wallet is updated; only the winner of that write goes on.
   * The money is already in the recipient's sub-account (SafeHaven moved
   * it), so their master is synced from SafeHaven (mocked: the amount is
   * added once). If the credit webhook got there first (same reference),
   * its own sync already did it.
   */
  private async creditBookRecipient(tx: TransactionDocument): Promise<void> {
    const recipientId = tx.recipient_id;
    if (!recipientId) return;
    const creditRef = tx.reference.replace('BPT-DR-', 'BPT-CR-');
    let credit: TransactionDocument;
    try {
      credit = await this.transactionModel.create({
        user_id: recipientId,
        amount: tx.amount,
        fee: {
          bridgepay_fee: 0,
          vat: 0,
          safehaven_fee: 0,
          safehaven_vat: 0,
          safehaven_stamp_duty: 0,
          total_bridgepay: 0,
        },
        balance: null,
        currency_code: 'NGN',
        description: tx.description,
        reference: creditRef,
        // Same key the credit webhook derives, so either unique index stops a second credit.
        idempotency_key: createHash('sha256').update(creditRef).digest('hex'),
        type: TransactionType.BOOK_TRANSFER,
        mode: TransactionMode.CREDIT,
        status: TransactionStatus.PENDING,
        recipient_id: tx.user_id,
        meta: {
          sender_id: tx.user_id,
          sender_name: (tx.meta?.sender_name as string | undefined) ?? 'BridgePay User',
          sender_account_number:
            (tx.meta?.sender_account_number as string | undefined) ?? null,
          sender_bank_name: 'BridgePay',
          // The recipient is the owner of this record: their details from the
          // sender's debit (meta.account_number there is the recipient's), so
          // their receipt names them, not "BridgePay User" with the sender's number.
          recipient_name:
            (tx.meta?.recipient_name as string | undefined) ?? 'BridgePay User',
          recipient_account_number:
            (tx.meta?.account_number as string | undefined) ?? null,
          recipient_bank_name: 'BridgePay',
          amount_naira: tx.meta?.amount_naira as number | undefined,
          original_reference: tx.reference,
          credit_source: 'book_transfer',
        },
      });
    } catch (err) {
      if ((err as { code?: number })?.code === 11000) {
        this.logger.log(
          `Book transfer ${tx.reference}: recipient already credited by the webhook`,
        );
        return;
      }
      throw err;
    }

    const wallet = await this.ledger.creditReceived(
      recipientId,
      creditRef,
      tx.amount,
      `book transfer ${tx.reference} received`,
    );
    if (!wallet) {
      this.logger.error(
        `Book transfer CRITICAL: SafeHaven paid but recipient wallet missing — ref=${tx.reference}, recipient=${recipientId}`,
      );
      await Promise.all([
        this.transactionModel.updateOne(
          { _id: credit._id },
          {
            $set: {
              status: TransactionStatus.FAILED,
              transaction_status: TransactionStatus.FAILED,
              'meta.reconciliation_needed': true,
            },
          },
        ),
        this.transactionModel.updateOne(
          { _id: tx._id },
          { $set: { 'meta.reconciliation_needed': true } },
        ),
      ]);
      return;
    }
    await this.transactionModel.updateOne(
      { _id: credit._id },
      {
        $set: {
          status: TransactionStatus.COMPLETED,
          transaction_status: TransactionStatus.COMPLETED,
          balance: wallet.balance,
        },
      },
    );
    this.notificationService.emitBalanceUpdate(recipientId, wallet.balance);
    await this.notify(recipientId, {
      title: 'Funds Received',
      message: `You have received ₦${tx.meta?.amount_naira} from ${tx.meta?.sender_name ?? 'a BridgePay user'}.`,
      tx,
      balance: wallet.balance,
      activity: NotificationActivityType.CREDIT,
    });
  }

  // ─── Scheduled ────────────────────────────────────────────────────────────

  /** Settles transfers whose request didn't get a final answer in time. */
  @Cron(CronExpression.EVERY_MINUTE)
  async recover(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      await this.recoverProcessing();
      await this.finaliseConfirmed();
      await this.flagStaleRecipientCredits();
    } catch (err) {
      this.logger.error('Transfer recovery run failed', err);
    } finally {
      this.running = false;
    }
  }

  async recoverProcessing(now = new Date()): Promise<void> {
    const open = await this.transactionModel.find({
      mode: TransactionMode.DEBIT,
      type: { $in: SETTLED_TYPES },
      status: TransactionStatus.PROCESSING,
      'meta.settlement': 'open',
      updated_at: { $lt: new Date(now.getTime() - QUIET_MS) },
    });
    for (const tx of open) {
      try {
        await this.recoverOne(tx, now);
      } catch (err) {
        this.logger.error(`Recovering transfer ${tx.reference} failed`, err);
      }
    }
  }

  private async recoverOne(tx: TransactionDocument, now: Date): Promise<void> {
    const meta = tx.meta ?? {};
    const age = now.getTime() - tx.updated_at.getTime();
    if (!meta.sent_at) {
      if (age < INTERRUPTED_MS) return;
      // Never sent, so nothing left SafeHaven. Whether or not the hold was
      // taken, releasing it by reference is exact (the hold record says).
      await this.failAndRelease(tx._id, 'Interrupted before the transfer was sent');
      return;
    }

    const checks = Number(meta.status_checks ?? 0);
    const last = meta.last_status_check_at
      ? new Date(meta.last_status_check_at as string)
      : null;
    if (nextStatusCheckAt(checks, last, tx.created_at) > now) return;
    await this.transactionModel.updateOne(
      { _id: tx._id },
      {
        $set: { 'meta.last_status_check_at': now.toISOString() },
        $inc: { 'meta.status_checks': 1 },
      },
    );
    const found = await this.lookUp(tx);
    if (found.status === 'pending') {
      this.logger.warn(
        `No final status yet for transfer ${tx.reference} (check ${checks + 1}): ${found.detail || found.rawStatus}`,
      );
    }
    let outcome: 'completed' | 'failed' | 'pending' = 'pending';
    if (found.status === 'not_found') {
      // Nothing at SafeHaven and nothing on the statement: it never left the account.
      const sentAt = new Date((meta.sent_at as string | undefined) ?? tx.created_at);
      if (now.getTime() - sentAt.getTime() >= NOT_FOUND_RELEASE_AFTER_MS) {
        await this.failAndRelease(
          tx._id,
          'SafeHaven has no record of this transfer and no debit is on the statement: it was never sent',
        );
        return;
      }
    } else {
      outcome = await this.applyProviderStatus(tx._id, found.status, found.answer, 'status query');
    }
    if (
      outcome === 'pending' &&
      now.getTime() - tx.created_at.getTime() > REVIEW_AFTER_MS
    ) {
      await this.markNeedsReview(
        tx._id,
        'No final status from SafeHaven within 24 hours; the money is held',
      );
    }
  }

  /** Completes or fails-and-releases from a SafeHaven status word. */
  async applyProviderStatus(
    txId: Types.ObjectId | string,
    status: string,
    answer: Answer,
    source: string,
  ): Promise<'completed' | 'failed' | 'pending'> {
    const s = status.toLowerCase();
    if (s === 'completed') {
      await this.complete(txId, answer, source);
      return 'completed';
    }
    if (['failed', 'reversed', 'canceled', 'cancelled'].includes(s)) {
      await this.failAndRelease(txId, `SafeHaven reported ${status} (${source})`);
      return 'failed';
    }
    return 'pending';
  }

  /**
   * A SafeHaven debit webhook for one of our consumer transfers (BPT-DR-…).
   * The webhook is public and unsigned, so its status is only a claim: a
   * final-looking one ("Completed", "Failed", …) is checked with a status
   * query and the transfer settled on SafeHaven's answer, like
   * WithdrawalsService.applyTransferWebhook does for merchants. Returns
   * false when the reference is not a consumer transfer (the caller
   * handles it); gifts are left to GivingRecoveryService.
   */
  async applyTransferWebhook(reference: string, status: string): Promise<boolean> {
    const tx = await this.transactionModel.findOne({
      reference,
      mode: TransactionMode.DEBIT,
      type: { $in: SETTLED_TYPES },
    });
    if (!tx) return false;
    if (tx.meta?.donation) {
      this.logger.log(`Debit webhook for gift ${reference}: left to giving recovery`);
      return true;
    }
    if (tx.status !== TransactionStatus.PROCESSING) {
      this.logger.log(`Debit webhook for transfer ${reference} (${tx.status}): already settled`);
      return true;
    }
    const s = status.toLowerCase();
    if (!['completed', 'failed', 'reversed', 'canceled', 'cancelled'].includes(s)) {
      return true; // "Created", "Processing": nothing to settle yet
    }
    await this.checkWithProvider(tx, s, 'debit webhook');
    return true;
  }

  /**
   * Settles a held transfer on SafeHaven's status query, prompted by a
   * webhook claiming `claimedStatus`. Only with SafeHaven mocked is the
   * claim itself applied. A failed query changes nothing: the recovery job
   * asks again.
   */
  async checkWithProvider(
    tx: TransactionDocument,
    claimedStatus: string,
    source: string,
  ): Promise<'completed' | 'failed' | 'pending'> {
    if (isSafeHavenMocked(this.configService)) {
      return this.applyProviderStatus(tx._id, claimedStatus, null, source);
    }
    try {
      const found = await this.lookUp(tx);
      if (found.status === 'not_found') return 'pending'; // the recovery job decides, after a while
      return await this.applyProviderStatus(
        tx._id,
        found.status,
        found.answer,
        `${source}, confirmed by status query`,
      );
    } catch (err) {
      this.logger.warn(
        `Couldn't confirm transfer ${tx.reference} with SafeHaven after a ${source} saying ${claimedStatus}: ${err instanceof Error ? err.message : String(err)}`,
      );
      return 'pending';
    }
  }

  /**
   * COMPLETED transfers whose post-completion work didn't run (a crash
   * after the status flip, or rows completed by the old debit webhook):
   * runs it, asking SafeHaven for the charges if the transfer answer didn't
   * carry them.
   */
  async finaliseConfirmed(now = new Date()): Promise<void> {
    const done = await this.transactionModel.find({
      mode: TransactionMode.DEBIT,
      type: { $in: SETTLED_TYPES },
      status: TransactionStatus.COMPLETED,
      'meta.settlement': 'open',
      updated_at: { $lt: new Date(now.getTime() - QUIET_MS) },
    });
    for (const tx of done) {
      let answer: Record<string, unknown> | null = null;
      if (!chargesFromAnswer(tx.safehaven_response)) {
        try {
          answer = (await this.lookUp(tx)).answer;
        } catch {
          answer = null;
        }
      }
      try {
        await this.finalise(tx._id, answer);
      } catch (err) {
        this.logger.error(`Finalising transfer ${tx.reference} failed`, err);
      }
    }
  }

  /** A recipient credit claimed but never finished: a person checks the wallet. */
  async flagStaleRecipientCredits(now = new Date()): Promise<void> {
    const stale = await this.transactionModel.find({
      mode: TransactionMode.CREDIT,
      status: TransactionStatus.PENDING,
      'meta.credit_source': 'book_transfer',
      'meta.needs_review': { $ne: true },
      updated_at: { $lt: new Date(now.getTime() - INTERRUPTED_MS) },
    });
    for (const credit of stale) {
      await this.transactionModel.updateOne(
        { _id: credit._id },
        {
          $set: {
            'meta.needs_review': true,
            'meta.review_reason':
              'Interrupted between claiming and crediting the recipient: check their wallet',
          },
        },
      );
      this.logger.error(
        `Book transfer credit ${credit.reference} for user ${credit.user_id} was interrupted; needs review`,
      );
    }
  }

  // ─── Operations ───────────────────────────────────────────────────────────

  /** Transfers holding money while SafeHaven's answer is awaited. */
  async listHeld(query: { needs_review?: boolean; page?: number; limit?: number }) {
    const filter: FilterQuery<TransactionDocument> = {
      mode: TransactionMode.DEBIT,
      type: { $in: SETTLED_TYPES },
      status: TransactionStatus.PROCESSING,
      'meta.settlement': 'open',
    };
    if (query.needs_review) filter['meta.needs_review'] = true;
    return this.transactionModel.paginate(filter, {
      page: query.page ?? 1,
      limit: query.limit ?? 20,
      sort: { created_at: 1 },
      lean: true,
    });
  }

  /**
   * Operations settle a held transfer after checking it with SafeHaven.
   * `completed`: it was paid. `failed`: it was not; the hold is released.
   */
  async resolve(
    adminId: string,
    txId: string,
    outcome: 'completed' | 'failed',
    note: string,
  ) {
    const tx = Types.ObjectId.isValid(txId)
      ? await this.transactionModel.findById(txId)
      : null;
    if (!tx || !SETTLED_TYPES.includes(tx.type) || tx.mode !== TransactionMode.DEBIT) {
      throw new NotFoundException('Transfer not found');
    }
    if (tx.status !== TransactionStatus.PROCESSING || tx.meta?.settlement !== 'open') {
      throw new CustomException(
        `This transfer is not held (status ${tx.status}).`,
        HttpStatus.BAD_REQUEST,
        ErrorCodes.INVALID_TRANSACTION,
      );
    }
    await this.transactionModel.updateOne(
      { _id: tx._id },
      {
        $set: {
          'meta.resolved_by': adminId,
          'meta.resolution_note': note,
          'meta.resolved_at': new Date().toISOString(),
        },
      },
    );
    this.logger.warn(
      `AUDIT: admin ${adminId} resolved transfer ${tx.reference} as ${outcome}: ${note}`,
    );
    if (outcome === 'completed') {
      await this.complete(tx._id, null, `operations (${adminId})`);
    } else {
      await this.failAndRelease(tx._id, `Resolved as failed by operations: ${note}`);
    }
    return this.transactionModel.findById(tx._id).lean();
  }

  // ─── Helpers ──────────────────────────────────────────────────────────────

  /**
   * What SafeHaven did with this transfer (TransferLookupService: by session
   * id, or via the sender's statement when we never got one). A session id
   * found on the statement is saved, so later checks go straight to it.
   */
  private async lookUp(tx: TransactionDocument): Promise<TransferLookup> {
    const known = (tx.meta?.safehaven_session_id as string | undefined) ?? null;
    const found = await this.transferLookup.lookup({
      reference: tx.reference,
      sessionId: known,
      userId: tx.user_id,
      side: 'Debit',
      at: new Date((tx.meta?.sent_at as string | undefined) ?? tx.created_at),
    });
    if (found.sessionId && found.sessionId !== known) {
      await this.transactionModel.updateOne(
        { _id: tx._id },
        { $set: { 'meta.safehaven_session_id': found.sessionId, 'meta.session_found_on_statement': found.foundOnStatement } },
      );
    }
    return found;
  }

  /** A session id SafeHaven gave in a webhook: kept for the status checks. */
  async rememberSessionId(reference: string, sessionId: string | null | undefined): Promise<void> {
    if (!sessionId) return;
    await this.transactionModel.updateOne(
      { reference, mode: TransactionMode.DEBIT, 'meta.safehaven_session_id': { $in: [null, undefined, ''] } },
      { $set: { 'meta.safehaven_session_id': sessionId } },
    );
  }

  /** A notification failure never changes what happened to the money. */
  private async notify(
    userId: string,
    n: {
      title: string;
      message: string;
      tx: TransactionDocument;
      balance?: number | null;
      activity?: NotificationActivityType;
    },
  ): Promise<void> {
    try {
      await this.notificationService.enqueueNotification({
        receiver_id: userId,
        activity_type: n.activity ?? NotificationActivityType.TRANSFER,
        title: n.title,
        message: n.message,
        reference_id: n.tx._id.toString(),
        reference_type: 'transaction',
        ...(n.balance !== undefined &&
          n.balance !== null && {
            metadata: { balance: `₦${formatKobo(n.balance)}` },
          }),
      });
    } catch (err) {
      this.logger.warn(
        `Notification "${n.title}" for ${n.tx.reference} failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
}
