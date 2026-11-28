import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron, CronExpression } from '@nestjs/schedule';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import {
  PaymentRequest,
  PaymentRequestDocument,
  PaymentRequestStatus,
} from '../schemas/payment-request.schema';
import { Assistant, AssistantDocument } from '../../assistants/schemas/assistant.schema';
import { UserStatus } from '@common/enums/status.enum';
import { NotificationService } from '../../notifications/notification.service';
import { NotificationActivityType } from '../../notifications/schemas/notification.schema';
import { MailService } from '../../modules/mail/mail.service';

/** Email only about requests nobody has picked within this long. */
const EMAIL_AFTER_MS = 5 * 60_000;
/** At most one queue email per assistant in this window. */
const EMAIL_EVERY_MS = 30 * 60_000;
/** The cron announces anything the change stream missed after this long. */
const CATCH_UP_AFTER_MS = 60_000;

const ASSISTANT_APP_URL = 'https://assistant.bridgepay.com.ng';

/** A request in the queue: funded and not picked by anyone. */
const IN_QUEUE = {
  status: PaymentRequestStatus.FUNDED,
  assigned_assistant_id: { $in: [null, ''] },
};

/** Assistants who should hear about the queue. */
const ACTIVE_ASSISTANT = {
  status: UserStatus.ACTIVE,
  is_deactivated: { $ne: true },
};

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Tells payment assistants when a request lands in the queue.
 *
 * - At once, every active assistant gets an alert: a toast in an open
 *   assistant tab, or a browser push when none is open (TRANSFER alerts are
 *   never emailed to assistants, so this part sends no email).
 * - Email is only the fallback: if a request is still unpicked after
 *   5 minutes, each assistant with email alerts on gets one "requests are
 *   waiting" email, and never more than one every 30 minutes, so a busy queue
 *   doesn't flood inboxes.
 *
 * `queue_alerted_at` on the request is the claim: whichever server instance
 * sets it sends the alerts, so several instances (each with its own change
 * stream and cron) still alert once. Dropping a request back to the queue
 * clears it, so the request is announced again.
 */
@Injectable()
export class PaymentRequestQueueAlertsService {
  private readonly logger = new Logger(PaymentRequestQueueAlertsService.name);
  private sweeping = false;

  constructor(
    @InjectModel(PaymentRequest.name)
    private readonly paymentRequestModel: Model<PaymentRequestDocument>,
    @InjectModel(Assistant.name)
    private readonly assistantModel: Model<AssistantDocument>,
    private readonly notificationService: NotificationService,
    private readonly mailService: MailService,
    private readonly configService: ConfigService,
  ) {}

  /** Alert every active assistant about a request now in the queue (once). */
  async announce(requestId: string): Promise<void> {
    const pr = await this.paymentRequestModel.findOneAndUpdate(
      { _id: requestId, ...IN_QUEUE, queue_alerted_at: { $in: [null] } },
      { $set: { queue_alerted_at: new Date() } },
      { new: true },
    );
    if (!pr) return; // not in the queue, or another instance announced it

    const assistants = await this.assistantModel
      .find(ACTIVE_ASSISTANT)
      .select('_id')
      .lean();
    const amount = `${pr.target_currency} ${Number(pr.target_amount).toLocaleString('en-NG', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    })}`;

    await Promise.all(
      assistants.map((a) =>
        this.notificationService.enqueueNotification({
          receiver_id: String(a._id),
          receiver_type: 'assistant',
          activity_type: NotificationActivityType.TRANSFER,
          title: 'New payment request',
          message: `${pr.website_name} (${amount}) is waiting in the queue. First to pick it gets it.`,
          // No reference_id: the de-duplication keyed on it would stop a
          // request dropped back to the queue from being announced again.
          reference_type: 'payment_request_queue',
          metadata: { payment_request_id: String(pr._id), website_name: pr.website_name },
        }),
      ),
    );
    this.logger.log(`PR ${String(pr._id)} is in the queue; alerted ${assistants.length} assistant(s)`);
  }

  /**
   * Every minute: announce anything the change stream missed, then email
   * assistants about requests still waiting.
   */
  @Cron(CronExpression.EVERY_MINUTE)
  async sweep(): Promise<void> {
    if (this.sweeping) return;
    this.sweeping = true;
    try {
      await this.catchUp();
      await this.emailWaiting();
    } catch (err: unknown) {
      this.logger.warn(`Queue alert sweep failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      this.sweeping = false;
    }
  }

  /** The change stream can be off or miss an event; don't let a request sit unannounced. */
  private async catchUp(): Promise<void> {
    const missed = await this.paymentRequestModel
      .find({
        ...IN_QUEUE,
        queue_alerted_at: { $in: [null] },
        updated_at: { $lte: new Date(Date.now() - CATCH_UP_AFTER_MS) },
      })
      .select('_id')
      .limit(50)
      .lean();
    for (const pr of missed) await this.announce(String(pr._id));
  }

  private async emailWaiting(): Promise<void> {
    const now = Date.now();
    const waitingFilter = {
      ...IN_QUEUE,
      queue_alerted_at: { $lte: new Date(now - EMAIL_AFTER_MS) },
    };
    const [newest, waitingCount] = await Promise.all([
      this.paymentRequestModel
        .findOne(waitingFilter)
        .sort({ queue_alerted_at: -1 })
        .select('queue_alerted_at')
        .lean(),
      this.paymentRequestModel.countDocuments(waitingFilter),
    ]);
    const newestAt = newest?.queue_alerted_at;
    if (!newestAt || waitingCount === 0) return;

    // Who to email: email alerts on, not emailed in the last 30 minutes, and
    // not already emailed since the newest waiting request arrived (so one
    // request never earns the same assistant two emails).
    const due = {
      ...ACTIVE_ASSISTANT,
      'notification_preferences.email_enabled': { $ne: false },
      'notification_preferences.transaction_alerts': { $ne: false },
      $or: [
        { queue_email_sent_at: { $in: [null] } },
        {
          $and: [
            { queue_email_sent_at: { $lte: new Date(now - EMAIL_EVERY_MS) } },
            { queue_email_sent_at: { $lt: newestAt } },
          ],
        },
      ],
    };
    const assistants = await this.assistantModel
      .find(due)
      .select('_id email firstname')
      .lean();

    for (const a of assistants) {
      // Claim this assistant's email (several instances run this cron).
      const claimed = await this.assistantModel.updateOne(
        { _id: a._id, ...due },
        { $set: { queue_email_sent_at: new Date() } },
      );
      if (claimed.modifiedCount !== 1 || !a.email) continue;
      try {
        await this.sendWaitingEmail(a.email, a.firstname ?? '', waitingCount);
      } catch (err: unknown) {
        this.logger.warn(
          `Queue email to assistant ${String(a._id)} failed: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
    if (assistants.length > 0) {
      this.logger.log(`Queue email: ${waitingCount} request(s) waiting; emailed up to ${assistants.length} assistant(s)`);
    }
  }

  private async sendWaitingEmail(to: string, firstname: string, count: number) {
    const what = count === 1 ? '1 payment request is' : `${count} payment requests are`;
    const queueUrl = `${ASSISTANT_APP_URL}/queue`;
    const name = escapeHtml(firstname || 'there');
    await this.mailService.sendMail({
      from: this.configService.get<string>('MAIL_FROM', 'noreply@bridgepay.com.ng'),
      to,
      subject: `BridgePay: ${what} waiting in the queue`,
      text: `Hi ${firstname || 'there'},\n\n${what} waiting in the queue and nobody has picked ${count === 1 ? 'it' : 'them'} yet.\n\nOpen the queue: ${queueUrl}\n\nYou get at most one of these emails every 30 minutes. Turn them off in Settings → Notifications.`,
      html: `<!DOCTYPE html>
<html lang="en"><body style="margin:0;padding:0;background:#f4f4f7;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;">
  <table width="100%" cellpadding="0" cellspacing="0" style="background:#f4f4f7;padding:32px 0;"><tr><td align="center">
    <table width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border-radius:12px;border:1px solid #eef0f3;overflow:hidden;">
      <tr><td style="background:#6c63ff;height:6px;font-size:0;line-height:0;">&nbsp;</td></tr>
      <tr><td style="padding:32px 40px 8px;">
        <img src="https://api.bridgepay.com.ng/public/Bridgepay_logo.png" alt="BridgePay" style="height:24px;width:auto;display:block;" />
      </td></tr>
      <tr><td style="padding:16px 40px 8px;color:#1a1a2e;">
        <p style="margin:0 0 12px;font-size:15px;">Hi ${name},</p>
        <p style="margin:0 0 12px;font-size:20px;font-weight:700;">${what} waiting in the queue</p>
        <p style="margin:0;font-size:15px;line-height:22px;color:#4a4a68;">Nobody has picked ${count === 1 ? 'it' : 'them'} up yet. The first assistant to pick a request gets it.</p>
      </td></tr>
      <tr><td style="padding:24px 40px;">
        <a href="${queueUrl}" style="display:inline-block;background:#6c63ff;color:#ffffff;padding:14px 32px;border-radius:8px;text-decoration:none;font-weight:700;font-size:15px;">Open the queue</a>
      </td></tr>
      <tr><td style="padding:0 40px 32px;font-size:12px;line-height:18px;color:#8a8aa3;">
        You get at most one of these emails every 30 minutes. Turn them off in Settings → Notifications.
      </td></tr>
    </table>
  </td></tr></table>
</body></html>`,
    });
  }
}
