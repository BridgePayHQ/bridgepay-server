import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import {
  Donation,
  DonationDocument,
  DonationSource,
} from '../schemas/donation.schema';
import { Withdrawal, WithdrawalDocument } from '../schemas/withdrawal.schema';
import { Purpose, PurposeDocument } from '../schemas/purpose.schema';
import {
  PURPOSE_MOVE_SETTLED,
  PurposeMove,
  PurposeMoveDocument,
} from '../schemas/purpose-move.schema';
import { logoFor } from '../bank-logos';

/** Africa/Lagos is UTC+1 all year, so a month boundary is 23:00 UTC the day before. */
const LAGOS_OFFSET_HOURS = 1;

export interface MonthRange {
  /** "YYYY-MM" */
  month: string;
  start: Date;
  /** Exclusive. */
  end: Date;
}

export interface RaisedByPurpose {
  raised_kobo: number;
  donation_count: number;
}

/** What the app renders as one row of "recent activity". */
export interface ActivityItem {
  id: string;
  /**
   * `move_in` / `move_out`: money moved between two of the organisation's
   * own purposes. Only listed for one purpose at a time, never in the
   * organisation-wide feed, where the two sides would cancel out.
   */
  type: 'donation' | 'withdrawal' | 'move_in' | 'move_out';
  /** For a move: the name of the purpose on the other side. */
  counterparty_name: string | null;
  purpose_name: string;
  amount_kobo: number;
  created_at: string;
  /**
   * Withdrawals and transfers: the bank paid, with its hosted logo path
   * (or null), so the app can show it as an avatar. Null otherwise.
   */
  bank: {
    name: string;
    code: string;
    logo_url: string | null;
    is_bridgepay?: boolean;
  } | null;
}

type MoveRow = PurposeMove & { _id: Types.ObjectId };

/**
 * Read-only ledger queries shared by the dashboard, purposes and
 * withdrawals services. Kept dependency-free (models only) so none of the
 * services that use it have to import each other.
 */
@Injectable()
export class MerchantActivityService {
  constructor(
    @InjectModel(Donation.name)
    private readonly donationModel: Model<DonationDocument>,
    @InjectModel(Withdrawal.name)
    private readonly withdrawalModel: Model<WithdrawalDocument>,
    @InjectModel(Purpose.name)
    private readonly purposeModel: Model<PurposeDocument>,
    @InjectModel(PurposeMove.name)
    private readonly moveModel: Model<PurposeMoveDocument>,
  ) {}

  /** Parses "YYYY-MM" (or the current Lagos month) into UTC bounds. */
  monthRange(month?: string): MonthRange {
    let year: number;
    let monthIndex: number;
    if (month) {
      const [y, m] = month.split('-').map(Number);
      year = y;
      monthIndex = m - 1;
    } else {
      const lagosNow = new Date(Date.now() + LAGOS_OFFSET_HOURS * 3_600_000);
      year = lagosNow.getUTCFullYear();
      monthIndex = lagosNow.getUTCMonth();
    }
    return {
      month: `${year}-${String(monthIndex + 1).padStart(2, '0')}`,
      start: new Date(Date.UTC(year, monthIndex, 1, -LAGOS_OFFSET_HOURS)),
      end: new Date(Date.UTC(year, monthIndex + 1, 1, -LAGOS_OFFSET_HOURS)),
    };
  }

  /** Net giving and gift count per purpose inside a range. */
  async raisedByPurpose(
    merchantId: string,
    range: MonthRange,
  ): Promise<Map<string, RaisedByPurpose>> {
    const rows = await this.donationModel.aggregate<{
      _id: string;
      raised_kobo: number;
      donation_count: number;
    }>([
      {
        $match: {
          merchant_id: merchantId,
          created_at: { $gte: range.start, $lt: range.end },
        },
      },
      {
        $group: {
          _id: '$purpose_id',
          raised_kobo: { $sum: '$net_kobo' },
          donation_count: { $sum: 1 },
        },
      },
    ]);
    return new Map(
      rows.map((r) => [
        r._id,
        { raised_kobo: r.raised_kobo, donation_count: r.donation_count },
      ]),
    );
  }

  /** Net giving and gift count across all purposes inside a range. */
  async givingSummary(
    merchantId: string,
    range: MonthRange,
  ): Promise<RaisedByPurpose> {
    const perPurpose = await this.raisedByPurpose(merchantId, range);
    let raised_kobo = 0;
    let donation_count = 0;
    for (const row of perPurpose.values()) {
      raised_kobo += row.raised_kobo;
      donation_count += row.donation_count;
    }
    return { raised_kobo, donation_count };
  }

  /**
   * The latest donations and withdrawals merged by time. Optionally limited
   * to one purpose and one month (the purpose detail screen), in which case
   * money moved into or out of that purpose from another is listed too.
   */
  async recentActivity(
    merchantId: string,
    options: { limit: number; purposeId?: string; range?: MonthRange },
  ): Promise<ActivityItem[]> {
    const timeFilter = options.range
      ? { created_at: { $gte: options.range.start, $lt: options.range.end } }
      : {};
    const purposeFilter = options.purposeId
      ? { purpose_id: options.purposeId }
      : {};

    const { purposeId } = options;
    // Moves belong to one purpose's history only; the organisation-wide feed
    // skips the query altogether.
    const movesPromise: Promise<MoveRow[]> = purposeId
      ? this.moveModel
          .find({
            merchant_id: merchantId,
            status: { $in: PURPOSE_MOVE_SETTLED },
            $or: [{ from_purpose_id: purposeId }, { to_purpose_id: purposeId }],
            ...timeFilter,
          })
          .sort({ created_at: -1 })
          .limit(options.limit)
          .lean<MoveRow[]>()
          .exec()
      : Promise.resolve([]);
    const [donations, withdrawals, moves] = await Promise.all([
      this.donationModel
        .find({ merchant_id: merchantId, ...purposeFilter, ...timeFilter })
        .sort({ created_at: -1 })
        .limit(options.limit)
        .lean(),
      this.withdrawalModel
        .find({ merchant_id: merchantId, ...purposeFilter, ...timeFilter })
        .sort({ created_at: -1 })
        .limit(options.limit)
        .lean(),
      movesPromise,
    ]);

    const purposeIds = new Set<string>();
    for (const d of donations) purposeIds.add(d.purpose_id);
    for (const w of withdrawals) purposeIds.add(w.purpose_id);
    for (const m of moves) {
      purposeIds.add(m.from_purpose_id);
      purposeIds.add(m.to_purpose_id);
    }
    const names = await this.purposeNames([...purposeIds]);

    const items: ActivityItem[] = [
      ...donations.map((d) => ({
        id: String(d._id),
        type: 'donation' as const,
        counterparty_name: d.is_anonymous ? null : d.donor_name,
        // Where the money came from: the BridgePay app, or the sending bank
        // (the app finds its name and logo in the bank list by code).
        bank:
          d.source === DonationSource.APP
            ? {
                name: 'BridgePay',
                code: '',
                logo_url: null,
                is_bridgepay: true,
              }
            : d.payer_bank_code
              ? { name: '', code: d.payer_bank_code, logo_url: null }
              : null,
        purpose_name: names.get(d.purpose_id) ?? 'Purpose',
        amount_kobo: d.amount_kobo,
        created_at: d.created_at.toISOString(),
      })),
      ...withdrawals.map((w) => ({
        id: String(w._id),
        type: 'withdrawal' as const,
        counterparty_name: w.beneficiary.account_name,
        bank: {
          name: w.beneficiary.bank_name,
          code: w.beneficiary.bank_code,
          logo_url: logoFor({
            code: w.beneficiary.bank_code,
            name: w.beneficiary.bank_name,
          }),
        },
        purpose_name: names.get(w.purpose_id) ?? 'Purpose',
        amount_kobo: w.amount_kobo,
        created_at: w.created_at.toISOString(),
      })),
      ...moves.map((m) => {
        const isOut = m.from_purpose_id === purposeId;
        const other = isOut ? m.to_purpose_id : m.from_purpose_id;
        return {
          id: String(m._id),
          type: isOut ? ('move_out' as const) : ('move_in' as const),
          counterparty_name: names.get(other) ?? null,
          bank: null,
          purpose_name: names.get(purposeId ?? '') ?? 'Purpose',
          amount_kobo: m.amount_kobo,
          created_at: m.created_at.toISOString(),
        };
      }),
    ];
    items.sort((a, b) => (a.created_at < b.created_at ? 1 : -1));
    return items.slice(0, options.limit);
  }

  async purposeNames(ids: string[]): Promise<Map<string, string>> {
    if (ids.length === 0) return new Map();
    const purposes = await this.purposeModel
      .find({ _id: { $in: ids.map((id) => new Types.ObjectId(id)) } })
      .select('name')
      .lean();
    return new Map(purposes.map((p) => [String(p._id), p.name]));
  }
}
