import * as moment from 'moment';
import { Injectable, Logger } from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import { NotificationActivityType, Notification, NotificationDocument } from './schemas/notification.schema';
import { NotificationGateway } from './notification.gateway';
import { Model } from 'mongoose';
import { InjectModel } from '@nestjs/mongoose';

export interface NotificationPayload {
  receiver_id: string;
  activity_type: NotificationActivityType;
  title: string;
  message: string;
  reference_id?: string;
  reference_type?: string;
  metadata?: Record<string, any>;
}

@Injectable()
export class NotificationService {
  private readonly logger = new Logger(NotificationService.name);

  constructor(
    @InjectQueue('notifications') private readonly notificationQueue: Queue,
    @InjectModel(Notification.name)
    private readonly notificationModel: Model<NotificationDocument>,
    private readonly notificationGateway: NotificationGateway,
  ) {}

  /**
   * Emits a balance update event directly via WebSockets for real-time UI refresh.
   */
  emitBalanceUpdate(userId: string, balanceKobo: number) {
    try {
      this.logger.debug(`Emitting balance_update for user: ${userId}`);
      this.notificationGateway.sendToUser(userId, 'balance_update', {
        balance: balanceKobo,
        currency_code: 'NGN', // Defaulting to NGN for now as per current wallet logic
        updatedAt: moment.utc().toDate().toISOString(),
      });
    } catch (error: unknown) {
      this.logger.warn(`Failed to emit balance_update: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  /**
   * Sends a socket event directly to a user.
   */
  emitSocketEvent(userId: string, event: string, payload: any) {
    try {
      this.notificationGateway.sendToUser(userId, event, payload);
    } catch (error: unknown) {
      this.logger.warn(`Failed to emit socket event ${event}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  /**
   * Enqueues a notification to be processed in the background
   */
  async enqueueNotification(payload: NotificationPayload) {
    try {
      this.logger.debug(`Enqueuing notification for user: ${payload.receiver_id}`);
      await this.notificationQueue.add('send-notification', payload, {
        attempts: 3,
        backoff: {
          type: 'exponential',
          delay: 1000,
        },
        removeOnComplete: true,
        removeOnFail: false,
      });
    } catch (error: unknown) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      this.logger.error(`Failed to enqueue notification: ${errorMessage}`);
      // Fallback: we might want to log this to a persistent error store
    }
  }

  /**
   * Marks a single notification as read
   */
  async markAsRead(notificationId: string, userId: string) {
    return await this.notificationModel.findOneAndUpdate(
      { _id: notificationId, receiver_id: userId },
      { is_read: true },
      { new: true },
    );
  }

  /**
   * Marks all notifications for a user as read
   */
  async markAllAsRead(userId: string) {
    return await this.notificationModel.updateMany(
      { receiver_id: userId, is_read: false },
      { is_read: true },
    );
  }
}
