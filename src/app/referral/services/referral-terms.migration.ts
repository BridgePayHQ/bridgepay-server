import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import {
  Referral,
  ReferralDocument,
  ReferralStatus,
} from '../schemas/referral.schema';
import { referralDates } from '../referral-terms';

/**
 * Moves every started referral onto the current terms (referral-terms.ts):
 * step-down 6 months and end 12 months after it started, with the status to
 * match. Runs on start-up; a referral already on these dates is left alone,
 * so running it again changes nothing.
 */
@Injectable()
export class ReferralTermsMigration implements OnModuleInit {
  private readonly logger = new Logger(ReferralTermsMigration.name);

  constructor(
    @InjectModel(Referral.name)
    private readonly referralModel: Model<ReferralDocument>,
  ) {}

  async onModuleInit(): Promise<void> {
    try {
      const moved = await this.run();
      if (moved > 0) {
        this.logger.log(`Moved ${moved} referral(s) onto the current terms`);
      }
    } catch (err) {
      this.logger.error('Referral terms migration failed', err);
    }
  }

  async run(now: Date = new Date()): Promise<number> {
    const started = await this.referralModel
      .find({ activated_at: { $ne: null } })
      .select('activated_at step_down_at expires_at status')
      .lean();
    let moved = 0;
    for (const r of started) {
      if (!r.activated_at) continue;
      const dates = referralDates(new Date(r.activated_at));
      const status =
        now >= dates.expires_at
          ? ReferralStatus.EXPIRED
          : now >= dates.step_down_at
            ? ReferralStatus.STEPPED_DOWN
            : ReferralStatus.ACTIVE;
      const same =
        r.step_down_at?.getTime() === dates.step_down_at.getTime() &&
        r.expires_at?.getTime() === dates.expires_at.getTime() &&
        r.status === status;
      if (same) continue;
      await this.referralModel.updateOne(
        { _id: r._id },
        { $set: { ...dates, status } },
      );
      moved++;
    }
    return moved;
  }
}
