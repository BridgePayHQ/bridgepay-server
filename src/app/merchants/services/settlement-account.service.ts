import {
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import type { PaginateModel } from 'mongoose';
import { CustomException } from '@common/exceptions/custom.exception';
import { ValidationException } from '@common/exceptions/validation.exception';
import { ErrorCodes } from '@common/exceptions/error-codes.enum';
import {
  Merchant,
  MerchantDocument,
  MerchantStatus,
} from '../schemas/merchant.schema';
import { MerchantRole } from '../schemas/merchant-user.schema';
import { MerchantNotificationType } from '../schemas/merchant-notification.schema';
import {
  SettlementRequest,
  SettlementRequestDocument,
  SettlementRequestStatus,
} from '../schemas/settlement-request.schema';
import {
  AdminSettlementRequestsQueryDto,
  RequestSettlementAccountDto,
} from '../dtos/settlement-account.dto';
import { matchSettlementName } from '../settlement-name-match';
import { isSafeHavenMocked } from '../safehaven-mock';
import { MerchantsService } from './merchants.service';
import { MerchantNotificationsService } from './merchant-notifications.service';
import { MerchantTransfersService } from './merchant-transfers.service';

/** Declined tries allowed in a day before the Super Admin must call support. */
export const MAX_DECLINES_PER_DAY = 5;
const DAY_MS = 24 * 60 * 60 * 1000;
const HISTORY_LIMIT = 10;

type RequestLike = Pick<
  SettlementRequest,
  | 'bank_name'
  | 'bank_code'
  | 'account_number'
  | 'account_name'
  | 'status'
  | 'auto_check'
  | 'review_note'
  | 'reviewed_at'
  | 'created_at'
> & { _id: unknown };

/**
 * Settings → Settlement account: where the organisation's payouts go.
 *
 * Two checks before an account is used (compliance and security):
 *  1. Automatic, when the Super Admin asks: name enquiry gives the bank's
 *     name for the account, and it must be the organisation's CAC name
 *     (settlement-name-match.ts). If not, the request is declined at once.
 *  2. Manual: BridgePay operations look at every request that passed and
 *     approve or reject it. Name enquiry runs again at approval, so an
 *     account that changed hands in the meantime is not approved.
 * The current settlement account keeps working until a new one is approved.
 */
@Injectable()
export class SettlementAccountService {
  private readonly logger = new Logger(SettlementAccountService.name);

  constructor(
    @InjectModel(SettlementRequest.name)
    private readonly requestModel: PaginateModel<SettlementRequestDocument>,
    @InjectModel(Merchant.name)
    private readonly merchantModel: Model<MerchantDocument>,
    private readonly configService: ConfigService,
    private readonly merchantsService: MerchantsService,
    private readonly transfers: MerchantTransfersService,
    private readonly notifications: MerchantNotificationsService,
  ) {}

  // ─── The organisation's side ──────────────────────────────────────────────

  async get(staffId: string) {
    const { merchant, staff } = await this.merchantsService.getContext(staffId);
    return this.view(merchant, staff.role === MerchantRole.OWNER);
  }

  /** The Super Admin names an account; the automatic check runs at once. */
  async request(staffId: string, dto: RequestSettlementAccountDto) {
    const { merchant, staff } = await this.merchantsService.getContext(staffId);
    this.assertOwner(staff.role);
    if (
      merchant.status === MerchantStatus.SUSPENDED ||
      merchant.status === MerchantStatus.DEACTIVATED
    ) {
      throw new CustomException(
        'This organisation’s account is not active. Please contact support.',
        HttpStatus.FORBIDDEN,
        ErrorCodes.INSUFFICIENT_PERMISSIONS,
      );
    }
    const merchantId = merchant._id.toString();
    const current = merchant.settlement_account;
    if (
      current?.verified &&
      current.bank_code === dto.bank_code &&
      current.account_number === dto.account_number
    ) {
      throw new ValidationException(
        'This is already your settlement account.',
        { account_number: ['Choose a different account.'] },
      );
    }

    // Guessing account numbers until a name matches is not allowed.
    const declines = await this.requestModel.countDocuments({
      merchant_id: merchantId,
      status: SettlementRequestStatus.DECLINED,
      created_at: { $gte: new Date(Date.now() - DAY_MS) },
    });
    if (declines >= MAX_DECLINES_PER_DAY) {
      throw new CustomException(
        'Too many accounts were declined today. Try again tomorrow, or contact support.',
        HttpStatus.TOO_MANY_REQUESTS,
        ErrorCodes.IDENTITY_LOOKUP_LIMIT,
      );
    }

    const cacName = merchant.account_name?.trim() || null;
    if (!cacName) {
      throw new CustomException(
        'We can’t check a settlement account until your organisation’s BridgePay account is ready. Please contact support.',
        HttpStatus.CONFLICT,
        ErrorCodes.RESOURCE_CONFLICT,
      );
    }

    const { beneficiary, enquiryRef } = await this.transfers.confirmBeneficiary(
      merchant,
      dto.bank_code,
      dto.account_number,
    );
    // Mocked SafeHaven names every account "Test Account …": use the CAC
    // name so the rest of the flow can be tried outside production.
    const accountName = this.mocked() ? cacName : beneficiary.account_name;
    const match = matchSettlementName(accountName, cacName);
    const status = match.matched
      ? SettlementRequestStatus.PENDING_REVIEW
      : SettlementRequestStatus.DECLINED;

    // One request waits for operations at a time: a new one replaces it.
    if (match.matched) {
      await this.requestModel.updateMany(
        {
          merchant_id: merchantId,
          status: SettlementRequestStatus.PENDING_REVIEW,
        },
        {
          $set: {
            status: SettlementRequestStatus.CANCELLED,
            reviewed_by: staffId,
            reviewed_at: new Date(),
            review_note: 'Replaced by a newer request.',
          },
        },
      );
    }

    const request = await this.requestModel.create({
      merchant_id: merchantId,
      bank_code: beneficiary.bank_code,
      bank_name: beneficiary.bank_name,
      account_number: beneficiary.account_number,
      account_name: accountName,
      name_enquiry_reference: enquiryRef,
      auto_check: { ...match, cac_name: cacName, checked_at: new Date() },
      status,
      requested_by: staffId,
      replaces_last4: current?.account_number.slice(-4) ?? null,
    });

    const last4 = beneficiary.account_number.slice(-4);
    if (match.matched) {
      this.notifications.notify({
        merchantId,
        type: MerchantNotificationType.SECURITY,
        title: 'Settlement account sent for review',
        message: `${beneficiary.bank_name} ••••${last4} (${accountName}) matches your CAC name. BridgePay will review it before payouts go there.`,
      });
      this.logger.log(
        `Settlement request ${request._id.toString()} for merchant ${merchantId} passed the name check (••••${last4})`,
      );
    } else {
      this.logger.warn(
        `Settlement request ${request._id.toString()} for merchant ${merchantId} declined: "${accountName}" is not "${cacName}"`,
      );
    }

    return {
      decision: status,
      message: match.matched
        ? 'The account name matches your CAC name. BridgePay will review it, usually within one working day.'
        : `Declined: the account name “${accountName}” is not your organisation’s CAC name “${cacName}”. Use an account in the organisation’s registered name.`,
      ...(await this.view(merchant, true)),
    };
  }

  /** The Super Admin withdraws the request waiting for review. */
  async cancel(staffId: string) {
    const { merchant, staff } = await this.merchantsService.getContext(staffId);
    this.assertOwner(staff.role);
    const result = await this.requestModel.updateOne(
      {
        merchant_id: merchant._id.toString(),
        status: SettlementRequestStatus.PENDING_REVIEW,
      },
      {
        $set: {
          status: SettlementRequestStatus.CANCELLED,
          reviewed_by: staffId,
          reviewed_at: new Date(),
          review_note: 'Cancelled by the Super Admin.',
        },
      },
    );
    if (result.modifiedCount === 0) {
      throw new NotFoundException('No settlement account is waiting for review.');
    }
    return this.view(merchant, true);
  }

  // ─── BridgePay operations ─────────────────────────────────────────────────

  async adminList(query: AdminSettlementRequestsQueryDto) {
    const filter: Record<string, unknown> = {};
    if (query.status) filter.status = query.status;
    if (query.merchant_id) filter.merchant_id = query.merchant_id;
    const page = await this.requestModel.paginate(filter, {
      page: query.page ?? 1,
      limit: query.limit ?? 20,
      // Oldest first while waiting, so nothing sits at the bottom forever.
      sort:
        query.status === SettlementRequestStatus.PENDING_REVIEW
          ? { created_at: 1 }
          : { created_at: -1 },
      lean: true,
    });
    const ids = [...new Set(page.docs.map((r) => r.merchant_id))].filter(
      (id) => Types.ObjectId.isValid(id),
    );
    const merchants = await this.merchantModel
      .find({ _id: { $in: ids } })
      .select('name registration_number status account_name settlement_account')
      .lean();
    const byId = new Map(merchants.map((m) => [m._id.toString(), m]));
    return {
      ...page,
      docs: page.docs.map((r) =>
        this.adminView(r, byId.get(r.merchant_id) ?? null),
      ),
    };
  }

  async adminGet(id: string) {
    const request = await this.findRequest(id);
    const merchant = await this.merchantModel
      .findById(request.merchant_id)
      .select('name registration_number status account_name settlement_account')
      .lean();
    return this.adminView(request.toObject(), merchant);
  }

  /** The manual check: the account becomes the settlement account. */
  async approve(id: string, adminId: string, note?: string) {
    const request = await this.findPending(id);
    const merchant = await this.merchantModel.findById(request.merchant_id);
    if (!merchant) throw new NotFoundException('Organisation not found');

    // Ask the bank again: the account must still be in the CAC name.
    const cacName = merchant.account_name?.trim() || null;
    let accountName = request.account_name;
    if (!this.mocked()) {
      const { beneficiary } = await this.transfers.confirmBeneficiary(
        merchant,
        request.bank_code,
        request.account_number,
      );
      accountName = beneficiary.account_name;
    }
    const match = cacName
      ? matchSettlementName(accountName, cacName)
      : { matched: false, reason: 'No CAC name on record.' };
    if (!match.matched) {
      throw new ValidationException(
        `The bank now names this account “${accountName}”, which is not the CAC name${cacName ? ` “${cacName}”` : ''}. Reject the request instead.`,
        { id: [match.reason] },
      );
    }

    const now = new Date();
    const claimed = await this.requestModel.updateOne(
      { _id: request._id, status: SettlementRequestStatus.PENDING_REVIEW },
      {
        $set: {
          status: SettlementRequestStatus.APPROVED,
          reviewed_by: adminId,
          reviewed_at: now,
          review_note: note ?? null,
          approval_account_name: accountName,
        },
      },
    );
    if (claimed.modifiedCount === 0) {
      throw new CustomException(
        'Someone else has just decided this request.',
        HttpStatus.CONFLICT,
        ErrorCodes.RESOURCE_CONFLICT,
      );
    }

    const previous = merchant.settlement_account;
    merchant.settlement_account = {
      bank_name: request.bank_name,
      bank_code: request.bank_code,
      account_number: request.account_number,
      account_name: accountName,
      verified: true,
      request_id: request._id.toString(),
      approved_by: adminId,
      approved_at: now,
    };
    merchant.markModified('settlement_account');
    await merchant.save();

    const last4 = request.account_number.slice(-4);
    this.notifications.notify({
      merchantId: merchant._id.toString(),
      type: MerchantNotificationType.SECURITY,
      title: 'Settlement account approved',
      message: `Payouts now go to ${request.bank_name} ••••${last4} (${accountName}).${previous ? ` ••••${previous.account_number.slice(-4)} is no longer used.` : ''} If you didn’t ask for this, contact support now.`,
    });
    this.logger.log(
      `Settlement request ${id} approved by admin ${adminId}: merchant ${merchant._id.toString()} now settles to ••••${last4}${previous ? ` (was ••••${previous.account_number.slice(-4)})` : ''}`,
    );
    return this.adminGet(id);
  }

  async reject(id: string, adminId: string, note: string) {
    const request = await this.findPending(id);
    const claimed = await this.requestModel.updateOne(
      { _id: request._id, status: SettlementRequestStatus.PENDING_REVIEW },
      {
        $set: {
          status: SettlementRequestStatus.REJECTED,
          reviewed_by: adminId,
          reviewed_at: new Date(),
          review_note: note,
        },
      },
    );
    if (claimed.modifiedCount === 0) {
      throw new CustomException(
        'Someone else has just decided this request.',
        HttpStatus.CONFLICT,
        ErrorCodes.RESOURCE_CONFLICT,
      );
    }
    this.notifications.notify({
      merchantId: request.merchant_id,
      type: MerchantNotificationType.SECURITY,
      title: 'Settlement account not approved',
      message: `${request.bank_name} ••••${request.account_number.slice(-4)} was not approved: ${note}`,
    });
    this.logger.log(`Settlement request ${id} rejected by admin ${adminId}`);
    return this.adminGet(id);
  }

  // ─── Helpers ──────────────────────────────────────────────────────────────

  private async view(merchant: MerchantDocument, canRequest: boolean) {
    const merchantId = merchant._id.toString();
    const history = await this.requestModel
      .find({ merchant_id: merchantId })
      .sort({ created_at: -1 })
      .limit(HISTORY_LIMIT)
      .lean();
    const current = merchant.settlement_account;
    const pending =
      history.find((r) => r.status === SettlementRequestStatus.PENDING_REVIEW) ??
      null;
    return {
      cac_name: merchant.account_name ?? null,
      current: current?.verified
        ? {
            bank_name: current.bank_name,
            account_name: current.account_name,
            account_last4: current.account_number.slice(-4),
            approved_at: current.approved_at ?? null,
          }
        : null,
      pending: pending ? this.requestView(pending) : null,
      history: history.map((r) => this.requestView(r)),
      can_request: canRequest,
    };
  }

  private requestView(r: RequestLike) {
    return {
      id: String(r._id),
      bank_name: r.bank_name,
      bank_code: r.bank_code,
      account_name: r.account_name,
      account_last4: r.account_number.slice(-4),
      status: r.status,
      name_check: { matched: r.auto_check.matched, reason: r.auto_check.reason },
      review_note: r.review_note,
      reviewed_at: r.reviewed_at,
      created_at: r.created_at,
    };
  }

  private adminView(
    r: SettlementRequest & { _id: unknown },
    merchant: {
      _id: unknown;
      name: string;
      registration_number: string;
      status: MerchantStatus;
      account_name: string | null;
      settlement_account: Merchant['settlement_account'];
    } | null,
  ) {
    return {
      id: String(r._id),
      status: r.status,
      bank_name: r.bank_name,
      bank_code: r.bank_code,
      // Operations see the whole number: they may need to check it with the bank.
      account_number: r.account_number,
      account_name: r.account_name,
      auto_check: r.auto_check,
      requested_by: r.requested_by,
      replaces_last4: r.replaces_last4,
      reviewed_by: r.reviewed_by,
      reviewed_at: r.reviewed_at,
      review_note: r.review_note,
      approval_account_name: r.approval_account_name,
      created_at: r.created_at,
      organisation: merchant
        ? {
            id: String(merchant._id),
            name: merchant.name,
            registration_number: merchant.registration_number,
            status: merchant.status,
            cac_name: merchant.account_name,
            current_settlement: merchant.settlement_account?.verified
              ? {
                  bank_name: merchant.settlement_account.bank_name,
                  account_name: merchant.settlement_account.account_name,
                  account_last4:
                    merchant.settlement_account.account_number.slice(-4),
                }
              : null,
          }
        : null,
    };
  }

  private async findRequest(id: string) {
    const request = Types.ObjectId.isValid(id)
      ? await this.requestModel.findById(id)
      : null;
    if (!request) throw new NotFoundException('Settlement request not found');
    return request;
  }

  private async findPending(id: string) {
    const request = await this.findRequest(id);
    if (request.status !== SettlementRequestStatus.PENDING_REVIEW) {
      throw new CustomException(
        `This request is already ${request.status.replace('_', ' ')}.`,
        HttpStatus.CONFLICT,
        ErrorCodes.RESOURCE_CONFLICT,
      );
    }
    return request;
  }

  private assertOwner(role: MerchantRole) {
    if (role !== MerchantRole.OWNER) {
      throw new CustomException(
        'Only the Super Admin can change the settlement account.',
        HttpStatus.FORBIDDEN,
        ErrorCodes.INSUFFICIENT_PERMISSIONS,
      );
    }
  }

  private mocked(): boolean {
    return isSafeHavenMocked(this.configService);
  }
}
