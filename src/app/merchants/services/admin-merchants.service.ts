import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { Types } from 'mongoose';
import type { PaginateModel } from 'mongoose';
import { ValidationException } from '@common/exceptions/validation.exception';
import { ErrorCodes } from '@common/exceptions/error-codes.enum';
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
import { AdminMerchantsQueryDto, ApproveMerchantDto } from '../dtos/ledger.dto';
import { MerchantNotificationsService } from './merchant-notifications.service';
import { MerchantNotificationType } from '../schemas/merchant-notification.schema';

/** BridgePay operations' view of organisations: review, approve, suspend (MER-03). */
@Injectable()
export class AdminMerchantsService {
  private readonly logger = new Logger(AdminMerchantsService.name);

  constructor(
    @InjectModel(Merchant.name)
    private readonly merchantModel: PaginateModel<MerchantDocument>,
    @InjectModel(MerchantUser.name)
    private readonly merchantUserModel: PaginateModel<MerchantUserDocument>,
    private readonly configService: ConfigService,
    private readonly safeHavenService: SafeHavenService,
    private readonly notifications: MerchantNotificationsService,
  ) {}

  async list(query: AdminMerchantsQueryDto) {
    const filter: Record<string, unknown> = {};
    if (query.status) filter.status = query.status;
    if (query.search) {
      const re = new RegExp(escapeRegExp(query.search.trim()), 'i');
      filter.$or = [{ name: re }, { registration_number: re }, { email: re }];
    }
    return this.merchantModel.paginate(filter, {
      page: query.page,
      limit: query.limit,
      sort: { created_at: -1 },
    });
  }

  async get(merchantId: string) {
    const merchant = await this.findMerchant(merchantId);
    const staff = await this.merchantUserModel
      .find({ merchant_id: merchant._id.toString() })
      .sort({ created_at: 1 })
      .lean();
    return { merchant, staff };
  }

  /**
   * Activates an organisation with its verified settlement account. The
   * account is confirmed by SafeHaven name enquiry unless SafeHaven is mocked.
   */
  async approve(merchantId: string, adminId: string, dto: ApproveMerchantDto) {
    const merchant = await this.findMerchant(merchantId);

    let accountName = dto.account_name?.trim() ?? '';
    if (this.configService.get<string>('SAFEHAVEN_MOCK_ENABLED') !== 'true') {
      const enquiry = await this.safeHavenService.transfers().nameEnquiry({
        bankCode: dto.bank_code,
        accountNumber: dto.account_number,
      });
      accountName = enquiry.accountName;
    }
    if (!accountName) {
      throw new ValidationException(
        'The settlement account could not be verified.',
        { account_number: ['Name enquiry returned no account name.'] },
        ErrorCodes.VALIDATION_ERROR,
      );
    }

    merchant.settlement_account = {
      bank_name: dto.bank_name.trim(),
      bank_code: dto.bank_code,
      account_number: dto.account_number,
      account_name: accountName,
      verified: true,
    };
    merchant.status = MerchantStatus.ACTIVE;
    merchant.approved_at = new Date();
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

  private async findMerchant(merchantId: string): Promise<MerchantDocument> {
    if (!Types.ObjectId.isValid(merchantId))
      throw new NotFoundException('Organisation not found');
    const merchant = await this.merchantModel.findById(merchantId);
    if (!merchant) throw new NotFoundException('Organisation not found');
    return merchant;
  }
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
