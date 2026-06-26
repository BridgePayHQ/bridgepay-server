import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import Expo, { ExpoPushMessage, ExpoPushTicket } from 'expo-server-sdk';
import { User, UserDocument } from '../../users/schemas/user.schema';

@Injectable()
export class PushNotificationService {
  private readonly expo = new Expo();
  private readonly logger = new Logger(PushNotificationService.name);

  constructor(
    @InjectModel(User.name) private readonly userModel: Model<UserDocument>,
  ) {}

  /**
   * Sends an FCM push notification via Expo's push service.
   * Returns receipt IDs for the successfully enqueued messages so the caller
   * can schedule a delayed receipt-check job (Gap #4 fix).
   */
  async sendToToken(
    token: string,
    title: string,
    body: string,
    data?: Record<string, string>,
  ): Promise<string[]> {
    if (!Expo.isExpoPushToken(token)) {
      this.logger.warn(`Invalid Expo push token — skipping: ${String(token)}`);
      return [];
    }

    const message: ExpoPushMessage = {
      to: token,
      title,
      body,
      sound: 'default',
      ...(data && { data }),
    };

    const receiptIds: string[] = [];
    try {
      const chunks = this.expo.chunkPushNotifications([message]);
      for (const chunk of chunks) {
        const tickets: ExpoPushTicket[] = await this.expo.sendPushNotificationsAsync(chunk);
        for (const ticket of tickets) {
          if (ticket.status === 'error') {
            this.logger.warn(`Expo push error: ${ticket.message} (${ticket.details?.error ?? 'unknown'})`);
            if (ticket.details?.error === 'DeviceNotRegistered') {
              await this.clearStaleToken(token);
            }
          } else {
            receiptIds.push(ticket.id);
          }
        }
      }
    } catch (err: unknown) {
      this.logger.error(
        `Failed to send Expo push notification: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    return receiptIds;
  }

  /**
   * Polls Expo's receipt API for previously sent notifications.
   * Should be called ~15 minutes after sending to catch delayed delivery failures
   * (e.g. DeviceNotRegistered) that don't surface in the initial ticket response.
   */
  async checkReceipts(receiptIds: string[], fcmToken: string): Promise<void> {
    try {
      const chunks = this.expo.chunkPushNotificationReceiptIds(receiptIds);
      for (const chunk of chunks) {
        const receipts = await this.expo.getPushNotificationReceiptsAsync(chunk);
        for (const [, receipt] of Object.entries(receipts)) {
          if (receipt.status === 'error') {
            this.logger.warn(
              `Expo receipt error: ${receipt.message} (${receipt.details?.error ?? 'unknown'})`,
            );
            if (receipt.details?.error === 'DeviceNotRegistered') {
              await this.clearStaleToken(fcmToken);
            }
          }
        }
      }
    } catch (err: unknown) {
      this.logger.warn(
        `Failed to check push receipts: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  private async clearStaleToken(token: string): Promise<void> {
    try {
      await this.userModel.updateOne(
        { fcmToken: token },
        { $set: { fcmToken: null } },
      );
      this.logger.log(`Cleared stale FCM token: ${token}`);
    } catch (err: unknown) {
      this.logger.warn(
        `Failed to clear stale token: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
}
