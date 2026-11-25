import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { Merchant, MerchantDocument } from '../schemas/merchant.schema';
import {
  FeeSweepStatus,
  MerchantFeeSweep,
  MerchantFeeSweepDocument,
} from '../schemas/merchant-fee-sweep.schema';
import {
  ConsumerFeeSweep,
  ConsumerFeeSweepDocument,
} from '../../transfers/schemas/consumer-fee-sweep.schema';
import { MIN_SWEEP_KOBO } from '../fee-sweep';
import {
  emptyPeriod,
  type RevenueBusinessRow,
  type RevenueCollection,
  type RevenuePeriod,
  type RevenueReport,
} from '../revenue-report';
import { MerchantFeeSweepService } from './merchant-fee-sweep.service';

const DAY_MS = 86_400_000;
/** Collections listed on the admin page. */
const RECENT = 50;
/** A sweep recorded but with no final answer yet. */
const IN_PROGRESS = [
  FeeSweepStatus.PENDING,
  FeeSweepStatus.PROCESSING,
  FeeSweepStatus.FAILED,
];

interface SweepTotals {
  kobo: number;
  count: number;
}

/**
 * What BridgePay's fees have brought into the revenue account, for the
 * admin revenue page. Read-only: collecting is done by
 * ConsumerFeeSweepService (after each customer transfer) and
 * MerchantFeeSweepService (organisations, 02:00).
 */
@Injectable()
export class RevenueReportService {
  constructor(
    @InjectModel(Merchant.name)
    private readonly merchantModel: Model<MerchantDocument>,
    @InjectModel(MerchantFeeSweep.name)
    private readonly businessSweepModel: Model<MerchantFeeSweepDocument>,
    @InjectModel(ConsumerFeeSweep.name)
    private readonly customerSweepModel: Model<ConsumerFeeSweepDocument>,
    private readonly feeSweeps: MerchantFeeSweepService,
    private readonly configService: ConfigService,
  ) {}

  async report(now = new Date()): Promise<RevenueReport> {
    const [last24h, last7d, last30d, allTime, waiting, businesses, recent] =
      await Promise.all([
        this.collectedSince(new Date(now.getTime() - DAY_MS)),
        this.collectedSince(new Date(now.getTime() - 7 * DAY_MS)),
        this.collectedSince(new Date(now.getTime() - 30 * DAY_MS)),
        this.collectedSince(null),
        this.customerWaiting(),
        this.businesses(),
        this.recent(),
      ]);
    const account =
      this.configService.get<string>('SAFEHAVEN_REVENUE_ACCOUNT') ?? '';
    return {
      generated_at: now.toISOString(),
      revenue_account_last4: account ? account.slice(-4) : null,
      last_24h: last24h,
      last_7d: last7d,
      last_30d: last30d,
      all_time: allTime,
      waiting: {
        business_kobo: businesses.reduce((sum, b) => sum + b.waiting_kobo, 0),
        business_minimum_kobo: MIN_SWEEP_KOBO,
        customer_kobo: waiting.kobo,
        customer_count: waiting.count,
        needs_review_count: await this.needsReview(),
      },
      businesses,
      recent,
    };
  }

  // ─── Figures ──────────────────────────────────────────────────────────────

  /** Completed sweeps since `from` (all of them when null), by source. */
  private async collectedSince(from: Date | null): Promise<RevenuePeriod> {
    const [customer, business] = await Promise.all([
      this.completed(this.customerSweepModel, from),
      this.completed(this.businessSweepModel, from),
    ]);
    return {
      ...emptyPeriod(),
      customer_kobo: customer.kobo,
      customer_count: customer.count,
      business_kobo: business.kobo,
      business_count: business.count,
      total_kobo: customer.kobo + business.kobo,
    };
  }

  private async completed(
    model: Model<MerchantFeeSweepDocument> | Model<ConsumerFeeSweepDocument>,
    from: Date | null,
  ): Promise<SweepTotals> {
    const [row] = await (model as Model<MerchantFeeSweepDocument>).aggregate<{
      kobo: number;
      count: number;
    }>([
      {
        $match: {
          status: FeeSweepStatus.COMPLETED,
          ...(from && { completed_at: { $gte: from } }),
        },
      },
      {
        $group: {
          _id: null,
          kobo: { $sum: '$amount_kobo' },
          count: { $sum: 1 },
        },
      },
    ]);
    return { kobo: row?.kobo ?? 0, count: row?.count ?? 0 };
  }

  private async customerWaiting(): Promise<SweepTotals> {
    const [row] = await this.customerSweepModel.aggregate<{
      kobo: number;
      count: number;
    }>([
      { $match: { status: { $in: IN_PROGRESS } } },
      {
        $group: {
          _id: null,
          kobo: { $sum: '$amount_kobo' },
          count: { $sum: 1 },
        },
      },
    ]);
    return { kobo: row?.kobo ?? 0, count: row?.count ?? 0 };
  }

  private async needsReview(): Promise<number> {
    const filter = { status: FeeSweepStatus.NEEDS_REVIEW };
    const [customer, business] = await Promise.all([
      this.customerSweepModel.countDocuments(filter),
      this.businessSweepModel.countDocuments(filter),
    ]);
    return customer + business;
  }

  /** Every organisation that has earned BridgePay a fee, most waiting first. */
  private async businesses(): Promise<RevenueBusinessRow[]> {
    const merchants = await this.merchantModel
      .find({ account_number: { $ne: null } })
      .select('name')
      .lean();
    const rows = await Promise.all(
      merchants.map(async (m): Promise<RevenueBusinessRow> => {
        const id = m._id.toString();
        const [earnedKobo, collected] = await Promise.all([
          this.feeSweeps.earned(id),
          this.businessSweepModel.aggregate<{ kobo: number }>([
            { $match: { merchant_id: id, status: FeeSweepStatus.COMPLETED } },
            { $group: { _id: null, kobo: { $sum: '$amount_kobo' } } },
          ]),
        ]);
        const collectedKobo = collected[0]?.kobo ?? 0;
        return {
          id,
          name: m.name,
          earned_kobo: earnedKobo,
          collected_kobo: collectedKobo,
          waiting_kobo: Math.max(0, earnedKobo - collectedKobo),
        };
      }),
    );
    return rows
      .filter((r) => r.earned_kobo > 0 || r.collected_kobo > 0)
      .sort((a, b) => b.waiting_kobo - a.waiting_kobo);
  }

  private async recent(): Promise<RevenueCollection[]> {
    const [customer, business] = await Promise.all([
      this.customerSweepModel
        .find({})
        .sort({ created_at: -1 })
        .limit(RECENT)
        .select('reference amount_kobo status completed_at created_at')
        .lean(),
      this.businessSweepModel
        .find({})
        .sort({ created_at: -1 })
        .limit(RECENT)
        .select('merchant_id reference amount_kobo status completed_at created_at')
        .lean(),
    ]);
    const merchants = await this.merchantModel
      .find({ _id: { $in: business.map((s) => s.merchant_id) } })
      .select('name')
      .lean();
    const names = new Map(merchants.map((m) => [m._id.toString(), m.name]));
    const rows: RevenueCollection[] = [
      ...customer.map((s) => ({
        source: 'customer' as const,
        reference: s.reference,
        amount_kobo: s.amount_kobo,
        status: s.status,
        name: null,
        at: (s.completed_at ?? s.created_at).toISOString(),
      })),
      ...business.map((s) => ({
        source: 'business' as const,
        reference: s.reference,
        amount_kobo: s.amount_kobo,
        status: s.status,
        name: names.get(s.merchant_id) ?? null,
        at: (s.completed_at ?? s.created_at).toISOString(),
      })),
    ];
    return rows.sort((a, b) => b.at.localeCompare(a.at)).slice(0, RECENT);
  }
}
