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

  async sendToToken(
    token: string,
    title: string,
    body: string,
    data?: Record<string, string>,
  ): Promise<void> {
    if (!Expo.isExpoPushToken(token)) {
      this.logger.warn(`Invalid Expo push token — skipping: ${token}`);
      return;
    }

    const message: ExpoPushMessage = {
      to: token,
      title,
      body,
      sound: 'default',
      ...(data && { data }),
    };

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
          }
        }
      }
    } catch (err: unknown) {
      this.logger.error(
        `Failed to send Expo push notification: ${err instanceof Error ? err.message : String(err)}`,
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
