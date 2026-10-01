import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { CustomException } from '@common/exceptions/custom.exception';
import { ErrorCodes } from '@common/exceptions/error-codes.enum';
import { TierService } from '../../master/kyc/services/tier.service';
import { TierLevel } from '../../master/kyc/schemas/tier.schema';
import { SafeHavenService } from '@common/http/safehaven/safehaven.service';
import { Merchant, MerchantDocument } from '../schemas/merchant.schema';
import { safeHavenLevel, stricter } from '../safehaven-kyc';
import {
  Withdrawal,
  WithdrawalDocument,
  WithdrawalKind,
  WithdrawalStatus,
} from '../schemas/withdrawal.schema';
import { isSafeHavenMocked } from '../safehaven-mock';

/** Nigeria is UTC+1 all year, so "today" is a fixed offset from UTC. */
const LAGOS_OFFSET_MS = 60 * 60 * 1_000;

/** A failed or reversed transfer was refunded, so it does not use up the day. */
const COUNTED_STATUSES = Object.values(WithdrawalStatus).filter(
  (s) => s !== WithdrawalStatus.FAILED && s !== WithdrawalStatus.REVERSED,
);

export interface TransferLimits {
  /** The organisation's KYC level at SafeHaven (1–3), or null if unknown. */
  kyc_level: number | null;
  /** The tier whose limits apply, e.g. "Business — Level 3 (Enterprise)". */
  tier_name: string;
  /** null = no cap. */
  single_limit_kobo: number | null;
  daily_limit_kobo: number | null;
  used_today_kobo: number;
  daily_remaining_kobo: number | null;
}

/** One business tier as the Account tiers page shows it. */
export interface AccountTierView {
  /** 1–3, matching SafeHaven's KYC level. */
  level: number;
  /** "Level 1" */
  title: string;
  /** "Starter", from the tier's name in brackets. */
  label: string | null;
  description: string;
  single_limit_kobo: number | null;
  daily_limit_kobo: number | null;
  /** null = no cap on what the account may hold. */
  max_balance_kobo: number | null;
  requirements: string[];
  is_current: boolean;
}

export interface AccountTiers {
  /** The organisation's KYC level at SafeHaven, or null when unknown (Level 1 applies). */
  current_level: number | null;
  used_today_kobo: number;
  daily_remaining_kobo: number | null;
  tiers: AccountTierView[];
}

/** Balances at or above this are "no limit" (the seeded tiers use 999,999,999.99). */
const NO_BALANCE_CAP_KOBO = 99_999_999_999;

export function startOfLagosDay(now: Date = new Date()): Date {
  const lagos = new Date(now.getTime() + LAGOS_OFFSET_MS);
  lagos.setUTCHours(0, 0, 0, 0);
  return new Date(lagos.getTime() - LAGOS_OFFSET_MS);
}

/** Monday 00:00 in Lagos: the start of the week the pricing tiers count. */
export function startOfLagosWeek(now: Date = new Date()): Date {
  const day = startOfLagosDay(now);
  const lagosWeekday = new Date(day.getTime() + LAGOS_OFFSET_MS).getUTCDay();
  const daysSinceMonday = (lagosWeekday + 6) % 7;
  return new Date(day.getTime() - daysSinceMonday * 24 * 60 * 60 * 1_000);
}

const naira = (kobo: number) => `₦${(kobo / 100).toLocaleString('en-NG')}`;

/** SafeHaven's KYC level → the business tier whose limits apply. */
const TIER_FOR_KYC: Record<number, TierLevel> = {
  1: TierLevel.BUSINESS_1,
  2: TierLevel.BUSINESS_2,
  3: TierLevel.BUSINESS_3,
};
/** How long a KYC level read from SafeHaven is trusted before re-reading. */
const KYC_LEVEL_TTL_MS = 24 * 60 * 60 * 1_000;

/**
 * Caps on what an organisation may send to other accounts, whatever its
 * type, following its KYC level at SafeHaven: level 1, 2 or 3 uses the
 * Business Level 1, 2 or 3 tier from the tiers collection, never above
 * what Safe Haven allows at that level (safehaven-kyc.ts: ₦10k/₦50k,
 * ₦100k/₦200k, ₦1M/₦10M per transfer/day). An unknown level uses Level 1,
 * the strictest.
 */
@Injectable()
export class MerchantTransferLimitsService {
  private readonly logger = new Logger(MerchantTransferLimitsService.name);

  constructor(
    @InjectModel(Withdrawal.name)
    private readonly withdrawalModel: Model<WithdrawalDocument>,
    @InjectModel(Merchant.name)
    private readonly merchantModel: Model<MerchantDocument>,
    private readonly tierService: TierService,
    private readonly safeHavenService: SafeHavenService,
    private readonly configService: ConfigService,
  ) {}

  /**
   * The organisation's KYC level at SafeHaven: cached for a day, otherwise
   * read by name enquiry on its own account. Null when it can't be known.
   */
  async kycLevel(
    merchantId: string,
    now: Date = new Date(),
  ): Promise<number | null> {
    const merchant = await this.merchantModel
      .findById(merchantId)
      .select('account_number safehaven_kyc_level kyc_level_checked_at')
      .lean();
    if (!merchant) return null;
    const cached = merchant.safehaven_kyc_level ?? null;
    const fresh =
      merchant.kyc_level_checked_at &&
      now.getTime() - new Date(merchant.kyc_level_checked_at).getTime() <
        KYC_LEVEL_TTL_MS;
    if (
      fresh ||
      !merchant.account_number ||
      isSafeHavenMocked(this.configService)
    ) {
      return cached;
    }
    try {
      const enquiry = (await this.safeHavenService.transfers().nameEnquiry({
        bankCode: this.configService.get<string>('SAFEHAVEN_BANK_CODE') ?? '',
        accountNumber: merchant.account_number,
      })) as { kycLevel?: string | number };
      const level = Number(enquiry.kycLevel);
      if (!Number.isInteger(level) || level < 1) return cached;
      await this.merchantModel.updateOne(
        { _id: merchantId },
        { $set: { safehaven_kyc_level: level, kyc_level_checked_at: now } },
      );
      return level;
    } catch (err) {
      this.logger.warn(
        `Couldn't read the KYC level for merchant ${merchantId}: ${err instanceof Error ? err.message : String(err)}`,
      );
      return cached;
    }
  }

  /**
   * All three business tiers with their limits and what each needs, and
   * which one this organisation is on (Level 1 while SafeHaven's level is
   * unknown, the strictest).
   */
  async tiers(
    merchantId: string,
    now: Date = new Date(),
  ): Promise<AccountTiers> {
    const limits = await this.get(merchantId, now);
    const effective = Math.min(Math.max(limits.kyc_level ?? 1, 1), 3);
    const tiers = await Promise.all(
      [1, 2, 3].map((level) => this.tierService.getTier(TIER_FOR_KYC[level])),
    );
    return {
      current_level: limits.kyc_level,
      used_today_kobo: limits.used_today_kobo,
      daily_remaining_kobo: limits.daily_remaining_kobo,
      tiers: tiers.flatMap((tier, i) => {
        if (!tier) return [];
        const level = i + 1;
        const label = /\(([^)]+)\)/.exec(tier.name)?.[1] ?? null;
        const balance = tier.limits.max_balance || null;
        const safeHaven = safeHavenLevel(level);
        return [
          {
            level,
            title: `Level ${level}`,
            label,
            description: tier.description,
            single_limit_kobo: stricter(
              tier.limits.single_limit || null,
              safeHaven.single_limit_kobo,
            ),
            daily_limit_kobo: stricter(
              tier.limits.daily_limit || null,
              safeHaven.daily_limit_kobo,
            ),
            max_balance_kobo:
              balance && balance < NO_BALANCE_CAP_KOBO ? balance : null,
            // What Safe Haven asks for at this level.
            requirements: safeHaven.requirements,
            is_current: level === effective,
          },
        ];
      }),
    };
  }

  async get(
    merchantId: string,
    now: Date = new Date(),
  ): Promise<TransferLimits> {
    const kycLevel = await this.kycLevel(merchantId, now);
    // Above 3 is still the top tier; unknown is the strictest.
    const tierLevel =
      TIER_FOR_KYC[Math.min(kycLevel ?? 1, 3)] ?? TierLevel.BUSINESS_1;
    const tier = await this.tierService.getTier(tierLevel);
    if (!tier) {
      // Fail closed: without a configured cap nothing goes out.
      throw new CustomException(
        'Transfer limits are not set up yet. Please contact BridgePay support.',
        HttpStatus.SERVICE_UNAVAILABLE,
        ErrorCodes.TIER_LIMIT_EXCEEDED,
      );
    }
    // 0 means "no cap", as it does for consumer tiers. Never more than
    // Safe Haven allows at this KYC level (safehaven-kyc.ts).
    const safeHaven = safeHavenLevel(kycLevel);
    const single = stricter(
      tier.limits.single_limit || null,
      safeHaven.single_limit_kobo,
    );
    const daily = stricter(
      tier.limits.daily_limit || null,
      safeHaven.daily_limit_kobo,
    );

    const [row] = await this.withdrawalModel.aggregate<{ total: number }>([
      {
        $match: {
          merchant_id: merchantId,
          // Transfers and settlement withdrawals alike: SafeHaven's daily
          // limit covers everything leaving the account.
          status: { $in: COUNTED_STATUSES },
          created_at: { $gte: startOfLagosDay(now) },
        },
      },
      { $group: { _id: null, total: { $sum: '$amount_kobo' } } },
    ]);
    const used = row?.total ?? 0;

    return {
      kyc_level: kycLevel,
      tier_name: tier.name,
      single_limit_kobo: single,
      daily_limit_kobo: daily,
      used_today_kobo: used,
      daily_remaining_kobo: daily === null ? null : Math.max(0, daily - used),
    };
  }

  /**
   * Transfers this organisation has sent since Monday (Lagos), for the
   * pricing tier. Refunded ones are left out, as they are for the limits.
   */
  async sentThisWeek(merchantId: string, now: Date = new Date()) {
    return this.withdrawalModel.countDocuments({
      merchant_id: merchantId,
      kind: WithdrawalKind.TRANSFER,
      status: { $in: COUNTED_STATUSES },
      created_at: { $gte: startOfLagosWeek(now) },
    });
  }

  /**
   * Throws when `amountKobo` would break the single or the daily cap. Checked
   * at quote and again at confirmation. Two confirmations racing each other
   * can both pass this read; the purpose balance guard still stops overdraw.
   */
  async assertWithin(merchantId: string, amountKobo: number): Promise<void> {
    const limits = await this.get(merchantId);
    if (
      limits.single_limit_kobo !== null &&
      amountKobo > limits.single_limit_kobo
    ) {
      throw new CustomException(
        `The most you can send in one transfer is ${naira(limits.single_limit_kobo)}.`,
        HttpStatus.BAD_REQUEST,
        ErrorCodes.TIER_LIMIT_EXCEEDED,
      );
    }
    if (
      limits.daily_remaining_kobo !== null &&
      limits.daily_limit_kobo !== null &&
      amountKobo > limits.daily_remaining_kobo
    ) {
      throw new CustomException(
        limits.daily_remaining_kobo > 0
          ? `This would pass today’s transfer limit of ${naira(limits.daily_limit_kobo)}. You can still send ${naira(limits.daily_remaining_kobo)} today.`
          : `You have reached today’s transfer limit of ${naira(limits.daily_limit_kobo)}. Try again tomorrow.`,
        HttpStatus.BAD_REQUEST,
        ErrorCodes.TIER_LIMIT_EXCEEDED,
      );
    }
  }
}
