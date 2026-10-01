import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import {
  MerchantBeneficiary,
  MerchantBeneficiaryDocument,
} from '../schemas/merchant-beneficiary.schema';
import {
  Withdrawal,
  WithdrawalDocument,
  WithdrawalKind,
} from '../schemas/withdrawal.schema';
import { CAN_MOVE_MONEY, assertRole } from '../merchant-roles';
import { MerchantsService } from './merchants.service';
import { logoFor } from '../bank-logos';

/** How many saved recipients the Send screen lists. */
const LIST_LIMIT = 50;

export interface BeneficiaryView {
  id: string;
  bank_code: string;
  bank_name: string;
  account_number: string;
  account_name: string;
  logo_url: string | null;
  last_sent_at: Date;
  transfer_count: number;
}

/**
 * Saved recipients: every account the organisation sends a transfer to is
 * remembered, most recent first, so sending again starts from a tap. The
 * account is still confirmed by name enquiry on every transfer.
 */
@Injectable()
export class MerchantBeneficiariesService {
  private readonly logger = new Logger(MerchantBeneficiariesService.name);

  constructor(
    @InjectModel(MerchantBeneficiary.name)
    private readonly beneficiaryModel: Model<MerchantBeneficiaryDocument>,
    @InjectModel(Withdrawal.name)
    private readonly withdrawalModel: Model<WithdrawalDocument>,
    private readonly merchantsService: MerchantsService,
  ) {}

  async list(staffId: string): Promise<BeneficiaryView[]> {
    const { merchant } = await this.merchantsService.getContext(staffId);
    const saved = await this.beneficiaryModel
      .find({ merchant_id: merchant._id.toString() })
      .sort({ last_sent_at: -1 })
      .limit(LIST_LIMIT)
      .lean();
    return saved.map((b) => ({
      id: String(b._id),
      bank_code: b.bank_code,
      bank_name: b.bank_name,
      account_number: b.account_number,
      account_name: b.account_name,
      logo_url: logoFor({ code: b.bank_code, name: b.bank_name }),
      last_sent_at: b.last_sent_at,
      transfer_count: b.transfer_count,
    }));
  }

  async remove(staffId: string, id: string): Promise<{ removed: true }> {
    const { staff, merchant } = await this.merchantsService.getContext(staffId);
    assertRole(staff, CAN_MOVE_MONEY, 'remove saved recipients');
    const result = Types.ObjectId.isValid(id)
      ? await this.beneficiaryModel.deleteOne({
          _id: id,
          merchant_id: merchant._id.toString(),
        })
      : { deletedCount: 0 };
    if (result.deletedCount === 0) {
      throw new NotFoundException('Saved recipient not found');
    }
    return { removed: true };
  }

  /**
   * Saves (or refreshes) the recipient of a transfer that was sent. Best
   * effort: a transfer never fails because its recipient couldn't be saved.
   */
  async remember(withdrawalId: string): Promise<void> {
    try {
      const w = await this.withdrawalModel.findById(withdrawalId).lean();
      if (!w || w.kind !== WithdrawalKind.TRANSFER || !w.debited_at) return;
      const b = w.beneficiary;
      await this.beneficiaryModel.updateOne(
        {
          merchant_id: w.merchant_id,
          bank_code: b.bank_code,
          account_number: b.account_number,
        },
        {
          $set: {
            bank_name: b.bank_name,
            account_name: b.account_name,
            last_sent_at: w.created_at ?? new Date(),
          },
          $inc: { transfer_count: 1 },
        },
        { upsert: true },
      );
    } catch (err) {
      this.logger.warn(
        `Couldn't save the recipient of ${withdrawalId}: ${(err as Error).message}`,
      );
    }
  }
}
