import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Job } from 'bullmq';
import { Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { Notification, NotificationActivityType, NotificationDocument } from './schemas/notification.schema';
import { NotificationGateway } from './notification.gateway';
import { NotificationPayload } from './notification.service';
import { NotificationMailService } from './services/notification-mail.service';
import { User, UserDocument } from '../users/schemas/user.schema';

/** Activity types that map to the transaction_alerts preference. */
const TRANSACTION_TYPES = new Set<NotificationActivityType>([
  NotificationActivityType.TRANSFER,
  NotificationActivityType.CREDIT,
]);

/** Activity types that map to the product_updates preference. */
const PRODUCT_UPDATE_TYPES = new Set<NotificationActivityType>([
  NotificationActivityType.ACCOUNT,
  NotificationActivityType.KYC,
  NotificationActivityType.SYSTEM,
]);

@Processor('notifications')
export class NotificationProcessor extends WorkerHost {
  private readonly logger = new Logger(NotificationProcessor.name);

  constructor(
    @InjectModel(Notification.name)
    private readonly notificationModel: Model<NotificationDocument>,
    @InjectModel(User.name)
    private readonly userModel: Model<UserDocument>,
    private readonly notificationGateway: NotificationGateway,
    private readonly notificationMailService: NotificationMailService,
  ) {
    super();
  }

  async process(job: Job<NotificationPayload, any, string>): Promise<any> {
    const { name, data } = job;

    if (name === 'send-notification') {
      return this.handleSendNotification(data);
    }

    this.logger.warn(`Unknown job name: ${name}`);
  }

  private resolveAlertPreference(
    activityType: NotificationActivityType,
    prefs: { push_enabled: boolean; email_enabled: boolean; product_updates: boolean; transaction_alerts: boolean },
  ): { canPush: boolean; canEmail: boolean } {
    // SECURITY notifications bypass all category toggles — login and
    // password-change alerts must always reach the user.
    if (activityType === NotificationActivityType.SECURITY) {
      return { canPush: prefs.push_enabled, canEmail: prefs.email_enabled };
    }

    const categoryEnabled = TRANSACTION_TYPES.has(activityType)
      ? prefs.transaction_alerts
      : PRODUCT_UPDATE_TYPES.has(activityType)
        ? prefs.product_updates
        : true; // unknown types pass through

    return {
      canPush: prefs.push_enabled && categoryEnabled,
      canEmail: prefs.email_enabled && categoryEnabled,
    };
  }

  private async handleSendNotification(data: NotificationPayload) {
    try {
      this.logger.log(`Processing notification for user: ${data.receiver_id}`);

      // ── Deduplicate notifications at the processor level ─────────────────────
      if (
        data.reference_id &&
        (data.activity_type === NotificationActivityType.TRANSFER ||
          data.activity_type === NotificationActivityType.CREDIT)
      ) {
        const existingNotification = await this.notificationModel.findOne({
          receiver_id: data.receiver_id,
          activity_type: data.activity_type,
          reference_id: new Types.ObjectId(data.reference_id),
        });

        if (existingNotification) {
          this.logger.log(
            `Deduplication: Notification already exists for user ${data.receiver_id}, activity ${data.activity_type}, ref ${data.reference_id} — skipping duplicate job.`,
          );
          return { success: true, duplicated: true };
        }
      }

      // 1. Save to MongoDB — always persisted regardless of preferences.
      const notification = await this.notificationModel.create({
        ...data,
        reference_id: data.reference_id ? new Types.ObjectId(data.reference_id) : undefined,
      });

      // 2. Resolve user notification preferences.
      const user = await this.userModel.findById(data.receiver_id).select('notification_preferences');
      const prefs = user?.notification_preferences ?? {
        push_enabled: true,
        email_enabled: true,
        product_updates: true,
        transaction_alerts: true,
      };

      const { canPush, canEmail } = this.resolveAlertPreference(data.activity_type, prefs);

      // 3. Emit via Socket.io (non-blocking — a missing WS connection must never
      // prevent the email from being sent).
      if (canPush) {
        try {
          const notificationObj = notification.toObject() as unknown as Record<string, unknown> & { createdAt: Date };
          this.notificationGateway.sendToUser(data.receiver_id, 'notification', {
            id: notification._id,
            activity_type: notification.activity_type,
            title: notification.title,
            message: notification.message,
            createdAt: notificationObj.createdAt,
            is_read: notification.is_read,
            metadata: notification.metadata,
          });
          this.logger.log(`Notification sent to user via Socket: ${data.receiver_id}`);
        } catch (socketErr: unknown) {
          this.logger.warn(
            `Socket emit failed (non-fatal): ${socketErr instanceof Error ? socketErr.message : String(socketErr)}`,
          );
        }
      } else {
        this.logger.debug(`Push suppressed for user ${data.receiver_id} (activity: ${data.activity_type})`);
      }

      // 4. Send Email.
      if (canEmail) {
        await this.notificationMailService
          .handleNotificationEmail(notification)
          .catch((err: unknown) =>
            this.logger.error(
              `Failed to send notification email for user ${data.receiver_id}: ${err instanceof Error ? err.message : String(err)}`,
            ),
          );
      } else {
        this.logger.debug(`Email suppressed for user ${data.receiver_id} (activity: ${data.activity_type})`);
      }

      return { success: true, notificationId: notification._id };
    } catch (error: unknown) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      const errorStack = error instanceof Error ? error.stack : '';
      this.logger.error(`Error processing notification: ${errorMessage}`, errorStack);
      throw error; // Let BullMQ handle the retry
    }
  }
}
