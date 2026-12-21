import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import * as moment from 'moment';
import {
  PaymentRequest,
  PaymentRequestDocument,
  PaymentRequestStatus,
} from '../schemas/payment-request.schema';
import { NotificationService } from '../../notifications/notification.service';
import { NotificationActivityType } from '../../notifications/schemas/notification.schema';
import { PaymentRequestsService } from './payment-requests.service';

@Injectable()
export class PaymentRequestAutoCloseService {
  private readonly logger = new Logger(PaymentRequestAutoCloseService.name);

  constructor(
    @InjectModel(PaymentRequest.name)
    private readonly paymentRequestModel: Model<PaymentRequestDocument>,
    private readonly notificationService: NotificationService,
    private readonly paymentRequestsService: PaymentRequestsService,
  ) {}

  /**
   * Every minute: find AWAITING_CONFIRMATION requests that have been waiting
   * between 30 and 60 minutes without a first reminder, send one.
   */
  @Cron(CronExpression.EVERY_MINUTE)
  async sendConfirmationReminders() {
    const now = moment.utc();
    const thirtyMinutesAgo = now.clone().subtract(30, 'minutes').toDate();
    const sixtyMinutesAgo = now.clone().subtract(60, 'minutes').toDate();

    const pending = await this.paymentRequestModel.find({
      status: PaymentRequestStatus.AWAITING_CONFIRMATION,
      assistant_completed_at: { $lte: thirtyMinutesAgo, $gt: sixtyMinutesAgo },
      confirmation_reminder_sent_at: { $exists: false },
      // Staff confirm the requests they created, so the customer isn't nagged.
      created_by_admin_id: null,
    });

    if (pending.length === 0) return;

    this.logger.log(`Sending 30-min confirmation reminders for ${pending.length} payment request(s)`);

    for (const pr of pending) {
      try {
        const totalNgn = pr.equivalent_ngn_amount + pr.service_fee_ngn;
        const shortRef = String(pr._id).substring(0, 8).toUpperCase();

        await this.notificationService.enqueueNotification({
          receiver_id: pr.user_id,
          activity_type: NotificationActivityType.TRANSFER,
          title: 'Reminder: Confirm Your Payment',
          message: `You have about 30 minutes left to confirm your ₦${totalNgn.toLocaleString('en-NG', { minimumFractionDigits: 2 })} payment to ${pr.website_name}. If you don't act, it will be auto-confirmed in 23.5 hours. Reference: #${shortRef}`,
          reference_id: String(pr._id),
          reference_type: 'payment_request',
          metadata: {
            payment_request_id: String(pr._id),
            website_name: pr.website_name,
            website_url: pr.website_url,
            total_ngn: totalNgn,
            reminder: true,
          },
        });

        await this.paymentRequestModel.findByIdAndUpdate(pr._id, {
          confirmation_reminder_sent_at: new Date(),
        });

        this.logger.debug(`30-min reminder sent for PR ${String(pr._id)}`);
      } catch (err) {
        this.logger.error(`Failed to send 30-min reminder for PR ${String(pr._id)}: ${String(err)}`);
      }
    }
  }

  /**
   * Every minute: find AWAITING_CONFIRMATION requests that have been waiting
   * between 60 minutes and 24 hours without a second reminder, send one.
   */
  @Cron(CronExpression.EVERY_MINUTE)
  async sendSecondConfirmationReminders() {
    const now = moment.utc();
    const sixtyMinutesAgo = now.clone().subtract(60, 'minutes').toDate();
    const twentyFourHoursAgo = now.clone().subtract(24, 'hours').toDate();

    const pending = await this.paymentRequestModel.find({
      status: PaymentRequestStatus.AWAITING_CONFIRMATION,
      assistant_completed_at: { $lte: sixtyMinutesAgo, $gt: twentyFourHoursAgo },
      second_confirmation_reminder_sent_at: { $exists: false },
      created_by_admin_id: null,
    });

    if (pending.length === 0) return;

    this.logger.log(`Sending 1-hour confirmation reminders for ${pending.length} payment request(s)`);

    for (const pr of pending) {
      try {
        const totalNgn = pr.equivalent_ngn_amount + pr.service_fee_ngn;
        const shortRef = String(pr._id).substring(0, 8).toUpperCase();

        await this.notificationService.enqueueNotification({
          receiver_id: pr.user_id,
          activity_type: NotificationActivityType.TRANSFER,
          title: 'Final Reminder: Confirm Your Payment',
          message: `Your ₦${totalNgn.toLocaleString('en-NG', { minimumFractionDigits: 2 })} payment to ${pr.website_name} is still awaiting your confirmation. If you do not act within 23 hours, it will be auto-confirmed by the system. Reference: #${shortRef}`,
          reference_id: String(pr._id),
          reference_type: 'payment_request',
          metadata: {
            payment_request_id: String(pr._id),
            website_name: pr.website_name,
            website_url: pr.website_url,
            total_ngn: totalNgn,
            reminder: true,
          },
        });

        await this.paymentRequestModel.findByIdAndUpdate(pr._id, {
          second_confirmation_reminder_sent_at: new Date(),
        });

        this.logger.debug(`1-hour reminder sent for PR ${String(pr._id)}`);
      } catch (err) {
        this.logger.error(`Failed to send 1-hour reminder for PR ${String(pr._id)}: ${String(err)}`);
      }
    }
  }

  /**
   * Every minute: find AWAITING_CONFIRMATION requests that have been waiting
   * more than 24 hours and auto-complete them, paying out the assistant.
   */
  @Cron(CronExpression.EVERY_MINUTE)
  async autoCompleteStaleRequests() {
    const twentyFourHoursAgo = moment.utc().subtract(24, 'hours').toDate();

    const stale = await this.paymentRequestModel.find({
      status: PaymentRequestStatus.AWAITING_CONFIRMATION,
      assistant_completed_at: { $lte: twentyFourHoursAgo },
      // Not while a payout is on its way, nor before a refused one may be retried.
      commission_reference: null,
      $or: [{ commission_next_attempt_at: null }, { commission_next_attempt_at: { $lte: new Date() } }],
    });

    if (stale.length === 0) return;

    this.logger.log(`Auto-completing ${stale.length} stale payment request(s) after 24-hour timeout`);

    for (const pr of stale) {
      try {
        await this.paymentRequestsService.autoCompleteRequest(pr);
        this.logger.debug(`PR ${String(pr._id)} auto-completed successfully`);
      } catch (err) {
        // Leave the PR as AWAITING_CONFIRMATION so the next cron tick retries.
        this.logger.error(
          `Auto-complete failed for PR ${String(pr._id)} — will retry next tick: ${String(err)}`,
        );
      }
    }
  }
}
