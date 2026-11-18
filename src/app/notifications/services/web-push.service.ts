import { BadRequestException, Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import * as webpush from 'web-push';
import {
  WebPushSubscription,
  WebPushSubscriptionDocument,
} from '../schemas/web-push-subscription.schema';

/** What the browser's push-sw.js receives and shows. */
export interface WebPushPayload {
  title: string;
  body: string;
  /** Path in the app to open on click, e.g. /payment-requests?sheet=<id>. */
  url: string;
  /** Same tag replaces an earlier notification instead of stacking. */
  tag?: string;
}

export interface WebPushSubscriptionInput {
  endpoint: string;
  keys: { p256dh: string; auth: string };
}

/**
 * The browsers' push services. The server POSTs to a subscription's endpoint,
 * so only these hosts are accepted: anything else could point it at an
 * internal address.
 */
const PUSH_SERVICE_HOSTS = [
  /^fcm\.googleapis\.com$/, // Chrome, Edge (Chromium), Opera, Brave
  /^updates\.push\.services\.mozilla\.com$/, // Firefox
  /^web\.push\.apple\.com$/, // Safari
  /(^|\.)push\.apple\.com$/,
  /(^|\.)notify\.windows\.com$/, // legacy Edge
];

export function isPushServiceEndpoint(endpoint: string): boolean {
  try {
    const url = new URL(endpoint);
    return url.protocol === 'https:' && PUSH_SERVICE_HOSTS.some((re) => re.test(url.hostname));
  } catch {
    return false;
  }
}

/** A push is only worth delivering for a while; after that, drop it. */
const TTL_SECONDS = 24 * 60 * 60;

/**
 * Web Push (VAPID) for the web apps, used when the person has no BridgePay tab
 * open (NotificationProcessor checks the socket first). Off, with a log line,
 * until VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY and VAPID_SUBJECT are set.
 * Generate keys with: npx web-push generate-vapid-keys
 */
@Injectable()
export class WebPushService implements OnModuleInit {
  private readonly logger = new Logger(WebPushService.name);
  private publicKey: string | null = null;

  constructor(
    private readonly configService: ConfigService,
    @InjectModel(WebPushSubscription.name)
    private readonly subscriptionModel: Model<WebPushSubscriptionDocument>,
  ) {}

  onModuleInit() {
    const publicKey = this.configService.get<string>('VAPID_PUBLIC_KEY');
    const privateKey = this.configService.get<string>('VAPID_PRIVATE_KEY');
    const subject = this.configService.get<string>('VAPID_SUBJECT');
    if (!publicKey || !privateKey || !subject) {
      this.logger.warn(
        'Web Push is off: set VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY and VAPID_SUBJECT to enable it.',
      );
      return;
    }
    try {
      webpush.setVapidDetails(subject, publicKey, privateKey);
      this.publicKey = publicKey;
      this.logger.log('Web Push is on');
    } catch (err: unknown) {
      this.logger.error(`Web Push is off: invalid VAPID settings (${String(err)})`);
    }
  }

  get enabled(): boolean {
    return this.publicKey !== null;
  }

  /** The key browsers subscribe with, or null when Web Push is off. */
  getPublicKey(): string | null {
    return this.publicKey;
  }

  /** Save (or move to this owner) one browser's subscription. */
  async subscribe(
    ownerId: string,
    ownerType: 'user' | 'assistant',
    sub: WebPushSubscriptionInput,
    userAgent?: string,
  ): Promise<void> {
    if (!isPushServiceEndpoint(sub.endpoint)) {
      throw new BadRequestException('Unsupported push service.');
    }
    await this.subscriptionModel.updateOne(
      { endpoint: sub.endpoint },
      {
        $set: {
          owner_id: ownerId,
          owner_type: ownerType,
          p256dh: sub.keys.p256dh,
          auth: sub.keys.auth,
          user_agent: userAgent?.slice(0, 300),
        },
      },
      { upsert: true },
    );
  }

  /** Remove one browser's subscription (sign-out, or notifications turned off). */
  async unsubscribe(ownerId: string, endpoint: string): Promise<void> {
    await this.subscriptionModel.deleteOne({ owner_id: ownerId, endpoint });
  }

  /**
   * Send to every browser this person subscribed. Subscriptions the push
   * service reports gone (404/410) are deleted. Never throws.
   */
  async sendToOwner(ownerId: string, payload: WebPushPayload): Promise<number> {
    if (!this.enabled) return 0;
    const subs = await this.subscriptionModel.find({ owner_id: ownerId }).lean();
    if (subs.length === 0) return 0;

    const body = JSON.stringify(payload);
    let delivered = 0;
    await Promise.all(
      subs.map(async (sub) => {
        try {
          await webpush.sendNotification(
            { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
            body,
            { TTL: TTL_SECONDS, urgency: 'high' },
          );
          delivered += 1;
          void this.subscriptionModel
            .updateOne({ _id: sub._id }, { $set: { last_success_at: new Date() } })
            .exec()
            .catch(() => undefined);
        } catch (err: unknown) {
          const status = (err as { statusCode?: number }).statusCode;
          if (status === 404 || status === 410) {
            await this.subscriptionModel.deleteOne({ _id: sub._id }).catch(() => undefined);
            this.logger.debug(`Removed an expired web push subscription for ${ownerId}`);
          } else {
            this.logger.warn(
              `Web push to ${ownerId} failed (${status ?? 'no status'}): ${err instanceof Error ? err.message : String(err)}`,
            );
          }
        }
      }),
    );
    return delivered;
  }
}
