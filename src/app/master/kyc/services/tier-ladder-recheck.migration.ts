import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import type { PaginateModel } from 'mongoose';
import { CacheService } from '@common/redis/cache.service';
import { KYCDocument, VerificationStatus } from '../schemas/kyc-document.schema';
import { AccountType, User, UserDocument } from '../../../users/schemas/user.schema';
import { TierLevel } from '../schemas/tier.schema';
import { KYCService } from './kyc.service';

/** Bump to run the re-check again after another change to the rules. */
const MARKER = 'migration:kyc-tier-ladder:prd-2026-12';

/**
 * The personal tier ladder now follows the PRD's table: Tier 2 is a
 * government ID and a proof of address; Tier 3 adds a face photo and a
 * social media profile. Tiers are only worked out when a document is
 * reviewed, so this works them out once for every personal customer with an
 * approved document, after start-up and in the background.
 *
 * It only ever moves a customer up (as each upgrade does, they are told).
 * It runs once: a Redis marker records that it has, so restarts and other
 * instances skip it.
 */
@Injectable()
export class TierLadderRecheckMigration implements OnApplicationBootstrap {
  private readonly logger = new Logger(TierLadderRecheckMigration.name);

  constructor(
    @InjectModel(KYCDocument.name) private readonly documentModel: PaginateModel<KYCDocument>,
    @InjectModel(User.name) private readonly userModel: Model<UserDocument>,
    private readonly kycService: KYCService,
    private readonly cache: CacheService,
  ) {}

  onApplicationBootstrap(): void {
    void this.runOnce();
  }

  async runOnce(): Promise<number> {
    // Claimed with NX so only one instance runs it, and only once.
    let claimed: string | null;
    try {
      claimed = await this.cache.set(MARKER, new Date().toISOString(), 'EX', 365 * 24 * 60 * 60, 'NX');
    } catch (err) {
      this.logger.warn(`Tier re-check skipped: Redis unavailable (${String(err)})`);
      return 0;
    }
    if (claimed !== 'OK') return 0;

    try {
      const moved = await this.run();
      this.logger.log(`Tier re-check under the PRD ladder done: ${moved} customer(s) moved up`);
      return moved;
    } catch (err) {
      // Let a later start try again.
      await this.cache.del(MARKER).catch(() => undefined);
      this.logger.error('Tier re-check failed', err);
      return 0;
    }
  }

  /** Re-checks each personal customer below Tier 3 who has an approved document. */
  async run(): Promise<number> {
    const userIds = await this.documentModel.distinct<'user_id', string>('user_id', {
      status: VerificationStatus.APPROVED,
    });
    if (userIds.length === 0) return 0;

    const candidates = await this.userModel
      .find({
        _id: { $in: userIds },
        account_type: { $ne: AccountType.BUSINESS },
        tier: { $lt: TierLevel.TIER_3 },
      })
      .select('_id tier')
      .lean();

    let moved = 0;
    for (const user of candidates) {
      const id = user._id.toString();
      try {
        await this.kycService.evaluateUserTier(id, { onlyUpgrade: true });
        const after = await this.userModel.findById(id).select('tier').lean();
        if ((after?.tier ?? 0) > (user.tier ?? 0)) moved += 1;
      } catch (err) {
        this.logger.warn(`Tier re-check failed for ${id}: ${String(err)}`);
      }
    }
    return moved;
  }
}
