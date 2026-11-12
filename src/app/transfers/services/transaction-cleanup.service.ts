import { Injectable, Logger } from '@nestjs/common';
import { formatKobo } from '@common/utils/money.util';
import { Cron, CronExpression } from '@nestjs/schedule';
import * as moment from 'moment';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import {
  Transaction,
  TransactionDocument,
  TransactionMode,
  TransactionType,
} from '../../transactions/schemas/transaction.schema';
import { TransactionStatus } from '@common/schemas/status.schema';
import { NotificationService } from '../../notifications/notification.service';
import { NotificationActivityType } from '../../notifications/schemas/notification.schema';

/** Transfers started but never confirmed with the PIN expire after this. */
export const UNCONFIRMED_EXPIRY_MS = 30 * 60 * 1_000;

@Injectable()
export class TransactionCleanupService {
  private readonly logger = new Logger(TransactionCleanupService.name);

  constructor(
    @InjectModel(Transaction.name)
    private readonly transactionModel: Model<TransactionDocument>,
    private readonly notificationService: NotificationService,
  ) {}

  /**
   * Expires consumer transfers that were started (PENDING) but never
   * confirmed within 30 minutes. Nothing was held or sent for them.
   *
   * Each row is closed with one guarded update (still PENDING, still never
   * held or sent), so a transfer the user is confirming at that moment
   * (claimed PENDING → PROCESSING) is never touched. Only bank and book
   * transfer debits: recipient credit rows and other flows have their own
   * recovery.
   */
  @Cron(CronExpression.EVERY_MINUTE)
  async handlePendingCleanup() {
    const cutoff = moment.utc().subtract(UNCONFIRMED_EXPIRY_MS, 'milliseconds').toDate();
    const filter = {
      status: TransactionStatus.PENDING,
      mode: TransactionMode.DEBIT,
      type: { $in: [TransactionType.BANK_TRANSFER, TransactionType.BOOK_TRANSFER] },
      created_at: { $lte: cutoff },
      'meta.debited_at': { $exists: false },
      'meta.sent_at': { $exists: false },
    };
    const stale = await this.transactionModel.find(filter).select('_id').limit(200).lean();
    if (stale.length === 0) return;

    let expired = 0;
    for (const { _id } of stale) {
      const tx = await this.transactionModel.findOneAndUpdate(
        { ...filter, _id },
        {
          $set: {
            status: TransactionStatus.FAILED,
            transaction_status: TransactionStatus.FAILED,
            'meta.auto_failed': true,
            'meta.failure_reason': 'Never confirmed: expired after 30 minutes. Nothing was sent.',
          },
        },
        { new: true },
      );
      if (!tx) continue; // confirmed (or changed) in the meantime
      expired++;

      // A double tap leaves an unconfirmed twin of a transfer that went
      // ahead; telling the user "expired" about it would only alarm them.
      const twin = await this.transactionModel.exists({
        _id: { $ne: tx._id },
        user_id: tx.user_id,
        mode: TransactionMode.DEBIT,
        type: tx.type,
        amount: tx.amount,
        'meta.account_number': tx.meta?.account_number as string | undefined,
        status: { $in: [TransactionStatus.PROCESSING, TransactionStatus.COMPLETED] },
        created_at: {
          $gte: new Date(tx.created_at.getTime() - 10 * 60_000),
          $lte: new Date(tx.created_at.getTime() + 10 * 60_000),
        },
      });
      if (twin) continue;

      await this.notificationService.enqueueNotification({
        receiver_id: tx.user_id,
        activity_type: NotificationActivityType.TRANSFER,
        title: 'Transfer Expired',
        message: `Your transfer of ₦${formatKobo(tx.amount)} was not confirmed and has expired. No money was sent.`,
        reference_id: tx._id.toString(),
        reference_type: 'transaction',
      });
    }
    if (expired) this.logger.log(`Expired ${expired} unconfirmed transfers (nothing was held or sent)`);
  }
}
