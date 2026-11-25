import {
  buildRevenueEmail,
  emptyPeriod,
  type RevenueReport,
} from './revenue-report';
import { RevenueReportService } from './services/revenue-report.service';

const period = (customerKobo: number, businessKobo: number) => ({
  ...emptyPeriod(),
  customer_kobo: customerKobo,
  customer_count: customerKobo ? 3 : 0,
  business_kobo: businessKobo,
  business_count: businessKobo ? 1 : 0,
  total_kobo: customerKobo + businessKobo,
});

const report = (overrides: Partial<RevenueReport> = {}): RevenueReport => ({
  generated_at: '2026-11-26T07:00:00.000Z',
  revenue_account_last4: '9471',
  last_24h: period(1_500, 120_000),
  last_7d: period(20_000, 120_000),
  last_30d: period(36_550, 120_000),
  all_time: period(36_550, 120_000),
  waiting: {
    business_kobo: 18_675,
    business_minimum_kobo: 100_000,
    customer_kobo: 0,
    customer_count: 0,
    needs_review_count: 0,
  },
  businesses: [],
  recent: [
    {
      source: 'business',
      reference: 'BPS-01',
      amount_kobo: 120_000,
      status: 'completed',
      name: 'Grace <Chapel>',
      at: '2026-11-26T01:00:05.000Z',
    },
    {
      source: 'business',
      reference: 'BPS-OLD',
      amount_kobo: 110_000,
      status: 'completed',
      name: 'Ada Stores',
      at: '2026-11-10T01:00:05.000Z',
    },
  ],
  ...overrides,
});

describe('revenue email', () => {
  it('leads with what reached the revenue account in the last 24 hours', () => {
    const email = buildRevenueEmail(report(), {
      weekly: false,
      adminUrl: 'https://admin.bridgepay.com.ng/',
    });

    expect(email.subject).toBe(
      'BridgePay revenue: ₦1,215.00 collected in the last 24 hours',
    );
    expect(email.text).toContain('revenue account ending 9471');
    expect(email.text).toContain('Customer transfer fees: ₦15.00 (3 transfers)');
    expect(email.text).toContain('Business fees: ₦1,200.00 (1 collection)');
    expect(email.text).toContain('not collected yet: ₦186.75');
    expect(email.text).toContain('https://admin.bridgepay.com.ng/revenue');
  });

  it('names each business collection of the period with its statement reference', () => {
    const email = buildRevenueEmail(report(), { weekly: false });

    expect(email.text).toContain('₦1,200.00 from Grace <Chapel> (BPS-01)');
    expect(email.text).not.toContain('BPS-OLD');
    expect(email.html).toContain('Grace &lt;Chapel&gt;');
  });

  it('leads with the last 7 days on the weekly summary', () => {
    const email = buildRevenueEmail(report(), { weekly: true });
    expect(email.subject).toBe(
      'BridgePay revenue: ₦1,400.00 collected in the last 7 days',
    );
  });

  it('says when a collection needs a person', () => {
    const email = buildRevenueEmail(
      report({
        waiting: { ...report().waiting, needs_review_count: 2 },
      }),
      { weekly: false },
    );
    expect(email.text).toContain('2 collections have no definite answer');
  });
});

describe('RevenueReportService.sendEmail', () => {
  type Args = ConstructorParameters<typeof RevenueReportService>;
  const mail = { sendMail: jest.fn() };
  const env: Record<string, string | undefined> = {};
  const make = () => {
    const service = new RevenueReportService(
      {} as Args[0],
      {} as Args[1],
      {} as Args[2],
      {} as Args[3],
      mail as unknown as Args[4],
      { get: (key: string, fallback?: string) => env[key] ?? fallback } as unknown as Args[5],
    );
    return service;
  };

  beforeEach(() => {
    jest.clearAllMocks();
    for (const key of Object.keys(env)) delete env[key];
    env.NODE_ENV = 'production';
    env.MERCHANT_OPS_ALERT_EMAILS = 'ops@example.com';
  });

  it('sends nothing on a day nothing was collected', async () => {
    const service = make();
    jest
      .spyOn(service, 'report')
      .mockResolvedValue(report({ last_24h: period(0, 0) }));

    expect(
      await service.sendEmail({ weekly: false, onlyIfCollected: true }),
    ).toEqual({ sent: false, reason: 'nothing was collected' });
    expect(mail.sendMail).not.toHaveBeenCalled();
  });

  it('goes to REVENUE_REPORT_EMAILS when set, otherwise to operations', async () => {
    const service = make();
    jest.spyOn(service, 'report').mockResolvedValue(report());

    await service.sendEmail({ weekly: false, onlyIfCollected: true });
    expect(mail.sendMail).toHaveBeenLastCalledWith(
      expect.objectContaining({ to: ['ops@example.com'] }),
    );

    env.REVENUE_REPORT_EMAILS = 'ceo@example.com, finance@example.com';
    await service.sendEmail({ weekly: false });
    expect(mail.sendMail).toHaveBeenLastCalledWith(
      expect.objectContaining({
        to: ['ceo@example.com', 'finance@example.com'],
        subject: 'BridgePay revenue: ₦1,215.00 collected in the last 24 hours',
      }),
    );
  });

  it('only logs outside production', async () => {
    env.NODE_ENV = 'staging';
    const service = make();
    jest.spyOn(service, 'report').mockResolvedValue(report());

    expect((await service.sendEmail({ weekly: false })).sent).toBe(false);
    expect(mail.sendMail).not.toHaveBeenCalled();
  });
});
