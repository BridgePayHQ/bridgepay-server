import { randomBytes } from 'crypto';
import { ConfigService } from '@nestjs/config';
import { referralLink, type ReferralApp } from '../referral-link';
import { CommissionPayoutStatus } from '../schemas/referral-earning.schema';
import { koboToNaira } from '@common/utils/money.util';
import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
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
  ReferralPartyType,
  ReferralStatus,
  ReferrerTier,
} from '../schemas/referral.schema';
import {
  Merchant,
  MerchantDocument,
} from '../../merchants/schemas/merchant.schema';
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
    @InjectModel(Merchant.name)
    private readonly merchantModel: Model<MerchantDocument>,
    private readonly walletService: WalletService,
    private readonly configService: ConfigService,
  ) {}

  /** The shareable link for a code (referral-link.ts). */
  private linkFor(
    code: string | null | undefined,
    app: ReferralApp = 'personal',
  ): string | null {
    return referralLink(
      code,
      this.configService.get<string>('REFERRAL_LINK_ORIGIN'),
      app,
    );
  }

  /**
   * Called during registration to:
   * 1. Generate and assign a unique referral code to the new user.
   * 2. If a valid referral code was used at signup, create a pending Referral record.
   */
  async setupReferral(newUserId: string, usedCode?: string): Promise<void> {
    const code = await this.generateUniqueCode();
    await this.userModel.findByIdAndUpdate(newUserId, { referral_code: code });
    if (!usedCode) return;
    await this.attribute(
      { id: newUserId, type: ReferralPartyType.USER },
      usedCode,
    );
  }

  /**
   * A business signing up (business app): gives it its own referral code and,
   * if it signed up with someone's code (a person's or another business's),
   * records who referred it. Never throws: sign-up must not fail over this.
   */
  async setupMerchantReferral(
    merchantId: string,
    usedCode?: string | null,
  ): Promise<void> {
    try {
      await this.ensureMerchantCode(merchantId);
      if (usedCode?.trim()) {
        await this.attribute(
          { id: merchantId, type: ReferralPartyType.MERCHANT },
          usedCode.trim(),
        );
      }
    } catch (err) {
      this.logger.error(
        `Referral set-up failed for merchant ${merchantId}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  /** Whose code this is: a person's or a business's (codes are unique across both). */
  async resolveCode(
    code: string,
  ): Promise<{ id: string; type: ReferralPartyType } | null> {
    const trimmed = code.trim();
    if (!trimmed) return null;
    const user = await this.userModel
      .findOne({ referral_code: trimmed })
      .select('_id')
      .lean();
    if (user) return { id: user._id.toString(), type: ReferralPartyType.USER };
    const merchant = await this.merchantModel
      .findOne({ referral_code: trimmed })
      .select('_id')
      .lean();
    if (merchant) {
      return { id: merchant._id.toString(), type: ReferralPartyType.MERCHANT };
    }
    return null;
  }

  /** Records who referred `referee`; once only (one referrer per account). */
  private async attribute(
    referee: { id: string; type: ReferralPartyType },
    usedCode: string,
  ): Promise<void> {
    const referrer = await this.resolveCode(usedCode);
    if (!referrer) {
      this.logger.warn(
        `Referral code "${usedCode}" not found — skipping attribution for ${referee.type} ${referee.id}`,
      );
      return;
    }
    if (referrer.id === referee.id) return;

    try {
      await this.referralModel.create({
        referrer_id: referrer.id,
        referrer_type: referrer.type,
        referee_id: referee.id,
        referee_type: referee.type,
        referral_code: usedCode,
        referrer_tier: ReferrerTier.INDIVIDUAL,
        status: ReferralStatus.PENDING,
      });
      const mark = {
        referred_by_id: referrer.id,
        referred_by_code: usedCode,
        ...(referee.type === ReferralPartyType.MERCHANT && {
          referred_by_type: referrer.type,
        }),
      };
      if (referee.type === ReferralPartyType.MERCHANT) {
        await this.merchantModel.updateOne({ _id: referee.id }, { $set: mark });
      } else {
        await this.userModel.findByIdAndUpdate(referee.id, mark);
      }
      this.logger.log(
        `Referral attributed: ${referrer.type} ${referrer.id} referred ${referee.type} ${referee.id} (code ${usedCode})`,
      );
    } catch (err: unknown) {
      if ((err as { code?: unknown })?.code === 11000) {
        this.logger.warn(
          `Referral already exists for ${referee.id} — skipping`,
        );
        return;
      }
      throw err;
    }
  }

  // ─── Codes for accounts that have none (admin) ─────────────────────────────

  /** A person's code: the existing one, or a new one if they have none. */
  async ensureUserCode(userId: string): Promise<string | null> {
    const user = await this.userModel
      .findById(userId)
      .select('referral_code')
      .lean();
    if (!user) return null;
    if (user.referral_code) return user.referral_code;
    const code = await this.generateUniqueCode();
    const updated = await this.userModel.findOneAndUpdate(
      {
        _id: userId,
        $or: [
          { referral_code: null },
          { referral_code: { $exists: false } },
          { referral_code: '' },
        ],
      },
      { $set: { referral_code: code } },
      { new: true },
    );
    return updated?.referral_code ?? (await this.getUserReferralCode(userId));
  }

  /** A business's code: the existing one, or a new one if it has none. */
  async ensureMerchantCode(merchantId: string): Promise<string | null> {
    const merchant = await this.merchantModel
      .findById(merchantId)
      .select('referral_code')
      .lean();
    if (!merchant) return null;
    if (merchant.referral_code) return merchant.referral_code;
    const code = await this.generateUniqueCode();
    const updated = await this.merchantModel.findOneAndUpdate(
      {
        _id: merchantId,
        $or: [
          { referral_code: null },
          { referral_code: { $exists: false } },
          { referral_code: '' },
        ],
      },
      { $set: { referral_code: code } },
      { new: true },
    );
    return updated?.referral_code ?? merchant.referral_code ?? null;
  }

  /** One click: a code for every person and business that has none. */
  async generateMissingCodes(): Promise<{ users: number; merchants: number }> {
    const missing = {
      $or: [
        { referral_code: null },
        { referral_code: { $exists: false } },
        { referral_code: '' },
      ],
    };
    const [users, merchants] = await Promise.all([
      this.userModel.find(missing).select('_id').lean(),
      this.merchantModel.find(missing).select('_id').lean(),
    ]);
    let u = 0;
    let m = 0;
    for (const x of users) if (await this.ensureUserCode(x._id.toString())) u++;
    for (const x of merchants)
      if (await this.ensureMerchantCode(x._id.toString())) m++;
    this.logger.log(
      `Generated referral codes for ${u} users and ${m} businesses`,
    );
    return { users: u, merchants: m };
  }

  // ─── A business as referrer (business app) ───────────────────────────────────

  /** The business app's Referrals screen: its code, who it referred, what it earned. */
  async getMerchantDashboard(merchantId: string) {
    const [referrals, earned, code] = await Promise.all([
      this.referralModel.find({ referrer_id: merchantId }).lean(),
      this.earningModel.aggregate<{ total: number }>([
        {
          $match: {
            referrer_id: merchantId,
            payout_status: { $in: [null, CommissionPayoutStatus.PAID] },
          },
        },
        { $group: { _id: null, total: { $sum: '$commission_kobo' } } },
      ]),
      this.ensureMerchantCode(merchantId),
    ]);
    return {
      referral_code: code,
      // A business's link opens BridgePay Business (/rb/<code>).
      referral_link: this.linkFor(code, 'business'),
      total_referrals: referrals.length,
      active_transactors: referrals.filter(
        (r) => r.status !== ReferralStatus.PENDING,
      ).length,
      total_commissions_earned_kobo: earned[0]?.total ?? 0,
    };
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

    const code = await this.getUserReferralCode(userId);
    return {
      referral_code: code,
      referral_link: this.linkFor(code),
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
      {
        referrer_id: userId,
        payout_status: { $in: [null, CommissionPayoutStatus.PAID] },
      },
      {
        page,
        limit,
        sort: { created_at: -1 },
        lean: true,
      },
    );

    const names = await this.refereeNames(result.docs);
    return {
      earnings: result.docs.map((e) => {
        const { transaction_amount_kobo, ...rest } = e;
        return {
          ...rest,
          referee_name: e.referee_name ?? names.get(e.referee_id) ?? null,
          // What it was earned on; earnings from before payment assistance paid are transfers.
          source: e.source ?? 'transfer',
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

  /** Names for earnings recorded before referee_name was kept. */
  private async refereeNames(
    earnings: { referee_id: string; referee_name?: string }[],
  ): Promise<Map<string, string>> {
    const ids = [
      ...new Set(
        earnings.filter((e) => !e.referee_name).map((e) => e.referee_id),
      ),
    ].filter((id) => Types.ObjectId.isValid(id));
    if (ids.length === 0) return new Map();
    const [users, merchants] = await Promise.all([
      this.userModel
        .find({ _id: { $in: ids } })
        .select('firstname lastname')
        .lean(),
      this.merchantModel
        .find({ _id: { $in: ids } })
        .select('name')
        .lean(),
    ]);
    return new Map<string, string>([
      ...users.map(
        (u) =>
          [
            u._id.toString(),
            `${u.firstname ?? ''} ${(u.lastname ?? '').charAt(0)}.`.trim(),
          ] as [string, string],
      ),
      ...merchants.map((m) => [m._id.toString(), m.name] as [string, string]),
    ]);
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
      const [user, merchant] = await Promise.all([
        this.userModel.exists({ referral_code: code }),
        this.merchantModel.exists({ referral_code: code }),
      ]);
      if (!user && !merchant) return code;
    }
    this.logger.error(
      'Failed to generate a unique referral code after 10 attempts',
    );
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
