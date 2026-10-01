import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { loadExpoServerSdk } from '@common/utils/load-expo-sdk';
import { Merchant, MerchantDocument } from '../schemas/merchant.schema';
import {
  MerchantUser,
  MerchantUserDocument,
} from '../schemas/merchant-user.schema';

/** A push token on a phone, as the merchant app registers it. */
const MAX_TOKENS_PER_STAFF = 10;

export interface MerchantPushInput {
  merchantId: string;
  /** One staff member (a personal notice), or the whole team when absent. */
  staffId?: string | null;
  title: string;
  body: string;
  /** Personal security notices ignore the organisation's push setting. */
  alwaysSend?: boolean;
  data?: Record<string, string>;
}

/**
 * Push notifications to merchant staff phones, through Expo's push service.
 * Phones register their Expo push token after signing in and remove it on
 * sign-out. A token Expo reports as no longer registered is dropped.
 * Never throws: a push that fails must not fail what it announces.
 */
@Injectable()
export class MerchantPushService {
  private readonly logger = new Logger(MerchantPushService.name);
  private readonly expoSdk = loadExpoServerSdk();
  private readonly expo = this.expoSdk.then(({ Expo }) => new Expo());

  constructor(
    @InjectModel(Merchant.name)
    private readonly merchantModel: Model<MerchantDocument>,
    @InjectModel(MerchantUser.name)
    private readonly merchantUserModel: Model<MerchantUserDocument>,
  ) {}

  // ─── Tokens ───────────────────────────────────────────────────────────────

  /**
   * Remembers a phone for this staff member. A phone belongs to one person
   * at a time, so the token is taken off anyone else who had it.
   */
  async registerToken(staffId: string, token: string): Promise<void> {
    const { Expo } = await this.expoSdk;
    if (!Expo.isExpoPushToken(token)) {
      this.logger.warn(`Ignoring an invalid Expo push token for ${staffId}`);
      return;
    }
    await this.merchantUserModel.updateMany(
      { _id: { $ne: staffId }, push_tokens: token },
      { $pull: { push_tokens: token } },
    );
    await this.merchantUserModel.updateOne(
      { _id: staffId },
      {
        $push: {
          push_tokens: { $each: [token], $slice: -MAX_TOKENS_PER_STAFF },
        },
      },
    );
    // $push can repeat a token already there; keep each one once.
    const staff = await this.merchantUserModel
      .findById(staffId)
      .select('push_tokens')
      .lean();
    const unique = [...new Set(staff?.push_tokens ?? [])];
    if (unique.length !== (staff?.push_tokens ?? []).length) {
      await this.merchantUserModel.updateOne(
        { _id: staffId },
        { $set: { push_tokens: unique } },
      );
    }
  }

  async removeToken(staffId: string, token: string): Promise<void> {
    await this.merchantUserModel.updateOne(
      { _id: staffId },
      { $pull: { push_tokens: token } },
    );
  }

  // ─── Sending ──────────────────────────────────────────────────────────────

  async send(input: MerchantPushInput): Promise<void> {
    try {
      if (!input.alwaysSend) {
        const merchant = await this.merchantModel
          .findById(input.merchantId)
          .select('push_notifications')
          .lean();
        // The organisation's "Push notifications" setting (default on).
        if (merchant?.push_notifications === false) return;
      }
      const staff = await this.merchantUserModel
        .find({
          merchant_id: input.merchantId,
          is_deactivated: false,
          ...(input.staffId ? { _id: input.staffId } : {}),
          'push_tokens.0': { $exists: true },
        })
        .select('push_tokens')
        .lean();
      const tokens = [...new Set(staff.flatMap((s) => s.push_tokens ?? []))];
      if (tokens.length === 0) return;
      await this.deliver(tokens, input);
    } catch (err) {
      this.logger.error(
        `Push "${input.title}" for merchant ${input.merchantId} failed`,
        err,
      );
    }
  }

  private async deliver(
    tokens: string[],
    input: MerchantPushInput,
  ): Promise<void> {
    const [{ Expo }, expo] = await Promise.all([this.expoSdk, this.expo]);
    const valid = tokens.filter((t) => Expo.isExpoPushToken(t));
    const messages = valid.map((to) => ({
      to,
      title: input.title,
      body: input.body,
      sound: 'default',
      channelId: 'default',
      priority: 'high' as const,
      data: { screen: 'notifications', ...(input.data ?? {}) },
    }));
    let cursor = 0;
    for (const chunk of expo.chunkPushNotifications(messages)) {
      const tickets = await expo.sendPushNotificationsAsync(chunk);
      for (const ticket of tickets) {
        const token = valid[cursor++];
        if (
          ticket.status === 'error' &&
          ticket.details?.error === 'DeviceNotRegistered'
        ) {
          await this.merchantUserModel.updateMany(
            { push_tokens: token },
            { $pull: { push_tokens: token } },
          );
        } else if (ticket.status === 'error') {
          this.logger.warn(`Expo push error: ${ticket.message}`);
        }
      }
    }
  }
}
