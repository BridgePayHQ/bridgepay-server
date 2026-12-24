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
import { WalletLedgerService } from '../../wallets/services/wallet-ledger.service';
import { NotificationService } from '../../notifications/notification.service';
import { NotificationActivityType } from '../../notifications/schemas/notification.schema';
import { DonationsService } from '../../merchants/services/donations.service';
import { isSafeHavenMocked } from '../../merchants/safehaven-mock';
import {
  NOT_FOUND_RELEASE_AFTER_MS,
  TransferLookupService,
} from '../../wallets/services/transfer-lookup.service';
import {
  Donation,
  DonationDocument,
  DonationSource,
} from '../../merchants/schemas/donation.schema';
import {
  REVIEW_AFTER_MS,
  nextStatusCheckAt,
} from '../../merchants/services/merchant-ledger-recovery.service';
import { recordRefund } from '../../transactions/refund-record';

/** A gift still "processing" this long after it started was interrupted. */
const STUCK_AFTER_MS = 5 * 60 * 1_000;

/**
 * Finishes gifts that were interrupted after the donor was debited, or
 * that SafeHaven answered "Pending" (booked only once a status query says
 * Completed). Same
 * policy as payouts: complete (capture the donor's hold) on a confirmed
 * transfer, release the hold only on a confirmed failure, park the rest
 * for a person after 24 hours (still held).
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
    private readonly ledger: WalletLedgerService,
    private readonly safeHavenService: SafeHavenService,
    private readonly donationsService: DonationsService,
    private readonly notificationService: NotificationService,
    private readonly transferLookup: TransferLookupService,
  ) {}

  @Cron(CronExpression.EVERY_MINUTE)
  async recoverStuckGifts(): Promise<void> {
    const now = new Date();
    const stuck = await this.transactionModel.find({
      status: TransactionStatus.PROCESSING,
      'meta.donation': true,
      'meta.needs_review': { $ne: true },
      $or: [
        { created_at: { $lt: new Date(now.getTime() - STUCK_AFTER_MS) } },
        // SafeHaven answered "Pending" and GivingService is done with it:
        // no need to wait out the interruption window (P0.10, F1).
        { 'meta.awaiting_bank': true },
      ],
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
    // Never mocked in production, whatever the flag says (P0.10, F2).
    const mocked = isSafeHavenMocked(this.configService);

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
        // By session id, or via the giver's statement when the answer was lost
        // (live SafeHaven can't find a transfer by our reference).
        const found = await this.transferLookup.lookup({
          reference: tx.reference,
          sessionId: sessionId ?? null,
          userId: tx.user_id,
          side: 'Debit',
          at: tx.created_at,
        });
        if (found.sessionId && found.sessionId !== sessionId) {
          tx.meta = { ...tx.meta, provider_session_id: found.sessionId };
        }
        status =
          found.status === 'not_found'
            ? now.getTime() - tx.created_at.getTime() >= NOT_FOUND_RELEASE_AFTER_MS
              ? 'failed' // nothing at SafeHaven, nothing on the statement: never sent
              : null
            : found.status;
      } catch (err) {
        // No answer: try again later, and let the 24-hour review below still apply.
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
    if (meta.awaiting_bank) {
      // The donor was told it was on its way (SafeHaven said "Pending").
      void this.notificationService.enqueueNotification({
        receiver_id: tx.user_id,
        activity_type: NotificationActivityType.TRANSFER,
        title: 'Gift sent',
        message: `Your gift of ₦${formatKobo(tx.amount)} to ${String(meta.organisation_name ?? 'the organisation')} was successful.`,
        reference_id: tx._id.toString(),
        reference_type: 'transaction',
        metadata: { donation_reference: donation.reference },
      });
    }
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
    // SafeHaven confirmed it: the donor's hold is captured (once).
    const captured = await this.ledger.capture(tx.reference, { takenKobo: tx.amount });
    await this.claim(tx, TransactionStatus.COMPLETED, {
      'meta.donation_reference': donationReference,
      'meta.recovered': true,
      ...(captured.wallet && { balance: captured.wallet.balance }),
    });
  }

  private async refund(tx: TransactionDocument, reason: string): Promise<void> {
    const won = await this.claim(tx, TransactionStatus.FAILED, {
      transaction_status: reason.slice(0, 200),
      'meta.refunded': true,
      'meta.recovered': true,
    });
    if (!won) return; // another run already settled it
    // The money never left master: releasing the hold gives it back (once).
    const released = await this.ledger.release(tx.reference, reason);
    this.logger.warn(`Gift ${tx.reference} failed, hold released: ${reason}`);
    await recordRefund(this.transactionModel, tx, {
      amountKobo: released?.done ? (released.hold?.amount_kobo ?? tx.amount) : 0,
      reason,
      balanceKobo: released?.wallet?.balance ?? null,
    });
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
