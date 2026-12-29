import { HttpStatus, Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { CustomException } from '@common/exceptions/custom.exception';
import { ErrorCodes } from '@common/exceptions/error-codes.enum';
import {
  PayLinkPayment,
  PayLinkPaymentDocument,
} from '../schemas/pay-link-payment.schema';

/** Money paid through a payment link can leave the organisation after this long. */
export const PAY_LINK_HOLD_MS = 24 * 60 * 60 * 1000;

export interface PocketHold {
  /** Paid through payment links in the last 24 hours, still held. */
  held_kobo: number;
  /** When the next part is free to pay out; null when nothing is held. */
  next_release_at: Date | null;
  /** When all of it is free. */
  released_at: Date | null;
}

const NOTHING_HELD: PocketHold = {
  held_kobo: 0,
  next_release_at: null,
  released_at: null,
};

/**
 * Payment link collections are held for 24 hours before they can be paid
 * out (a withdrawal to the settlement account, a transfer, or a move to
 * another pocket, which would carry it past the hold). The day gives time
 * to catch a disputed or fraudulent payment before the money is gone.
 *
 * Nothing is moved: the hold is worked out from the payments booked into
 * each pocket in the last 24 hours, so it lifts by itself.
 */
@Injectable()
export class PayLinkHoldService {
  constructor(
    @InjectModel(PayLinkPayment.name)
    private readonly paymentModel: Model<PayLinkPaymentDocument>,
  ) {}

  /** What is held in each of an organisation's pockets, by pocket id. */
  async byPocket(
    merchantId: string,
    now = new Date(),
  ): Promise<Map<string, PocketHold>> {
    const rows = await this.paymentModel.aggregate<{
      _id: string;
      held_kobo: number;
      first: Date;
      last: Date;
    }>([
      {
        $match: {
          merchant_id: merchantId,
          booked_at: { $gt: new Date(now.getTime() - PAY_LINK_HOLD_MS) },
        },
      },
      {
        $group: {
          _id: '$purpose_id',
          held_kobo: { $sum: { $ifNull: ['$forward_kobo', 0] } },
          first: { $min: '$booked_at' },
          last: { $max: '$booked_at' },
        },
      },
    ]);
    return new Map(
      rows
        .filter((r) => r.held_kobo > 0)
        .map((r) => [
          r._id,
          {
            held_kobo: r.held_kobo,
            next_release_at: new Date(r.first.getTime() + PAY_LINK_HOLD_MS),
            released_at: new Date(r.last.getTime() + PAY_LINK_HOLD_MS),
          },
        ]),
    );
  }

  async forPocket(
    merchantId: string,
    purposeId: string,
    now = new Date(),
  ): Promise<PocketHold> {
    return (await this.byPocket(merchantId, now)).get(purposeId) ?? NOTHING_HELD;
  }

  /** What can leave a pocket now: its balance less what is held. */
  static available(
    balanceKobo: number,
    hold: Pick<PocketHold, 'held_kobo'>,
  ): number {
    return Math.max(0, balanceKobo - hold.held_kobo);
  }

  /**
   * Refuses to take more out of a pocket than is free of the hold. `action`
   * finishes "this … needs": "payout", "transfer", "move".
   */
  async assertAvailable(
    merchantId: string,
    pocket: { _id: unknown; name: string; balance_kobo: number },
    neededKobo: number,
    action: string,
  ): Promise<void> {
    const hold = await this.forPocket(merchantId, String(pocket._id));
    if (hold.held_kobo === 0) return;
    const available = PayLinkHoldService.available(pocket.balance_kobo, hold);
    if (neededKobo <= available) return;
    throw new CustomException(
      `${naira(hold.held_kobo)} in ${pocket.name} came in through payment links in the last 24 hours and can’t be paid out yet. This ${action} needs ${naira(neededKobo)}; ${naira(available)} is available now, and the next part is free ${whenText(hold.next_release_at!)}.`,
      HttpStatus.BAD_REQUEST,
      ErrorCodes.INSUFFICIENT_FUNDS,
    );
  }
}

function naira(kobo: number): string {
  return `₦${(kobo / 100).toLocaleString('en-NG', { maximumFractionDigits: 2 })}`;
}

/** "at 3:15 PM on 30 Dec", Lagos time. */
function whenText(at: Date): string {
  const time = at.toLocaleTimeString('en-NG', {
    hour: 'numeric',
    minute: '2-digit',
    timeZone: 'Africa/Lagos',
  });
  const day = at.toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
    timeZone: 'Africa/Lagos',
  });
  return `at ${time} on ${day}`;
}
