import { Injectable, Logger } from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import { NotificationActivityType } from './schemas/notification.schema';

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
  ) {}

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
}
