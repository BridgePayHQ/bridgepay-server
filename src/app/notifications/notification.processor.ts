import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Job } from 'bullmq';
import { Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { Notification, NotificationActivityType, NotificationDocument } from './schemas/notification.schema';
import { NotificationGateway } from './notification.gateway';
import { NotificationMailService } from './services/notification-mail.service';
import { PushNotificationService } from './services/push-notification.service';
import { User, UserDocument } from '../users/schemas/user.schema';
import { Assistant, AssistantDocument } from '../assistants/schemas/assistant.schema';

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
    @InjectModel(Assistant.name)
    private readonly assistantModel: Model<AssistantDocument>,
    private readonly notificationGateway: NotificationGateway,
    private readonly notificationMailService: NotificationMailService,
    private readonly pushNotificationService: PushNotificationService,
  ) {
    super();
  }

  async process(job: Job<{ notificationId: string }, any, string>): Promise<any> {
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

  private async handleSendNotification(data: { notificationId: string }) {
    try {
      // 1. Fetch from MongoDB
      const notification = await this.notificationModel.findById(data.notificationId);
      if (!notification) {
        this.logger.warn(`Notification not found for id: ${data.notificationId}`);
        return { success: false, reason: 'not_found' };
      }

      this.logger.log(`Delivering notification for user: ${notification.receiver_id}`);

      // 2. Resolve notification preferences from the correct entity type.
      const receiverType = notification.receiver_type ?? 'user';
      const entity = receiverType === 'assistant'
        ? await this.assistantModel.findById(notification.receiver_id).select('notification_preferences')
        : await this.userModel.findById(notification.receiver_id).select('notification_preferences fcmToken');
      const prefs = entity?.notification_preferences ?? {
        push_enabled: true,
        email_enabled: true,
        product_updates: true,
        transaction_alerts: true,
      };

      const { canPush, canEmail } = this.resolveAlertPreference(notification.activity_type, prefs);

      // 3. Emit via Socket.io (non-blocking — a missing WS connection must never prevent the email from being sent).
      if (canPush) {
        try {
          const notificationObj = notification.toObject() as unknown as Record<string, unknown> & { createdAt: Date };
          this.notificationGateway.sendToUser(notification.receiver_id, 'notification', {
            id: notification._id,
            activity_type: notification.activity_type,
            title: notification.title,
            message: notification.message,
            createdAt: notificationObj.createdAt,
            is_read: notification.is_read,
            metadata: notification.metadata,
          });
          this.logger.log(`Notification sent to ${receiverType} via Socket: ${notification.receiver_id}`);
        } catch (socketErr: unknown) {
          this.logger.warn(
            `Socket emit failed (non-fatal): ${socketErr instanceof Error ? socketErr.message : String(socketErr)}`,
          );
        }
      } else {
        this.logger.debug(`Push suppressed for ${receiverType} ${notification.receiver_id} (activity: ${notification.activity_type})`);
      }

      // 3b. FCM push via Expo push service (users only — assistants have no mobile app).
      if (canPush && receiverType === 'user') {
        const fcmToken = (entity as UserDocument | null)?.fcmToken ?? null;
        if (fcmToken) {
          this.pushNotificationService
            .sendToToken(fcmToken, notification.title, notification.message)
            .catch((err: unknown) =>
              this.logger.warn(
                `FCM push failed (non-fatal): ${err instanceof Error ? err.message : String(err)}`,
              ),
            );
        }
      }

      // 4. Send Email.
      if (canEmail) {
        await this.notificationMailService
          .handleNotificationEmail(notification, receiverType)
          .catch((err: unknown) =>
            this.logger.error(
              `Failed to send notification email for ${receiverType} ${notification.receiver_id}: ${err instanceof Error ? err.message : String(err)}`,
            ),
          );
      } else {
        this.logger.debug(`Email suppressed for ${receiverType} ${notification.receiver_id} (activity: ${notification.activity_type})`);
      }

      return { success: true, notificationId: notification._id };
    } catch (error: unknown) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      const errorStack = error instanceof Error ? error.stack : '';
      this.logger.error(`Error processing notification delivery: ${errorMessage}`, errorStack);
      throw error; // Let BullMQ handle the retry
    }
  }
}
