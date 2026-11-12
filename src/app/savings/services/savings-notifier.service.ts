import { Injectable, Logger } from '@nestjs/common';
import { formatKobo } from '@common/utils/money.util';
import { NotificationService } from '../../notifications/notification.service';
import { NotificationActivityType } from '../../notifications/schemas/notification.schema';

/** In-app / push notifications about savings (plan §4.6 "Notifications"). */
@Injectable()
export class SavingsNotifier {
  private readonly logger = new Logger(SavingsNotifier.name);

  constructor(private readonly notificationService: NotificationService) {}

  naira(kobo: number): string {
    return `₦${formatKobo(kobo)}`;
  }

  /** Never throws: a notification failing must not fail a money move. */
  async notify(
    userId: string,
    planId: string,
    title: string,
    message: string,
    metadata: Record<string, unknown> = {},
  ): Promise<void> {
    try {
      await this.notificationService.enqueueNotification({
        receiver_id: userId,
        activity_type: NotificationActivityType.SAVINGS,
        title,
        message,
        reference_id: planId,
        reference_type: 'savings_plan',
        metadata,
      });
    } catch (err) {
      this.logger.warn(
        `Savings notification "${title}" for user ${userId} failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
}
