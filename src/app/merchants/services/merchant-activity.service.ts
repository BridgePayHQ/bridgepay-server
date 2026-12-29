import { BadRequestException, Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import {
  Donation,
  DonationDocument,
  DonationSource,
} from '../schemas/donation.schema';
import {
  Withdrawal,
  WithdrawalDocument,
  WithdrawalStatus,
} from '../schemas/withdrawal.schema';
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
  /**
   * "YYYY-MM" for a month; from periodRange also "all" (all time) or
   * "YYYY-MM-DD..YYYY-MM-DD" (chosen dates).
   */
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
  /**
   * Withdrawals and transfers only: where the payout stands, lowercased as
   * in the withdrawals list ("processing", "completed", "failed", …).
   */
  status?: string;
}

/** Which way the money went: everything, money in (payments), money out (transfers). */
export type TransactionDirection = 'all' | 'in' | 'out';

/** One page of a month's transaction history. */
export interface TransactionsPage {
  /** "YYYY-MM" */
  month: string;
  /** The whole month, whatever the direction filter. */
  money_in_kobo: number;
  /** Transfers sent in the month, less those that failed or were reversed. */
  money_out_kobo: number;
  transactions: ActivityItem[];
  next_cursor: string | null;
}

/** Transfers that took no money in the end, so not counted as money out. */
const UNPAID_WITHDRAWAL_STATUSES = [
  WithdrawalStatus.FAILED,
  WithdrawalStatus.REVERSED,
];

type MoveRow = PurposeMove & { _id: Types.ObjectId };
type DonationRow = Donation & { _id: Types.ObjectId };
type WithdrawalRow = Withdrawal & { _id: Types.ObjectId };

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

  /**
   * The period a list or export covers (merchant Transactions, Donations):
   * chosen dates (`from` and `to`, Lagos calendar days, both included), a
   * month, or all time when neither is given.
   */
  periodRange(query: {
    month?: string;
    from?: string;
    to?: string;
  }): MonthRange {
    const { month, from, to } = query;
    if (from || to) {
      if (!from || !to) {
        throw new BadRequestException('from and to go together');
      }
      if (from > to) {
        throw new BadRequestException('from must be on or before to');
      }
      const [fy, fm, fd] = from.split('-').map(Number);
      const [ty, tm, td] = to.split('-').map(Number);
      return {
        month: `${from}..${to}`,
        start: new Date(Date.UTC(fy, fm - 1, fd, -LAGOS_OFFSET_HOURS)),
        end: new Date(Date.UTC(ty, tm - 1, td + 1, -LAGOS_OFFSET_HOURS)),
      };
    }
    if (month) return this.monthRange(month);
    // All time: BridgePay holds nothing before 2000 or after next year.
    return {
      month: 'all',
      start: new Date(Date.UTC(2000, 0, 1)),
      end: new Date(Date.UTC(new Date().getUTCFullYear() + 2, 0, 1)),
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
        .lean<DonationRow[]>(),
      this.withdrawalModel
        .find({ merchant_id: merchantId, ...purposeFilter, ...timeFilter })
        .sort({ created_at: -1 })
        .limit(options.limit)
        .lean<WithdrawalRow[]>(),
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
      ...donations.map((d) => this.donationItem(d, names)),
      ...withdrawals.map((w) => this.withdrawalItem(w, names)),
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

  /**
   * A month of money in (payments) and money out (transfers), newest first,
   * cursor-paged. Moves between the organisation's own pockets are left out,
   * as in the dashboard feed: the two sides would cancel out.
   *
   * Each page reads `limit + 1` rows from both collections past the cursor
   * and merges them: anything that belongs on this page is among those, and
   * the extra row says whether another page follows.
   */
  async transactions(
    merchantId: string,
    options: {
      range: MonthRange;
      direction: TransactionDirection;
      cursor?: string;
      limit: number;
    },
  ): Promise<TransactionsPage> {
    const { range, direction, limit } = options;
    const monthFilter = {
      merchant_id: merchantId,
      created_at: { $gte: range.start, $lt: range.end },
    };
    const cursor = options.cursor ? decodeCursor(options.cursor) : null;
    const pageFilter = cursor
      ? {
          ...monthFilter,
          $or: [
            { created_at: { $lt: cursor.createdAt } },
            { created_at: cursor.createdAt, _id: { $lt: cursor.id } },
          ],
        }
      : monthFilter;

    const [donations, withdrawals, moneyIn, moneyOut] = await Promise.all([
      direction === 'out'
        ? Promise.resolve([] as DonationRow[])
        : this.donationModel
            .find(pageFilter)
            .sort({ created_at: -1, _id: -1 })
            .limit(limit + 1)
            .lean<DonationRow[]>(),
      direction === 'in'
        ? Promise.resolve([] as WithdrawalRow[])
        : this.withdrawalModel
            .find(pageFilter)
            .sort({ created_at: -1, _id: -1 })
            .limit(limit + 1)
            .lean<WithdrawalRow[]>(),
      this.sumKobo(this.donationModel, monthFilter),
      this.sumKobo(this.withdrawalModel, {
        ...monthFilter,
        status: { $nin: UNPAID_WITHDRAWAL_STATUSES },
      }),
    ]);

    const merged = [
      ...donations.map((row) => ({ row, kind: 'donation' as const })),
      ...withdrawals.map((row) => ({ row, kind: 'withdrawal' as const })),
    ].sort((a, b) => newestFirst(a.row, b.row));
    const hasMore = merged.length > limit;
    const page = merged.slice(0, limit);

    const names = await this.purposeNames([
      ...new Set(page.map((p) => p.row.purpose_id)),
    ]);
    const last = page[page.length - 1]?.row;

    return {
      month: range.month,
      money_in_kobo: moneyIn,
      money_out_kobo: moneyOut,
      transactions: page.map((p) =>
        p.kind === 'donation'
          ? this.donationItem(p.row, names)
          : this.withdrawalItem(p.row, names),
      ),
      next_cursor:
        hasMore && last
          ? encodeCursor(last.created_at, String(last._id))
          : null,
    };
  }

  private async sumKobo(
    model: Model<DonationDocument> | Model<WithdrawalDocument>,
    match: Record<string, unknown>,
  ): Promise<number> {
    const rows = await (model as Model<DonationDocument>).aggregate<{
      total: number;
    }>([
      { $match: match },
      { $group: { _id: null, total: { $sum: '$amount_kobo' } } },
    ]);
    return rows[0]?.total ?? 0;
  }

  private donationItem(
    d: DonationRow,
    names: Map<string, string>,
  ): ActivityItem {
    return {
      id: String(d._id),
      type: 'donation',
      counterparty_name: d.is_anonymous ? null : d.donor_name,
      // Where the money came from: the BridgePay app, or the sending bank
      // (the app finds its name and logo in the bank list by code).
      bank:
        d.source === DonationSource.APP
          ? { name: 'BridgePay', code: '', logo_url: null, is_bridgepay: true }
          : d.payer_bank_code
            ? { name: '', code: d.payer_bank_code, logo_url: null }
            : null,
      purpose_name: names.get(d.purpose_id) ?? 'Purpose',
      amount_kobo: d.amount_kobo,
      created_at: d.created_at.toISOString(),
    };
  }

  private withdrawalItem(
    w: WithdrawalRow,
    names: Map<string, string>,
  ): ActivityItem {
    return {
      id: String(w._id),
      type: 'withdrawal',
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
      status: w.status.toLowerCase(),
    };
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

/** Newest first; the id breaks a tie, as in the page filter. */
function newestFirst(
  a: { created_at: Date; _id: Types.ObjectId },
  b: { created_at: Date; _id: Types.ObjectId },
): number {
  const byTime = b.created_at.getTime() - a.created_at.getTime();
  if (byTime !== 0) return byTime;
  return String(b._id).localeCompare(String(a._id));
}

/** Same opaque format as the donations list: base64url of "ISO|id". */
function encodeCursor(createdAt: Date, id: string): string {
  return Buffer.from(`${createdAt.toISOString()}|${id}`).toString('base64url');
}

function decodeCursor(
  cursor: string,
): { createdAt: Date; id: Types.ObjectId } | null {
  try {
    const [iso, id] = Buffer.from(cursor, 'base64url')
      .toString('utf8')
      .split('|');
    const createdAt = new Date(iso);
    if (Number.isNaN(createdAt.getTime()) || !Types.ObjectId.isValid(id))
      return null;
    return { createdAt, id: new Types.ObjectId(id) };
  } catch {
    return null;
  }
}
