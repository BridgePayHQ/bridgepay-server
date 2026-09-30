import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { ulid } from 'ulid';
import {
  Donation,
  DonationDocument,
  DonationSource,
} from '../schemas/donation.schema';
import { Merchant, MerchantDocument } from '../schemas/merchant.schema';
import {
  Purpose,
  PurposeDocument,
  PurposeStatus,
} from '../schemas/purpose.schema';
import { DonationsExportQueryDto, DonationsQueryDto } from '../dtos/ledger.dto';
import { MerchantActivityService } from './merchant-activity.service';
import { MerchantsService } from './merchants.service';
import { IncomingTerms, incomingTerms } from '../organisation-terms';
import { MerchantNotificationsService } from './merchant-notifications.service';
import { MerchantNotificationType } from '../schemas/merchant-notification.schema';

const PAGE_SIZE = 20;
/** Prefix a payer can put in a transfer narration to target a purpose: "BPP:<purposeId>". */
const NARRATION_PURPOSE_TAG = /BPP:([a-f0-9]{24})/i;

export interface RecordDonationInput {
  merchantId: string;
  /** Falls back to the General purpose when missing or not active. */
  purposeId?: string | null;
  amountKobo: number;
  source: DonationSource;
  donorUserId?: string | null;
  /** Unmasked; masked before storage. */
  donorName?: string | null;
  donorEmail?: string | null;
  isAnonymous?: boolean;
  /** SafeHaven reference; makes the record idempotent. */
  providerReference?: string | null;
  narration?: string | null;
}

/**
 * The donations ledger: recording gifts (from the consumer app or from bank
 * transfers seen by the SafeHaven webhook) and the merchant app's reads.
 */
@Injectable()
export class DonationsService {
  private readonly logger = new Logger(DonationsService.name);

  constructor(
    @InjectModel(Donation.name)
    private readonly donationModel: Model<DonationDocument>,
    @InjectModel(Purpose.name)
    private readonly purposeModel: Model<PurposeDocument>,
    @InjectModel(Merchant.name)
    private readonly merchantModel: Model<MerchantDocument>,
    private readonly configService: ConfigService,
    private readonly merchantsService: MerchantsService,
    private readonly activity: MerchantActivityService,
    private readonly notifications: MerchantNotificationsService,
  ) {}

  // ─── Writes ───────────────────────────────────────────────────────────────

  /**
   * Records a gift and credits the purpose with the net amount. A repeated
   * `providerReference` returns the existing record instead of crediting
   * twice.
   */
  async record(input: RecordDonationInput): Promise<DonationDocument> {
    if (input.providerReference) {
      const existing = await this.donationModel.findOne({
        provider_reference: input.providerReference,
      });
      if (existing) {
        this.logger.warn(
          `Donation already recorded for ${input.providerReference} — skipping`,
        );
        return existing;
      }
    }

    const purpose = await this.resolvePurpose(
      input.merchantId,
      input.purposeId,
    );
    const feeKobo = this.platformFee(input.amountKobo);
    const netKobo = input.amountKobo - feeKobo;

    let donation: DonationDocument;
    try {
      donation = await this.donationModel.create({
        merchant_id: input.merchantId,
        purpose_id: purpose._id.toString(),
        donor_user_id: input.donorUserId ?? null,
        donor_name: input.isAnonymous ? null : this.maskName(input.donorName),
        donor_email: input.isAnonymous ? null : (input.donorEmail ?? null),
        is_anonymous: Boolean(input.isAnonymous),
        amount_kobo: input.amountKobo,
        fee_kobo: feeKobo,
        net_kobo: netKobo,
        reference: `BPD-${ulid()}`,
        provider_reference: input.providerReference ?? undefined,
        source: input.source,
        narration: input.narration ?? null,
      });
    } catch (err) {
      // Two deliveries of the same webhook can both pass the pre-check above;
      // the unique index on provider_reference decides the race. The loser
      // returns the winner's record and must not credit the purpose.
      const duplicate = await this.findDuplicate(err, input.providerReference);
      if (duplicate) {
        this.logger.warn(
          `Donation for ${input.providerReference} recorded concurrently — skipping`,
        );
        return duplicate;
      }
      throw err;
    }

    await this.purposeModel.updateOne(
      { _id: purpose._id },
      { $inc: { balance_kobo: netKobo } },
    );
    // Stamped after the credit; a donation left unstamped is what the
    // recovery job looks for.
    donation.credited_at = new Date();
    await this.donationModel.updateOne(
      { _id: donation._id },
      { $set: { credited_at: donation.credited_at } },
    );

    this.logger.log(
      `Donation ${donation.reference}: ${input.amountKobo} kobo to purpose ${purpose.name} (merchant ${input.merchantId})`,
    );
    const terms = await this.termsFor(input.merchantId);
    this.notifications.notify({
      merchantId: input.merchantId,
      type: MerchantNotificationType.DONATION,
      title: terms.notificationTitle,
      message: terms.notificationMessage(
        donation.donor_name,
        `₦${(input.amountKobo / 100).toLocaleString('en-NG')}`,
        purpose.name,
      ),
      referenceType: 'donation',
      referenceId: donation._id.toString(),
    });
    return donation;
  }

  /**
   * Gift or payment wording for the organisation. The money is already
   * recorded when this runs, so a failed lookup only costs the wording.
   */
  private async termsFor(merchantId: string): Promise<IncomingTerms> {
    try {
      const merchant = await this.merchantModel
        .findById(merchantId)
        .select('type')
        .lean();
      return incomingTerms(merchant?.type);
    } catch {
      return incomingTerms(null);
    }
  }

  /**
   * Called by the SafeHaven webhook for a completed credit that didn't match
   * a consumer account. Returns false when the credited account isn't an
   * organisation's either.
   */
  async handleCreditWebhook(params: {
    safehavenAccountId?: string;
    creditAccountNumber?: string;
    amountNaira?: number;
    reference?: string;
    payerName?: string;
    narration?: string;
  }): Promise<boolean> {
    let merchant: MerchantDocument | null = null;
    if (params.safehavenAccountId) {
      merchant = await this.merchantModel.findOne({
        safehaven_id: params.safehavenAccountId,
      });
    }
    if (!merchant && params.creditAccountNumber) {
      merchant = await this.merchantModel.findOne({
        account_number: params.creditAccountNumber,
      });
    }
    if (!merchant) return false;

    const amountKobo = Math.round((params.amountNaira ?? 0) * 100);
    if (amountKobo <= 0) {
      this.logger.warn(
        `Merchant credit webhook with no amount for ${merchant._id.toString()}`,
      );
      return true;
    }

    const tagged = params.narration?.match(NARRATION_PURPOSE_TAG)?.[1];
    await this.record({
      merchantId: merchant._id.toString(),
      purposeId: tagged ?? null,
      amountKobo,
      source: DonationSource.TRANSFER,
      donorName: params.payerName ?? null,
      providerReference: params.reference ?? null,
      narration: params.narration ?? null,
    });
    return true;
  }

  // ─── Reads (merchant app) ─────────────────────────────────────────────────

  /** One page of a month's gifts, newest first; total/count cover the whole filter. */
  async list(staffId: string, query: DonationsQueryDto) {
    const { merchant } = await this.merchantsService.getContext(staffId);
    const merchantId = merchant._id.toString();
    const range = this.activity.monthRange(query.month);

    const filter: Record<string, unknown> = {
      merchant_id: merchantId,
      created_at: { $gte: range.start, $lt: range.end },
      ...(query.purpose_id ? { purpose_id: query.purpose_id } : {}),
    };

    const cursor = query.cursor ? this.decodeCursor(query.cursor) : null;
    const pageFilter = cursor
      ? {
          ...filter,
          $or: [
            { created_at: { $lt: cursor.createdAt } },
            { created_at: cursor.createdAt, _id: { $lt: cursor.id } },
          ],
        }
      : filter;

    const [docs, totals] = await Promise.all([
      this.donationModel
        .find(pageFilter)
        .sort({ created_at: -1, _id: -1 })
        .limit(PAGE_SIZE + 1)
        .lean(),
      this.donationModel.aggregate<{ total_kobo: number; count: number }>([
        { $match: filter },
        {
          $group: {
            _id: null,
            total_kobo: { $sum: '$amount_kobo' },
            count: { $sum: 1 },
          },
        },
      ]),
    ]);

    const hasMore = docs.length > PAGE_SIZE;
    const page = hasMore ? docs.slice(0, PAGE_SIZE) : docs;
    const purposes = await this.purposeRefs(page.map((d) => d.purpose_id));
    const last = page[page.length - 1];

    return {
      month: range.month,
      total_kobo: totals[0]?.total_kobo ?? 0,
      count: totals[0]?.count ?? 0,
      donations: page.map((d) => this.toListItem(d, purposes)),
      next_cursor:
        hasMore && last
          ? this.encodeCursor(last.created_at, String(last._id))
          : null,
    };
  }

  async get(staffId: string, donationId: string) {
    const { merchant } = await this.merchantsService.getContext(staffId);
    if (!Types.ObjectId.isValid(donationId))
      throw new NotFoundException('Donation not found');
    const donation = await this.donationModel
      .findOne({ _id: donationId, merchant_id: merchant._id.toString() })
      .lean();
    if (!donation) throw new NotFoundException('Donation not found');

    const purposes = await this.purposeRefs([donation.purpose_id]);
    return {
      ...this.toListItem(donation, purposes),
      reference: donation.reference,
      fee_kobo: donation.fee_kobo,
      net_kobo: donation.net_kobo,
      status: 'completed' as const,
      purpose_account_last4: merchant.account_number?.slice(-4) ?? '',
    };
  }

  /** CSV for a month (MER-29). Donor emails only where consent was given (MER-31). */
  async exportCsv(
    staffId: string,
    query: DonationsExportQueryDto,
  ): Promise<string> {
    const { merchant } = await this.merchantsService.getContext(staffId);
    const merchantId = merchant._id.toString();
    const range = this.activity.monthRange(query.month);

    const docs = await this.donationModel
      .find({
        merchant_id: merchantId,
        created_at: { $gte: range.start, $lt: range.end },
        ...(query.purpose_id ? { purpose_id: query.purpose_id } : {}),
      })
      .sort({ created_at: -1 })
      .limit(10_000)
      .lean();
    const purposes = await this.purposeRefs(docs.map((d) => d.purpose_id));

    const terms = incomingTerms(merchant.type);
    const header = [
      'Date',
      'Reference',
      'Purpose',
      terms.payerColumn,
      terms.payerEmailColumn,
      'Amount (NGN)',
      'Fee (NGN)',
      'Net (NGN)',
    ];
    const rows = docs.map((d) => [
      d.created_at.toISOString(),
      d.reference,
      purposes.get(d.purpose_id)?.name ?? '',
      d.is_anonymous ? 'Anonymous' : (d.donor_name ?? ''),
      d.is_anonymous ? '' : (d.donor_email ?? ''),
      (d.amount_kobo / 100).toFixed(2),
      (d.fee_kobo / 100).toFixed(2),
      (d.net_kobo / 100).toFixed(2),
    ]);
    return [header, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n');
  }

  // ─── Helpers ──────────────────────────────────────────────────────────────

  /** Organisation-paid platform fee (SRD §11): basis points with a cap. */
  private platformFee(amountKobo: number): number {
    const bps = Number(
      this.configService.get<string>('MERCHANT_DONATION_FEE_BPS') ?? '150',
    );
    const cap = Number(
      this.configService.get<string>('MERCHANT_DONATION_FEE_CAP_KOBO') ??
        '200000',
    );
    const fee = Math.round((amountKobo * bps) / 10_000);
    return Math.min(fee, cap, amountKobo);
  }

  private async resolvePurpose(
    merchantId: string,
    purposeId?: string | null,
  ): Promise<PurposeDocument> {
    if (purposeId && Types.ObjectId.isValid(purposeId)) {
      const purpose = await this.purposeModel.findOne({
        _id: purposeId,
        merchant_id: merchantId,
        status: PurposeStatus.ACTIVE,
      });
      if (purpose) return purpose;
    }
    const general = await this.purposeModel.findOne({
      merchant_id: merchantId,
      is_default: true,
      status: PurposeStatus.ACTIVE,
    });
    if (!general) {
      // Every organisation is created with one; recreate rather than lose a gift.
      this.logger.error(
        `Merchant ${merchantId} has no General purpose — recreating`,
      );
      return this.purposeModel.create({
        merchant_id: merchantId,
        name: 'General',
        icon: 'chart',
        color: 'purple',
        is_default: true,
      });
    }
    return general;
  }

  /** The already-recorded donation when `err` is a provider_reference collision, else null. */
  private async findDuplicate(
    err: unknown,
    providerReference?: string | null,
  ): Promise<DonationDocument | null> {
    const code = (err as { code?: number } | null)?.code;
    if (code !== 11000 || !providerReference) return null;
    return this.donationModel.findOne({
      provider_reference: providerReference,
    });
  }

  /** "Ada Okoro" → "Ada O."; unknown → null. */
  private maskName(name?: string | null): string | null {
    const parts = (name ?? '').trim().split(/\s+/).filter(Boolean);
    if (parts.length === 0) return null;
    if (parts.length === 1) return parts[0];
    return `${parts[0]} ${parts[parts.length - 1][0].toUpperCase()}.`;
  }

  private async purposeRefs(ids: string[]) {
    const unique = [...new Set(ids)];
    if (unique.length === 0) return new Map<string, PurposeDocument>();
    const purposes = await this.purposeModel.find({
      _id: { $in: unique.map((id) => new Types.ObjectId(id)) },
    });
    return new Map(purposes.map((p) => [p._id.toString(), p]));
  }

  private toListItem(
    d: Pick<
      Donation,
      | 'purpose_id'
      | 'donor_name'
      | 'is_anonymous'
      | 'amount_kobo'
      | 'created_at'
    > & {
      _id: unknown;
    },
    purposes: Map<string, PurposeDocument>,
  ) {
    const purpose = purposes.get(d.purpose_id);
    return {
      id: String(d._id),
      donor_name: d.is_anonymous ? null : d.donor_name,
      purpose: {
        id: d.purpose_id,
        name: purpose?.name ?? 'Purpose',
        icon: purpose?.icon ?? null,
        color: purpose?.color ?? null,
      },
      amount_kobo: d.amount_kobo,
      created_at: d.created_at.toISOString(),
    };
  }

  private encodeCursor(createdAt: Date, id: string): string {
    return Buffer.from(`${createdAt.toISOString()}|${id}`).toString(
      'base64url',
    );
  }

  private decodeCursor(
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
}

/**
 * Quotes a CSV cell and defuses spreadsheet formula injection: a donor name
 * or narration beginning with = + - @ or a tab would otherwise execute when
 * the export is opened in Excel or Sheets.
 */
function csvCell(value: string): string {
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}
