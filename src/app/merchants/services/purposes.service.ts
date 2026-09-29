import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { ValidationException } from '@common/exceptions/validation.exception';
import { ErrorCodes } from '@common/exceptions/error-codes.enum';
import {
  Purpose,
  PurposeDocument,
  PurposeStatus,
} from '../schemas/purpose.schema';
import { CreatePurposeDto } from '../dtos/purposes.dto';
import { MerchantActivityService } from './merchant-activity.service';
import { MerchantsService } from './merchants.service';
import { assertRole, CAN_MANAGE_PURPOSES } from '../merchant-roles';

const MAX_PURPOSES = 50;

/**
 * Giving purposes (tithe, building fund, zakat…) and what each raised in a
 * month. All amounts are kobo; "raised" figures come from the donations
 * ledger.
 */
@Injectable()
export class PurposesService {
  private readonly logger = new Logger(PurposesService.name);

  constructor(
    @InjectModel(Purpose.name)
    private readonly purposeModel: Model<PurposeDocument>,
    private readonly merchantsService: MerchantsService,
    private readonly activity: MerchantActivityService,
  ) {}

  // ─── List & manage ────────────────────────────────────────────────────────

  async list(staffId: string) {
    const { merchant } = await this.merchantsService.getContext(staffId);
    const purposes = await this.activePurposes(merchant._id.toString());
    return purposes.map((p) => this.toItem(p));
  }

  async create(staffId: string, dto: CreatePurposeDto) {
    const { merchant, staff } = await this.merchantsService.getContext(staffId);
    assertRole(staff, CAN_MANAGE_PURPOSES, 'add a purpose');
    const merchantId = merchant._id.toString();
    const name = dto.name.trim();

    const [count, duplicate] = await Promise.all([
      this.purposeModel.countDocuments({
        merchant_id: merchantId,
        status: PurposeStatus.ACTIVE,
      }),
      this.purposeModel.exists({
        merchant_id: merchantId,
        status: PurposeStatus.ACTIVE,
        name: new RegExp(`^${escapeRegExp(name)}$`, 'i'),
      }),
    ]);
    if (count >= MAX_PURPOSES) {
      throw new ValidationException(
        `An organisation can have up to ${MAX_PURPOSES} purposes.`,
        { name: ['Delete a purpose you no longer use first.'] },
        ErrorCodes.VALIDATION_ERROR,
      );
    }
    if (duplicate) {
      throw new ValidationException(
        'A purpose with this name already exists.',
        { name: ['Choose a different name.'] },
        ErrorCodes.RESOURCE_ALREADY_EXISTS,
      );
    }

    const purpose = await this.purposeModel.create({
      merchant_id: merchantId,
      name,
      icon: dto.icon,
      color: dto.color,
    });
    this.logger.log(`Purpose "${name}" created for merchant ${merchantId}`);
    return this.toItem(purpose);
  }

  async rename(staffId: string, purposeId: string, name: string) {
    const { merchant, staff } = await this.merchantsService.getContext(staffId);
    assertRole(staff, CAN_MANAGE_PURPOSES, 'rename a purpose');
    const purpose = await this.findActive(merchant._id.toString(), purposeId);
    purpose.name = name.trim();
    await purpose.save();
    return this.toItem(purpose);
  }

  /** Soft-deletes; refused for General (DON-13) and while money is still in it. */
  async remove(staffId: string, purposeId: string): Promise<void> {
    const { merchant, staff } = await this.merchantsService.getContext(staffId);
    assertRole(staff, CAN_MANAGE_PURPOSES, 'delete a purpose');
    const purpose = await this.findActive(merchant._id.toString(), purposeId);
    if (purpose.is_default) {
      throw new ValidationException(
        'The General purpose can’t be deleted.',
        {
          id: [
            'General is where gifts without a purpose land, so it always exists.',
          ],
        },
        ErrorCodes.VALIDATION_ERROR,
      );
    }
    if (purpose.balance_kobo > 0) {
      throw new ValidationException(
        'Withdraw this purpose’s balance before deleting it.',
        { id: ['A purpose with money in it can’t be deleted.'] },
        ErrorCodes.VALIDATION_ERROR,
      );
    }
    purpose.status = PurposeStatus.DELETED;
    purpose.deleted_at = new Date();
    await purpose.save();
    this.logger.log(
      `Purpose ${purposeId} deleted for merchant ${merchant._id.toString()}`,
    );
  }

  // ─── Insight & detail ─────────────────────────────────────────────────────

  /** A month of giving, in total and per purpose. */
  async getInsight(staffId: string, month?: string) {
    const { merchant } = await this.merchantsService.getContext(staffId);
    const merchantId = merchant._id.toString();
    const range = this.activity.monthRange(month);
    const [purposes, raised] = await Promise.all([
      this.activePurposes(merchantId),
      this.activity.raisedByPurpose(merchantId, range),
    ]);

    const items = purposes.map((p) =>
      this.toInsightItem(p, raised.get(p._id.toString())),
    );
    return {
      month: range.month,
      raised_kobo: items.reduce((s, p) => s + p.raised_kobo, 0),
      donation_count: items.reduce((s, p) => s + p.donation_count, 0),
      purposes: items,
    };
  }

  /** One purpose for one month: what it raised plus the money that moved in it. */
  async getDetail(staffId: string, purposeId: string, month?: string) {
    const { merchant } = await this.merchantsService.getContext(staffId);
    const merchantId = merchant._id.toString();
    const purpose = await this.findActive(merchantId, purposeId);
    const range = this.activity.monthRange(month);

    const [raised, activity] = await Promise.all([
      this.activity.raisedByPurpose(merchantId, range),
      this.activity.recentActivity(merchantId, { limit: 50, purposeId, range }),
    ]);
    return {
      month: range.month,
      purpose: this.toInsightItem(purpose, raised.get(purposeId)),
      activity,
    };
  }

  // ─── Helpers ──────────────────────────────────────────────────────────────

  private activePurposes(merchantId: string): Promise<PurposeDocument[]> {
    return this.purposeModel
      .find({ merchant_id: merchantId, status: PurposeStatus.ACTIVE })
      .sort({ is_default: -1, created_at: 1 });
  }

  private async findActive(
    merchantId: string,
    purposeId: string,
  ): Promise<PurposeDocument> {
    if (!Types.ObjectId.isValid(purposeId))
      throw new NotFoundException('Purpose not found');
    const purpose = await this.purposeModel.findOne({
      _id: purposeId,
      merchant_id: merchantId,
      status: PurposeStatus.ACTIVE,
    });
    if (!purpose) throw new NotFoundException('Purpose not found');
    return purpose;
  }

  private toItem(p: PurposeDocument) {
    return {
      id: p._id.toString(),
      name: p.name,
      icon: p.icon,
      color: p.color,
      is_default: p.is_default,
      balance_kobo: p.balance_kobo,
    };
  }

  private toInsightItem(
    p: PurposeDocument,
    raised?: { raised_kobo: number; donation_count: number },
  ) {
    return {
      ...this.toItem(p),
      raised_kobo: raised?.raised_kobo ?? 0,
      donation_count: raised?.donation_count ?? 0,
    };
  }
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
