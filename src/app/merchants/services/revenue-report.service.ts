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
import {
  Transaction,
  TransactionDocument,
  TransactionType,
} from '../../transactions/schemas/transaction.schema';
import { TransactionStatus } from '@common/schemas/status.schema';
import {
  FeeCollection,
  FeeCollectionDocument,
} from '../../transfers/schemas/fee-collection.schema';
import { MIN_SWEEP_KOBO } from '../fee-sweep';
import {
  emptyPeriod,
  type RevenueBills,
  type RevenueBusinessRow,
  type RevenueCollection,
  type RevenuePeriod,
  type RevenueReport,
} from '../revenue-report';
import { MerchantFeeSweepService } from './merchant-fee-sweep.service';
import { DAY_MS } from '../../../common/constants/time';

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

/** Customer sweeps, apart: transfer fees, and bill commission. */
interface CustomerTotals {
  transfers: SweepTotals;
  bills: SweepTotals;
}

/**
 * What BridgePay's fees have brought into the revenue account, for the
 * admin revenue page. Read-only: collecting is done by
 * FeeCollectionService (customers, nightly at 1:00 am, one
 * transfer per customer) and MerchantFeeSweepService (organisations, at the
 * same time).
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
    @InjectModel(Transaction.name)
    private readonly transactionModel: Model<TransactionDocument>,
    @InjectModel(FeeCollection.name)
    private readonly collectionModel: Model<FeeCollectionDocument>,
  ) {}

  async report(now = new Date()): Promise<RevenueReport> {
    const [last24h, last7d, last30d, allTime, waiting, businesses, recent, bills] =
      await Promise.all([
        this.collectedSince(new Date(now.getTime() - DAY_MS)),
        this.collectedSince(new Date(now.getTime() - 7 * DAY_MS)),
        this.collectedSince(new Date(now.getTime() - 30 * DAY_MS)),
        this.collectedSince(null),
        this.customerWaiting(),
        this.businesses(),
        this.recent(),
        this.billCommission(),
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
        customer_kobo: waiting.transfers.kobo,
        customer_count: waiting.transfers.count,
        bills_kobo: waiting.bills.kobo,
        bills_count: waiting.bills.count,
        needs_review_count: await this.needsReview(),
      },
      bills: { ...bills, collected_kobo: allTime.bills_kobo },
      businesses,
      recent,
    };
  }

  // ─── Figures ──────────────────────────────────────────────────────────────

  /** Completed sweeps since `from` (all of them when null), by source. */
  private async collectedSince(from: Date | null): Promise<RevenuePeriod> {
    const [customer, business] = await Promise.all([
      this.customerSweeps({
        status: FeeSweepStatus.COMPLETED,
        ...(from && { completed_at: { $gte: from } }),
      }),
      this.businessCompleted(from),
    ]);
    return {
      ...emptyPeriod(),
      customer_kobo: customer.transfers.kobo,
      customer_count: customer.transfers.count,
      bills_kobo: customer.bills.kobo,
      bills_count: customer.bills.count,
      business_kobo: business.kobo,
      business_count: business.count,
      total_kobo: customer.transfers.kobo + customer.bills.kobo + business.kobo,
    };
  }

  /**
   * Customer sweeps matching `match`, split by what they collected: a
   * transfer's fee, or BridgePay's share of a bill's commission. Both are
   * in `fee_sweeps`; only the transaction says which.
   */
  private async customerSweeps(
    match: Record<string, unknown>,
  ): Promise<CustomerTotals> {
    const rows = await this.customerSweepModel.aggregate<{
      _id: boolean;
      kobo: number;
      count: number;
    }>([
      { $match: match },
      {
        $lookup: {
          from: this.transactionModel.collection.name,
          localField: 'source_reference',
          foreignField: 'reference',
          as: 'tx',
        },
      },
      {
        $group: {
          _id: { $eq: [{ $arrayElemAt: ['$tx.meta.bill', 0] }, true] },
          kobo: { $sum: '$amount_kobo' },
          count: { $sum: 1 },
        },
      },
    ]);
    const pick = (bill: boolean): SweepTotals => {
      const row = rows.find((r) => r._id === bill);
      return { kobo: row?.kobo ?? 0, count: row?.count ?? 0 };
    };
    return { transfers: pick(false), bills: pick(true) };
  }

  private async businessCompleted(from: Date | null): Promise<SweepTotals> {
    const [row] = await this.businessSweepModel.aggregate<{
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

  private customerWaiting(): Promise<CustomerTotals> {
    return this.customerSweeps({ status: { $in: IN_PROGRESS } });
  }

  /** The commission on every completed bill, and how it was shared. */
  private async billCommission(): Promise<Omit<RevenueBills, 'collected_kobo'>> {
    const [row] = await this.transactionModel.aggregate<
      Omit<RevenueBills, 'collected_kobo'>
    >([
      {
        $match: {
          type: TransactionType.BILL_PAYMENT,
          status: TransactionStatus.COMPLETED,
        },
      },
      {
        $group: {
          _id: null,
          count: { $sum: 1 },
          commission_kobo: {
            $sum: { $ifNull: ['$meta.provider_commission_kobo', 0] },
          },
          cashback_kobo: { $sum: { $ifNull: ['$meta.bill_cashback_kobo', 0] } },
          bridgepay_kobo: {
            $sum: { $ifNull: ['$meta.bill_bridgepay_share_kobo', 0] },
          },
          unrecorded_count: {
            $sum: {
              $cond: [
                { $eq: [{ $type: '$meta.provider_commission_kobo' }, 'missing'] },
                1,
                0,
              ],
            },
          },
        },
      },
    ]);
    return {
      count: row?.count ?? 0,
      commission_kobo: row?.commission_kobo ?? 0,
      cashback_kobo: row?.cashback_kobo ?? 0,
      bridgepay_kobo: row?.bridgepay_kobo ?? 0,
      unrecorded_count: row?.unrecorded_count ?? 0,
    };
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
        .select('source_reference reference collection_id amount_kobo status completed_at created_at')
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
    // A fee moved in a nightly collection is on the statement under the
    // collection's reference, not its own.
    const collectionIds = [
      ...new Set(customer.map((s) => s.collection_id).filter((id): id is string => !!id)),
    ];
    const collections = collectionIds.length
      ? await this.collectionModel
          .find({ _id: { $in: collectionIds } })
          .select('reference')
          .lean()
      : [];
    const statementRef = new Map(collections.map((c) => [String(c._id), c.reference]));
    // The bills among the customer sweeps, by the bill's reference.
    const billTxs = await this.transactionModel
      .find({
        reference: { $in: customer.map((s) => s.source_reference) },
        'meta.bill': true,
      })
      .select('reference meta.bill_label meta.recipient_name')
      .lean();
    const bills = new Map(
      billTxs.map((t) => [
        t.reference,
        [t.meta?.bill_label, t.meta?.recipient_name]
          .filter((v): v is string => typeof v === 'string' && v.length > 0)
          .join(' · ') || 'Bill',
      ]),
    );
    const rows: RevenueCollection[] = [
      ...customer.map((s) => ({
        source: bills.has(s.source_reference)
          ? ('bill' as const)
          : ('customer' as const),
        reference: (s.collection_id && statementRef.get(s.collection_id)) || s.reference,
        amount_kobo: s.amount_kobo,
        status: s.status,
        name: bills.get(s.source_reference) ?? null,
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
