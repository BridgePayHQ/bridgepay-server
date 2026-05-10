import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Job } from 'bullmq';
import { Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { Notification, NotificationDocument } from './schemas/notification.schema';
import { NotificationGateway } from './notification.gateway';
import { NotificationPayload } from './notification.service';
import { NotificationMailService } from './services/notification-mail.service';

@Processor('notifications')
export class NotificationProcessor extends WorkerHost {
  private readonly logger = new Logger(NotificationProcessor.name);

  constructor(
    @InjectModel(Notification.name)
    private readonly notificationModel: Model<NotificationDocument>,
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

  private async handleSendNotification(data: NotificationPayload) {
    try {
      this.logger.log(`Processing notification for user: ${data.receiver_id}`);

      // 1. Save to MongoDB
      const notification = await this.notificationModel.create({
        ...data,
        reference_id: data.reference_id ? new Types.ObjectId(data.reference_id) : undefined,
      });

      // 2. Emit via Socket.io (non-blocking — a missing WS connection must never
      // prevent the email from being sent)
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

      // 3. Send Email
      await this.notificationMailService
        .handleNotificationEmail(notification)
        .catch((err: unknown) =>
          this.logger.error(
            `Failed to send notification email for user ${data.receiver_id}: ${err instanceof Error ? err.message : String(err)}`,
          ),
        );

      return { success: true, notificationId: notification._id };
    } catch (error: unknown) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      const errorStack = error instanceof Error ? error.stack : '';
      this.logger.error(`Error processing notification: ${errorMessage}`, errorStack);
      throw error; // Let BullMQ handle the retry
    }
  }
}
