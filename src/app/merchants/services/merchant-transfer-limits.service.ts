import { HttpStatus, Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { CustomException } from '@common/exceptions/custom.exception';
import { ErrorCodes } from '@common/exceptions/error-codes.enum';
import { TierService } from '../../master/kyc/services/tier.service';
import { TierLevel } from '../../master/kyc/schemas/tier.schema';
import {
  Withdrawal,
  WithdrawalDocument,
  WithdrawalKind,
  WithdrawalStatus,
} from '../schemas/withdrawal.schema';

/** Nigeria is UTC+1 all year, so "today" is a fixed offset from UTC. */
const LAGOS_OFFSET_MS = 60 * 60 * 1_000;

/** A failed or reversed transfer was refunded, so it does not use up the day. */
const COUNTED_STATUSES = Object.values(WithdrawalStatus).filter(
  (s) => s !== WithdrawalStatus.FAILED && s !== WithdrawalStatus.REVERSED,
);

export interface TransferLimits {
  /** null = no cap. */
  single_limit_kobo: number | null;
  daily_limit_kobo: number | null;
  used_today_kobo: number;
  daily_remaining_kobo: number | null;
}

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

/**
 * Caps on what an organisation may send to other accounts, whatever its
 * type. The numbers are the Business Level 1 tier's (the same tier the payout fee schedule uses), read
 * from the tiers collection so operations can change them without a deploy.
 * Withdrawals to the verified settlement account are not capped here.
 */
@Injectable()
export class MerchantTransferLimitsService {
  constructor(
    @InjectModel(Withdrawal.name)
    private readonly withdrawalModel: Model<WithdrawalDocument>,
    private readonly tierService: TierService,
  ) {}

  async get(
    merchantId: string,
    now: Date = new Date(),
  ): Promise<TransferLimits> {
    const tier = await this.tierService.getTier(TierLevel.BUSINESS_1);
    if (!tier) {
      // Fail closed: without a configured cap nothing goes out.
      throw new CustomException(
        'Transfer limits are not set up yet. Please contact BridgePay support.',
        HttpStatus.SERVICE_UNAVAILABLE,
        ErrorCodes.TIER_LIMIT_EXCEEDED,
      );
    }
    // 0 means "no cap", as it does for consumer tiers.
    const single = tier.limits.single_limit || null;
    const daily = tier.limits.daily_limit || null;

    const [row] = await this.withdrawalModel.aggregate<{ total: number }>([
      {
        $match: {
          merchant_id: merchantId,
          kind: WithdrawalKind.TRANSFER,
          status: { $in: COUNTED_STATUSES },
          created_at: { $gte: startOfLagosDay(now) },
        },
      },
      { $group: { _id: null, total: { $sum: '$amount_kobo' } } },
    ]);
    const used = row?.total ?? 0;

    return {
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
