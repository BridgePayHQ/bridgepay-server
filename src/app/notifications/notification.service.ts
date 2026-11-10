import * as moment from 'moment';
import { Injectable, Logger } from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import { NotificationActivityType, Notification, NotificationDocument } from './schemas/notification.schema';
import { NotificationGateway } from './notification.gateway';
import { Model, Types } from 'mongoose';
import { InjectModel } from '@nestjs/mongoose';

export interface NotificationPayload {
  receiver_id: string;
  receiver_type?: 'user' | 'assistant';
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
   * Sends a socket event to everyone in a room (e.g. all payment assistants).
   */
  emitToRoom(room: string, event: string, payload: any) {
    try {
      this.notificationGateway.sendToRoom(room, event, payload);
    } catch (error: unknown) {
      this.logger.warn(`Failed to emit socket event ${event} to ${room}: ${error instanceof Error ? error.message : String(error)}`);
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
   * Saves a notification to the database synchronously, then enqueues it for delivery
   */
  async enqueueNotification(payload: NotificationPayload) {
    // reference_id is stored as an ObjectId. A non-ObjectId (e.g. a transfer
    // reference string) used to throw and drop the whole notification; keep
    // it in metadata instead and still deliver.
    if (payload.reference_id && !Types.ObjectId.isValid(payload.reference_id)) {
      this.logger.warn(
        `Notification "${payload.title}" has a non-ObjectId reference_id (${payload.reference_id}); keeping it in metadata.reference.`,
      );
      payload = {
        ...payload,
        reference_id: undefined,
        metadata: { ...(payload.metadata ?? {}), reference: payload.reference_id },
      };
    }
    try {
      this.logger.debug(`Synchronously saving notification for user: ${payload.receiver_id}`);

      // 1. Deduplicate the same event, not every event about the same thing.
      // A transfer can be reported twice (the API response and the webhook)
      // with the same title, so that collapses to one. But one payment
      // request goes through several steps under the same reference_id
      // ("Request Processing", then "Action Required: Confirm Your Payment",
      // ...): matching on the reference alone dropped every step after the
      // first, so the title is part of the key.
      if (
        payload.reference_id &&
        (payload.activity_type === NotificationActivityType.TRANSFER ||
          payload.activity_type === NotificationActivityType.CREDIT)
      ) {
        const existingNotification = await this.notificationModel.findOne({
          receiver_id: payload.receiver_id,
          activity_type: payload.activity_type,
          reference_id: new Types.ObjectId(payload.reference_id),
          title: payload.title,
        });

        if (existingNotification) {
          this.logger.log(
            `Deduplication: "${payload.title}" already sent to user ${payload.receiver_id} for ref ${payload.reference_id} — skipping.`
          );
          return;
        }
      }

      // 2. Save to MongoDB — guaranteed to be available when API responds
      const notification = await this.notificationModel.create({
        ...payload,
        reference_id: payload.reference_id ? new Types.ObjectId(payload.reference_id) : undefined,
      });

      this.logger.debug(`Notification saved. Enqueuing delivery for user: ${payload.receiver_id}`);
      
      // 3. Enqueue for background delivery (Emails, Sockets)
      await this.notificationQueue.add('send-notification', { notificationId: notification._id.toString() }, {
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
      this.logger.error(`Failed to save and enqueue notification: ${errorMessage}`);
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

  /**
   * Get the total unread count for a user
   */
  async getUnreadCount(userId: string): Promise<number> {
    return await this.notificationModel.countDocuments({
      receiver_id: userId,
      is_read: false,
    });
  }

  /**
   * Get a single notification by ID
   */
  async getById(notificationId: string, userId: string) {
    return await this.notificationModel.findOne({
      _id: notificationId,
      receiver_id: userId,
    });
  }
}
