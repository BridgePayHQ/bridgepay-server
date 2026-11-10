import { Injectable, Logger } from '@nestjs/common';
import { formatKobo } from '@common/utils/money.util';
import { ConfigService } from '@nestjs/config';
import { Cron, CronExpression } from '@nestjs/schedule';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { TransactionStatus } from '@common/schemas/status.schema';
import { SafeHavenService } from '@common/http/safehaven/safehaven.service';
import {
  Transaction,
  TransactionDocument,
} from '../../transactions/schemas/transaction.schema';
import { User, UserDocument } from '../../users/schemas/user.schema';
import { WalletService } from '../../wallets/services/wallet.service';
import { NotificationService } from '../../notifications/notification.service';
import { NotificationActivityType } from '../../notifications/schemas/notification.schema';
import { DonationsService } from '../../merchants/services/donations.service';
import { statusQueryKey } from '../../merchants/status-query-key';
import { statusFromQuery } from '../../merchants/provider-outcome';
import {
  Donation,
  DonationDocument,
  DonationSource,
} from '../../merchants/schemas/donation.schema';
import {
  REVIEW_AFTER_MS,
  nextStatusCheckAt,
} from '../../merchants/services/merchant-ledger-recovery.service';

/** A gift still "processing" this long after it started was interrupted. */
const STUCK_AFTER_MS = 5 * 60 * 1_000;

/**
 * Finishes gifts that were interrupted after the donor was debited. Same
 * policy as payouts: complete on a confirmed transfer, refund only on a
 * confirmed failure, park the rest for a person after 24 hours.
 */
@Injectable()
export class GivingRecoveryService {
  private readonly logger = new Logger(GivingRecoveryService.name);

  constructor(
    @InjectModel(Transaction.name)
    private readonly transactionModel: Model<TransactionDocument>,
    @InjectModel(User.name) private readonly userModel: Model<UserDocument>,
    @InjectModel(Donation.name)
    private readonly donationModel: Model<DonationDocument>,
    private readonly configService: ConfigService,
    private readonly walletService: WalletService,
    private readonly safeHavenService: SafeHavenService,
    private readonly donationsService: DonationsService,
    private readonly notificationService: NotificationService,
  ) {}

  @Cron(CronExpression.EVERY_MINUTE)
  async recoverStuckGifts(): Promise<void> {
    const now = new Date();
    const stuck = await this.transactionModel.find({
      status: TransactionStatus.PROCESSING,
      'meta.donation': true,
      'meta.needs_review': { $ne: true },
      created_at: { $lt: new Date(now.getTime() - STUCK_AFTER_MS) },
    });
    for (const tx of stuck) {
      try {
        await this.recoverOne(tx, now);
      } catch (err) {
        this.logger.warn(`Could not recover gift ${tx.reference}`, err);
      }
    }
  }

  async recoverOne(tx: TransactionDocument, now = new Date()): Promise<void> {
    // 1. The organisation's side already exists (our record write succeeded
    //    but the donor's transaction never got marked complete).
    const donation = await this.donationModel
      .findOne({ provider_reference: tx.reference })
      .lean();
    if (donation) {
      await this.completeTx(tx, donation.reference);
      return;
    }

    const sessionId = tx.meta?.provider_session_id as string | undefined;
    const mocked =
      this.configService.get<string>('SAFEHAVEN_MOCK_ENABLED') === 'true';

    // 2. Ask the bank what became of it: by session id, or by our payment
    //    reference when the session id was never saved (a lost answer, or a
    //    failed write after the bank accepted).
    if (!mocked) {
      const checks = Number(tx.meta?.status_checks ?? 0);
      const last = tx.meta?.last_status_check_at
        ? new Date(tx.meta.last_status_check_at as string)
        : null;
      if (nextStatusCheckAt(checks, last, tx.created_at) > now) return;
      tx.meta = {
        ...tx.meta,
        status_checks: checks + 1,
        last_status_check_at: now.toISOString(),
      };
      let status: string | null = null;
      try {
        const result = await this.safeHavenService
          .transfers()
          .getStatus(
            statusQueryKey({
              provider_session_id: sessionId ?? null,
              reference: tx.reference,
            }),
          );
        // Same reading as payouts: "00" with no status word means done.
        status = statusFromQuery(result).toLowerCase();
      } catch (err) {
        // No answer (or no such transfer yet): try again later, and let the
        // 24-hour review below still apply.
        this.logger.warn(`Gift ${tx.reference}: status check failed`, err);
      }
      if (status === 'completed') {
        await this.recordAndComplete(tx);
        return;
      }
      if (status && ['failed', 'reversed', 'canceled', 'cancelled'].includes(status)) {
        await this.refund(tx, `The bank reported the transfer as ${status}`);
        return;
      }
      await tx.save(); // still pending: bookkeeping only
    } else if (mocked && !sessionId) {
      // Mock mode: the transfer "succeeded" instantly; only the record was lost.
      await this.recordAndComplete(tx);
      return;
    }

    // 3. No answer within the window: a person decides.
    if (now.getTime() - tx.created_at.getTime() > REVIEW_AFTER_MS) {
      tx.meta = {
        ...tx.meta,
        needs_review: true,
        review_reason: sessionId
          ? 'No final status from SafeHaven within 24 hours'
          : 'Transfer was never acknowledged by SafeHaven',
      };
      await tx.save();
      this.logger.error(`Gift ${tx.reference} needs review`);
      void this.notificationService.enqueueNotification({
        receiver_id: tx.user_id,
        activity_type: NotificationActivityType.TRANSFER,
        title: 'Gift being looked at',
        message: `We haven’t had a final answer from the bank on your gift of ₦${formatKobo(tx.amount)}. BridgePay is checking it and will let you know.`,
        reference_id: tx._id.toString(),
        reference_type: 'transaction',
      });
    }
  }

  private async recordAndComplete(tx: TransactionDocument): Promise<void> {
    const user = await this.userModel.findById(tx.user_id).lean();
    const meta = tx.meta ?? {};
    const donation = await this.donationsService.record({
      merchantId: String(meta.organisation_id),
      purposeId: String(meta.purpose_id),
      amountKobo: tx.amount,
      source: DonationSource.APP,
      donorUserId: tx.user_id,
      donorName: user ? `${user.firstname} ${user.lastname}`.trim() : null,
      donorEmail: meta.share_email && user ? user.email : null,
      isAnonymous: Boolean(meta.anonymous),
      providerReference: tx.reference,
      narration: (meta.message as string | undefined) ?? null,
    });
    await this.completeTx(tx, donation.reference);
    this.logger.log(`Gift ${tx.reference} recovered and recorded`);
  }

  /** Atomic claim from PROCESSING so two runs can never both settle a gift. */
  private async claim(
    tx: TransactionDocument,
    to: TransactionStatus,
    set: Record<string, unknown>,
  ): Promise<boolean> {
    const result = await this.transactionModel.updateOne(
      { _id: tx._id, status: TransactionStatus.PROCESSING },
      { $set: { status: to, ...set } },
    );
    return result.modifiedCount === 1;
  }

  private async completeTx(
    tx: TransactionDocument,
    donationReference: string,
  ): Promise<void> {
    await this.claim(tx, TransactionStatus.COMPLETED, {
      'meta.donation_reference': donationReference,
      'meta.recovered': true,
    });
  }

  private async refund(tx: TransactionDocument, reason: string): Promise<void> {
    const won = await this.claim(tx, TransactionStatus.FAILED, {
      transaction_status: reason.slice(0, 200),
      'meta.refunded': true,
      'meta.recovered': true,
    });
    if (!won) return; // another run already settled it
    await this.walletService.atomicCredit(tx.user_id, tx.amount);
    this.logger.warn(`Gift ${tx.reference} refunded: ${reason}`);
    void this.notificationService.enqueueNotification({
      receiver_id: tx.user_id,
      activity_type: NotificationActivityType.TRANSFER,
      title: 'Gift refunded',
      message: `Your gift of ₦${formatKobo(tx.amount)} could not be delivered and the money is back in your wallet.`,
      reference_id: tx._id.toString(),
      reference_type: 'transaction',
    });
  }
}
