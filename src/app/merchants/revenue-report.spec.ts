import { RevenueReportService } from './services/revenue-report.service';
import { FeeSweepStatus } from './schemas/merchant-fee-sweep.schema';

type Args = ConstructorParameters<typeof RevenueReportService>;
type Stage = { $match?: Record<string, unknown> };

const lean = <T>(value: T) => {
  const chain = {
    sort: () => chain,
    limit: () => chain,
    select: () => chain,
    lean: () => Promise.resolve(value),
  };
  return chain;
};

describe('revenue report', () => {
  const now = new Date('2026-11-26T07:00:00.000Z');
  const customerSweeps = {
    aggregate: jest.fn(([first]: Stage[]) => {
      const match = first.$match ?? {};
      if (match.status !== FeeSweepStatus.COMPLETED) return Promise.resolve([]);
      // 3 transfers in the last day; 33 ever. One airtime commission ever,
      // also in the last day. `_id` is "was it a bill".
      const since = (match.completed_at as { $gte: Date } | undefined)?.$gte;
      const recent = since && now.getTime() - since.getTime() <= 86_400_000;
      return Promise.resolve([
        recent
          ? { _id: false, kobo: 1_500, count: 3 }
          : { _id: false, kobo: 36_550, count: 33 },
        { _id: true, kobo: 1_000, count: 1 },
      ]);
    }),
    countDocuments: jest.fn().mockResolvedValue(0),
    find: jest.fn(() =>
      lean([
        {
          source_reference: 'BPT-DR-1',
          reference: 'BPT-SWP-1',
          amount_kobo: 500,
          status: 'completed',
          completed_at: new Date('2026-11-26T05:00:00.000Z'),
          created_at: new Date('2026-11-26T04:59:00.000Z'),
        },
        {
          source_reference: 'BPB-1',
          reference: 'BPT-SWP-2',
          amount_kobo: 1_000,
          status: 'completed',
          completed_at: new Date('2026-11-26T03:00:00.000Z'),
          created_at: new Date('2026-11-26T02:59:00.000Z'),
        },
      ]),
    ),
  };
  const transactions = {
    collection: { name: 'transactions' },
    // Three bills; SafeHaven's record showed the commission on two.
    aggregate: jest.fn().mockResolvedValue([
      {
        count: 3,
        commission_kobo: 4_500,
        cashback_kobo: 3_000,
        bridgepay_kobo: 1_500,
        unrecorded_count: 1,
      },
    ]),
    find: jest.fn(() =>
      lean([
        {
          reference: 'BPB-1',
          meta: { bill_label: 'Airtime', recipient_name: 'MTN' },
        },
      ]),
    ),
  };
  const businessSweeps = {
    aggregate: jest.fn(([first]: Stage[]) => {
      const match = first.$match ?? {};
      // One organisation has been collected, once: ₦1,200.
      if (match.merchant_id && match.merchant_id !== 'm1') {
        return Promise.resolve([]);
      }
      return Promise.resolve([{ kobo: 120_000, count: 1 }]);
    }),
    countDocuments: jest.fn().mockResolvedValue(1),
    find: jest.fn(() =>
      lean([
        {
          merchant_id: 'm1',
          reference: 'BPS-01',
          amount_kobo: 120_000,
          status: 'completed',
          completed_at: new Date('2026-11-26T01:00:05.000Z'),
          created_at: new Date('2026-11-26T01:00:00.000Z'),
        },
      ]),
    ),
  };
  const merchants = {
    find: jest.fn(() =>
      lean([
        { _id: { toString: () => 'm1' }, name: 'Grace Chapel' },
        { _id: { toString: () => 'm2' }, name: 'Ada Stores' },
      ]),
    ),
  };
  const earned: Record<string, number> = { m1: 126_725, m2: 5_150 };
  const feeSweeps = {
    earned: jest.fn((id: string) => Promise.resolve(earned[id])),
  };

  const service = new RevenueReportService(
    merchants as unknown as Args[0],
    businessSweeps as unknown as Args[1],
    customerSweeps as unknown as Args[2],
    feeSweeps as unknown as Args[3],
    { get: () => '0100009471' } as unknown as Args[4],
    transactions as unknown as Args[5],
    { find: jest.fn(() => lean([])) } as unknown as Args[6],
  );

  it('adds up what reached the revenue account, by period and by source', async () => {
    const report = await service.report(now);

    expect(report.revenue_account_last4).toBe('9471');
    expect(report.last_24h).toEqual({
      customer_kobo: 1_500,
      customer_count: 3,
      bills_kobo: 1_000,
      bills_count: 1,
      business_kobo: 120_000,
      business_count: 1,
      total_kobo: 122_500,
    });
    expect(report.all_time.total_kobo).toBe(36_550 + 1_000 + 120_000);
  });

  it('shows bill commission apart from transfer fees: earned, shared, collected', async () => {
    const report = await service.report(now);

    expect(report.bills).toEqual({
      count: 3,
      commission_kobo: 4_500,
      cashback_kobo: 3_000,
      bridgepay_kobo: 1_500,
      collected_kobo: 1_000,
      unrecorded_count: 1,
    });
  });

  it('shows each business: earned, collected, and what still waits in its account', async () => {
    const report = await service.report(now);

    expect(report.businesses).toEqual([
      {
        id: 'm1',
        name: 'Grace Chapel',
        earned_kobo: 126_725,
        collected_kobo: 120_000,
        waiting_kobo: 6_725,
      },
      {
        id: 'm2',
        name: 'Ada Stores',
        earned_kobo: 5_150,
        collected_kobo: 0,
        waiting_kobo: 5_150,
      },
    ]);
    expect(report.waiting.business_kobo).toBe(6_725 + 5_150);
    expect(report.waiting.business_minimum_kobo).toBe(1);
    expect(report.waiting.needs_review_count).toBe(1);
  });

  it('lists the latest collections, newest first, with their statement references', async () => {
    const report = await service.report(now);

    expect(report.recent.map((c) => [c.source, c.reference, c.name])).toEqual([
      ['customer', 'BPT-SWP-1', null],
      ['bill', 'BPT-SWP-2', 'Airtime · MTN'],
      ['business', 'BPS-01', 'Grace Chapel'],
    ]);
  });
});
