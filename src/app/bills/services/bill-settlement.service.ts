import { Injectable, Logger } from '@nestjs/common';
import { EventEmitter2, OnEvent } from '@nestjs/event-emitter';
import { PricingService } from '../../pricing/pricing.service';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { Cron, CronExpression } from '@nestjs/schedule';
import { Model } from 'mongoose';
import { formatKobo } from '@common/utils/money.util';
import { TransactionStatus } from '@common/schemas/status.schema';
import { SafeHavenService } from '@common/http/safehaven/safehaven.service';
import type { VasPayment } from '@common/http/safehaven/resources/vas/vas.resource';
import {
  Transaction,
  TransactionDocument,
  TransactionType,
} from '../../transactions/schemas/transaction.schema';
import { recordRefund, type RefundedPayment } from '../../transactions/refund-record';
import { WalletLedgerService } from '../../wallets/services/wallet-ledger.service';
import { NotificationService } from '../../notifications/notification.service';
import { NotificationActivityType } from '../../notifications/schemas/notification.schema';
import { isSafeHavenMocked } from '../../merchants/safehaven-mock';
import {
  REVIEW_AFTER_MS,
  nextStatusCheckAt,
} from '../../merchants/services/merchant-ledger-recovery.service';
import { isPrepaid, readVasOutcome } from '../bills.util';
import {
  BILL_REVERSAL_CREDIT_EVENT,
  type BillReversalCreditPayload,
} from '../bill.events';
import {
  customerShareFor,
  splitFromSchedule,
  splitCommission,
  type BillCommissionSplit,
} from '../bill-commission';

/** Leaves time for the request that created the bill to finish on its own. */
const STUCK_AFTER_MS = 2 * 60 * 1_000;

export type BillTransaction = Pick<
  Transaction,
  'user_id' | 'amount' | 'reference' | 'meta' | 'created_at'
> & { _id: unknown };

/**
 * Moves a bill out of PROCESSING. The customer's money stays held until
 * SafeHaven gives a definite answer: it is released only when SafeHaven shows
 * the money is safe, and an unclear result goes to a person after 24 hours.
 */
/** How long to wait before reading SafeHaven's payment list a second time. */
export const AMOUNTS_RETRY_MS = 1_500;

@Injectable()
export class BillSettlementService {
  private readonly logger = new Logger(BillSettlementService.name);

  constructor(
    @InjectModel(Transaction.name)
    private readonly transactionModel: Model<TransactionDocument>,
    private readonly configService: ConfigService,
    private readonly ledger: WalletLedgerService,
    private readonly safeHavenService: SafeHavenService,
    private readonly notificationService: NotificationService,
    private readonly pricing: PricingService,
    private readonly eventEmitter: EventEmitter2,
  ) {}

  /** Acts on a SafeHaven answer. A pending answer changes nothing. */
  async apply(tx: BillTransaction, answer: VasPayment): Promise<void> {
    const outcome = readVasOutcome(answer, isPrepaid(tx.meta?.vend_type));
    if (outcome === 'completed') await this.complete(tx, answer);
    else if (outcome === 'failed') {
      await this.fail(tx, `SafeHaven reported ${answer.transactionStatus ?? answer.status}`);
    } else if (outcome === 'reversed') {
      await this.reverse(tx, {
        reason: `SafeHaven reported ${answer.transactionStatus ?? answer.status ?? answer.paymentStatus}`,
        reference: answer.reversalPaymentReference ?? null,
      });
    }
  }

  async complete(tx: BillTransaction, answer: VasPayment): Promise<void> {
    const won = await this.claim(tx, TransactionStatus.COMPLETED, {
      transaction_status: 'completed',
      'meta.provider_id': answer.id ?? answer._id ?? null,
      'meta.provider_reference': answer.reference ?? null,
      'meta.provider_status': answer.transactionStatus ?? answer.status ?? null,
      ...(answer.utilityToken && { 'meta.utility_token': answer.utilityToken }),
    });
    if (!won) return;

    // What SafeHaven really debited, and how its commission is shared.
    const amounts = await this.readProviderAmounts(tx, answer);
    const split = amounts ? await this.splitFor(tx, amounts.commissionKobo) : null;
    const bridgepayKobo = split?.bridgepayKobo ?? 0;
    const cashbackKobo = split?.cashbackKobo ?? 0;

    // If this stops here, the ledger's recovery captures the completed payment.
    // BridgePay's share stays in the customer's SafeHaven account as owed
    // until the nightly collection moves it; the cashback is simply what wasn't taken.
    const captured = await this.ledger.capture(tx.reference, {
      takenKobo: amounts?.debitedKobo ?? tx.amount,
      owedKobo: bridgepayKobo,
    });
    const netKobo = tx.amount - cashbackKobo;
    await this.transactionModel.updateOne(
      { _id: tx._id },
      {
        $set: {
          ...(captured.wallet && {
            balance: captured.wallet.balance,
            previous_balance: captured.wallet.balance + netKobo,
          }),
          ...(amounts && {
            'meta.provider_amounts': amounts.raw,
            'meta.provider_debited_kobo': amounts.debitedKobo,
            'meta.provider_commission_kobo': amounts.commissionKobo,
          }),
          ...(split && {
            'meta.bill_cashback_kobo': cashbackKobo,
            'meta.bill_bridgepay_share_kobo': bridgepayKobo,
          }),
          // The nightly fee collection moves BridgePay's share to revenue. Not
          // in fee_kobo: that would show the customer a fee they never paid.
          ...(bridgepayKobo > 0 && { 'meta.fee_sweep_tracked': true }),
        },
      },
    );
    // BridgePay's share stays owed until the nightly collection (1:00 am).
    if (amounts && amounts.commissionKobo > 0) {
      this.logger.log(
        `Bill ${tx.reference}: SafeHaven debited ${formatKobo(amounts.debitedKobo)} for ${formatKobo(tx.amount)}; commission ${formatKobo(amounts.commissionKobo)} = cashback ${formatKobo(cashbackKobo)} + BridgePay ${formatKobo(bridgepayKobo)}`,
      );
    }
    this.notify(
      tx,
      'successful',
      cashbackKobo > 0
        ? `was successful. You got ₦${formatKobo(cashbackKobo)} cashback.`
        : `was successful.`,
    );
  }

  /** Shortened in tests. */
  private readonly amountsRetryMs: number = AMOUNTS_RETRY_MS;

  /**
   * What SafeHaven really took for a bill, from its transaction record: the
   * face value, the amount debited and the fee. The commission is the share
   * of the face value that wasn't debited, worked out as a ratio because
   * SafeHaven doesn't document its units. Null when it can't be read.
   */
  private async readProviderAmounts(
    tx: BillTransaction,
    answer?: VasPayment,
  ): Promise<ReturnType<typeof providerAmounts>> {
    if (isSafeHavenMocked(this.configService)) return null;
    try {
      if (hasAmounts(answer)) return providerAmounts(tx.amount, answer);
      // Only SafeHaven's list of payments carries the debited amount; the
      // single-payment lookup doesn't. The record can trail the payment by a
      // moment, so look twice.
      const ids = new Set(
        [tx.reference, answer?.id, answer?._id, answer?.reference].filter(
          (v): v is string => typeof v === 'string' && v.length > 0,
        ),
      );
      for (let attempt = 0; attempt < 2; attempt++) {
        if (attempt > 0) await new Promise((r) => setTimeout(r, this.amountsRetryMs));
        const record = (await this.safeHavenService.vas().transactions()).find(
          (r) =>
            [r.externalReference, r._id, r.id, r.reference].some(
              (v) => typeof v === 'string' && ids.has(v),
            ) && hasAmounts(r),
        );
        if (record) return providerAmounts(tx.amount, record);
      }
      this.logger.warn(
        `SafeHaven's payment list has no amounts for bill ${tx.reference}: no cashback or BridgePay share recorded`,
      );
      return null;
    } catch (err) {
      this.logger.warn(
        `Could not read SafeHaven's amounts for bill ${tx.reference}: ${err instanceof Error ? err.message : String(err)}`,
      );
      return null;
    }
  }

  /** The cashback and BridgePay's share, when the split is turned on. */
  private async splitFor(
    tx: BillTransaction,
    commissionKobo: number,
  ): Promise<{ cashbackKobo: number; bridgepayKobo: number } | null> {
    if (commissionKobo <= 0) return null;
    const settings = await this.commissionSplit();
    if (!settings.enabled) return null;
    const share = customerShareFor(
      settings,
      String(tx.meta?.bill_type ?? ''),
      (tx.meta?.provider_identifier as string | undefined) ?? null,
    );
    return splitCommission(commissionKobo, share);
  }

  /** The split in force (the Pricing page's Bills section). */
  private async commissionSplit(): Promise<BillCommissionSplit> {
    return Promise.resolve(splitFromSchedule(this.pricing.current().schedule.bills));
  }

  /** Only for a payment that certainly did not take the customer's money. */
  async fail(tx: BillTransaction, reason: string, notify = true): Promise<void> {
    const won = await this.claim(tx, TransactionStatus.FAILED, {
      transaction_status: reason.slice(0, 200),
    });
    if (!won) return;
    const released = await this.ledger.release(tx.reference, reason);
    if (notify) {
      // A bill the customer saw processing: the history shows the money back.
      // (notify false: their own request failed and they were told at once.)
      await recordRefund(this.transactionModel, billRow(tx), {
        amountKobo: released?.done ? (released.hold?.amount_kobo ?? tx.amount) : 0,
        reason,
        balanceKobo: released?.wallet?.balance ?? null,
      });
      this.notify(tx, 'failed', `didn’t go through. Your money is back in your wallet.`);
    }
  }

  /**
   * SafeHaven took the money and sent it back (a refund of a bill that
   * didn't go through). The bill reads REVERSED in the history and its hold
   * is released; the refund itself is in SafeHaven's balance, which master
   * follows, so there is no credit row.
   */
  async reverse(
    tx: BillTransaction,
    how: { reason: string; reference?: string | null; amountKobo?: number },
  ): Promise<boolean> {
    const won = await this.claim(tx, TransactionStatus.REVERSED, {
      transaction_status: TransactionStatus.REVERSED,
      'meta.reversed_at': new Date().toISOString(),
      'meta.reversal_reason': how.reason.slice(0, 200),
      ...(how.reference && { 'meta.reversal_reference': how.reference }),
      ...(how.amountKobo != null && { 'meta.reversed_kobo': how.amountKobo }),
    });
    if (!won) return false;
    this.logger.warn(`Bill ${tx.reference} was reversed: ${how.reason}`);
    await this.ledger.release(tx.reference, how.reason);
    const balance = await this.syncAfterRefund(tx);
    await recordRefund(this.transactionModel, billRow(tx), {
      amountKobo: tx.amount,
      reason: how.reason,
      balanceKobo: balance,
    });
    this.notify(tx, 'reversed', `was reversed. Your money is back in your wallet.`);
    return true;
  }

  /**
   * SafeHaven refunded a bill it had already completed (the refund credit is
   * on the statement). The bill reads REVERSED, once. BridgePay's share of
   * the commission: still owed (not yet collected at 1:00 am), it is
   * cancelled and the refund row includes it; already collected, it is
   * marked due back for Finance and an Admin (FeeRefundService).
   */
  async reverseCompleted(
    tx: BillTransaction,
    credit: { reference: string; amountKobo: number },
  ): Promise<boolean> {
    const result = await this.transactionModel.updateOne(
      { _id: tx._id, status: TransactionStatus.COMPLETED },
      {
        $set: {
          status: TransactionStatus.REVERSED,
          transaction_status: TransactionStatus.REVERSED,
          'meta.reversed_at': new Date().toISOString(),
          'meta.reversal_reason': 'SafeHaven refunded the bill after completing it',
          'meta.reversal_reference': credit.reference,
          'meta.reversed_kobo': credit.amountKobo,
        },
      },
    );
    if (result.modifiedCount !== 1) return false;
    const shareKobo = tx.meta?.fee_sweep_tracked
      ? Number(tx.meta?.bill_bridgepay_share_kobo ?? 0)
      : 0;
    const fee = await this.ledger.cancelOwedFee(tx, shareKobo);
    if (fee === 'collected') {
      await this.transactionModel.updateOne(
        { _id: tx._id },
        {
          $set: {
            'meta.fee_refund_due_kobo': shareKobo,
            'meta.needs_review': true,
            'meta.review_reason': `SafeHaven refunded this bill after BridgePay's share of ${formatKobo(shareKobo)} was collected; request a fee refund on the Revenue page`,
          },
        },
      );
    }
    this.logger.warn(
      `Bill ${tx.reference} was refunded by SafeHaven after completing (credit ${credit.reference}, ${credit.amountKobo} kobo); BridgePay share ${fee}`,
    );
    const balance = await this.syncAfterRefund(tx);
    await recordRefund(this.transactionModel, billRow(tx), {
      amountKobo: credit.amountKobo + (fee === 'cancelled' ? shareKobo : 0),
      reason: 'SafeHaven refunded the bill after completing it',
      balanceKobo: balance,
    });
    this.notify(tx, 'reversed', `was reversed. Your money is back in your wallet.`);
    return true;
  }

  /**
   * A credit returned money for one of the customer's bills
   * (ConsumerCreditsService). Asks SafeHaven about the bill first; once the
   * credit is on the statement, the bill is reversed whatever SafeHaven's bill
   * status says. True when the bill is (now) reversed or failed.
   */
  @OnEvent(BILL_REVERSAL_CREDIT_EVENT)
  async onReversalCredit(payload: BillReversalCreditPayload): Promise<boolean> {
    const load = () =>
      this.transactionModel
        .findOne({ _id: payload.transaction_id, 'meta.bill': true })
        .lean<BillTransaction & Pick<Transaction, 'status'>>();
    let tx = await load();
    if (!tx) return false;

    if (tx.status === TransactionStatus.PROCESSING && !isSafeHavenMocked(this.configService)) {
      try {
        await this.apply(tx, await this.safeHavenService.vas().transaction(tx.reference));
      } catch (err) {
        this.logger.warn(`Bill ${tx.reference}: status check after a refund credit failed`, err);
      }
      tx = (await load()) ?? tx;
    }

    if (payload.confirmed) {
      const credit = { reference: payload.reference, amountKobo: payload.amount_kobo };
      if (tx.status === TransactionStatus.PROCESSING) {
        await this.reverse(tx, {
          reason: `Refund credit ${payload.reference} is on the SafeHaven statement`,
          reference: payload.reference,
          amountKobo: payload.amount_kobo,
        });
      } else if (tx.status === TransactionStatus.COMPLETED) {
        await this.reverseCompleted(tx, credit);
      }
      tx = (await load()) ?? tx;
    }
    return tx.status === TransactionStatus.REVERSED || tx.status === TransactionStatus.FAILED;
  }

  /** Master follows SafeHaven, which now holds the refund; tell the app. */
  private async syncAfterRefund(tx: BillTransaction): Promise<number | null> {
    try {
      const synced = await this.ledger.syncMaster(tx.user_id, {
        reason: `refund of bill ${tx.reference}`,
      });
      const balance = synced?.wallet?.balance;
      if (balance != null) this.notificationService.emitBalanceUpdate(tx.user_id, balance);
      return balance ?? null;
    } catch (err) {
      this.logger.warn(`Bill ${tx.reference}: balance sync after the refund failed`, err);
      return null;
    }
  }

  @Cron(CronExpression.EVERY_MINUTE)
  async recoverBills(now = new Date()): Promise<void> {
    const bills = await this.transactionModel
      .find({
        status: TransactionStatus.PROCESSING,
        'meta.bill': true,
        'meta.needs_review': { $ne: true },
        $or: [
          { created_at: { $lt: new Date(now.getTime() - STUCK_AFTER_MS) } },
          { 'meta.awaiting_provider': true },
        ],
      })
      .limit(200)
      .lean<BillTransaction[]>();
    for (const bill of bills) {
      try {
        await this.recoverOne(bill, now);
      } catch (err) {
        this.logger.warn(`Could not recover bill ${bill.reference}`, err);
      }
    }
  }

  async recoverOne(tx: BillTransaction, now = new Date()): Promise<void> {
    if (isSafeHavenMocked(this.configService)) {
      await this.complete(tx, { status: 'successful', utilityToken: mockToken(tx) });
      return;
    }

    const checks = Number(tx.meta?.status_checks ?? 0);
    const last = tx.meta?.last_status_check_at
      ? new Date(tx.meta.last_status_check_at as string)
      : null;
    if (nextStatusCheckAt(checks, last, tx.created_at) <= now) {
      await this.transactionModel.updateOne(
        { _id: tx._id },
        {
          $set: {
            'meta.status_checks': checks + 1,
            'meta.last_status_check_at': now.toISOString(),
          },
        },
      );
      try {
        const answer = await this.safeHavenService.vas().transaction(tx.reference);
        await this.apply(tx, answer);
      } catch (err) {
        // "Not found" proves nothing: the payment may still have gone through.
        this.logger.warn(`Bill ${tx.reference}: status check failed`, err);
      }
    }

    if (now.getTime() - tx.created_at.getTime() <= REVIEW_AFTER_MS) return;
    const parked = await this.transactionModel.updateOne(
      {
        _id: tx._id,
        status: TransactionStatus.PROCESSING,
        'meta.needs_review': { $ne: true },
      },
      {
        $set: {
          'meta.needs_review': true,
          'meta.review_reason': 'No final status from SafeHaven within 24 hours',
        },
      },
    );
    if (parked.modifiedCount !== 1) return;
    this.logger.error(`Bill ${tx.reference} needs review`);
    this.notify(
      tx,
      'being checked',
      `is taking longer than expected. Your money is safe while BridgePay checks it.`,
    );
  }

  private async claim(
    tx: BillTransaction,
    to: TransactionStatus,
    set: Record<string, unknown>,
  ): Promise<boolean> {
    const result = await this.transactionModel.updateOne(
      { _id: tx._id, status: TransactionStatus.PROCESSING },
      { $set: { status: to, 'meta.awaiting_provider': false, ...set } },
    );
    return result.modifiedCount === 1;
  }

  private notify(tx: BillTransaction, outcome: string, ending: string): void {
    const label = String(tx.meta?.bill_label ?? 'Bill');
    const provider = String(tx.meta?.recipient_name ?? 'the provider');
    void this.notificationService.enqueueNotification({
      receiver_id: tx.user_id,
      activity_type: NotificationActivityType.TRANSFER,
      title: `${label} payment ${outcome}`,
      message: `Your ${label.toLowerCase()} payment of ₦${formatKobo(tx.amount)} to ${provider} ${ending}`,
      reference_id: String(tx._id),
      reference_type: 'transaction',
    });
  }
}

/** A bill as the refund row needs it (its type and description are fixed). */
function billRow(tx: BillTransaction): RefundedPayment {
  const label = String(tx.meta?.bill_label ?? 'Bill');
  const provider = tx.meta?.recipient_name ? `${String(tx.meta.recipient_name)} ` : '';
  return {
    ...tx,
    type: TransactionType.BILL_PAYMENT,
    description: `${provider}${label.toLowerCase()}`,
  };
}

/** A recognisable fake for mock mode, which never runs in production. */
export function mockToken(tx: Pick<BillTransaction, 'meta'>): string | null {
  return isPrepaid(tx.meta?.vend_type) ? '0000-0000-0000-0000-0000' : null;
}

/**
 * Our view of SafeHaven's figures for one bill, in kobo, or null when its
 * record doesn't have them. The commission (face value not debited) can't be
 * negative or more than half the bill; anything outside that is ignored as
 * a figure we don't understand.
 */
function hasAmounts(record?: VasPayment | null): record is VasPayment & { debitedAmount: number; transactionAmount: number } {
  return record?.debitedAmount != null && record?.transactionAmount != null;
}

export function providerAmounts(
  faceKobo: number,
  record: Pick<VasPayment, 'transactionAmount' | 'debitedAmount' | 'transactionFee'>,
): {
  raw: { transaction_amount: number; debited_amount: number; transaction_fee: number | null };
  debitedKobo: number;
  commissionKobo: number;
} | null {
  const total = Number(record.transactionAmount);
  const debited = Number(record.debitedAmount);
  if (!Number.isFinite(total) || !Number.isFinite(debited) || total <= 0 || debited < 0) {
    return null;
  }
  const share = 1 - debited / total;
  const commissionKobo =
    share > 0 && share <= 0.5 ? Math.round(faceKobo * share) : 0;
  return {
    raw: {
      transaction_amount: total,
      debited_amount: debited,
      transaction_fee:
        record.transactionFee == null ? null : Number(record.transactionFee),
    },
    debitedKobo: faceKobo - commissionKobo,
    commissionKobo,
  };
}
