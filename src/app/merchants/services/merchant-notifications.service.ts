import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Types } from 'mongoose';
import type { PaginateModel } from 'mongoose';
import {
  MerchantNotification,
  MerchantNotificationDocument,
  MerchantNotificationType,
} from '../schemas/merchant-notification.schema';

export interface NotifyInput {
  merchantId: string;
  /** Omit for an organisation-wide notice. */
  staffId?: string | null;
  type: MerchantNotificationType;
  title: string;
  message: string;
  referenceType?: 'donation' | 'withdrawal' | null;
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
  ) {}

  /** Creates a notification; logs rather than throws so callers stay simple. */
  notify(input: NotifyInput): void {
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
    return { ...result, docs: result.docs.map((n) => this.toView(n)) };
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
