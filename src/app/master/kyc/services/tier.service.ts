import { Injectable, OnModuleInit, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, UpdateQuery } from 'mongoose';
import { CacheService } from '../../../../common/redis/cache.service';
import { Tier, TierLevel } from '../schemas/tier.schema';
import { DEFAULT_TIERS } from './tier.defaults';
import { Transaction, TransactionDocument, TransactionMode } from '@app/transactions/schemas/transaction.schema';
import { TransactionStatus } from '@common/schemas/status.schema';

interface ITierLimits {
  daily_limit: number;
  weekly_limit: number;
  monthly_limit: number;
  max_balance: number;
  single_limit: number;
  card_single_limit_usd: number;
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
  is_active: boolean;
  limits: ITierLimits;
  requirements: ITierRequirement[];
}

interface IUserKYCFields {
  identity_number?: string;
  phone?: { phone_number?: string };
  dob?: string;
  address?: { street?: string; city?: string; state?: string; country?: string };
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
  is_active: boolean;
  limits: {
    maximum_account_limit: string;
    maximum_transaction_limit: string;
    card_limit_per_transaction: string;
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
  is_active: boolean;
  limits: {
    maximum_account_limit: string;
    maximum_transaction_limit: string;
    card_limit_per_transaction: string;
    card_balance_limit: string;
  };
  requirements: Array<{
    label: string;
  }>;
}

@Injectable()
export class TierService implements OnModuleInit {
  private readonly logger = new Logger(TierService.name);
  private readonly CACHE_KEY = 'kyc:tiers:user:v3';

  constructor(
    @InjectModel(Tier.name) private readonly tierModel: Model<Tier>,
    @InjectModel(Transaction.name) private readonly transactionModel: Model<TransactionDocument>,
    private readonly cacheService: CacheService,
  ) {}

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
        // Always update missing limit fields and requirements
        const updatedLimits = { ...defaultTier.limits, ...existing.limits };
        await this.tierModel.updateOne(
          { level: defaultTier.level },
          {
            $set: {
              limits: updatedLimits,
              requirements: defaultTier.requirements,
              description: defaultTier.description,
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
    const update: UpdateQuery<Tier> = { ...data };
    if (adminId) {
      update.meta = {
        updatedBy: adminId,
        updatedAt: new Date(),
      };
    }

    const tier = await this.tierModel.findOneAndUpdate({ level }, update, {
      new: true,
    });
    await this.cacheService.del(this.CACHE_KEY);
    return tier;
  }

  async getTier(level: TierLevel): Promise<Tier | null> {
    return this.tierModel.findOne({ level, is_active: true });
  }

  async getAllTiers(): Promise<Tier[]> {
    return this.tierModel.find({ is_active: true }).sort({ level: 1 });
  }

  async getAllTiersForUser(
    user: any,
    documents: any[],
  ): Promise<IFormattedTier[]> {
    const u = user as IUserKYCFields;
    const docs = documents as IKYCDocumentLean[];

    const staticTiers = await this.cacheService.wrap<IStaticTier[]>(
      this.CACHE_KEY,
      async () => {
        const tiers = (await this.tierModel
          .find({ is_active: true })
          .sort({ level: 1 })
          .select('-meta -required_documents -__v -createdAt -updatedAt')
          .lean()
          .exec()) as unknown as LeanTier[];

        const formatter = new Intl.NumberFormat('en-NG');
        const usdFormatter = new Intl.NumberFormat('en-US', {
          style: 'currency',
          currency: 'USD',
          minimumFractionDigits: 0,
        });

        return tiers.map((tier) => ({
          level: tier.level,
          name: tier.name,
          description: tier.description,
          is_active: tier.is_active,
          limits: {
            maximum_account_limit:
              tier.limits.max_balance > 100000000000
                ? 'Unlimited'
                : `₦${formatter.format(tier.limits.max_balance / 100)}`,
            maximum_transaction_limit: `₦${formatter.format(tier.limits.daily_limit / 100)}`,
            card_limit_per_transaction: usdFormatter.format(
              tier.limits.card_single_limit_usd,
            ),
            card_balance_limit: usdFormatter.format(
              tier.limits.card_balance_limit_usd,
            ),
          },
          requirements: tier.requirements.map((req) => ({
            label: req.label,
          })),
        }));
      },
      3600,
    );

    // Map user-specific completion status (is_met)
    return staticTiers.map((tier) => {
      const requirements = tier.requirements.map((req) => ({
        label: req.label,
        is_met: this.checkRequirementMet(req.label, u, docs),
      }));

      const allMet = requirements.every((r) => r.is_met);

      return {
        level: tier.level,
        name: tier.name,
        description: tier.description,
        is_active: allMet, // Now active only if all requirements are met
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
    if (l.includes('basic registration')) return true;

    // Tier 1 / Tier 3 — profile fields (auto-populated from BVN/NIN at registration)
    if (l.includes('bvn or nin')) return !!user.identity_number;
    if (l.includes('phone number')) return !!(user.phone?.phone_number);
    if (l.includes('date of birth')) return !!user.dob;
    if (l.includes('home address')) return !!(user.address?.street && user.address?.city && user.address?.state);

    // Tier 2 — both identities submitted as KYC documents
    if (l.includes('bvn and nin')) return approved('BVN') && approved('NIN');

    // Tier 2 — government-issued ID document (any approved type counts)
    if (l.includes('upload id')) {
      return documents.some(d => GOV_ID_TYPES.includes(d.type) && d.status === 'APPROVED');
    }

    // Tier 2 — proof of address
    if (l.includes('proof of address')) return approved('UTILITY_BILL');

    // Tier 2 — photo (submitted as extra file alongside an approved identity doc)
    if (l === 'photo') {
      return documents.some(
        d => GOV_ID_TYPES.includes(d.type) && d.status === 'APPROVED' && (d.files?.length ?? 0) >= 2,
      );
    }

    // Business
    if (l.includes('cac certificate')) return approved('CAC_CERTIFICATE');
    if (l.includes('memorandum')) return approved('MEMORANDUM_AND_ARTICLES');
    if (l.includes("director")) return approved('DIRECTORS_ID');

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
        reason: `Amount exceeds single transaction limit of ₦${tier.limits.single_limit / 100}`,
      };
    }

    return { allowed: true };
  }

  /**
   * Check if adding amountKobo would exceed the user's weekly transfer limit.
   * weekly_limit = 0 means unlimited (Tier 3, Business).
   */
  async checkWeeklyVolume(
    userId: string,
    amountKobo: number,
    userTier: number,
  ): Promise<{ allowed: boolean; reason?: string }> {
    const tier = await this.getTier(userTier);
    if (!tier) return { allowed: false, reason: 'Invalid tier configuration.' };

    const weeklyLimit = tier.limits.weekly_limit ?? 0;
    if (weeklyLimit === 0) return { allowed: true };

    const now = new Date();
    const startOfWeek = new Date(now);
    const dayOfWeek = now.getUTCDay();
    // Align to Monday 00:00 UTC (ISO week start)
    const daysSinceMonday = (dayOfWeek + 6) % 7;
    startOfWeek.setUTCDate(now.getUTCDate() - daysSinceMonday);
    startOfWeek.setUTCHours(0, 0, 0, 0);

    const [result] = await this.transactionModel.aggregate<{ total: number }>([
      {
        $match: {
          user_id: userId,
          mode: TransactionMode.DEBIT,
          status: { $in: [TransactionStatus.COMPLETED, TransactionStatus.PROCESSING, TransactionStatus.PENDING] },
          created_at: { $gte: startOfWeek },
        },
      },
      { $group: { _id: null, total: { $sum: '$amount' } } },
    ]);

    const weeklyTotal = result?.total ?? 0;
    if (weeklyTotal + amountKobo > weeklyLimit) {
      const limitNaira = weeklyLimit / 100;
      const usedNaira = weeklyTotal / 100;
      return {
        allowed: false,
        reason: `Weekly transfer limit of ₦${limitNaira.toLocaleString()} reached (₦${usedNaira.toLocaleString()} used). Upgrade your KYC tier to continue.`,
      };
    }

    return { allowed: true };
  }
}
