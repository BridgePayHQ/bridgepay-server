import * as moment from 'moment';
import { formatKobo, koboToNaira } from '@common/utils/money.util';
import { BadRequestException, Injectable, OnModuleInit, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { CacheService } from '../../../../common/redis/cache.service';
import { Tier, TierAccountType, TierLevel } from '../schemas/tier.schema';
import { DEFAULT_TIERS, NO_BALANCE_CAP_KOBO } from './tier.defaults';
import { PricingService } from '@app/pricing/pricing.service';
import type { LimitTier } from '@app/pricing/pricing-schedule';

/** Which entry of the schedule's transfer_limits each tier level reads. */
const LIMIT_KEY: Record<number, LimitTier> = {
  [TierLevel.TIER_0]: 'tier_0',
  [TierLevel.TIER_1]: 'tier_1',
  [TierLevel.TIER_2]: 'tier_2',
  [TierLevel.TIER_3]: 'tier_3',
  [TierLevel.BUSINESS_1]: 'business_1',
  [TierLevel.BUSINESS_2]: 'business_2',
  [TierLevel.BUSINESS_3]: 'business_3',
};
import { Transaction, TransactionDocument, TransactionMode, SAVINGS_TRANSACTION_TYPES } from '@app/transactions/schemas/transaction.schema';
import { TransactionStatus } from '@common/schemas/status.schema';
import { AccountType } from '../../../users/schemas/user.schema';
import { CustomException } from '@common/exceptions/custom.exception';
import { ErrorCodes } from '@common/exceptions/error-codes.enum';

interface ITierLimits {
  daily_limit: number;
  max_balance: number;
  single_limit: number;
  card_limit_per_day_usd: number;
  card_limit_per_month_usd: number;
  card_balance_limit_usd: number;
}

interface ITierRequirement {
  label: string;
  is_met?: boolean;
}

interface LeanTier {
  level: number;
  name: string;
  description: string;
  account_type: TierAccountType;
  is_active: boolean;
  limits: ITierLimits;
  requirements: ITierRequirement[];
}

interface IUserKYCFields {
  identity_number?: string;
  phone?: { phone_number?: string };
  dob?: string;
  address?: { street?: string; city?: string; state?: string; country?: string };
  account_type?: string;
}

interface IKYCDocumentLean {
  type: string;
  status: string;
  files?: Record<string, any>[];
}

export interface IFormattedTier {
  level: number;
  name: string;
  description: string;
  account_type: TierAccountType;
  is_active: boolean;
  limits: {
    maximum_account_limit: string;
    maximum_transaction_limit: string;
    maximum_daily_transaction_limit: string;
    card_limit_per_day: string;
    card_limit_per_month: string;
    card_balance_limit: string;
  };
  requirements: Array<{
    label: string;
    is_met: boolean;
  }>;
}

interface IStaticTier {
  level: number;
  name: string;
  description: string;
  account_type: TierAccountType;
  is_active: boolean;
  limits: {
    maximum_account_limit: string;
    maximum_transaction_limit: string;
    maximum_daily_transaction_limit: string;
    card_limit_per_day: string;
    card_limit_per_month: string;
    card_balance_limit: string;
  };
  requirements: Array<{
    label: string;
  }>;
}

@Injectable()
export class TierService implements OnModuleInit {
  private readonly logger = new Logger(TierService.name);
  private readonly CACHE_KEY = 'kyc:tiers:user:v4';

  constructor(
    @InjectModel(Tier.name) private readonly tierModel: Model<Tier>,
    @InjectModel(Transaction.name) private readonly transactionModel: Model<TransactionDocument>,
    private readonly cacheService: CacheService,
    private readonly pricingService: PricingService,
  ) {}

  /**
   * The tier with the transfer limits in force: those of the approved
   * pricing schedule (the tier record's own limits only seed it). Card
   * limits stay on the tier record.
   */
  private withLiveLimits<T extends { level: number; limits: ITierLimits }>(tier: T): T {
    const key = LIMIT_KEY[tier.level];
    if (!key) return tier;
    const live = this.pricingService.current().schedule.transfer_limits[key];
    tier.limits = {
      ...tier.limits,
      single_limit: live.single_kobo,
      daily_limit: live.daily_kobo,
      max_balance: live.max_balance_kobo ?? NO_BALANCE_CAP_KOBO,
    };
    return tier;
  }

  async onModuleInit() {
    await this.syncTiers();
  }

  /**
   * Sync default tiers from code to database.
   * Ensures new fields (like card limits) are added to existing tiers.
   */
  async syncTiers() {
    this.logger.log('Syncing tiers...');
    for (const defaultTier of DEFAULT_TIERS) {
      const existing = await this.tierModel.findOne({
        level: defaultTier.level,
      });

      if (!existing) {
        await this.tierModel.create(defaultTier);
        this.logger.log(`Tier Level ${defaultTier.level} created.`);
      } else {
        // Default values take precedence; existing fields not in defaults are preserved
        const updatedLimits = { ...existing.limits, ...defaultTier.limits };
        await this.tierModel.updateOne(
          { level: defaultTier.level },
          {
            $set: {
              name: defaultTier.name,
              limits: updatedLimits,
              requirements: defaultTier.requirements,
              description: defaultTier.description,
              account_type: defaultTier.account_type,
            },
            $unset: { required_documents: 1 },
          },
        );
      }
    }
    // Invalidate cache after sync
    await this.cacheService.del(this.CACHE_KEY);
    this.logger.log('Tiers synced successfully.');
  }

  async createTier(data: Partial<Tier>): Promise<Tier> {
    const tier = await this.tierModel.create(data);
    await this.cacheService.del(this.CACHE_KEY);
    return tier;
  }

  async updateTier(
    level: TierLevel,
    data: Partial<Tier>,
    adminId?: string,
  ): Promise<Tier | null> {
    // Transfer limits are part of the pricing schedule, changed only by a
    // proposal and a second Super Admin's approval (Pricing page).
    if (data.limits) {
      throw new BadRequestException(
        'Transfer limits are changed on the Pricing page, where a second Super Admin approves them.',
      );
    }
    const update: Record<string, unknown> = { ...data };
    
    // Safely handle nested limits
    if (data.limits) {
      delete update.limits; // remove the full replacement object
      for (const [key, value] of Object.entries(data.limits)) {
        update[`limits.${key}`] = value;
      }
    }

    if (adminId) {
      update.meta = {
        updatedBy: adminId,
        updatedAt: moment.utc().toDate(),
      };
    }

    const tier = await this.tierModel.findOneAndUpdate({ level }, { $set: update }, {
      new: true,
    });
    await this.cacheService.del(this.CACHE_KEY);
    return tier;
  }

  async getTier(level: TierLevel): Promise<Tier | null> {
    const tier = await this.tierModel
      .findOne({ level, is_active: true })
      .lean<LeanTier>();
    return tier ? (this.withLiveLimits(tier) as unknown as Tier) : null;
  }

  /**
   * The error for a payment over the customer's tier limit (code
   * TIER_LIMIT_EXCEEDED). `details.next_tier` is the tier to upgrade to, so
   * the apps can open its document upload straight from the error; null
   * when there is no higher tier for this kind of account.
   */
  async limitExceeded(
    userTier: number,
    reason: string,
    limit: 'single' | 'daily',
    status = 403,
  ): Promise<CustomException> {
    const current = await this.tierModel
      .findOne({ level: userTier })
      .select('account_type')
      .lean<{ account_type?: TierAccountType }>();
    const next = await this.tierModel
      .findOne({
        level: { $gt: userTier },
        is_active: true,
        ...(current?.account_type ? { account_type: current.account_type } : {}),
      })
      .sort({ level: 1 })
      .select('level')
      .lean<{ level: number }>();
    return new CustomException(reason, status, ErrorCodes.TIER_LIMIT_EXCEEDED, {
      limit,
      current_tier: userTier,
      next_tier: next?.level ?? null,
    });
  }

  async getAllTiers(): Promise<Tier[]> {
    const tiers = await this.tierModel
      .find({ is_active: true })
      .sort({ level: 1 })
      .lean<LeanTier[]>();
    return tiers.map((t) => this.withLiveLimits(t)) as unknown as Tier[];
  }

  async getAllTiersForUser(
    user: any,
    documents: any[],
  ): Promise<IFormattedTier[]> {
    const u = user as IUserKYCFields;
    const docs = documents as IKYCDocumentLean[];

    // The records change rarely (cached); the limits come from the pricing
    // schedule in force, applied on every call so an approval shows at once.
    const records = await this.cacheService.wrap<LeanTier[]>(
      this.CACHE_KEY,
      async () =>
        await this.tierModel
          .find({ is_active: true })
          .sort({ level: 1 })
          .select('-meta -required_documents -__v -createdAt -updatedAt')
          .lean()
          .exec(),
      3600,
    );

    const formatter = new Intl.NumberFormat('en-NG');
    const usdFormatter = new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency: 'USD',
      minimumFractionDigits: 0,
    });
    const staticTiers: IStaticTier[] = records
      .map((record) => this.withLiveLimits({ ...record }))
      .map((tier) => ({
        level: tier.level,
        name: tier.name,
        description: tier.description,
        account_type: tier.account_type,
        is_active: tier.is_active,
        limits: {
          maximum_account_limit:
            tier.limits.max_balance >= NO_BALANCE_CAP_KOBO
              ? 'Unlimited'
              : `₦${formatter.format(tier.limits.max_balance / 100)}`,
          maximum_transaction_limit: `₦${formatter.format(tier.limits.single_limit / 100)}`,
          maximum_daily_transaction_limit:
            tier.limits.daily_limit >= NO_BALANCE_CAP_KOBO
              ? 'Unlimited'
              : `₦${formatter.format(tier.limits.daily_limit / 100)}`,
          card_limit_per_day: tier.level === 0 ? '-' : (tier.limits.card_limit_per_day_usd === 0 ? '$-' : usdFormatter.format(tier.limits.card_limit_per_day_usd)),
          card_limit_per_month: tier.level === 0 ? '-' : (tier.limits.card_limit_per_month_usd === 0 ? '$-' : usdFormatter.format(tier.limits.card_limit_per_month_usd)),
          card_balance_limit: tier.level === 0 ? '-' : (tier.limits.card_balance_limit_usd === 0 ? '$-' : usdFormatter.format(tier.limits.card_balance_limit_usd)),
        },
        requirements: tier.requirements.map((req) => ({
          label: req.label,
        })),
      }));

    const userAccountType =
      u.account_type === AccountType.BUSINESS
        ? TierAccountType.BUSINESS
        : TierAccountType.INDIVIDUAL;

    // Filter to only the tiers that match the user's account type
    const relevantTiers = staticTiers.filter((t) => t.account_type === userAccountType);

    // Map user-specific completion status (is_met)
    return relevantTiers.map((tier) => {
      const requirements = tier.requirements.map((req) => ({
        label: req.label,
        is_met: this.checkRequirementMet(req.label, u, docs),
      }));

      const allMet = requirements.every((r) => r.is_met);

      return {
        level: tier.level,
        name: tier.name,
        description: tier.description,
        account_type: tier.account_type,
        is_active: allMet,
        limits: tier.limits,
        requirements,
      };
    });
  }

  private checkRequirementMet(
    label: string,
    user: IUserKYCFields,
    documents: IKYCDocumentLean[],
  ): boolean {
    const l = label.toLowerCase();
    const approved = (type: string) => documents.some(d => d.type === type && d.status === 'APPROVED');
    const GOV_ID_TYPES = ['PASSPORT', 'DRIVERS_LICENSE', 'VOTERS_CARD', 'NIN'];

    // Tier 0
    if (l.includes('basic requirement') || l.includes('basic registration')) return true;

    // Tier 1 / Tier 3 — profile fields (auto-populated from BVN/NIN at registration)
    if (l.includes('bvn/nin') || l.includes('bvn or nin')) return !!user.identity_number;
    if (l.includes('phone number')) return !!(user.phone?.phone_number);
    if (l.includes('date of birth')) return !!user.dob;
    if (l.includes('home address')) return !!(user.address?.street && user.address?.city && user.address?.state) || approved('HOME_ADDRESS');

    // Tier 2 — both identities submitted as KYC documents
    if (l.includes('bvn and nin')) return !!user.identity_number;

    // Tier 2 — government-issued ID document (any approved type counts)
    if (l.includes('upload id') || (l.includes('valid') && l.includes('id') && l.includes('govt'))) {
      return documents.some(d => GOV_ID_TYPES.includes(d.type) && d.status === 'APPROVED');
    }

    // Tier 2 — proof of address (personal), whatever kind of document it is
    if (l.includes('proof of address') && !l.includes('tenancy')) return approved('UTILITY_BILL');

    // Tier 3 — facial photo: an approved selfie, or (sent before the selfie
    // was its own upload) an approved ID document carrying a second file.
    if (l.includes('facial verification') || (l.includes('photo') && !l.includes('passport'))) {
      return (
        approved('SELFIE') ||
        documents.some(
          d => GOV_ID_TYPES.includes(d.type) && d.status === 'APPROVED' && (d.files?.length ?? 0) >= 2,
        )
      );
    }

    // Tier 3 — social media
    if (l.includes('social media')) return approved('SOCIAL_MEDIA_PROFILE');

    // No longer asked for (Tier 3 before the PRD's table); kept for old records.
    if (l.includes('enhanced due diligence')) return approved('ENHANCED_DUE_DILIGENCE');
    if (l.includes('proof of funds')) return approved('PROOF_OF_FUNDS');

    // Business — Level 1
    if (l.includes('business information')) return true; // Could require a specific doc if needed
    if (l.includes('valid id') && !l.includes('govt')) {
      return documents.some(d => GOV_ID_TYPES.includes(d.type) && d.status === 'APPROVED');
    }
    if (l === 'bvn') return !!user.identity_number;
    if (l.includes('proof of address') && l.includes('utility')) return approved('UTILITY_BILL') || approved('UTILITY_BILL_BUSINESS');

    // Business — Level 2
    if (l.includes('business registration')) return approved('BUSINESS_REGISTRATION');
    if (l.includes('tin')) return approved('TIN');
    if (l.includes('two recent passport') || l.includes('passport photograph')) {
      const passportDocs = documents.filter(d => d.type === 'PASSPORT' && d.status === 'APPROVED');
      return passportDocs.length >= 2 || (passportDocs.length === 1 && (passportDocs[0].files?.length ?? 0) >= 2);
    }
    if (l.includes('all level 1')) return true;

    // Business — Level 3
    if (l.includes('cac certificate')) return approved('CAC_CERTIFICATE');
    if (l.includes('memorandum')) return approved('MEMORANDUM_AND_ARTICLES');
    if (l.includes('board resolution')) return approved('BOARD_RESOLUTION');
    if (l.includes("director")) return approved('DIRECTORS_ID');
    if (l.includes('reference letter')) return approved('REFERENCE_LETTER');
    if (l.includes('all level 1 & 2')) return true;

    return false;
  }

  /**
   * Check if a proposed transaction amount is within user's tier limits.
   */
  async checkTransactionLimit(userTier: number, amountKobo: number): Promise<{ allowed: boolean; reason?: string }> {
    const tier = await this.getTier(userTier);
    if (!tier) return { allowed: false, reason: 'Invalid tier configuration.' };

    if (amountKobo > tier.limits.single_limit) {
      return {
        allowed: false,
        reason: `Amount exceeds single transaction limit of ₦${formatKobo(tier.limits.single_limit)}`,
      };
    }

    return { allowed: true };
  }

  /**
   * Check if adding amountKobo would exceed the user's daily transfer limit.
   * daily_limit = 0 means unlimited.
   */
  async checkDailyVolume(
    userId: string,
    amountKobo: number,
    userTier: number,
  ): Promise<{ allowed: boolean; reason?: string }> {
    const tier = await this.getTier(userTier);
    if (!tier) return { allowed: false, reason: 'Invalid tier configuration.' };

    const dailyLimit = tier.limits.daily_limit ?? 0;
    if (dailyLimit === 0) return { allowed: true };

    const startOfDay = moment.utc().toDate();
    startOfDay.setUTCHours(0, 0, 0, 0);

    const [result] = await this.transactionModel.aggregate<{ total: number }>([
      {
        $match: {
          user_id: userId,
          mode: TransactionMode.DEBIT,
          // Moving money into savings never uses up the transfer limit.
          type: { $nin: SAVINGS_TRANSACTION_TYPES },
          status: { $in: [TransactionStatus.COMPLETED, TransactionStatus.PROCESSING, TransactionStatus.PENDING] },
          created_at: { $gte: startOfDay },
        },
      },
      { $group: { _id: null, total: { $sum: '$amount' } } },
    ]);

    const dailyTotal = result?.total ?? 0;
    if (dailyTotal + amountKobo > dailyLimit) {
      const limitNaira = koboToNaira(dailyLimit);
      const usedNaira = koboToNaira(dailyTotal);
      return {
        allowed: false,
        reason: `Daily transfer limit of ₦${limitNaira.toLocaleString()} reached (₦${usedNaira.toLocaleString()} used today). Upgrade your KYC tier to continue.`,
      };
    }

    return { allowed: true };
  }

}
