import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { Cron } from '@nestjs/schedule';
import { Model } from 'mongoose';
import { MailService } from '../../modules/mail/mail.service';
import {
  Merchant,
  MerchantDocument,
  MerchantStatus,
} from '../schemas/merchant.schema';
import {
  Withdrawal,
  WithdrawalDocument,
  WithdrawalStatus,
} from '../schemas/withdrawal.schema';
import {
  MerchantPendingCredit,
  MerchantPendingCreditDocument,
  PendingCreditStatus,
} from '../schemas/merchant-pending-credit.schema';
import {
  FeeSweepStatus,
  MerchantFeeSweep,
  MerchantFeeSweepDocument,
} from '../schemas/merchant-fee-sweep.schema';
import { Donation, DonationDocument } from '../schemas/donation.schema';
import {
  MerchantKycDocument,
  MerchantKycDocumentDocument,
} from '../schemas/merchant-document.schema';
import { MerchantDocumentStatus, requirementsFor } from '../documents';
import {
  MerchantOpsAlert,
  MerchantOpsAlertDocument,
} from '../schemas/merchant-ops-alert.schema';
import {
  buildOpsDigest,
  naira,
  OpsAlertItem,
  OpsAlertKind,
  parseAlertRecipients,
} from '../ops-alerts';

/** Items listed per kind in one email; the rest are counted. */
const PER_KIND = 25;

interface OpenGroup {
  kind: OpsAlertKind;
  total: number;
  items: OpsAlertItem[];
}

/**
 * Emails operations (MERCHANT_OPS_ALERT_EMAILS) when merchant money needs
 * a person: transfers in review, credits SafeHaven never confirmed, fee
 * sweeps in review, gifts whose credit couldn't be confirmed, new
 * organisations waiting for approval and uploaded documents to check. Each
 * item is announced once, within 15 minutes; a summary of everything still
 * open goes out at 08:00 Lagos.
 */
@Injectable()
export class MerchantOpsAlertsService {
  private readonly logger = new Logger(MerchantOpsAlertsService.name);
  private running = false;

  constructor(
    @InjectModel(MerchantOpsAlert.name)
    private readonly alertModel: Model<MerchantOpsAlertDocument>,
    @InjectModel(Merchant.name)
    private readonly merchantModel: Model<MerchantDocument>,
    @InjectModel(Withdrawal.name)
    private readonly withdrawalModel: Model<WithdrawalDocument>,
    @InjectModel(MerchantPendingCredit.name)
    private readonly pendingCreditModel: Model<MerchantPendingCreditDocument>,
    @InjectModel(MerchantFeeSweep.name)
    private readonly feeSweepModel: Model<MerchantFeeSweepDocument>,
    @InjectModel(Donation.name)
    private readonly donationModel: Model<DonationDocument>,
    @InjectModel(MerchantKycDocument.name)
    private readonly documentModel: Model<MerchantKycDocumentDocument>,
    private readonly mailService: MailService,
    private readonly configService: ConfigService,
  ) {}

  @Cron('0 */15 * * * *', { timeZone: 'Africa/Lagos' })
  async announceNewCron(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      await this.announceNew();
    } catch (err) {
      this.logger.error(
        `Operations alert run failed: ${(err as Error).message}`,
      );
    } finally {
      this.running = false;
    }
  }

  @Cron('0 0 8 * * *', { timeZone: 'Africa/Lagos' })
  async morningSummaryCron(): Promise<void> {
    try {
      await this.morningSummary();
    } catch (err) {
      this.logger.error(
        `Operations morning summary failed: ${(err as Error).message}`,
      );
    }
  }

  /**
   * Emails the open items not announced before. An item is recorded as
   * announced before sending (so two runs can't both send it) and the
   * record is removed again if the email fails, so the next run retries.
   */
  async announceNew(): Promise<{ sent: number }> {
    const open = await this.openItems();
    const fresh: OpsAlertItem[] = [];
    for (const item of open.items) {
      const claimed = await this.alertModel.updateOne(
        { kind: item.kind, ref_id: item.ref_id },
        {
          $setOnInsert: {
            kind: item.kind,
            ref_id: item.ref_id,
            merchant_id: item.merchant_id,
          },
        },
        { upsert: true },
      );
      if (claimed.upsertedCount === 1) fresh.push(item);
    }
    if (fresh.length === 0) return { sent: 0 };

    try {
      await this.send(fresh, false);
    } catch (err) {
      await this.alertModel.deleteMany({
        $or: fresh.map((i) => ({ kind: i.kind, ref_id: i.ref_id })),
      });
      throw err;
    }
    return { sent: fresh.length };
  }

  /** Everything still open, whether announced before or not. */
  async morningSummary(): Promise<{ open: number }> {
    const open = await this.openItems();
    const total = Object.values(open.totals).reduce((n, v) => n + v, 0);
    if (total === 0) return { open: 0 };
    await this.send(open.items, true, open.totals);
    return { open: total };
  }

  /** Open items (the oldest PER_KIND of each) and how many of each there are. */
  async openItems(): Promise<{
    items: OpsAlertItem[];
    totals: Record<OpsAlertKind, number>;
  }> {
    const groups = await Promise.all([
      this.transfersInReview(),
      this.unconfirmedCredits(),
      this.sweepsInReview(),
      this.giftsInReview(),
      this.organisationsPending(),
      this.documentsToCheck(),
      this.closureRequests(),
    ]);
    const totals = Object.fromEntries(
      groups.map((g) => [g.kind, g.total]),
    ) as Record<OpsAlertKind, number>;
    return { items: groups.flatMap((g) => g.items), totals };
  }

  private async transfersInReview(): Promise<OpenGroup> {
    const kind = OpsAlertKind.TRANSFER_REVIEW;
    const filter = {
      status: WithdrawalStatus.NEEDS_REVIEW,
    };
    const [docs, total] = await Promise.all([
      this.withdrawalModel
        .find(filter)
        .sort({ created_at: 1 })
        .limit(PER_KIND)
        .lean(),
      this.withdrawalModel.countDocuments(filter),
    ]);
    return {
      kind,
      total,
      items: docs.map((w) => ({
        kind,
        ref_id: String(w._id),
        merchant_id: w.merchant_id,
        summary: `${naira(w.amount_kobo)} to ${w.beneficiary?.account_name ?? 'a beneficiary'} (${w.reference})${w.review_reason ? `: ${w.review_reason}` : ''}`,
      })),
    };
  }

  private async unconfirmedCredits(): Promise<OpenGroup> {
    const kind = OpsAlertKind.CREDIT_UNCONFIRMED;
    const filter = {
      status: {
        $in: [
          PendingCreditStatus.UNCONFIRMED,
          PendingCreditStatus.NEEDS_REVIEW,
        ],
      },
    };
    const [docs, total] = await Promise.all([
      this.pendingCreditModel
        .find(filter)
        .sort({ created_at: 1 })
        .limit(PER_KIND)
        .lean(),
      this.pendingCreditModel.countDocuments(filter),
    ]);
    return {
      kind,
      total,
      items: docs.map((c) => ({
        kind,
        ref_id: String(c._id),
        merchant_id: c.merchant_id,
        summary:
          c.status === PendingCreditStatus.NEEDS_REVIEW
            ? `${naira(c.confirmed_amount_kobo ?? c.claimed_amount_kobo)} came back: ${c.last_error ?? 'a returned transfer'}`
            : `${naira(c.claimed_amount_kobo)} announced${c.payer_name ? ` from ${c.payer_name}` : ''} (${c.reference}), not on SafeHaven’s statement`,
      })),
    };
  }

  private async sweepsInReview(): Promise<OpenGroup> {
    const kind = OpsAlertKind.FEE_SWEEP_REVIEW;
    const filter = {
      status: FeeSweepStatus.NEEDS_REVIEW,
    };
    const [docs, total] = await Promise.all([
      this.feeSweepModel
        .find(filter)
        .sort({ created_at: 1 })
        .limit(PER_KIND)
        .lean(),
      this.feeSweepModel.countDocuments(filter),
    ]);
    return {
      kind,
      total,
      items: docs.map((s) => ({
        kind,
        ref_id: String(s._id),
        merchant_id: s.merchant_id,
        summary: `${naira(s.amount_kobo)} sweep ${s.reference}${s.failure_reason ? `: ${s.failure_reason}` : ''}`,
      })),
    };
  }

  private async giftsInReview(): Promise<OpenGroup> {
    const kind = OpsAlertKind.GIFT_REVIEW;
    const filter = {
      review_reason: { $ne: null },
    };
    const [docs, total] = await Promise.all([
      this.donationModel
        .find(filter)
        .sort({ created_at: 1 })
        .limit(PER_KIND)
        .lean(),
      this.donationModel.countDocuments(filter),
    ]);
    return {
      kind,
      total,
      items: docs.map((d) => ({
        kind,
        ref_id: String(d._id),
        merchant_id: d.merchant_id,
        summary: `${naira(d.amount_kobo)} (${d.reference}): ${d.review_reason ?? ''}`,
      })),
    };
  }

  private async organisationsPending(): Promise<OpenGroup> {
    const kind = OpsAlertKind.ORGANISATION_PENDING;
    const filter = {
      status: MerchantStatus.PENDING_APPROVAL,
    };
    const [docs, total] = await Promise.all([
      this.merchantModel
        .find(filter)
        .sort({ created_at: 1 })
        .limit(PER_KIND)
        .lean(),
      this.merchantModel.countDocuments(filter),
    ]);
    return {
      kind,
      total,
      items: docs.map((m) => ({
        kind,
        ref_id: String(m._id),
        merchant_id: String(m._id),
        summary: 'registered and waiting for approval',
      })),
    };
  }

  private async documentsToCheck(): Promise<OpenGroup> {
    const kind = OpsAlertKind.DOCUMENT_REVIEW;
    const filter = { status: MerchantDocumentStatus.IN_REVIEW };
    const [docs, total] = await Promise.all([
      this.documentModel
        .find(filter)
        .sort({ created_at: 1 })
        .limit(PER_KIND)
        .lean(),
      this.documentModel.countDocuments(filter),
    ]);
    const titles = new Map(
      [...requirementsFor('business'), ...requirementsFor('non_profit')].map(
        (r) => [r.kind as string, r.title],
      ),
    );
    return {
      kind,
      total,
      items: docs.map((d) => ({
        kind,
        ref_id: String(d._id),
        merchant_id: d.merchant_id,
        summary: `${titles.get(d.kind) ?? d.kind} uploaded`,
      })),
    };
  }

  private async closureRequests(): Promise<OpenGroup> {
    const kind = OpsAlertKind.CLOSURE_REQUESTED;
    const filter = { closure_requested_at: { $ne: null }, closed_at: null };
    const [docs, total] = await Promise.all([
      this.merchantModel
        .find(filter)
        .sort({ closure_requested_at: 1 })
        .limit(PER_KIND)
        .lean(),
      this.merchantModel.countDocuments(filter),
    ]);
    return {
      kind,
      total,
      items: docs.map((m) => ({
        // One alert per request: a new request after a decline is new.
        kind,
        ref_id: `${String(m._id)}:${m.closure_requested_at?.toISOString() ?? ''}`,
        merchant_id: String(m._id),
        summary: `asked to close${m.closure_reason ? `: ${m.closure_reason}` : ''}`,
      })),
    };
  }

  private async send(
    items: OpsAlertItem[],
    morning: boolean,
    totals?: Partial<Record<OpsAlertKind, number>>,
  ): Promise<void> {
    const ids = [...new Set(items.map((i) => i.merchant_id))];
    const merchants = await this.merchantModel
      .find({ _id: { $in: ids } })
      .select('name')
      .lean();
    const digest = buildOpsDigest(items, {
      morning,
      totals,
      merchantNames: new Map(merchants.map((m) => [String(m._id), m.name])),
      adminUrl: this.configService.get<string>('ADMIN_APP_URL'),
    });

    const recipients = parseAlertRecipients(
      this.configService.get<string>('MERCHANT_OPS_ALERT_EMAILS'),
    );
    const env = this.configService.get<string>('NODE_ENV');
    if (recipients.length === 0 || env === 'development' || env === 'staging') {
      this.logger.warn(
        `${recipients.length === 0 ? '[NO MERCHANT_OPS_ALERT_EMAILS]' : '[DEV MODE]'} ${digest.subject}\n${digest.text}`,
      );
      return;
    }

    await this.mailService.sendMail({
      from: this.senderAddress(),
      to: recipients,
      subject: digest.subject,
      text: digest.text,
      html: digest.html,
    });
    this.logger.log(
      `Operations alert sent to ${recipients.length} address(es): ${digest.subject}`,
    );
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
