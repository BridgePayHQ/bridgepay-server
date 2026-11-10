import { Injectable, Logger } from '@nestjs/common';
import { formatKobo } from '@common/utils/money.util';
import { Cron, CronExpression } from '@nestjs/schedule';
import * as moment from 'moment';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { Transaction, TransactionDocument } from '../../transactions/schemas/transaction.schema';
import { TransactionStatus } from '@common/schemas/status.schema';
import { NotificationService } from '../../notifications/notification.service';
import { NotificationActivityType } from '../../notifications/schemas/notification.schema';

@Injectable()
export class TransactionCleanupService {
  private readonly logger = new Logger(TransactionCleanupService.name);

  constructor(
    @InjectModel(Transaction.name)
    private readonly transactionModel: Model<TransactionDocument>,
    private readonly notificationService: NotificationService,
  ) {}

  /**
   * Automatically fail transactions that have been pending for more than 30 minutes.
   * Runs every minute.
   */
  @Cron(CronExpression.EVERY_MINUTE)
  async handlePendingCleanup() {
    const thirtyMinutesAgo = moment.utc().subtract(30, 'minutes').toDate();

    const staleTransactions = await this.transactionModel.find({
      status: TransactionStatus.PENDING,
      created_at: { $lte: thirtyMinutesAgo },
    });

    if (staleTransactions.length === 0) return;

    this.logger.log(`Found ${staleTransactions.length} stale pending transactions. Marking as FAILED.`);

    for (const tx of staleTransactions) {
      tx.status = TransactionStatus.FAILED;
      tx.meta = {
        ...tx.meta,
        auto_failed: true,
        failure_reason: 'Transaction timed out after 30 minutes of inactivity.',
      };
      await tx.save();

      // Notify the user
      await this.notificationService.enqueueNotification({
        receiver_id: tx.user_id,
        activity_type: NotificationActivityType.TRANSFER,
        title: 'Transfer Expired',
        message: `Your transfer of ₦${formatKobo(tx.amount)} has expired due to inactivity.`,
        reference_id: tx._id.toString(),
        reference_type: 'transaction',
      });

      this.logger.debug(`Transaction ${tx.reference} marked as FAILED due to timeout.`);
    }
  }
}
