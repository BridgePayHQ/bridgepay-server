import { Processor, WorkerHost, InjectQueue } from '@nestjs/bullmq';
import { Job, Queue } from 'bullmq';
import { Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { Notification, NotificationActivityType, NotificationDocument } from './schemas/notification.schema';
import { NotificationGateway } from './notification.gateway';
import { NotificationMailService } from './services/notification-mail.service';
import { PushNotificationService, SentPushReceipt } from './services/push-notification.service';
import { WebPushService } from './services/web-push.service';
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

type SendNotificationJob = { notificationId: string };
type CheckReceiptsJob = { entries: SentPushReceipt[] };

// Several at once: a slow email (Resend retries) must not hold up the
// socket and push delivery of every notification queued behind it.
@Processor('notifications', { concurrency: 5 })
export class NotificationProcessor extends WorkerHost {
  private readonly logger = new Logger(NotificationProcessor.name);

  constructor(
    @InjectQueue('notifications') private readonly notificationQueue: Queue,
    @InjectModel(Notification.name)
    private readonly notificationModel: Model<NotificationDocument>,
    @InjectModel(User.name)
    private readonly userModel: Model<UserDocument>,
    @InjectModel(Assistant.name)
    private readonly assistantModel: Model<AssistantDocument>,
    private readonly notificationGateway: NotificationGateway,
    private readonly notificationMailService: NotificationMailService,
    private readonly pushNotificationService: PushNotificationService,
    private readonly webPushService: WebPushService,
  ) {
    super();
  }

  /** Where a web push click should land, per app. */
  private webPushUrl(
    receiverType: 'user' | 'assistant',
    referenceType: string | undefined,
    referenceId: string | undefined,
  ): string {
    if (receiverType === 'assistant') {
      if (referenceType === 'payment_request') return '/my-work';
      if (referenceType === 'payment_request_queue') return '/queue';
      return '/dashboard';
    }
    if (referenceType === 'payment_request' && referenceId) {
      return `/payment-requests?sheet=${encodeURIComponent(referenceId)}`;
    }
    if (referenceType === 'transaction' && referenceId) {
      return `/transactions/${encodeURIComponent(referenceId)}`;
    }
    return '/';
  }

  async process(job: Job<SendNotificationJob | CheckReceiptsJob, any, string>): Promise<any> {
    const { name, data } = job;

    if (name === 'send-notification') {
      return this.handleSendNotification(data as SendNotificationJob);
    }

    if (name === 'check-push-receipts') {
      return this.handleCheckReceipts(data as CheckReceiptsJob);
    }

    this.logger.warn(`Unknown job name: ${name}`);
  }

  private resolveAlertPreference(
    activityType: NotificationActivityType,
    prefs: { mobile_push_enabled?: boolean; push_enabled: boolean; email_enabled: boolean; product_updates: boolean; transaction_alerts: boolean },
  ): { canSocket: boolean; canMobilePush: boolean; canEmail: boolean } {
    // SECURITY notifications bypass all category toggles — login and
    // password-change alerts must always reach the user.
    if (activityType === NotificationActivityType.SECURITY) {
      return {
        canSocket: prefs.push_enabled,
        canMobilePush: prefs.mobile_push_enabled === true,
        canEmail: prefs.email_enabled,
      };
    }

    const categoryEnabled = TRANSACTION_TYPES.has(activityType)
      ? prefs.transaction_alerts
      : PRODUCT_UPDATE_TYPES.has(activityType)
        ? prefs.product_updates
        : true;

    return {
      canSocket: prefs.push_enabled && categoryEnabled,
      // Mobile push is intentionally all-or-nothing. Legacy web/email/category
      // preferences must never suppress an enabled mobile installation.
      canMobilePush: prefs.mobile_push_enabled === true,
      canEmail: prefs.email_enabled && categoryEnabled,
    };
  }

  private async handleSendNotification(data: SendNotificationJob) {
    try {
      const notification = await this.notificationModel.findById(data.notificationId);
      if (!notification) {
        // The row is saved before the job is queued, so a missing row means
        // this worker reads a different database from the one that queued
        // the job (another environment on the same Redis took production's
        // jobs this way in Dec 2026, and every one was lost silently). Fail
        // the job: it is retried, can be picked up by the right worker, and
        // stays in the failed set where it can be seen and replayed.
        const message = `Notification ${data.notificationId} not found in this worker's database: is another environment consuming this Redis queue?`;
        this.logger.error(message);
        throw new Error(message);
      }

      this.logger.log(`Delivering notification for user: ${notification.receiver_id}`);

      const receiverType = notification.receiver_type ?? 'user';
      const entity = receiverType === 'assistant'
        ? await this.assistantModel.findById(notification.receiver_id).select('notification_preferences')
        : await this.userModel.findById(notification.receiver_id).select('notification_preferences fcmTokens');
      const prefs = entity?.notification_preferences ?? {
        mobile_push_enabled: false,
        push_enabled: true,
        email_enabled: true,
        product_updates: true,
        transaction_alerts: true,
      };

      const { canSocket, canMobilePush, canEmail } = this.resolveAlertPreference(notification.activity_type, prefs);

      // Socket.io — real-time delivery to the web client (bridgepay-client).
      // The mobile app does NOT listen for this event; it receives FCM push instead.
      if (canSocket) {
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
            reference_id: notification.reference_id,
            reference_type: notification.reference_type,
          });
          this.logger.log(`Notification sent to ${receiverType} via Socket: ${notification.receiver_id}`);
        } catch (socketErr: unknown) {
          this.logger.warn(
            `Socket emit failed (non-fatal): ${socketErr instanceof Error ? socketErr.message : String(socketErr)}`,
          );
        }
      }

      // Web Push (VAPID) — reaches a browser with no BridgePay tab open. Same
      // preference as the socket alert. Skipped when a tab is connected: the
      // socket toast (and the page's own browser notification) covers it.
      if (canSocket && this.webPushService.enabled) {
        try {
          const online = await this.notificationGateway.isConnected(notification.receiver_id);
          if (!online) {
            const referenceId = notification.reference_id ? String(notification.reference_id) : undefined;
            const delivered = await this.webPushService.sendToOwner(notification.receiver_id, {
              title: notification.title,
              body: notification.message,
              url: this.webPushUrl(receiverType, notification.reference_type, referenceId),
              tag: String(notification._id),
            });
            if (delivered > 0) {
              this.logger.log(`Web push sent to ${delivered} browser(s) for ${receiverType}: ${notification.receiver_id}`);
            }
          }
        } catch (webPushErr: unknown) {
          this.logger.warn(
            `Web push failed (non-fatal): ${webPushErr instanceof Error ? webPushErr.message : String(webPushErr)}`,
          );
        }
      }

      // FCM push via Expo (users only — assistants have no mobile app).
      // Notification tap deep-link data is embedded in the `data` payload so the
      // mobile app can route directly to the relevant screen when opened.
      if (canMobilePush && receiverType === 'user') {
        const fcmTokens = (entity as UserDocument | null)?.fcmTokens ?? [];
        if (fcmTokens.length > 0) {
          try {
            const sent = await this.pushNotificationService.sendToTokens(
              fcmTokens,
              notification.title,
              notification.message,
              {
                notificationId: notification._id.toString(),
                type: notification.activity_type,
                referenceId: notification.reference_id?.toString() ?? '',
                // Lets the app open the right screen (e.g. a payment request).
                referenceType: notification.reference_type ?? '',
              },
            );
            // Schedule a receipt check in 15 min to catch delayed DeviceNotRegistered errors.
            if (sent.length > 0) {
              await this.notificationQueue.add(
                'check-push-receipts',
                { entries: sent },
                { delay: 15 * 60 * 1000, attempts: 2, removeOnComplete: true, removeOnFail: false },
              );
            }
            this.logger.log(`FCM push sent to ${sent.length} device(s) for user: ${notification.receiver_id}`);
          } catch (fcmErr: unknown) {
            this.logger.warn(
              `FCM push failed (non-fatal): ${fcmErr instanceof Error ? fcmErr.message : String(fcmErr)}`,
            );
          }
        } else {
          this.logger.warn(`Mobile push enabled but no device tokens are registered for user: ${notification.receiver_id}`);
        }
      } else if (!canMobilePush && receiverType === 'user') {
        this.logger.debug(`Mobile push suppressed for user ${notification.receiver_id} (mobile_push_enabled=false)`);
      }

      // Email.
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
      throw error;
    }
  }

  private async handleCheckReceipts(data: CheckReceiptsJob) {
    await this.pushNotificationService.checkReceipts(data.entries);
    this.logger.log(`Receipt check complete for ${data.entries.length} device(s)`);
  }
}
