import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import Expo, { ExpoPushMessage, ExpoPushTicket } from 'expo-server-sdk';
import { User, UserDocument } from '../../users/schemas/user.schema';

export interface SentPushReceipt {
  receiptId: string;
  token: string;
}

@Injectable()
export class PushNotificationService {
  private readonly expo = new Expo();
  private readonly logger = new Logger(PushNotificationService.name);

  constructor(
    @InjectModel(User.name) private readonly userModel: Model<UserDocument>,
  ) {}

  /**
   * Sends an FCM push notification via Expo's push service to every device
   * token given (a user can be signed in on multiple devices at once).
   * Returns one {receiptId, token} pair per successfully enqueued recipient
   * so the caller can schedule a delayed receipt-check job per-token.
   */
  async sendToTokens(
    tokens: string[],
    title: string,
    body: string,
    data?: Record<string, string>,
  ): Promise<SentPushReceipt[]> {
    const validTokens = tokens.filter((token) => {
      if (Expo.isExpoPushToken(token)) return true;
      this.logger.warn(`Invalid Expo push token — skipping: ${String(token)}`);
      return false;
    });
    if (validTokens.length === 0) return [];

    // A single message with an array `to` is Expo's documented way to send
    // identical content to multiple devices — tickets come back in the same
    // order as `validTokens`.
    const message: ExpoPushMessage = {
      to: validTokens,
      title,
      body,
      sound: 'default',
      ...(data && { data }),
    };

    const sent: SentPushReceipt[] = [];
    try {
      const chunks = this.expo.chunkPushNotifications([message]);
      let cursor = 0;
      for (const chunk of chunks) {
        const tickets: ExpoPushTicket[] = await this.expo.sendPushNotificationsAsync(chunk);
        for (const ticket of tickets) {
          const token = validTokens[cursor++];
          if (ticket.status === 'error') {
            this.logger.warn(`Expo push error: ${ticket.message} (${ticket.details?.error ?? 'unknown'})`);
            if (ticket.details?.error === 'DeviceNotRegistered') {
              await this.clearStaleToken(token);
            }
          } else {
            sent.push({ receiptId: ticket.id, token });
          }
        }
      }
    } catch (err: unknown) {
      this.logger.error(
        `Failed to send Expo push notification: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    return sent;
  }

  /**
   * Polls Expo's receipt API for previously sent notifications.
   * Should be called ~15 minutes after sending to catch delayed delivery failures
   * (e.g. DeviceNotRegistered) that don't surface in the initial ticket response.
   */
  async checkReceipts(entries: SentPushReceipt[]): Promise<void> {
    if (entries.length === 0) return;
    try {
      const receiptIds = entries.map((entry) => entry.receiptId);
      const chunks = this.expo.chunkPushNotificationReceiptIds(receiptIds);
      for (const chunk of chunks) {
        const receipts = await this.expo.getPushNotificationReceiptsAsync(chunk);
        for (const [receiptId, receipt] of Object.entries(receipts)) {
          if (receipt.status === 'error') {
            this.logger.warn(
              `Expo receipt error: ${receipt.message} (${receipt.details?.error ?? 'unknown'})`,
            );
            if (receipt.details?.error === 'DeviceNotRegistered') {
              const match = entries.find((entry) => entry.receiptId === receiptId);
              if (match) await this.clearStaleToken(match.token);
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
        { fcmTokens: token },
        { $pull: { fcmTokens: token } },
      );
      this.logger.log(`Cleared stale FCM token: ${token}`);
    } catch (err: unknown) {
      this.logger.warn(
        `Failed to clear stale token: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
}
