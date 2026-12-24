import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import {
  ReferralClick,
  ReferralClickDocument,
} from '../schemas/referral-click.schema';
import {
  cleanCode,
  storeUrl,
  type InvitePlatform,
  type ReferralApp,
} from '../referral-link';
import { ReferralService } from './referral.service';

/** How long after the click an iPhone's first launch can still claim it. */
export const CLAIM_WINDOW_MS = 2 * 60 * 60 * 1000;

/**
 * Referral links opened on a phone: noted, then sent to the store (see
 * referral-link.ts), so the app can find its code after the install.
 */
@Injectable()
export class ReferralInviteService {
  private readonly logger = new Logger(ReferralInviteService.name);

  constructor(
    @InjectModel(ReferralClick.name)
    private readonly clickModel: Model<ReferralClickDocument>,
    private readonly referrals: ReferralService,
  ) {}

  /**
   * Where the link should go. A real code on a phone is noted (an iPhone
   * claims it later by IP); an unknown code still goes to the store, without
   * a code, so a mistyped link never leaves anyone stuck.
   */
  async follow(
    rawCode: string,
    app: ReferralApp,
    platform: InvitePlatform,
    ip: string,
  ): Promise<string> {
    const code = cleanCode(rawCode);
    const owner = code ? await this.referrals.resolveCode(code) : null;
    if (!code || !owner) {
      // No code to carry: the store page, or the web sign-up.
      return storeUrl(app, platform, null);
    }
    if (platform !== 'other' && ip) {
      try {
        await this.clickModel.create({ code, app, platform, ip });
      } catch (err) {
        // Never block the redirect on bookkeeping.
        this.logger.warn(
          `Referral click not recorded for ${code}: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
    return storeUrl(app, platform, code);
  }

  /**
   * An iPhone app's first launch: the code from the newest unclaimed link
   * opened on an iPhone from this IP address, for this app, within the last
   * two hours. Claimed once, so the same click never fills two sign-ups.
   */
  async claim(app: ReferralApp, ip: string): Promise<string | null> {
    if (!ip) return null;
    const click = await this.clickModel.findOneAndUpdate(
      {
        ip,
        app,
        platform: 'ios',
        claimed_at: null,
        created_at: { $gte: new Date(Date.now() - CLAIM_WINDOW_MS) },
      },
      { $set: { claimed_at: new Date() } },
      { sort: { created_at: -1 }, new: true },
    );
    return click?.code ?? null;
  }
}
