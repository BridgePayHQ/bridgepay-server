import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { Cron } from '@nestjs/schedule';
import { Model } from 'mongoose';
import { MailService } from '../../modules/mail/mail.service';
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
import { parseAlertRecipients } from '../ops-alerts';
import {
  buildRevenueEmail,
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
 * admin revenue page and a morning email. Read-only: collecting is done by
 * ConsumerFeeSweepService (after each customer transfer) and
 * MerchantFeeSweepService (organisations, 02:00).
 *
 * The email goes to REVENUE_REPORT_EMAILS (or MERCHANT_OPS_ALERT_EMAILS when
 * that is not set) at 08:00 Lagos: every day money was collected in the
 * last 24 hours, and every Monday whatever the week brought.
 */
@Injectable()
export class RevenueReportService {
  private readonly logger = new Logger(RevenueReportService.name);

  constructor(
    @InjectModel(Merchant.name)
    private readonly merchantModel: Model<MerchantDocument>,
    @InjectModel(MerchantFeeSweep.name)
    private readonly businessSweepModel: Model<MerchantFeeSweepDocument>,
    @InjectModel(ConsumerFeeSweep.name)
    private readonly customerSweepModel: Model<ConsumerFeeSweepDocument>,
    private readonly feeSweeps: MerchantFeeSweepService,
    private readonly mailService: MailService,
    private readonly configService: ConfigService,
  ) {}

  @Cron('0 0 8 * * *', { timeZone: 'Africa/Lagos' })
  async morningEmailCron(): Promise<void> {
    try {
      const monday =
        new Intl.DateTimeFormat('en-GB', {
          weekday: 'short',
          timeZone: 'Africa/Lagos',
        }).format(new Date()) === 'Mon';
      await this.sendEmail({ weekly: monday, onlyIfCollected: !monday });
    } catch (err) {
      this.logger.error(
        `Revenue email failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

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

  /**
   * Sends the email. With `onlyIfCollected`, a day that brought nothing in
   * sends nothing.
   */
  async sendEmail(options: {
    weekly: boolean;
    onlyIfCollected?: boolean;
  }): Promise<{ sent: boolean; reason?: string }> {
    const report = await this.report();
    const lead = options.weekly ? report.last_7d : report.last_24h;
    if (options.onlyIfCollected && lead.total_kobo === 0) {
      return { sent: false, reason: 'nothing was collected' };
    }
    const email = buildRevenueEmail(report, {
      weekly: options.weekly,
      adminUrl: this.configService.get<string>('ADMIN_APP_URL'),
    });
    const recipients = parseAlertRecipients(
      this.configService.get<string>('REVENUE_REPORT_EMAILS') ||
        this.configService.get<string>('MERCHANT_OPS_ALERT_EMAILS'),
    );
    const env = this.configService.get<string>('NODE_ENV');
    if (recipients.length === 0 || env === 'development' || env === 'staging') {
      this.logger.warn(
        `${recipients.length === 0 ? '[NO REVENUE_REPORT_EMAILS]' : '[DEV MODE]'} ${email.subject}\n${email.text}`,
      );
      return {
        sent: false,
        reason:
          recipients.length === 0
            ? 'no email addresses are set'
            : 'emails are only logged outside production',
      };
    }
    await this.mailService.sendMail({
      from: this.senderAddress(),
      to: recipients,
      subject: email.subject,
      text: email.text,
      html: email.html,
    });
    this.logger.log(
      `Revenue email sent to ${recipients.length} address(es): ${email.subject}`,
    );
    return { sent: true };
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

  private senderAddress(): string {
    const name =
      this.configService.get<string>('RESEND_SENDER_NAME') ?? 'BridgePay';
    const email =
      this.configService.get<string>('RESEND_SENDER_EMAIL') ??
      this.configService.get<string>('MAIL_FROM', 'no-reply@bridgepay.com.ng');
    return `${name} <${email}>`;
  }
}
