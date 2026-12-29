import { profileView } from './merchant-profile.service';
import { matchSettlementName } from '../settlement-name-match';
import {
  SettlementRequest,
  SettlementRequestStatus,
  type SettlementRequestDocument,
} from '../schemas/settlement-request.schema';
import {
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { Types } from 'mongoose';
import type { Model, PaginateModel } from 'mongoose';
import { ValidationException } from '@common/exceptions/validation.exception';
import { ErrorCodes } from '@common/exceptions/error-codes.enum';
import { CustomException } from '@common/exceptions/custom.exception';
import { SafeHavenService } from '@common/http/safehaven/safehaven.service';
import {
  Merchant,
  MerchantDocument,
  MerchantStatus,
} from '../schemas/merchant.schema';
import {
  MerchantUser,
  MerchantUserDocument,
} from '../schemas/merchant-user.schema';
import {
  Donation,
  DonationDocument,
  DonationSource,
} from '../schemas/donation.schema';
import {
  Withdrawal,
  WithdrawalDocument,
  WithdrawalStatus,
} from '../schemas/withdrawal.schema';
import {
  AdminBusinessTransactionsQueryDto,
  AdminMerchantsQueryDto,
  ApproveMerchantDto,
} from '../dtos/ledger.dto';
import {
  PayLinkPayment,
  PayLinkPaymentDocument,
  PayLinkPaymentStatus,
} from '../schemas/pay-link-payment.schema';
import { koboToNaira } from '@common/utils/money.util';
import { MerchantNotificationsService } from './merchant-notifications.service';
import { MerchantActivityService } from './merchant-activity.service';
import { MerchantNotificationType } from '../schemas/merchant-notification.schema';
import { isSafeHavenMocked } from '../safehaven-mock';
import { bridgepayShareOfFee } from '../fee-sweep';
import {
  MerchantFeeSweep,
  MerchantFeeSweepDocument,
} from '../schemas/merchant-fee-sweep.schema';
import { escapeRegExp } from '../../../common/utils/text.util';

/** The most of each kind listed for one month on the admin Transactions tab. */
const TRANSACTIONS_PER_MONTH = 500;

export interface MoneyTotals {
  count: number;
  amount_kobo: number;
  fee_kobo: number;
}

const TOP_ORGANISATIONS = 5;

/** BridgePay operations' view of organisations: review, approve, suspend (MER-03). */
@Injectable()
export class AdminMerchantsService {
  private readonly logger = new Logger(AdminMerchantsService.name);

  constructor(
    @InjectModel(Merchant.name)
    private readonly merchantModel: PaginateModel<MerchantDocument>,
    @InjectModel(MerchantUser.name)
    private readonly merchantUserModel: PaginateModel<MerchantUserDocument>,
    @InjectModel(Donation.name)
    private readonly donationModel: PaginateModel<DonationDocument>,
    @InjectModel(Withdrawal.name)
    private readonly withdrawalModel: PaginateModel<WithdrawalDocument>,
    private readonly configService: ConfigService,
    private readonly safeHavenService: SafeHavenService,
    private readonly notifications: MerchantNotificationsService,
    private readonly activity: MerchantActivityService,
    @InjectModel(MerchantFeeSweep.name)
    private readonly sweepModel: Model<MerchantFeeSweepDocument>,
    @InjectModel(PayLinkPayment.name)
    private readonly payLinkModel: Model<PayLinkPaymentDocument>,
    /** The record of every settlement account set (optional in unit tests). */
    @Optional()
    @InjectModel(SettlementRequest.name)
    private readonly settlementRequestModel?: Model<SettlementRequestDocument>,
  ) {}

  /**
   * Every organisation's payments received (gifts, transfers in, link
   * payments, referral commissions) and transfers sent, newest first, for
   * the admin Transaction History. Totals cover the whole filter: volume and
   * revenue count only finished rows (credited / COMPLETED); revenue is
   * BridgePay's part of the fees plus its part of link payments.
   */
  async platformTransactions(q: AdminBusinessTransactionsQueryDto) {
    const page = q.page ?? 1;
    const limit = q.limit ?? 10;
    const created: { $gte?: Date; $lte?: Date } = {};
    if (q.from) created.$gte = new Date(q.from);
    if (q.to) {
      const to = new Date(q.to);
      to.setHours(23, 59, 59, 999);
      created.$lte = to;
    }
    const inRange = q.from || q.to ? { created_at: created } : {};

    const gifts = [
      { $match: inRange },
      {
        $project: {
          merchant_id: 1,
          direction: { $literal: 'in' },
          kind: {
            $switch: {
              branches: [
                { case: { $eq: ['$source', DonationSource.APP] }, then: 'gift' },
                { case: { $eq: ['$source', DonationSource.COMMISSION] }, then: 'commission' },
              ],
              default: 'transfer_in',
            },
          },
          counterparty: { $cond: ['$is_anonymous', 'Anonymous', '$donor_name'] },
          bank: { $cond: [{ $eq: ['$source', DonationSource.APP] }, 'BridgePay', '$payer_bank_code'] },
          account_last4: { $literal: null },
          amount_kobo: 1,
          fee_kobo: 1,
          // bridgepayShareOfGift
          revenue_kobo: {
            $cond: [
              { $eq: ['$fee_breakdown.charged_by_bank', true] },
              { $ifNull: ['$fee_breakdown.bridgepay_fee_kobo', 0] },
              { $ifNull: ['$fee_kobo', 0] },
            ],
          },
          status: { $cond: [{ $ne: [{ $ifNull: ['$credited_at', null] }, null] }, 'credited', 'pending'] },
          done: { $ne: [{ $ifNull: ['$credited_at', null] }, null] },
          reference: 1,
          narration: 1,
          created_at: 1,
        },
      },
    ];
    const transfers = [
      { $match: inRange },
      {
        $project: {
          merchant_id: 1,
          direction: { $literal: 'out' },
          kind: 1,
          counterparty: '$beneficiary.account_name',
          bank: '$beneficiary.bank_name',
          account_last4: {
            $cond: [
              { $eq: [{ $type: '$beneficiary.account_number' }, 'string'] },
              { $substrCP: ['$beneficiary.account_number', { $subtract: [{ $strLenCP: '$beneficiary.account_number' }, 4] }, 4] },
              null,
            ],
          },
          amount_kobo: 1,
          fee_kobo: 1,
          // bridgepayShareOfFee
          revenue_kobo: { $ifNull: ['$fee_breakdown.bridgepay_fee_kobo', { $ifNull: ['$fee_kobo', 0] }] },
          status: { $toLower: '$status' },
          done: { $eq: ['$status', WithdrawalStatus.COMPLETED] },
          reference: 1,
          narration: { $literal: null },
          created_at: 1,
        },
      },
    ];

    type Row = {
      _id: Types.ObjectId;
      merchant_id: string;
      direction: 'in' | 'out';
      kind: string;
      counterparty: string | null;
      bank: string | null;
      account_last4: string | null;
      amount_kobo: number;
      fee_kobo: number;
      revenue_kobo: number;
      status: string;
      reference: string;
      narration: string | null;
      created_at: Date;
    };
    type Totals = { count: number; done: number; volume: number; revenue: number };

    const source =
      q.direction === 'out'
        ? { model: this.withdrawalModel, pipeline: transfers }
        : { model: this.donationModel, pipeline: gifts };
    const union =
      q.direction === undefined
        ? [{ $unionWith: { coll: this.withdrawalModel.collection.name, pipeline: transfers } }]
        : [];
    const [facet] = await (source.model as Model<unknown>).aggregate<{
      rows: Row[];
      totals: Totals[];
    }>([
      ...source.pipeline,
      ...union,
      { $sort: { created_at: -1, _id: -1 } },
      {
        $facet: {
          rows: [{ $skip: (page - 1) * limit }, { $limit: limit }, { $project: { done: 0 } }],
          totals: [
            {
              $group: {
                _id: null,
                count: { $sum: 1 },
                done: { $sum: { $cond: ['$done', 1, 0] } },
                volume: { $sum: { $cond: ['$done', '$amount_kobo', 0] } },
                revenue: { $sum: { $cond: ['$done', '$revenue_kobo', 0] } },
              },
            },
          ],
        },
      },
    ]);
    const rows = facet?.rows ?? [];
    const totals = facet?.totals[0] ?? { count: 0, done: 0, volume: 0, revenue: 0 };

    // BridgePay's part of link payments sits on the payment, not the gift.
    let linkRevenue = 0;
    if (q.direction !== 'out') {
      const [link] = await this.payLinkModel.aggregate<{ kobo: number }>([
        { $match: { ...inRange, status: PayLinkPaymentStatus.COMPLETED } },
        { $group: { _id: null, kobo: { $sum: { $ifNull: ['$bridgepay_kobo', 0] } } } },
      ]);
      linkRevenue = link?.kobo ?? 0;
    }

    const ids = [...new Set(rows.map((r) => String(r.merchant_id)))].filter((id) =>
      Types.ObjectId.isValid(id),
    );
    const merchants = await this.merchantModel
      .find({ _id: { $in: ids } })
      .select('name')
      .lean();
    const names = new Map(merchants.map((m) => [String(m._id), m.name]));

    const totalPages = Math.max(1, Math.ceil(totals.count / limit));
    return {
      transactions: rows.map((r) => ({
        ...r,
        id: String(r._id),
        organisation: { id: String(r.merchant_id), name: names.get(String(r.merchant_id)) ?? null },
      })),
      metrics: {
        totalVolumeProcessed: koboToNaira(totals.volume),
        totalTransactions: totals.count,
        successfulTransactions: totals.done,
        balance: 0,
        revenueGenerated: koboToNaira(totals.revenue + linkRevenue),
      },
      meta: {
        totalDocs: totals.count,
        limit,
        totalPages,
        page,
        pagingCounter: (page - 1) * limit + 1,
        hasPrevPage: page > 1,
        hasNextPage: page < totalPages,
        prevPage: page > 1 ? page - 1 : null,
        nextPage: page < totalPages ? page + 1 : null,
      },
    };
  }

  /**
   * The giving programme at a glance for the admin dashboard: organisations
   * by status, one month of gifts and payouts, all-time totals, and the
   * organisations that raised the most that month. Amounts are kobo.
   */
  async overview(month?: string) {
    const range = this.activity.monthRange(month);
    const inMonth = { created_at: { $gte: range.start, $lt: range.end } };

    const [
      statusRows,
      monthGifts,
      allTimeGifts,
      monthPayouts,
      pendingPayouts,
      topRows,
      withdrawalsInReview,
      donationsInReview,
    ] = await Promise.all([
      this.merchantModel.aggregate<{ _id: MerchantStatus; count: number }>([
        { $group: { _id: '$status', count: { $sum: 1 } } },
      ]),
      this.sumDonations(inMonth),
      this.sumDonations({}),
      this.sumWithdrawals({ ...inMonth, status: WithdrawalStatus.COMPLETED }),
      this.withdrawalModel.countDocuments({
        status: WithdrawalStatus.PROCESSING,
      }),
      this.donationModel.aggregate<{
        _id: string;
        count: number;
        net_kobo: number;
      }>([
        { $match: inMonth },
        {
          $group: {
            _id: '$merchant_id',
            count: { $sum: 1 },
            net_kobo: { $sum: '$net_kobo' },
          },
        },
        { $sort: { net_kobo: -1 } },
        { $limit: TOP_ORGANISATIONS },
      ]),
      this.withdrawalModel.countDocuments({
        status: WithdrawalStatus.NEEDS_REVIEW,
      }),
      this.donationModel.countDocuments({ review_reason: { $ne: null } }),
    ]);

    const byStatus = Object.fromEntries(
      statusRows.map((r) => [r._id, r.count]),
    );
    const organisations = {
      total: statusRows.reduce((s, r) => s + r.count, 0),
      pending_approval: byStatus[MerchantStatus.PENDING_APPROVAL] ?? 0,
      active: byStatus[MerchantStatus.ACTIVE] ?? 0,
      under_review: byStatus[MerchantStatus.UNDER_REVIEW] ?? 0,
      suspended: byStatus[MerchantStatus.SUSPENDED] ?? 0,
      deactivated: byStatus[MerchantStatus.DEACTIVATED] ?? 0,
    };

    const topIds = topRows
      .map((r) => r._id)
      .filter((id) => Types.ObjectId.isValid(id));
    const names = new Map(
      (
        await this.merchantModel
          .find({ _id: { $in: topIds.map((id) => new Types.ObjectId(id)) } })
          .select('name type type_detail')
          .lean()
      ).map((m) => [
        String(m._id),
        { name: m.name, type: m.type, type_detail: m.type_detail ?? null },
      ]),
    );

    return {
      month: range.month,
      organisations,
      gifts_this_month: monthGifts,
      gifts_all_time: allTimeGifts,
      payouts_this_month: { ...monthPayouts, pending_count: pendingPayouts },
      /** Money-movement records a person must settle (see GET :id/ledger). */
      needs_review: {
        withdrawals: withdrawalsInReview,
        donations: donationsInReview,
      },
      top_organisations: topRows.map((r) => ({
        id: r._id,
        name: names.get(r._id)?.name ?? 'Organisation',
        type: names.get(r._id)?.type ?? null,
        type_detail: names.get(r._id)?.type_detail ?? null,
        donation_count: r.count,
        raised_kobo: r.net_kobo,
      })),
    };
  }

  private async sumDonations(
    match: Record<string, unknown>,
  ): Promise<MoneyTotals & { net_kobo: number }> {
    const [row] = await this.donationModel.aggregate<{
      count: number;
      amount_kobo: number;
      fee_kobo: number;
      net_kobo: number;
    }>([
      { $match: match },
      {
        $group: {
          _id: null,
          count: { $sum: 1 },
          amount_kobo: { $sum: '$amount_kobo' },
          fee_kobo: { $sum: '$fee_kobo' },
          net_kobo: { $sum: '$net_kobo' },
        },
      },
    ]);
    return {
      count: row?.count ?? 0,
      amount_kobo: row?.amount_kobo ?? 0,
      fee_kobo: row?.fee_kobo ?? 0,
      net_kobo: row?.net_kobo ?? 0,
    };
  }

  private async sumWithdrawals(
    match: Record<string, unknown>,
  ): Promise<MoneyTotals> {
    const [row] = await this.withdrawalModel.aggregate<{
      count: number;
      amount_kobo: number;
      fee_kobo: number;
    }>([
      { $match: match },
      {
        $group: {
          _id: null,
          count: { $sum: 1 },
          amount_kobo: { $sum: '$amount_kobo' },
          fee_kobo: { $sum: '$fee_kobo' },
        },
      },
    ]);
    return {
      count: row?.count ?? 0,
      amount_kobo: row?.amount_kobo ?? 0,
      fee_kobo: row?.fee_kobo ?? 0,
    };
  }

  async list(query: AdminMerchantsQueryDto) {
    const filter: Record<string, unknown> = {};
    if (query.status) filter.status = query.status;
    const and: Record<string, unknown>[] = [];
    if (query.search) {
      const re = new RegExp(escapeRegExp(query.search.trim()), 'i');
      and.push({
        $or: [{ name: re }, { registration_number: re }, { email: re }],
      });
    }
    if (query.sector) filter['profile.sector'] = query.sector;
    if (query.sub_sector) filter['profile.sub_sector'] = query.sub_sector;
    if (query.staff_band) filter['profile.staff_band'] = query.staff_band;
    if (query.volume_band) {
      filter['profile.monthly_volume_band'] = query.volume_band;
    }
    if (query.state_code) {
      and.push({
        $or: [
          { 'address.state_code': query.state_code },
          { 'profile.branches.state_code': query.state_code },
        ],
      });
    }
    if (query.profile === 'complete') {
      filter['profile.completed_at'] = { $ne: null };
    } else if (query.profile === 'incomplete') {
      filter['profile.completed_at'] = null;
    }
    if (and.length) filter.$and = and;
    const result = await this.merchantModel.paginate(filter, {
      page: query.page,
      limit: query.limit,
      sort: { created_at: -1 },
    });
    // Each row carries its profile's labels, so the list can show and sort
    // by sector and size without a lookup table of its own.
    return {
      ...result,
      docs: result.docs.map((doc) => {
        const plain = typeof doc.toObject === 'function' ? doc.toObject() : doc;
        const profile = profileView(plain);
        return {
          ...plain,
          profile_summary: {
            sector_label: profile.sector_label,
            sub_sector_label: profile.sub_sector_label,
            staff_band_label: profile.staff_band_label,
            monthly_volume_band_label: profile.monthly_volume_band_label,
            branch_count: profile.branches.length,
            complete: profile.completion.complete,
          },
        };
      }),
    };
  }

  async get(merchantId: string) {
    const merchant = await this.findMerchant(merchantId);
    const staff = await this.merchantUserModel
      .find({ merchant_id: merchant._id.toString() })
      .sort({ created_at: 1 })
      .lean();
    return { merchant, staff, profile: profileView(merchant) };
  }

  /**
   * Activates an organisation with its verified settlement account. The
   * account is confirmed by SafeHaven name enquiry unless SafeHaven is mocked.
   */
  async approve(
    merchantId: string,
    adminId: string,
    dto: ApproveMerchantDto = {},
  ) {
    const merchant = await this.findMerchant(merchantId);

    // No settlement account: just activate. Transfers go out from the
    // organisation's own SafeHaven account; withdrawals to its own bank stay
    // locked until a settlement account is added.
    if (!dto.bank_code && !dto.bank_name && !dto.account_number) {
      merchant.status = MerchantStatus.ACTIVE;
      merchant.approved_at = new Date();
      merchant.review_hold = null;
      await merchant.save();
      this.notifications.notify({
        merchantId: merchant._id.toString(),
        type: MerchantNotificationType.ACCOUNT,
        title: 'Organisation approved',
        message: `${merchant.name} is approved. You can now receive payments and send transfers.`,
      });
      this.logger.log(`Merchant ${merchantId} approved by admin ${adminId}`);
      return merchant;
    }
    if (!dto.bank_code || !dto.bank_name || !dto.account_number) {
      throw new ValidationException(
        'Give the bank, its code and the account number together, or none of them.',
        { account_number: ['Settlement account details are incomplete.'] },
        ErrorCodes.VALIDATION_ERROR,
      );
    }

    let accountName = dto.account_name?.trim() ?? '';
    if (!isSafeHavenMocked(this.configService)) {
      const enquiry = await this.safeHavenService.transfers().nameEnquiry({
        bankCode: dto.bank_code,
        accountNumber: dto.account_number,
      });
      accountName = enquiry.accountName;
    }
    // The same automatic check as a Super Admin's request: the account must
    // be in the organisation's CAC name (its BridgePay account name).
    const cacName = merchant.account_name?.trim() || null;
    if (!accountName && isSafeHavenMocked(this.configService)) {
      accountName = cacName ?? '';
    }
    if (!accountName) {
      throw new ValidationException(
        'The settlement account could not be verified.',
        { account_number: ['Name enquiry returned no account name.'] },
        ErrorCodes.VALIDATION_ERROR,
      );
    }
    if (!cacName) {
      throw new ValidationException(
        'This organisation has no BridgePay account yet, so its CAC name is unknown. Approve it without a settlement account; its Super Admin can add one later.',
        { account_number: ['No CAC name to check the account against.'] },
        ErrorCodes.VALIDATION_ERROR,
      );
    }
    const match = matchSettlementName(accountName, cacName);
    if (!match.matched) {
      throw new ValidationException(
        `The bank names this account “${accountName}”, which is not the organisation’s CAC name “${cacName}”. Use an account in the registered name, or approve without one.`,
        { account_number: [match.reason] },
        ErrorCodes.VALIDATION_ERROR,
      );
    }

    const now = new Date();
    const previous = merchant.settlement_account;
    // Kept with the Super Admins' requests, so the record is complete.
    const record = await this.settlementRequestModel
      ?.create({
        merchant_id: merchant._id.toString(),
        bank_code: dto.bank_code,
        bank_name: dto.bank_name.trim(),
        account_number: dto.account_number,
        account_name: accountName,
        name_enquiry_reference: null,
        auto_check: { ...match, cac_name: cacName, checked_at: now },
        status: SettlementRequestStatus.APPROVED,
        requested_by: `admin:${adminId}`,
        replaces_last4: previous?.account_number.slice(-4) ?? null,
        reviewed_by: adminId,
        reviewed_at: now,
        review_note: 'Set by operations when approving the organisation.',
        approval_account_name: accountName,
      })
      .catch((err: unknown) => {
        this.logger.error(
          `Could not record the settlement account set for merchant ${merchantId}`,
          err,
        );
        return null;
      });
    // Anything a Super Admin had waiting is overtaken.
    await this.settlementRequestModel
      ?.updateMany(
        {
          merchant_id: merchant._id.toString(),
          status: SettlementRequestStatus.PENDING_REVIEW,
        },
        {
          $set: {
            status: SettlementRequestStatus.CANCELLED,
            reviewed_by: adminId,
            reviewed_at: now,
            review_note: 'Replaced by the account operations set.',
          },
        },
      )
      .catch(() => undefined);

    merchant.settlement_account = {
      bank_name: dto.bank_name.trim(),
      bank_code: dto.bank_code,
      account_number: dto.account_number,
      account_name: accountName,
      verified: true,
      request_id: record?._id.toString() ?? null,
      approved_by: adminId,
      approved_at: now,
    };
    merchant.status = MerchantStatus.ACTIVE;
    merchant.approved_at = new Date();
    merchant.review_hold = null;
    await merchant.save();
    this.notifications.notify({
      merchantId: merchant._id.toString(),
      type: MerchantNotificationType.ACCOUNT,
      title: 'Organisation approved',
      message: `${merchant.name} is approved. Withdrawals to ${merchant.settlement_account.bank_name} ••••${dto.account_number.slice(-4)} are now open.`,
    });

    this.logger.log(
      `Merchant ${merchantId} approved by admin ${adminId} (settlement ${dto.account_number.slice(-4)})`,
    );
    return merchant;
  }

  async suspend(merchantId: string, adminId: string, reason?: string) {
    const merchant = await this.findMerchant(merchantId);
    merchant.status = MerchantStatus.SUSPENDED;
    await merchant.save();
    this.logger.warn(
      `Merchant ${merchantId} suspended by admin ${adminId}: ${reason ?? 'no reason given'}`,
    );
    return merchant;
  }

  /**
   * Compliance hold: the organisation keeps signing in, seeing its balance
   * and uploading documents, but transfers and withdrawals stop
   * (WithdrawalsService.blockerFor) until the hold is lifted. The reason
   * stays with operations; the organisation only hears that it is being
   * reviewed, so a suspected fraudster is not told what tipped us off.
   */
  async placeUnderReview(merchantId: string, adminId: string, reason: string) {
    const merchant = await this.findMerchant(merchantId);
    if (
      merchant.status !== MerchantStatus.ACTIVE &&
      merchant.status !== MerchantStatus.PENDING_APPROVAL
    ) {
      throw new CustomException(
        merchant.status === MerchantStatus.UNDER_REVIEW
          ? 'This organisation is already under review.'
          : `A ${merchant.status.toLowerCase().replace('_', ' ')} organisation can’t be put under review.`,
        HttpStatus.CONFLICT,
        ErrorCodes.RESOURCE_CONFLICT,
      );
    }
    merchant.review_hold = {
      reason: reason.trim(),
      by: adminId,
      at: new Date(),
      previous_status: merchant.status,
    };
    merchant.status = MerchantStatus.UNDER_REVIEW;
    await merchant.save();
    this.notifications.notify({
      merchantId: merchant._id.toString(),
      type: MerchantNotificationType.ACCOUNT,
      title: 'Your account is under review',
      message: `BridgePay is reviewing ${merchant.name}. Transfers and withdrawals are paused until the review is finished; you can still sign in and receive payments. If we need anything from you, it will show in Settings → Documents.`,
    });
    this.logger.warn(
      `Merchant ${merchantId} put under review by admin ${adminId}: ${reason}`,
    );
    return merchant;
  }

  /** Ends the compliance hold, back to where the organisation was before it. */
  async liftReview(merchantId: string, adminId: string, note?: string) {
    const merchant = await this.findMerchant(merchantId);
    if (merchant.status !== MerchantStatus.UNDER_REVIEW) {
      throw new CustomException(
        'This organisation is not under review.',
        HttpStatus.CONFLICT,
        ErrorCodes.RESOURCE_CONFLICT,
      );
    }
    const restored =
      merchant.review_hold?.previous_status === MerchantStatus.PENDING_APPROVAL
        ? MerchantStatus.PENDING_APPROVAL
        : MerchantStatus.ACTIVE;
    merchant.status = restored;
    merchant.review_hold = null;
    await merchant.save();
    this.notifications.notify({
      merchantId: merchant._id.toString(),
      type: MerchantNotificationType.ACCOUNT,
      title: 'Review complete',
      message:
        restored === MerchantStatus.ACTIVE
          ? `BridgePay has finished reviewing ${merchant.name}. Transfers and withdrawals are open again.`
          : `BridgePay has finished reviewing ${merchant.name}. Your organisation is back in the approval queue.`,
    });
    this.logger.warn(
      `Merchant ${merchantId} review lifted by admin ${adminId} (now ${restored})${note ? `: ${note}` : ''}`,
    );
    return merchant;
  }

  /**
   * One organisation's money in and out for a month, newest first, for
   * operations: payments received (with the BridgePay fee) and transfers
   * and withdrawals sent (with status, reference and fee). Amounts are kobo.
   */
  async transactions(merchantId: string, month?: string) {
    await this.findMerchant(merchantId);
    const range = this.activity.monthRange(month);
    const inMonth = {
      merchant_id: merchantId,
      created_at: { $gte: range.start, $lt: range.end },
    };
    const [donations, withdrawals] = await Promise.all([
      this.donationModel
        .find(inMonth)
        .sort({ created_at: -1 })
        .limit(TRANSACTIONS_PER_MONTH)
        .lean(),
      this.withdrawalModel
        .find(inMonth)
        .sort({ created_at: -1 })
        .limit(TRANSACTIONS_PER_MONTH)
        .lean(),
    ]);
    const names = await this.activity.purposeNames([
      ...new Set([
        ...donations.map((d) => d.purpose_id),
        ...withdrawals.map((w) => w.purpose_id),
      ]),
    ]);
    // Each transfer's fee sweep (BridgePay's part, to the revenue account).
    const sweeps = await this.sweepModel
      .find({
        merchant_id: merchantId,
        source_reference: { $in: withdrawals.map((w) => w.reference) },
      })
      .select('reference source_reference status amount_kobo completed_at')
      .lean();
    const sweepsBySource = new Map(
      sweeps.map((x) => [
        x.source_reference as string,
        {
          reference: x.reference,
          status: String(x.status),
          amount_kobo: x.amount_kobo,
          completed_at: x.completed_at,
        },
      ]),
    );

    const items = [
      ...donations.map((d) => ({
        id: String(d._id),
        direction: 'in' as const,
        kind: 'payment' as const,
        counterparty: d.is_anonymous ? 'Anonymous' : (d.donor_name ?? null),
        bank:
          d.source === DonationSource.APP
            ? 'BridgePay'
            : (d.payer_bank_code ?? null),
        purpose: names.get(d.purpose_id) ?? 'Purpose',
        amount_kobo: d.amount_kobo,
        fee_kobo: d.fee_kobo,
        ...inflowFeeParts(d),
        fee_sweep: null,
        net_kobo: d.net_kobo,
        status: d.credited_at ? 'credited' : 'pending',
        reference: d.reference,
        narration: d.narration ?? null,
        created_at: d.created_at,
      })),
      ...withdrawals.map((w) => ({
        id: String(w._id),
        direction: 'out' as const,
        kind: w.kind,
        counterparty: w.beneficiary?.account_name ?? null,
        bank: w.beneficiary?.bank_name ?? null,
        account_last4: w.beneficiary?.account_number?.slice(-4) ?? null,
        purpose: names.get(w.purpose_id) ?? 'Purpose',
        amount_kobo: w.amount_kobo,
        fee_kobo: w.fee_kobo,
        bridgepay_fee_kobo: bridgepayShareOfFee(w),
        bank_charge_kobo: Math.max(0, w.fee_kobo - bridgepayShareOfFee(w)),
        fee_sweep: sweepsBySource.get(w.reference) ?? null,
        net_kobo: w.total_debit_kobo,
        status: String(w.status).toLowerCase(),
        reference: w.reference,
        narration: null,
        created_at: w.created_at,
      })),
    ].sort((a, b) => b.created_at.getTime() - a.created_at.getTime());

    const sum = (rows: { amount_kobo: number }[]) =>
      rows.reduce((t, r) => t + r.amount_kobo, 0);
    const paidOut = withdrawals.filter((w) =>
      ['COMPLETED', 'completed'].includes(String(w.status)),
    );
    return {
      month: range.month,
      totals: {
        received_kobo: sum(donations),
        received_count: donations.length,
        sent_kobo: sum(paidOut),
        sent_count: paidOut.length,
        // BridgePay's own fees only (its revenue); the bank partner's charge
        // and VAT are SafeHaven's and shown apart.
        fees_kobo:
          donations.reduce(
            (t, d) => t + inflowFeeParts(d).bridgepay_fee_kobo,
            0,
          ) + paidOut.reduce((t, w) => t + bridgepayShareOfFee(w), 0),
        bank_charges_kobo:
          donations.reduce(
            (t, d) => t + inflowFeeParts(d).bank_charge_kobo,
            0,
          ) +
          paidOut.reduce(
            (t, w) => t + Math.max(0, w.fee_kobo - bridgepayShareOfFee(w)),
            0,
          ),
      },
      truncated:
        donations.length === TRANSACTIONS_PER_MONTH ||
        withdrawals.length === TRANSACTIONS_PER_MONTH,
      items,
    };
  }

  private async findMerchant(merchantId: string): Promise<MerchantDocument> {
    if (!Types.ObjectId.isValid(merchantId))
      throw new NotFoundException('Organisation not found');
    const merchant = await this.merchantModel.findById(merchantId);
    if (!merchant) throw new NotFoundException('Organisation not found');
    return merchant;
  }
}

/**
 * A payment received: BridgePay's part of its fee and the bank's. Under the
 * pricing sheet BridgePay takes nothing from money received (the fee, if any,
 * is the bank's own charge); gifts booked before it kept BridgePay's fee.
 */
function inflowFeeParts(d: {
  fee_kobo: number;
  fee_breakdown?: {
    charged_by_bank?: boolean;
    bridgepay_fee_kobo?: number;
  } | null;
}): { bridgepay_fee_kobo: number; bank_charge_kobo: number } {
  if (d.fee_breakdown?.charged_by_bank) {
    const bridgepay = d.fee_breakdown.bridgepay_fee_kobo ?? 0;
    return {
      bridgepay_fee_kobo: bridgepay,
      bank_charge_kobo: d.fee_kobo - bridgepay,
    };
  }
  return { bridgepay_fee_kobo: d.fee_kobo, bank_charge_kobo: 0 };
}
