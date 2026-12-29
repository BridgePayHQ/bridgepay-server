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
import { SafeHavenService } from '@common/http/safehaven/safehaven.service';
import type { TransferFeeBreakdown } from '../transfer-pricing';
import {
  MerchantPendingCredit,
  MerchantPendingCreditDocument,
  PendingCreditStatus,
} from '../schemas/merchant-pending-credit.schema';
import {
  CREDIT_CONFIRM_DEADLINE_MS,
  matchStatementCredit,
  nextCreditCheck,
  statementWindow,
  payerBankCodeFrom,
  statementBooking,
} from '../credit-verification';
import { isSafeHavenMocked } from '../safehaven-mock';
import { creditPurpose } from '../purpose-credit';
import { shareCodesIn } from '../purpose-share';
import {
  PayLinkPayment,
  PayLinkPaymentDocument,
} from '../schemas/pay-link-payment.schema';
import { STATEMENT_MAX_PAGES, STATEMENT_PAGE_SIZE } from '../credit-verification';
import { EventEmitter2 } from '@nestjs/event-emitter';
import {
  MERCHANT_FEE_EARNED_EVENT,
  bridgepayShareOfGift,
  type MerchantFeeEarnedPayload,
} from '../fee-sweep';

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
  /** The sending bank, for a bank transfer (see payerBankCodeFrom). */
  payerBankCode?: string | null;
  /**
   * A bank transfer: the bank partner's charge on it as SafeHaven reported it,
   * taken from the payment before the purpose is credited.
   */
  bankChargeKobo?: number;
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
    @InjectModel(MerchantPendingCredit.name)
    private readonly pendingCreditModel: Model<MerchantPendingCreditDocument>,
    private readonly safeHavenService: SafeHavenService,
    @InjectModel(PayLinkPayment.name)
    private readonly payLinkPaymentModel: Model<PayLinkPaymentDocument>,
    private readonly eventEmitter: EventEmitter2,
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
      if (existing && existing.merchant_id !== input.merchantId) {
        // The same money can't belong to two organisations: refuse rather
        // than treat another organisation's booking as this one's.
        this.logger.error(
          `Payment ${input.providerReference} is already booked to merchant ${existing.merchant_id}; refused for merchant ${input.merchantId}`,
        );
        throw new Error(
          `Payment ${input.providerReference} is already booked to another organisation`,
        );
      }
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
    const feeBreakdown = this.inflowFee(
      input.amountKobo,
      input.source,
      input.bankChargeKobo ?? 0,
    );
    const feeKobo = feeBreakdown.total_kobo;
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
        fee_breakdown: feeBreakdown,
        net_kobo: netKobo,
        reference: `BPD-${ulid()}`,
        provider_reference: input.providerReference ?? undefined,
        source: input.source,
        narration: input.narration ?? null,
        payer_bank_code: input.payerBankCode ?? null,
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

    await creditPurpose(
      this.purposeModel,
      purpose._id.toString(),
      netKobo,
      this.logger,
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
    this.announceFee(donation);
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
   * A credited gift carrying a BridgePay fee: MerchantFeeSweepService sweeps
   * it to the revenue account now (it listens asynchronously, so this never
   * waits on, or fails with, the sweep). Inflows carry no BridgePay fee under
   * today's pricing, so this fires only if that changes.
   */
  private announceFee(donation: DonationDocument): void {
    try {
      if (bridgepayShareOfGift(donation) <= 0) return;
      this.eventEmitter.emit(MERCHANT_FEE_EARNED_EVENT, {
        merchant_id: donation.merchant_id,
        source_reference: donation.reference,
      } satisfies MerchantFeeEarnedPayload);
    } catch (err) {
      this.logger.warn(
        `Could not announce the fee on ${donation.reference}; the fee sweep backfill will take it`,
        err,
      );
    }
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
   *
   * The webhook is only a claim (SafeHaven doesn't sign webhooks): the
   * credit is kept as pending and booked only once the sub-account's
   * SafeHaven statement shows it, for the amount the statement shows. If
   * the statement can't be read or doesn't show it yet, the recovery job
   * keeps looking for 24 hours (retryPendingCredits). With SafeHaven mocked
   * (development) the claim is booked as it is.
   */
  async handleCreditWebhook(params: {
    safehavenAccountId?: string;
    creditAccountNumber?: string;
    amountNaira?: number;
    reference?: string;
    sessionId?: string;
    transactionId?: string;
    payerName?: string;
    narration?: string;
    /** SafeHaven flagged it as money coming back from a transfer. */
    isReversal?: boolean;
    /** SafeHaven's fee on the credit, in naira, as the webhook reported it. */
    feesNaira?: number;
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
    const merchantId = merchant._id.toString();

    const claimedKobo = Math.round((params.amountNaira ?? 0) * 100);
    const claimedFeeKobo = Math.max(
      0,
      Math.round((Number(params.feesNaira) || 0) * 100),
    );
    const reference =
      params.reference ?? params.sessionId ?? params.transactionId ?? null;

    if (this.isSafeHavenMocked()) {
      if (claimedKobo <= 0) {
        this.logger.warn(
          `Merchant credit webhook with no amount for ${merchantId}`,
        );
        return true;
      }
      await this.record({
        merchantId,
        purposeId: await this.purposeFromNarration(merchantId, params.narration),
        amountKobo: claimedKobo,
        source: DonationSource.TRANSFER,
        donorName: params.payerName ?? null,
        providerReference: reference,
        narration: params.narration ?? null,
        payerBankCode: payerBankCodeFrom(params.sessionId),
        bankChargeKobo: claimedFeeKobo,
      });
      return true;
    }

    if (!reference) {
      this.logger.warn(
        `Merchant credit webhook for ${merchantId} with no reference; ignored`,
      );
      return true;
    }

    let pending: MerchantPendingCreditDocument | null;
    try {
      pending = await this.pendingCreditModel.findOneAndUpdate(
        { merchant_id: merchantId, reference },
        {
          $setOnInsert: {
            merchant_id: merchantId,
            reference,
            session_id: params.sessionId ?? null,
            transaction_id: params.transactionId ?? null,
            claimed_amount_kobo: Math.max(0, claimedKobo),
            claimed_fee_kobo: claimedFeeKobo,
            payer_name: params.payerName ?? null,
            narration: params.narration ?? null,
            status: PendingCreditStatus.PENDING,
            attempts: 0,
            is_reversal: Boolean(params.isReversal),
            next_check_at: new Date(),
          },
        },
        { upsert: true, new: true },
      );
    } catch (err) {
      // Two deliveries racing: the unique index lets one insert win.
      if ((err as { code?: number })?.code !== 11000) throw err;
      pending = await this.pendingCreditModel.findOne({
        merchant_id: merchantId,
        reference,
      });
    }
    if (pending?.status === PendingCreditStatus.PENDING) {
      await this.confirmPendingCredit(pending);
    }
    return true;
  }

  /**
   * Looks for one pending credit on the sub-account's SafeHaven statement.
   * Found: books it for the statement's amount, then marks it confirmed
   * (booking is idempotent on the reference, so a crash between the two
   * steps can't credit twice). Not found or unreadable: tries again later,
   * and after 24 hours gives up without crediting anything.
   */
  async confirmPendingCredit(
    pending: MerchantPendingCreditDocument,
  ): Promise<PendingCreditStatus> {
    const merchant = await this.merchantModel
      .findById(pending.merchant_id)
      .select('safehaven_id')
      .lean();
    let problem: string;
    try {
      if (!merchant?.safehaven_id)
        throw new Error('organisation has no SafeHaven account');
      const match = await this.findOnStatement(merchant.safehaven_id, pending);
      if (match) {
        const amountKobo = Math.round((match.amount ?? 0) * 100);
        if (amountKobo > 0) {
          if (amountKobo !== pending.claimed_amount_kobo) {
            this.logger.warn(
              `Credit ${pending.reference} for merchant ${pending.merchant_id}: webhook claimed ${pending.claimed_amount_kobo} kobo, SafeHaven shows ${amountKobo}; booking SafeHaven's amount`,
            );
          }
          const {
            bookingKey,
            giftReference,
            returnedTransfer,
            commissionReference,
            payLinkReference,
          } = statementBooking(match);
          if (returnedTransfer || pending.is_reversal) {
            // A bank sending back one of our own transfers: booking it as a
            // payment would count it twice (it may also be refunded).
            await this.pendingCreditModel.updateOne(
              { _id: pending._id, status: PendingCreditStatus.PENDING },
              {
                $set: {
                  status: PendingCreditStatus.NEEDS_REVIEW,
                  confirmed_amount_kobo: amountKobo,
                  last_error: returnedTransfer
                    ? `Money returned for our transfer ${returnedTransfer}; nothing was booked. Mark that transfer reversed in the admin ledger.`
                    : 'SafeHaven marked this credit as a reversal; nothing was booked. Find the transfer it reverses and mark it reversed in the admin ledger.',
                },
              },
            );
            this.logger.warn(
              `Credit ${pending.reference} for merchant ${pending.merchant_id} is ${returnedTransfer ?? 'a reversal'} coming back; held for operations`,
            );
            return PendingCreditStatus.NEEDS_REVIEW;
          }
          // Booked before credits were keyed on the statement line (under the
          // webhook's reference)? Then this line is already in the ledger.
          const legacy = await this.donationModel.exists({
            merchant_id: pending.merchant_id,
            provider_reference: {
              $in: [match.paymentReference, match.sessionId, match._id].filter(
                (k): k is string => Boolean(k),
              ),
            },
          });
          if (legacy) {
            this.logger.warn(
              `Credit ${pending.reference}: statement line ${match._id} is already booked under an older reference; not booked again`,
            );
          } else if (
            payLinkReference &&
            (await this.recordPayLinkPayment(
              pending.merchant_id,
              payLinkReference,
              amountKobo,
              bookingKey,
            ))
          ) {
            // Booked as the payer's payment, from our record of it.
          } else if (!giftReference) {
            // Everything comes from SafeHaven's line, nothing from the
            // webhook: the purpose tag, the narration and the booking key.
            await this.record({
              merchantId: pending.merchant_id,
              purposeId: await this.purposeFromNarration(
                pending.merchant_id,
                match.narration,
              ),
              amountKobo,
              // A referral commission from BridgePay, or a payment.
              source: commissionReference
                ? DonationSource.COMMISSION
                : DonationSource.TRANSFER,
              donorName: commissionReference
                ? 'BridgePay referral commission'
                : pending.payer_name,
              providerReference: bookingKey,
              narration: match.narration ?? null,
              payerBankCode: payerBankCodeFrom(
                match.sessionId ?? pending.session_id,
              ),
              // SafeHaven's fee: from the statement line when it carries one,
              // else the webhook's figure (as for consumer credits).
              bankChargeKobo: statementFeeKobo(match, pending.claimed_fee_kobo),
            });
          } else {
            this.logger.log(
              `Credit ${pending.reference} is app gift ${giftReference}; booked by the gift, not the webhook`,
            );
          }
          await this.pendingCreditModel.updateOne(
            { _id: pending._id },
            {
              $set: {
                status: PendingCreditStatus.CONFIRMED,
                confirmed_amount_kobo: amountKobo,
                confirmed_at: new Date(),
                last_error: null,
              },
            },
          );
          return PendingCreditStatus.CONFIRMED;
        }
        problem = 'statement shows a zero amount';
      } else {
        problem = 'not on the SafeHaven statement yet';
      }
    } catch (err) {
      problem = `statement unavailable: ${err instanceof Error ? err.message : String(err)}`;
    }

    const attempts = pending.attempts + 1;
    const expired =
      Date.now() - pending.created_at.getTime() > CREDIT_CONFIRM_DEADLINE_MS;
    await this.pendingCreditModel.updateOne(
      { _id: pending._id, status: PendingCreditStatus.PENDING },
      {
        $set: {
          attempts,
          last_error: problem,
          next_check_at: nextCreditCheck(attempts),
          ...(expired && { status: PendingCreditStatus.UNCONFIRMED }),
        },
      },
    );
    if (expired) {
      this.logger.error(
        `Credit ${pending.reference} for merchant ${pending.merchant_id} never appeared on SafeHaven's statement (${problem}); nothing was credited. Check it with SafeHaven.`,
      );
      return PendingCreditStatus.UNCONFIRMED;
    }
    return PendingCreditStatus.PENDING;
  }

  /** Every pending credit that is due another look (the recovery job, each minute). */
  async retryPendingCredits(now = new Date()): Promise<number> {
    const due = await this.pendingCreditModel
      .find({
        status: PendingCreditStatus.PENDING,
        next_check_at: { $lte: now },
      })
      .sort({ next_check_at: 1 })
      .limit(50);
    for (const pending of due) {
      await this.confirmPendingCredit(pending);
    }
    return due.length;
  }

  private async findOnStatement(
    safehavenAccountId: string,
    pending: Pick<
      MerchantPendingCredit,
      'reference' | 'session_id' | 'transaction_id' | 'created_at'
    >,
  ) {
    const window = statementWindow(pending.created_at);
    for (let page = 0; page < STATEMENT_MAX_PAGES; page++) {
      const rows = await this.safeHavenService
        .accounts()
        .getStatement(safehavenAccountId, {
          page,
          limit: STATEMENT_PAGE_SIZE,
          type: 'Credit',
          ...window,
        });
      const match = matchStatementCredit(rows, {
        reference: pending.reference,
        sessionId: pending.session_id,
        transactionId: pending.transaction_id,
      });
      if (match) return match;
      if (rows.length < STATEMENT_PAGE_SIZE) return null;
    }
    return null;
  }

  private isSafeHavenMocked(): boolean {
    return isSafeHavenMocked(this.configService);
  }

  // ─── Reads (merchant app) ─────────────────────────────────────────────────

  /** One page of a period's gifts, newest first; total/count cover the whole filter. */
  async list(staffId: string, query: DonationsQueryDto) {
    const { merchant } = await this.merchantsService.getContext(staffId);
    const merchantId = merchant._id.toString();
    const range = this.activity.periodRange(query);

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

  /**
   * CSV for a period: a month, chosen dates or all time (MER-29). Donor
   * emails only where consent was given (MER-31).
   */
  async exportCsv(
    staffId: string,
    query: DonationsExportQueryDto,
  ): Promise<string> {
    const { merchant } = await this.merchantsService.getContext(staffId);
    const merchantId = merchant._id.toString();
    const range = this.activity.periodRange(query);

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

  /**
   * The fee on money received, from the pricing sheet ("INFLOW"): BridgePay
   * takes nothing. A bank transfer loses only the bank partner's own charge,
   * as SafeHaven reported it; a gift from the BridgePay app arrives whole
   * (its 1% fee was the donor's, on top of the gift: GivingService).
   */
  private inflowFee(
    amountKobo: number,
    source: DonationSource,
    bankChargeKobo: number,
  ): TransferFeeBreakdown {
    const internal = source === DonationSource.APP;
    const bank = internal
      ? 0
      : Math.max(0, Math.min(amountKobo, Math.round(bankChargeKobo)));
    return {
      tier: null,
      internal,
      bank_fee_kobo: bank,
      vat_kobo: 0,
      bridgepay_fee_kobo: 0,
      total_kobo: bank,
      charged_by_bank: true,
    };
  }

  /**
   * Books a share-link payment BridgePay collected and sent on
   * (pay-link-payment.ts): into the link's pocket, as what the payer paid,
   * with SafeHaven's charge on it shown as the bank's. False when the
   * statement line isn't the forward we recorded, for this organisation
   * and this amount: it is then booked like any other credit.
   */
  private async recordPayLinkPayment(
    merchantId: string,
    forwardReference: string,
    statementKobo: number,
    bookingKey: string,
  ): Promise<boolean> {
    const payment = await this.payLinkPaymentModel
      .findOne({
        merchant_id: merchantId,
        $or: [
          { forward_reference: forwardReference },
          { previous_forward_references: forwardReference },
        ],
      })
      .lean();
    if (!payment) return false;
    if (payment.forward_kobo !== statementKobo) {
      this.logger.error(
        `Pay link payment ${payment.reference}: forwarded ${payment.forward_kobo} kobo but the statement shows ${statementKobo}; booked as a plain credit`,
      );
      return false;
    }
    // With the payer's fee, the organisation was sent its amount in full
    // and bore no charge. Before the fee, it bore SafeHaven's charge.
    const chargeKobo =
      (payment.payer_fee_kobo ?? 0) > 0
        ? 0
        : Math.max(0, payment.charge_kobo ?? 0);
    await this.record({
      merchantId,
      purposeId: payment.purpose_id,
      amountKobo: statementKobo + chargeKobo,
      source: DonationSource.TRANSFER,
      donorName: payment.payer_name,
      providerReference: bookingKey,
      narration: payment.payer_narration ?? 'Payment link',
      payerBankCode: payerBankCodeFrom(payment.session_id),
      bankChargeKobo: chargeKobo,
    });
    return true;
  }

  /**
   * The pocket a transfer's narration names: by the long tag
   * ("BPP:<purposeId>"), or by a share link's short code ("BP-7K2QXM").
   * Null when it names none of this organisation's; the money then goes
   * to General.
   */
  private async purposeFromNarration(
    merchantId: string,
    narration: string | null | undefined,
  ): Promise<string | null> {
    const tagged = narration?.match(NARRATION_PURPOSE_TAG)?.[1];
    if (tagged) return tagged;
    const codes = shareCodesIn(narration);
    if (codes.length === 0) return null;
    const purpose = await this.purposeModel
      .findOne({
        merchant_id: merchantId,
        share_code: { $in: codes },
        status: PurposeStatus.ACTIVE,
      })
      .select('_id')
      .lean();
    return purpose ? String(purpose._id) : null;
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

/** SafeHaven's fee on a credit: the statement line's, else the webhook's. */
function statementFeeKobo(
  line: { fees?: unknown },
  claimedFeeKobo: number | null | undefined,
): number {
  const fees = line.fees;
  if (typeof fees === 'number' && Number.isFinite(fees)) {
    return Math.max(0, Math.round(fees * 100));
  }
  return Math.max(0, claimedFeeKobo ?? 0);
}
