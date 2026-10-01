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
import { bucketTerms } from '../organisation-terms';
import { OrganisationType } from '../schemas/merchant.schema';
import {
  Withdrawal,
  WithdrawalDocument,
  WithdrawalStatus,
} from '../schemas/withdrawal.schema';

/** Payouts that may still debit or refund their purpose. */
const OPEN_WITHDRAWAL_STATUSES = [
  WithdrawalStatus.PENDING_APPROVAL,
  WithdrawalStatus.PENDING_DEBIT,
  WithdrawalStatus.PROCESSING,
  WithdrawalStatus.NEEDS_REVIEW,
];

const MAX_PURPOSES = 50;

/**
 * Purposes (tithe, building fund, zakat… for a non-profit; called "pockets"
 * for a business) and what each raised in a month. All amounts are kobo;
 * "raised" figures come from the donations ledger.
 */
@Injectable()
export class PurposesService {
  private readonly logger = new Logger(PurposesService.name);

  constructor(
    @InjectModel(Purpose.name)
    private readonly purposeModel: Model<PurposeDocument>,
    @InjectModel(Withdrawal.name)
    private readonly withdrawalModel: Model<WithdrawalDocument>,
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
    const word = bucketTerms(merchant.type);
    assertRole(staff, CAN_MANAGE_PURPOSES, `add a ${word.one}`);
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
        `An organisation can have up to ${MAX_PURPOSES} ${word.many}.`,
        { name: [`Delete a ${word.one} you no longer use first.`] },
        ErrorCodes.VALIDATION_ERROR,
      );
    }
    if (duplicate) {
      throw new ValidationException(
        `A ${word.one} with this name already exists.`,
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
    assertRole(
      staff,
      CAN_MANAGE_PURPOSES,
      `rename a ${bucketTerms(merchant.type).one}`,
    );
    const purpose = await this.findActive(merchant._id.toString(), purposeId);
    purpose.name = name.trim();
    await purpose.save();
    return this.toItem(purpose);
  }

  /** Soft-deletes; refused for General (DON-13) and while money is still in it. */
  async remove(staffId: string, purposeId: string): Promise<void> {
    const { merchant, staff } = await this.merchantsService.getContext(staffId);
    const word = bucketTerms(merchant.type);
    assertRole(staff, CAN_MANAGE_PURPOSES, `delete a ${word.one}`);
    const purpose = await this.findActive(merchant._id.toString(), purposeId);
    if (purpose.is_default) {
      throw new ValidationException(
        `The General ${word.one} can’t be deleted.`,
        {
          id: [
            'General is where money without a named destination lands, so it always exists.',
          ],
        },
        ErrorCodes.VALIDATION_ERROR,
      );
    }
    if (purpose.balance_kobo > 0) {
      throw new ValidationException(
        `Move or withdraw this ${word.one}’s balance before deleting it.`,
        { id: [`A ${word.one} with money in it can’t be deleted.`] },
        ErrorCodes.VALIDATION_ERROR,
      );
    }
    // A payout from this purpose that could still fail would refund into
    // it; it can't be deleted until those are settled.
    const open = await this.withdrawalModel.countDocuments({
      purpose_id: purpose._id.toString(),
      status: { $in: OPEN_WITHDRAWAL_STATUSES },
    });
    if (open > 0) {
      throw new ValidationException(
        `A transfer from this ${word.one} is still in progress. You can delete it once that transfer has finished.`,
        { id: [`A ${word.one} with a transfer in progress can’t be deleted.`] },
        ErrorCodes.VALIDATION_ERROR,
      );
    }
    // One guarded write, not check-then-save: a gift or a move landing
    // between the checks above and this line must not end up in a deleted
    // purpose. `pending_moves` is non-empty while a move is in flight.
    const deleted = await this.purposeModel.updateOne(
      {
        _id: purpose._id,
        status: PurposeStatus.ACTIVE,
        // Exactly zero: a negative balance is a shortfall to settle, not hide.
        balance_kobo: 0,
        $or: [
          { pending_moves: { $exists: false } },
          { pending_moves: { $size: 0 } },
        ],
      },
      { $set: { status: PurposeStatus.DELETED, deleted_at: new Date() } },
    );
    if (deleted.modifiedCount === 0) {
      throw new ValidationException(
        `Money is moving into or out of this ${word.one} right now. Try again in a moment.`,
        { id: [`A ${word.one} with money in it can’t be deleted.`] },
        ErrorCodes.VALIDATION_ERROR,
      );
    }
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
      // Whether the app should offer "Move money" between these (pockets are
      // a business tool; POST /merchant/purposes/move enforces it).
      can_move: merchant.type === OrganisationType.BUSINESS,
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
