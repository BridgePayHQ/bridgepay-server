import {
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import type { PaginateModel } from 'mongoose';
import {
  MerchantNotification,
  MerchantNotificationDocument,
  MerchantNotificationType,
} from '../schemas/merchant-notification.schema';
import { Withdrawal, WithdrawalDocument } from '../schemas/withdrawal.schema';
import { logoFor } from '../bank-logos';
import { MerchantPushService } from './merchant-push.service';

/** The bank a transfer notice is about, for its avatar in the app. */
export interface NotificationBank {
  name: string;
  code: string;
  logo_url: string | null;
}

export interface NotifyInput {
  merchantId: string;
  /** Omit for an organisation-wide notice. */
  staffId?: string | null;
  type: MerchantNotificationType;
  title: string;
  message: string;
  referenceType?: 'donation' | 'withdrawal' | 'transfer_request' | null;
  referenceId?: string | null;
}

/**
 * In-app notifications for organisation staff (the bell on Home). Writes
 * are fire-and-forget from the ledger services: a notification that fails
 * to save must never fail the money movement it describes.
 */
@Injectable()
export class MerchantNotificationsService {
  private readonly logger = new Logger(MerchantNotificationsService.name);

  constructor(
    @InjectModel(MerchantNotification.name)
    private readonly notificationModel: PaginateModel<MerchantNotificationDocument>,
    @InjectModel(Withdrawal.name)
    private readonly withdrawalModel: Model<WithdrawalDocument>,
    @Optional() private readonly push?: MerchantPushService,
  ) {}

  /**
   * Creates a notification and pushes it to the recipients' phones; logs
   * rather than throws so callers stay simple. Organisation-wide notices
   * follow the organisation's push setting; a personal security notice is
   * always pushed.
   */
  notify(input: NotifyInput): void {
    void this.push?.send({
      merchantId: input.merchantId,
      staffId: input.staffId ?? null,
      title: input.title,
      body: input.message,
      alwaysSend:
        Boolean(input.staffId) &&
        input.type === MerchantNotificationType.SECURITY,
      ...(input.referenceType && input.referenceId
        ? {
            data: {
              referenceType: input.referenceType,
              referenceId: input.referenceId,
            },
          }
        : {}),
    });
    void this.notificationModel
      .create({
        merchant_id: input.merchantId,
        staff_id: input.staffId ?? null,
        type: input.type,
        title: input.title,
        message: input.message,
        reference_type: input.referenceType ?? null,
        reference_id: input.referenceId ?? null,
      })
      .catch((err: unknown) =>
        this.logger.error(
          `Could not save notification "${input.title}" for merchant ${input.merchantId}`,
          err,
        ),
      );
  }

  /** Everything the staff member can see: organisation-wide plus their own. */
  async list(merchantId: string, staffId: string, page = 1, limit = 30) {
    const result = await this.notificationModel.paginate(
      this.visibleTo(merchantId, staffId),
      {
        page,
        limit,
        sort: { created_at: -1 },
      },
    );
    const banks = await this.banksFor(merchantId, result.docs);
    return {
      ...result,
      docs: result.docs.map((n) => ({
        ...this.toView(n),
        bank:
          n.reference_type === 'withdrawal' && n.reference_id
            ? (banks.get(n.reference_id) ?? null)
            : null,
      })),
    };
  }

  async unreadCount(merchantId: string, staffId: string): Promise<number> {
    return this.notificationModel.countDocuments({
      ...this.visibleTo(merchantId, staffId),
      read_at: null,
    });
  }

  async markRead(merchantId: string, staffId: string, notificationId: string) {
    if (!Types.ObjectId.isValid(notificationId))
      throw new NotFoundException('Notification not found');
    const notification = await this.notificationModel.findOneAndUpdate(
      {
        _id: notificationId,
        ...this.visibleTo(merchantId, staffId),
        read_at: null,
      },
      { $set: { read_at: new Date() } },
      { new: true },
    );
    if (notification) return this.toView(notification);
    const existing = await this.notificationModel.findOne({
      _id: notificationId,
      ...this.visibleTo(merchantId, staffId),
    });
    if (!existing) throw new NotFoundException('Notification not found');
    return this.toView(existing); // already read
  }

  async markAllRead(
    merchantId: string,
    staffId: string,
  ): Promise<{ marked: number }> {
    const result = await this.notificationModel.updateMany(
      { ...this.visibleTo(merchantId, staffId), read_at: null },
      { $set: { read_at: new Date() } },
    );
    return { marked: result.modifiedCount };
  }

  /**
   * Clears notifications from this staff member's list: the given ones, or
   * every one they can see when `ids` is omitted. Others still see an
   * organisation-wide notice; nothing is deleted.
   */
  async clear(
    merchantId: string,
    staffId: string,
    ids?: string[],
  ): Promise<{ cleared: number }> {
    const filter: Record<string, unknown> = this.visibleTo(merchantId, staffId);
    if (ids) {
      const valid = ids.filter((id) => Types.ObjectId.isValid(id));
      if (valid.length === 0) return { cleared: 0 };
      filter._id = { $in: valid };
    }
    const result = await this.notificationModel.updateMany(filter, {
      $addToSet: { cleared_by: staffId },
    });
    return { cleared: result.modifiedCount };
  }

  /**
   * The bank each transfer notice on the page was about, in one query. A
   * transfer that can no longer be found simply has no bank.
   */
  private async banksFor(
    merchantId: string,
    notices: Pick<MerchantNotification, 'reference_type' | 'reference_id'>[],
  ): Promise<Map<string, NotificationBank>> {
    const ids = notices
      .filter((n) => n.reference_type === 'withdrawal' && n.reference_id)
      .map((n) => n.reference_id as string)
      .filter((id) => Types.ObjectId.isValid(id));
    if (ids.length === 0) return new Map();
    const withdrawals = await this.withdrawalModel
      .find({ _id: { $in: ids }, merchant_id: merchantId })
      .select({ beneficiary: 1 })
      .lean<
        { _id: Types.ObjectId; beneficiary?: Withdrawal['beneficiary'] }[]
      >()
      .exec();
    const banks = new Map<string, NotificationBank>();
    for (const w of withdrawals) {
      if (!w.beneficiary?.bank_name) continue;
      banks.set(String(w._id), {
        name: w.beneficiary.bank_name,
        code: w.beneficiary.bank_code,
        logo_url: logoFor({
          code: w.beneficiary.bank_code,
          name: w.beneficiary.bank_name,
        }),
      });
    }
    return banks;
  }

  /** What one staff member sees: organisation-wide plus their own, not cleared. */
  private visibleTo(merchantId: string, staffId: string) {
    return {
      merchant_id: merchantId,
      $or: [{ staff_id: null }, { staff_id: staffId }],
      cleared_by: { $ne: staffId },
    };
  }

  private toView(n: MerchantNotification & { _id: unknown }) {
    return {
      id: String(n._id),
      type: n.type,
      title: n.title,
      message: n.message,
      reference_type: n.reference_type,
      reference_id: n.reference_id,
      read_at: n.read_at ? n.read_at.toISOString() : null,
      created_at: n.created_at.toISOString(),
    };
  }
}
