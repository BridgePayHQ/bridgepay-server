import { HttpStatus, Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { CustomException } from '@common/exceptions/custom.exception';
import { ErrorCodes } from '@common/exceptions/error-codes.enum';
import {
  MerchantRole,
  MerchantUser,
  MerchantUserDocument,
} from '../schemas/merchant-user.schema';
import { MerchantDocument } from '../schemas/merchant.schema';
import { Purpose, PurposeDocument } from '../schemas/purpose.schema';
import {
  TransferRequest,
  TransferRequestDocument,
  TransferRequestStatus,
} from '../schemas/transfer-request.schema';
import {
  Withdrawal,
  WithdrawalDocument,
  WithdrawalKind,
  WithdrawalQuote,
  WithdrawalQuoteDocument,
} from '../schemas/withdrawal.schema';
import { MerchantNotificationType } from '../schemas/merchant-notification.schema';
import { CAN_MOVE_MONEY, CAN_REQUEST_TRANSFERS } from '../merchant-roles';
import { staffStatus } from '../staff-status';
import { MerchantsService } from './merchants.service';
import { MerchantNotificationsService } from './merchant-notifications.service';
import { WithdrawalsService } from './withdrawals.service';

/** A request nobody decides on in a week lapses. */
export const TRANSFER_REQUEST_TTL_MS = 7 * 24 * 60 * 60 * 1_000;
/** A confirmation that claimed a request and then vanished (app killed, crash). */
const STALE_APPROVAL_MS = 10 * 60 * 1_000;
const LIST_LIMIT = 100;

const naira = (kobo: number) => `₦${(kobo / 100).toLocaleString('en-NG')}`;

export type TransferRequestFilter = 'pending' | 'all';

export interface TransferRequestView {
  id: string;
  status: TransferRequestStatus;
  amount_kobo: number;
  purpose: { id: string; name: string };
  beneficiary: {
    bank_name: string;
    bank_code: string;
    account_name: string;
    account_last4: string;
  };
  narration: string | null;
  note: string | null;
  requested_by: { id: string; name: string };
  requested_by_me: boolean;
  /** Whether the signed-in staff member can approve or decline it now. */
  can_decide: boolean;
  /** Whether the signed-in staff member can withdraw it (the one who asked). */
  can_cancel: boolean;
  decided_by: { id: string; name: string } | null;
  decided_at: string | null;
  decline_reason: string | null;
  /** The transfer it became, once approved. */
  transfer_id: string | null;
  expires_at: string;
  created_at: string;
}

/**
 * Transfers an approver asks for and a Super Admin, admin or treasurer
 * approves. A request holds no money: approving prices it again and sends
 * it through the normal transfer (MerchantTransfersService), under the
 * passcode of whoever approves.
 */
@Injectable()
export class TransferRequestsService {
  constructor(
    @InjectModel(TransferRequest.name)
    private readonly requestModel: Model<TransferRequestDocument>,
    @InjectModel(WithdrawalQuote.name)
    private readonly quoteModel: Model<WithdrawalQuoteDocument>,
    @InjectModel(Withdrawal.name)
    private readonly withdrawalModel: Model<WithdrawalDocument>,
    @InjectModel(Purpose.name)
    private readonly purposeModel: Model<PurposeDocument>,
    @InjectModel(MerchantUser.name)
    private readonly merchantUserModel: Model<MerchantUserDocument>,
    private readonly merchantsService: MerchantsService,
    private readonly withdrawalsService: WithdrawalsService,
    private readonly notifications: MerchantNotificationsService,
  ) {}

  // ─── Ask ──────────────────────────────────────────────────────────────────

  /**
   * Turns an approver's transfer quote into a request and tells everyone
   * who can approve it. The quote is used up; nothing is debited.
   */
  async create(
    staffId: string,
    dto: { quote_id: string; note?: string },
  ): Promise<TransferRequestView> {
    const { merchant, staff } = await this.merchantsService.getContext(staffId);
    if (!CAN_REQUEST_TRANSFERS.includes(staff.role)) {
      throw new CustomException(
        'You can send this transfer yourself. Only an approver asks for approval.',
        HttpStatus.FORBIDDEN,
        ErrorCodes.INSUFFICIENT_PERMISSIONS,
      );
    }
    this.assertCanTransfer(merchant);
    const merchantId = merchant._id.toString();

    if (!Types.ObjectId.isValid(dto.quote_id))
      throw new NotFoundException('Quote not found');
    // Claimed in one write, so the same quote can't become two requests.
    const quote = await this.quoteModel.findOneAndUpdate(
      {
        _id: dto.quote_id,
        merchant_id: merchantId,
        staff_id: staffId,
        kind: WithdrawalKind.TRANSFER,
        used: { $ne: true },
        expires_at: { $gt: new Date() },
      },
      { $set: { used: true } },
      { new: true },
    );
    if (!quote) {
      throw new CustomException(
        'This quote has expired or was already used. Start the transfer again.',
        400,
        ErrorCodes.TRANSFER_EXPIRED,
      );
    }

    const request = await this.requestModel.create({
      merchant_id: merchantId,
      purpose_id: quote.purpose_id,
      requested_by: staffId,
      amount_kobo: quote.amount_kobo,
      beneficiary: quote.beneficiary,
      narration: quote.narration ?? null,
      note: dto.note || null,
      status: TransferRequestStatus.PENDING,
      expires_at: new Date(Date.now() + TRANSFER_REQUEST_TTL_MS),
    });

    const purpose = await this.purposeModel
      .findById(quote.purpose_id)
      .select('name')
      .lean();
    const asker = fullName(staff);
    const deciders = await this.merchantUserModel
      .find({
        merchant_id: merchantId,
        role: { $in: CAN_MOVE_MONEY },
        is_deactivated: { $ne: true },
        deleted_at: null,
      })
      .select('_id invited_at invite_accepted_at')
      .lean();
    for (const decider of deciders) {
      if (staffStatus(decider) !== 'active') continue;
      this.notifications.notify({
        merchantId,
        staffId: decider._id.toString(),
        type: MerchantNotificationType.WITHDRAWAL,
        title: 'Transfer waiting for approval',
        message: `${asker} asked to send ${naira(quote.amount_kobo)} to ${quote.beneficiary.account_name}${purpose ? ` from ${purpose.name}` : ''}.`,
        referenceType: 'transfer_request',
        referenceId: request._id.toString(),
      });
    }

    return (await this.toViews([request.toObject()], staff))[0];
  }

  // ─── Read ─────────────────────────────────────────────────────────────────

  /** Newest first. Every staff member sees the organisation's requests. */
  async list(
    staffId: string,
    filter: TransferRequestFilter = 'all',
  ): Promise<TransferRequestView[]> {
    const { merchant, staff } = await this.merchantsService.getContext(staffId);
    const merchantId = merchant._id.toString();
    await this.tidy(merchantId);
    const requests = await this.requestModel
      .find({
        merchant_id: merchantId,
        ...(filter === 'pending'
          ? {
              status: {
                $in: [
                  TransferRequestStatus.PENDING,
                  TransferRequestStatus.APPROVING,
                ],
              },
            }
          : {}),
      })
      .sort({ created_at: -1 })
      .limit(LIST_LIMIT)
      .lean();
    return this.toViews(requests, staff);
  }

  async get(staffId: string, id: string): Promise<TransferRequestView> {
    const { merchant, staff } = await this.merchantsService.getContext(staffId);
    await this.tidy(merchant._id.toString());
    const request = await this.find(merchant._id.toString(), id);
    return (await this.toViews([request], staff))[0];
  }

  // ─── Decide ───────────────────────────────────────────────────────────────

  async decline(
    staffId: string,
    id: string,
    reason?: string,
  ): Promise<TransferRequestView> {
    const { merchant, staff } = await this.merchantsService.getContext(staffId);
    this.assertCanDecide(staff);
    const merchantId = merchant._id.toString();
    await this.tidy(merchantId);
    const current = await this.find(merchantId, id);
    if (current.requested_by === staffId) {
      throw new CustomException(
        'You asked for this transfer. Cancel it instead.',
        HttpStatus.FORBIDDEN,
        ErrorCodes.INSUFFICIENT_PERMISSIONS,
      );
    }
    const updated = await this.requestModel
      .findOneAndUpdate(
        {
          _id: current._id,
          merchant_id: merchantId,
          status: TransferRequestStatus.PENDING,
        },
        {
          $set: {
            status: TransferRequestStatus.DECLINED,
            decided_by: staffId,
            decided_at: new Date(),
            decline_reason: reason || null,
          },
        },
        { new: true },
      )
      .lean();
    if (!updated) throw this.alreadyDecided(current.status);

    this.notifications.notify({
      merchantId,
      staffId: updated.requested_by,
      type: MerchantNotificationType.WITHDRAWAL,
      title: 'Transfer declined',
      message: `${fullName(staff)} declined your request to send ${naira(updated.amount_kobo)} to ${updated.beneficiary.account_name}.${reason ? ` Reason: ${reason}` : ''}`,
      referenceType: 'transfer_request',
      referenceId: updated._id.toString(),
    });
    return (await this.toViews([updated], staff))[0];
  }

  /** The approver withdraws their own request while it waits. */
  async cancel(staffId: string, id: string): Promise<TransferRequestView> {
    const { merchant, staff } = await this.merchantsService.getContext(staffId);
    const merchantId = merchant._id.toString();
    await this.tidy(merchantId);
    const current = await this.find(merchantId, id);
    if (current.requested_by !== staffId) {
      throw new CustomException(
        'Only the person who asked can cancel this request.',
        HttpStatus.FORBIDDEN,
        ErrorCodes.INSUFFICIENT_PERMISSIONS,
      );
    }
    const updated = await this.requestModel
      .findOneAndUpdate(
        {
          _id: current._id,
          merchant_id: merchantId,
          status: TransferRequestStatus.PENDING,
        },
        {
          $set: {
            status: TransferRequestStatus.CANCELLED,
            decided_at: new Date(),
          },
        },
        { new: true },
      )
      .lean();
    if (!updated) throw this.alreadyDecided(current.status);
    return (await this.toViews([updated], staff))[0];
  }

  // ─── Approval (used by MerchantTransfersService) ──────────────────────────

  /** A request the staff member may price for approval now. */
  async forApproval(
    merchantId: string,
    staff: MerchantUserDocument,
    id: string,
  ) {
    this.assertCanDecide(staff);
    await this.tidy(merchantId);
    const request = await this.find(merchantId, id);
    if (request.requested_by === staff._id.toString()) {
      throw new CustomException(
        'Someone else has to approve a transfer you asked for.',
        HttpStatus.FORBIDDEN,
        ErrorCodes.INSUFFICIENT_PERMISSIONS,
      );
    }
    if (request.status !== TransferRequestStatus.PENDING) {
      throw this.alreadyDecided(request.status);
    }
    return request;
  }

  /**
   * Claims the request for one confirmation. Of two people approving at
   * once, one gets it. A retry of the same confirmation (same key) is let
   * through; the transfer path's idempotency returns what it made.
   */
  async claim(
    merchantId: string,
    requestId: string,
    staffId: string,
    approvalKey: string,
  ): Promise<void> {
    await this.tidy(merchantId);
    const claimed = await this.requestModel.findOneAndUpdate(
      {
        _id: requestId,
        merchant_id: merchantId,
        status: TransferRequestStatus.PENDING,
        requested_by: { $ne: staffId },
        expires_at: { $gt: new Date() },
      },
      {
        $set: {
          status: TransferRequestStatus.APPROVING,
          approval_key: approvalKey,
          approving_at: new Date(),
          decided_by: staffId,
        },
      },
      { new: true },
    );
    if (claimed) return;
    const current = await this.find(merchantId, requestId);
    const sameAttempt =
      current.approval_key === approvalKey &&
      (current.status === TransferRequestStatus.APPROVING ||
        current.status === TransferRequestStatus.APPROVED);
    if (sameAttempt) return;
    if (current.requested_by === staffId) {
      throw new CustomException(
        'Someone else has to approve a transfer you asked for.',
        HttpStatus.FORBIDDEN,
        ErrorCodes.INSUFFICIENT_PERMISSIONS,
      );
    }
    throw this.alreadyDecided(current.status);
  }

  /** The transfer went out: the request is approved and the asker told. */
  async complete(
    merchantId: string,
    requestId: string,
    approvalKey: string,
    withdrawalId: string,
  ): Promise<void> {
    const updated = await this.requestModel
      .findOneAndUpdate(
        {
          _id: requestId,
          merchant_id: merchantId,
          approval_key: approvalKey,
          status: TransferRequestStatus.APPROVING,
        },
        {
          $set: {
            status: TransferRequestStatus.APPROVED,
            decided_at: new Date(),
            withdrawal_id: withdrawalId,
          },
        },
        { new: true },
      )
      .lean();
    if (!updated) return; // a retry; already completed
    const approver = updated.decided_by
      ? await this.merchantUserModel
          .findById(updated.decided_by)
          .select('firstname lastname')
          .lean()
      : null;
    this.notifications.notify({
      merchantId,
      staffId: updated.requested_by,
      type: MerchantNotificationType.WITHDRAWAL,
      title: 'Transfer approved',
      message: `${approver ? fullName(approver) : 'Your team'} approved your request and sent ${naira(updated.amount_kobo)} to ${updated.beneficiary.account_name}.`,
      referenceType: 'withdrawal',
      referenceId: withdrawalId,
    });
  }

  /** The confirmation failed before any money moved: back in the queue. */
  async release(
    merchantId: string,
    requestId: string,
    approvalKey: string,
  ): Promise<void> {
    await this.requestModel.updateOne(
      {
        _id: requestId,
        merchant_id: merchantId,
        approval_key: approvalKey,
        status: TransferRequestStatus.APPROVING,
      },
      {
        $set: {
          status: TransferRequestStatus.PENDING,
          approval_key: null,
          approving_at: null,
          decided_by: null,
        },
      },
    );
  }

  // ─── Helpers ──────────────────────────────────────────────────────────────

  /**
   * Lapses requests past their week, and settles a claim whose confirmation
   * vanished: approved if its transfer exists, otherwise back in the queue.
   */
  private async tidy(merchantId: string): Promise<void> {
    const now = new Date();
    await this.requestModel.updateMany(
      {
        merchant_id: merchantId,
        status: TransferRequestStatus.PENDING,
        expires_at: { $lte: now },
      },
      { $set: { status: TransferRequestStatus.EXPIRED, decided_at: now } },
    );
    const stale = await this.requestModel
      .find({
        merchant_id: merchantId,
        status: TransferRequestStatus.APPROVING,
        approving_at: { $lte: new Date(now.getTime() - STALE_APPROVAL_MS) },
      })
      .lean();
    for (const request of stale) {
      const transfer = request.approval_key
        ? await this.withdrawalModel
            .findOne({
              merchant_id: merchantId,
              idempotency_key: request.approval_key,
            })
            .select('_id')
            .lean()
        : null;
      if (transfer) {
        await this.complete(
          merchantId,
          request._id.toString(),
          request.approval_key as string,
          transfer._id.toString(),
        );
      } else {
        await this.release(
          merchantId,
          request._id.toString(),
          request.approval_key as string,
        );
      }
    }
  }

  private async find(merchantId: string, id: string) {
    if (!Types.ObjectId.isValid(id))
      throw new NotFoundException('Transfer request not found');
    const request = await this.requestModel
      .findOne({ _id: id, merchant_id: merchantId })
      .lean();
    if (!request) throw new NotFoundException('Transfer request not found');
    return request;
  }

  private assertCanDecide(staff: { role: MerchantRole }) {
    if (CAN_MOVE_MONEY.includes(staff.role)) return;
    throw new CustomException(
      'Only a Super Admin, admin or treasurer can approve or decline a transfer.',
      HttpStatus.FORBIDDEN,
      ErrorCodes.INSUFFICIENT_PERMISSIONS,
    );
  }

  private assertCanTransfer(merchant: MerchantDocument) {
    const blocker = this.withdrawalsService.blockerFor(
      merchant,
      WithdrawalKind.TRANSFER,
    );
    if (blocker) {
      throw new CustomException(
        blocker,
        HttpStatus.FORBIDDEN,
        ErrorCodes.INSUFFICIENT_PERMISSIONS,
      );
    }
  }

  private alreadyDecided(status: TransferRequestStatus) {
    const what: Record<TransferRequestStatus, string> = {
      [TransferRequestStatus.PENDING]: 'is still waiting',
      [TransferRequestStatus.APPROVING]: 'is being approved by someone else',
      [TransferRequestStatus.APPROVED]: 'was already approved',
      [TransferRequestStatus.DECLINED]: 'was declined',
      [TransferRequestStatus.CANCELLED]: 'was cancelled',
      [TransferRequestStatus.EXPIRED]: 'expired',
    };
    return new CustomException(
      `This request ${what[status]}.`,
      HttpStatus.CONFLICT,
      ErrorCodes.RESOURCE_CONFLICT,
    );
  }

  private async toViews(
    requests: (TransferRequest & { _id: Types.ObjectId })[],
    me: MerchantUserDocument,
  ): Promise<TransferRequestView[]> {
    const meId = me._id.toString();
    const staffIds = new Set<string>();
    for (const r of requests) {
      staffIds.add(r.requested_by);
      if (r.decided_by) staffIds.add(r.decided_by);
    }
    const [people, purposes] = await Promise.all([
      this.merchantUserModel
        .find({ _id: { $in: [...staffIds] } })
        .select('firstname lastname')
        .lean(),
      this.purposeModel
        .find({ _id: { $in: [...new Set(requests.map((r) => r.purpose_id))] } })
        .select('name')
        .lean(),
    ]);
    const names = new Map(people.map((p) => [p._id.toString(), fullName(p)]));
    const purposeNames = new Map(
      purposes.map((p) => [p._id.toString(), p.name]),
    );
    const canDecide = CAN_MOVE_MONEY.includes(me.role);

    return requests.map((r) => {
      const pending = r.status === TransferRequestStatus.PENDING;
      const mine = r.requested_by === meId;
      return {
        id: r._id.toString(),
        status: r.status,
        amount_kobo: r.amount_kobo,
        purpose: {
          id: r.purpose_id,
          name: purposeNames.get(r.purpose_id) ?? '',
        },
        beneficiary: {
          bank_name: r.beneficiary.bank_name,
          bank_code: r.beneficiary.bank_code,
          account_name: r.beneficiary.account_name,
          account_last4: r.beneficiary.account_number.slice(-4),
        },
        narration: r.narration ?? null,
        note: r.note ?? null,
        requested_by: {
          id: r.requested_by,
          name: names.get(r.requested_by) ?? 'A former staff member',
        },
        requested_by_me: mine,
        can_decide: pending && canDecide && !mine,
        can_cancel: pending && mine,
        decided_by: r.decided_by
          ? {
              id: r.decided_by,
              name: names.get(r.decided_by) ?? 'A former staff member',
            }
          : null,
        decided_at: r.decided_at ? r.decided_at.toISOString() : null,
        decline_reason: r.decline_reason ?? null,
        transfer_id: r.withdrawal_id ?? null,
        expires_at: r.expires_at.toISOString(),
        created_at: r.created_at.toISOString(),
      };
    });
  }
}

function fullName(p: { firstname?: string; lastname?: string }): string {
  return `${p.firstname ?? ''} ${p.lastname ?? ''}`.trim() || 'A staff member';
}
