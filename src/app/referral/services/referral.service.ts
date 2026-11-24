import { randomBytes } from 'crypto';
import { CommissionPayoutStatus } from '../schemas/referral-earning.schema';
import { koboToNaira } from '@common/utils/money.util';
import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import type { PaginateModel } from 'mongoose';
import { User, UserDocument } from '../../users/schemas/user.schema';
import { WalletService } from '../../wallets/services/wallet.service';
import {
  Transaction,
  TransactionDocument,
} from '../../transactions/schemas/transaction.schema';
import {
  Referral,
  ReferralDocument,
  ReferralStatus,
  ReferrerTier,
} from '../schemas/referral.schema';
import {
  ReferralEarning,
  ReferralEarningDocument,
} from '../schemas/referral-earning.schema';


@Injectable()
export class ReferralService {
  private readonly logger = new Logger(ReferralService.name);

  constructor(
    @InjectModel(User.name)
    private readonly userModel: Model<UserDocument>,
    @InjectModel(Referral.name)
    private readonly referralModel: Model<ReferralDocument>,
    @InjectModel(ReferralEarning.name)
    private readonly earningModel: PaginateModel<ReferralEarningDocument>,
    @InjectModel(Transaction.name)
    private readonly transactionModel: Model<TransactionDocument>,
    private readonly walletService: WalletService,
  ) {}

  /**
   * Called during registration to:
   * 1. Generate and assign a unique referral code to the new user.
   * 2. If a valid referral code was used at signup, create a pending Referral record.
   */
  async setupReferral(newUserId: string, usedCode?: string): Promise<void> {
    const code = await this.generateUniqueCode();
    await this.userModel.findByIdAndUpdate(newUserId, { referral_code: code });

    if (!usedCode) return;

    const referrer = await this.userModel.findOne({ referral_code: usedCode });
    if (!referrer) {
      this.logger.warn(
        `Referral code "${usedCode}" not found — skipping attribution for user ${newUserId}`,
      );
      return;
    }

    if (referrer._id.toString() === newUserId) return;

    try {
      await this.referralModel.create({
        referrer_id: referrer._id.toString(),
        referee_id: newUserId,
        referral_code: usedCode,
        referrer_tier: ReferrerTier.INDIVIDUAL,
        status: ReferralStatus.PENDING,
      });

      await this.userModel.findByIdAndUpdate(newUserId, {
        referred_by_id: referrer._id.toString(),
        referred_by_code: usedCode,
      });

      this.logger.log(
        `Referral attributed: referrer=${referrer._id.toString()}, referee=${newUserId}, code=${usedCode}`,
      );
    } catch (err: unknown) {
      // referee_id unique constraint — user was already attributed (shouldn't happen at registration)
      const isDuplicate =
        typeof err === 'object' &&
        err !== null &&
        'code' in err &&
        (err as { code: unknown }).code === 11000;

      if (isDuplicate) {
        this.logger.warn(
          `Referral already exists for referee ${newUserId} — skipping`,
        );
        return;
      }
      throw err;
    }
  }

  /** Returns the authenticated user's referral dashboard stats. */
  async getDashboard(userId: string): Promise<Record<string, any>> {
    const [referrals, wallet] = await Promise.all([
      this.referralModel.find({ referrer_id: userId }).lean(),
      this.walletService.findByUserId(userId),
    ]);

    const totalReferrals = referrals.length;
    const activeTransactors = referrals.filter(
      (r) => r.status !== ReferralStatus.PENDING,
    ).length;
    const totalEarningsKobo = wallet?.total_commission_earned ?? 0;

    return {
      referral_code: await this.getUserReferralCode(userId),
      total_referrals: totalReferrals,
      active_transactors: activeTransactors,
      total_commissions_earned_naira: koboToNaira(totalEarningsKobo),
    };
  }

  /** Returns a paginated list of individual commission earning records. */
  async getEarnings(
    userId: string,
    page = 1,
    limit = 20,
  ): Promise<Record<string, any>> {
    const result = await this.earningModel.paginate(
      // Paid ones only (records from before payout_status have none).
      { referrer_id: userId, payout_status: { $in: [null, CommissionPayoutStatus.PAID] } },
      {
        page,
        limit,
        sort: { created_at: -1 },
        lean: true,
      },
    );

    return {
      earnings: result.docs.map((e) => {
        const { transaction_amount_kobo, ...rest } = e;
        return {
          ...rest,
          commission_naira: koboToNaira(e.commission_kobo),
          bridgepay_fee_naira: koboToNaira(e.bridgepay_fee_kobo),
        };
      }),
      meta: {
        totalDocs: result.totalDocs,
        limit: result.limit,
        totalPages: result.totalPages,
        page: result.page,
        pagingCounter: result.pagingCounter,
        hasPrevPage: result.hasPrevPage,
        hasNextPage: result.hasNextPage,
        prevPage: result.prevPage,
        nextPage: result.nextPage,
      },
    };
  }


  private async getUserReferralCode(userId: string): Promise<string | null> {
    const user = await this.userModel
      .findById(userId)
      .select('referral_code')
      .lean();
    return user?.referral_code ?? null;
  }

  private async generateUniqueCode(): Promise<string> {
    for (let attempt = 0; attempt < 10; attempt++) {
      const code = this.generateCode();
      const exists = await this.userModel.exists({ referral_code: code });
      if (!exists) return code;
    }
    this.logger.error('Failed to generate a unique referral code after 10 attempts');
    throw new Error('Could not generate a unique referral code');
  }

  private generateCode(): string {
    const bytes = randomBytes(4);
    const chars = Array.from(bytes)
      .map((b) => (b % 36).toString(36))
      .join('');
    return 'bp' + chars;
  }
}
