import {
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { Cron, CronExpression } from '@nestjs/schedule';
import { Model } from 'mongoose';
import type { PaginateModel } from 'mongoose';
import { ulid } from 'ulid';
import { CustomException } from '@common/exceptions/custom.exception';
import { ErrorCodes } from '@common/exceptions/error-codes.enum';
import { SafeHavenService } from '@common/http/safehaven/safehaven.service';
import { Merchant, MerchantDocument } from '../schemas/merchant.schema';
import {
  PAY_LINK_PAID,
  PayLinkPayment,
  PayLinkPaymentDocument,
  PayLinkPaymentStatus,
  PayLinkReviewAction,
} from '../schemas/pay-link-payment.schema';
import {
  PAY_LINK_MAX_FORWARD_ATTEMPTS,
  PAY_LINK_MAX_OPEN,
  PAY_LINK_VALID_SECONDS,
  type PublicPayLinkPaymentStatus,
  type VirtualAccountTransfer,
  nextForwardAt,
  payLinkAmountProblem,
  payLinkFeeKobo,
  readReceivedPayment,
  sharePayLinkPayment,
} from '../pay-link-payment';
import { classifyProviderFailure } from '../provider-outcome';
import { DonationsService } from './donations.service';
import { PurposeShareService } from './purpose-share.service';
import { REVIEW_AFTER_MS } from '../../../common/constants/time';

/** While a payer waits, SafeHaven is asked at most this often per payment. */
const CHECK_EVERY_MS = 15_000;
/** With nobody watching the page, at most this often. */
const BACKGROUND_CHECK_EVERY_MS = 60_000;
/** A last look this long after the account ran out, then it is expired. */
const EXPIRY_GRACE_MS = 2 * 60 * 1_000;
/** A forward with no answer is asked about after this long. */
const FORWARD_QUERY_AFTER_MS = 2 * 60 * 1_000;
/** Still no answer after this long: a person decides. */
const FORWARD_REVIEW_AFTER_MS = REVIEW_AFTER_MS;
/** An account that was being made when the process stopped. */
const STALE_CREATING_MS = 5 * 60 * 1_000;
const BATCH = 50;
/** What SafeHaven calls a transfer that did not, and will not, go through. */
const FORWARD_DEAD = ['failed', 'reversed', 'canceled', 'cancelled'];

const DEFAULT_CALLBACK_URL =
  'https://api.bridgepay.com.ng/api/v1/webhooks/safehaven';
/** What the payer's bank calls the bank that holds the account. */
const VIRTUAL_ACCOUNT_BANK = 'Safe Haven MFB';

/**
 * Payments made to a share link's own, temporary account number
 * (pay-link-payment.ts): makes the account, notices the money, sends it on
 * to the organisation and has it booked into the pocket.
 *
 * Money is only ever moved on SafeHaven's word, never a webhook's (they
 * are not signed): what arrived is read from SafeHaven, and the booking
 * into the pocket goes through the same statement check as any other
 * credit (DonationsService), keyed on the statement line so it happens
 * once. A forward is recorded before it is requested; a refusal is
 * retried under a new reference; no answer is asked about, never re-sent.
 */
@Injectable()
export class PayLinkPaymentsService {
  private readonly logger = new Logger(PayLinkPaymentsService.name);
  private running = false;

  constructor(
    @InjectModel(PayLinkPayment.name)
    private readonly paymentModel: PaginateModel<PayLinkPaymentDocument>,
    @InjectModel(Merchant.name)
    private readonly merchantModel: Model<MerchantDocument>,
    private readonly configService: ConfigService,
    private readonly safeHavenService: SafeHavenService,
    private readonly share: PurposeShareService,
    private readonly donations: DonationsService,
  ) {}

  // ─── Settings ─────────────────────────────────────────────────────────────

  /** BridgePay's own account the temporary accounts settle into. */
  private collectionAccount(): string {
    return (
      this.configService.get<string>('SAFEHAVEN_COLLECTION_ACCOUNT') ?? ''
    ).trim();
  }

  private bankCode(): string {
    return this.configService.get<string>('SAFEHAVEN_BANK_CODE') ?? '';
  }

  /** New accounts are made only when switched on and a collection account is set. */
  isEnabled(): boolean {
    return (
      this.configService.get<string>('PAY_LINK_VIRTUAL_ACCOUNTS_ENABLED') ===
        'true' && Boolean(this.collectionAccount())
    );
  }

  // ─── The public page ──────────────────────────────────────────────────────

  /** An account number for one payment of `amountKobo` to the link's pocket. */
  async create(token: string, amountKobo: unknown) {
    const { purpose, merchant } = await this.share.resolve(token);
    if (!this.isEnabled()) {
      throw new CustomException(
        'Paying this way isn’t available right now. Please try again later.',
        HttpStatus.CONFLICT,
        ErrorCodes.VALIDATION_ERROR,
      );
    }
    const problem = payLinkAmountProblem(amountKobo);
    if (problem) {
      throw new CustomException(
        problem,
        HttpStatus.BAD_REQUEST,
        ErrorCodes.VALIDATION_ERROR,
      );
    }
    const amount = amountKobo as number;
    // The payer bears the cost: they transfer the amount plus this.
    const payerFee = payLinkFeeKobo(amount);
    const merchantId = merchant._id.toString();
    const open = await this.paymentModel.countDocuments({
      merchant_id: merchantId,
      status: {
        $in: [PayLinkPaymentStatus.CREATING, PayLinkPaymentStatus.AWAITING],
      },
    });
    if (open >= PAY_LINK_MAX_OPEN) {
      throw new CustomException(
        'Too many payments are waiting right now. Try again in a few minutes.',
        HttpStatus.TOO_MANY_REQUESTS,
        ErrorCodes.VALIDATION_ERROR,
      );
    }

    // Record first: money never arrives without a record of whose it is.
    const payment = await this.paymentModel.create({
      merchant_id: merchantId,
      purpose_id: String(purpose._id),
      reference: `BPL-${ulid()}`,
      amount_kobo: amount,
      payer_fee_kobo: payerFee,
      status: PayLinkPaymentStatus.CREATING,
    });
    try {
      const account = await this.safeHavenService.virtualAccounts().create({
        validFor: PAY_LINK_VALID_SECONDS,
        callbackUrl:
          this.configService.get<string>('PAY_LINK_CALLBACK_URL')?.trim() ||
          DEFAULT_CALLBACK_URL,
        settlementAccount: {
          bankCode: this.bankCode(),
          accountNumber: this.collectionAccount(),
        },
        amountControl: 'Fixed',
        amount: (amount + payerFee) / 100,
        externalReference: payment.reference,
        metadata: { pay_link: payment.reference },
      });
      if (!account?._id || !account.accountNumber) {
        throw new Error('SafeHaven returned no account number');
      }
      const expiry = account.expiryDate ? new Date(account.expiryDate) : null;
      const updated = await this.paymentModel.findOneAndUpdate(
        { _id: payment._id },
        {
          $set: {
            status: PayLinkPaymentStatus.AWAITING,
            va_id: account._id,
            va_account_number: account.accountNumber,
            va_account_name: account.accountName ?? null,
            expires_at:
              expiry && !Number.isNaN(expiry.getTime())
                ? expiry
                : new Date(Date.now() + PAY_LINK_VALID_SECONDS * 1_000),
          },
        },
        { new: true },
      );
      return this.view(updated ?? payment);
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      await this.paymentModel.updateOne(
        { _id: payment._id },
        {
          $set: {
            status: PayLinkPaymentStatus.FAILED,
            failure_reason: reason.slice(0, 300),
          },
        },
      );
      this.logger.error(
        `No account number for pay link payment ${payment.reference}: ${reason}`,
      );
      throw new CustomException(
        'We couldn’t get an account number just now. Please try again in a moment.',
        HttpStatus.SERVICE_UNAVAILABLE,
        ErrorCodes.INTERNAL_SERVER_ERROR,
      );
    }
  }

  /** How a payment is doing, for the page that is waiting on it. */
  async status(token: string, reference: string) {
    const gone = () => new NotFoundException('Payment not found');
    if (!/^BPL-[0-9A-HJKMNP-TV-Z]{26}$/.test(reference)) throw gone();
    const { purpose } = await this.share.resolve(token);
    let payment = await this.paymentModel.findOne({
      reference,
      purpose_id: String(purpose._id),
    });
    if (!payment) throw gone();
    if (
      payment.status === PayLinkPaymentStatus.AWAITING &&
      this.dueForCheck(payment, CHECK_EVERY_MS)
    ) {
      await this.check(payment);
      payment = (await this.paymentModel.findById(payment._id)) ?? payment;
    }
    return this.view(payment);
  }

  private view(p: PayLinkPaymentDocument) {
    return {
      reference: p.reference,
      status: this.publicStatus(p),
      /** What the organisation receives. */
      amount_kobo: p.amount_kobo,
      /** The fee on top, and what the payer must transfer: exactly this. */
      fee_kobo: p.payer_fee_kobo ?? 0,
      total_kobo: p.amount_kobo + (p.payer_fee_kobo ?? 0),
      account: p.va_account_number
        ? {
            number: p.va_account_number,
            name: p.va_account_name ?? 'BridgePay Checkout',
            bank: VIRTUAL_ACCOUNT_BANK,
          }
        : null,
      expires_at: p.expires_at?.toISOString() ?? null,
      received_at: p.received_at?.toISOString() ?? null,
    };
  }

  private publicStatus(p: PayLinkPaymentDocument): PublicPayLinkPaymentStatus {
    if (p.received_at && PAY_LINK_PAID.includes(p.status)) return 'received';
    if (p.status === PayLinkPaymentStatus.AWAITING) return 'awaiting';
    if (p.status === PayLinkPaymentStatus.EXPIRED) return 'expired';
    return 'failed';
  }

  // ─── Money in ─────────────────────────────────────────────────────────────

  /**
   * A `virtualAccount.transfer` webhook. Only a prompt to look: what
   * arrived is read from SafeHaven. True when the account is one of ours.
   */
  async handleWebhook(params: {
    virtualAccountId?: string | null;
    accountNumber?: string | null;
  }): Promise<boolean> {
    const keys = [
      params.virtualAccountId && { va_id: params.virtualAccountId },
      params.accountNumber && { va_account_number: params.accountNumber },
    ].filter((k): k is { va_id: string } | { va_account_number: string } =>
      Boolean(k),
    );
    if (keys.length === 0) return false;
    const payment = await this.paymentModel.findOne({ $or: keys });
    if (!payment) return false;
    try {
      await this.check(payment);
    } catch (err) {
      this.logger.warn(
        `Pay link payment ${payment.reference}: check after webhook failed; the next run retries`,
        err,
      );
    }
    return true;
  }

  private dueForCheck(p: PayLinkPaymentDocument, everyMs: number): boolean {
    return (
      !p.last_checked_at || Date.now() - p.last_checked_at.getTime() >= everyMs
    );
  }

  /**
   * Asks SafeHaven whether the account has been paid, and if so sends the
   * money on. Safe to call at any time and from several places at once:
   * one caller wins the move to RECEIVED.
   */
  async check(payment: PayLinkPaymentDocument): Promise<void> {
    if (!payment.va_id) return;
    const waiting = [
      PayLinkPaymentStatus.AWAITING,
      // Paid in the account's last seconds, seen after we called it expired.
      PayLinkPaymentStatus.EXPIRED,
    ];
    if (!waiting.includes(payment.status)) return;
    await this.paymentModel.updateOne(
      { _id: payment._id },
      { $set: { last_checked_at: new Date() } },
    );
    let transfer: VirtualAccountTransfer | null = null;
    try {
      transfer = await this.safeHavenService
        .virtualAccounts()
        .transaction<VirtualAccountTransfer>(payment.va_id);
    } catch {
      // "No transaction found" until the payer has paid; or SafeHaven is
      // unreachable. Either way there is nothing to act on yet.
      return;
    }
    const received = readReceivedPayment(transfer, {
      vaId: payment.va_id,
      reference: payment.reference,
    });
    if (!received) return;

    const { forwardKobo, bridgepayKobo } = sharePayLinkPayment(
      payment.amount_kobo,
      payment.payer_fee_kobo ?? 0,
      received.receivedKobo - received.chargeKobo,
    );
    let claimed: { modifiedCount: number };
    try {
      claimed = await this.paymentModel.updateOne(
        { _id: payment._id, status: { $in: waiting } },
        {
          $set: {
            status:
              forwardKobo > 0
                ? PayLinkPaymentStatus.RECEIVED
                : PayLinkPaymentStatus.NEEDS_REVIEW,
            session_id: received.sessionId,
            received_kobo: received.receivedKobo,
            charge_kobo: received.chargeKobo,
            forward_kobo: forwardKobo,
            bridgepay_kobo: bridgepayKobo,
            payer_name: received.payerName,
            payer_narration: received.narration,
            received_at: new Date(),
            ...(forwardKobo <= 0 && {
              failure_reason: 'SafeHaven’s charge is the whole payment',
            }),
          },
        },
      );
    } catch (err) {
      // Another payment already carries this transfer: never pass it on twice.
      if ((err as { code?: number })?.code !== 11000) throw err;
      this.logger.error(
        `Pay link payment ${payment.reference}: SafeHaven transfer ${received.sessionId} is already recorded for another payment`,
      );
      return;
    }
    if (claimed.modifiedCount !== 1) return;
    this.logger.log(
      `Pay link payment ${payment.reference}: ${received.receivedKobo} kobo received (charge ${received.chargeKobo}); ${forwardKobo} for the organisation, ${bridgepayKobo} BridgePay's`,
    );
    void this.closeAccount(payment);
    if (forwardKobo > 0) await this.forwardByReference(payment.reference);
  }

  /** One payment per account: stop it taking a second we would not pass on. */
  private async closeAccount(payment: PayLinkPaymentDocument): Promise<void> {
    if (!payment.va_id) return;
    try {
      await this.safeHavenService.virtualAccounts().remove(payment.va_id);
      await this.paymentModel.updateOne(
        { _id: payment._id },
        { $set: { va_closed_at: new Date() } },
      );
    } catch (err) {
      this.logger.warn(
        `Pay link payment ${payment.reference}: could not close its account; it expires on its own`,
        err,
      );
    }
  }

  // ─── Money on ─────────────────────────────────────────────────────────────

  private async forwardByReference(reference: string): Promise<void> {
    const payment = await this.paymentModel.findOne({ reference });
    if (payment) await this.forward(payment);
  }

  /** Sends a received payment on to the organisation's account. Never throws. */
  async forward(payment: PayLinkPaymentDocument): Promise<void> {
    const forwardReference = `BPL-FWD-${ulid()}`;
    // Record the attempt before asking the bank; only one caller gets it.
    const claimed = await this.paymentModel.findOneAndUpdate(
      {
        _id: payment._id,
        status: PayLinkPaymentStatus.RECEIVED,
        $or: [
          { next_forward_at: null },
          { next_forward_at: { $lte: new Date() } },
        ],
      },
      [
        {
          $set: {
            status: PayLinkPaymentStatus.FORWARDING,
            previous_forward_references: {
              $cond: [
                { $eq: [{ $type: '$forward_reference' }, 'string'] },
                {
                  $concatArrays: [
                    '$previous_forward_references',
                    ['$forward_reference'],
                  ],
                },
                '$previous_forward_references',
              ],
            },
            forward_reference: forwardReference,
            forward_session_id: null,
            forward_attempts: { $add: ['$forward_attempts', 1] },
            forward_started_at: '$$NOW',
            next_forward_at: null,
            failure_reason: null,
          },
        },
      ],
      { new: true },
    );
    if (!claimed) return;

    const merchant = await this.merchantModel
      .findById(claimed.merchant_id)
      .select('account_number')
      .lean();
    const collection = this.collectionAccount();
    if (!merchant?.account_number || !collection || !claimed.forward_kobo) {
      await this.toReview(
        claimed,
        !collection
          ? 'No collection account is configured'
          : 'The organisation has no account number to send the money to',
        { unsent: true },
      );
      return;
    }

    let requested = false;
    try {
      const bankCode = this.bankCode();
      const enquiry = await this.safeHavenService.transfers().nameEnquiry({
        bankCode,
        accountNumber: merchant.account_number,
      });
      requested = true;
      const response = await this.safeHavenService.transfers().transfer({
        nameEnquiryReference: enquiry.sessionId,
        debitAccountNumber: collection,
        beneficiaryBankCode: bankCode,
        beneficiaryAccountNumber: merchant.account_number,
        beneficiaryAccountName: enquiry.accountName,
        amount: claimed.forward_kobo / 100,
        // Travels to the organisation's statement, where the ledger finds it.
        narration: forwardReference,
        paymentReference: forwardReference,
        saveBeneficiary: false,
      });
      await this.paymentModel.updateOne(
        { _id: claimed._id, forward_reference: forwardReference },
        { $set: { forward_session_id: response.sessionId ?? null } },
      );
      claimed.forward_session_id = response.sessionId ?? null;
      await this.applyForwardStatus(claimed, response.status ?? 'pending');
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      // The name enquiry failing, or a definite refusal: nothing moved.
      if (!requested || classifyProviderFailure(err) !== 'unknown') {
        await this.forwardRefused(claimed, reason);
      } else {
        // It may have gone through: never re-sent, only asked about.
        await this.paymentModel.updateOne(
          { _id: claimed._id, status: PayLinkPaymentStatus.FORWARDING },
          { $set: { failure_reason: `No answer: ${reason}`.slice(0, 300) } },
        );
        this.logger.error(
          `Pay link payment ${claimed.reference}: forward ${forwardReference} got no definite answer (${reason}); SafeHaven will be asked`,
        );
      }
    }
  }

  private async applyForwardStatus(
    payment: PayLinkPaymentDocument,
    status: string,
  ): Promise<void> {
    const s = status.toLowerCase();
    if (s === 'completed') {
      const done = await this.paymentModel.updateOne(
        { _id: payment._id, status: PayLinkPaymentStatus.FORWARDING },
        {
          $set: {
            status: PayLinkPaymentStatus.COMPLETED,
            forwarded_at: new Date(),
            failure_reason: null,
          },
        },
      );
      if (done.modifiedCount === 1) {
        this.logger.log(
          `Pay link payment ${payment.reference}: ${payment.forward_kobo} kobo sent on as ${payment.forward_reference}`,
        );
      }
      await this.book(payment);
    } else if (FORWARD_DEAD.includes(s)) {
      await this.forwardRefused(payment, `SafeHaven reported ${status}`);
    }
  }

  /** Nothing moved: try again later, or hand over after too many refusals. */
  private async forwardRefused(
    payment: PayLinkPaymentDocument,
    reason: string,
  ): Promise<void> {
    if (payment.forward_attempts >= PAY_LINK_MAX_FORWARD_ATTEMPTS) {
      await this.toReview(
        payment,
        `Refused ${payment.forward_attempts} times: ${reason}`,
        { unsent: true },
      );
      return;
    }
    await this.paymentModel.updateOne(
      { _id: payment._id, status: PayLinkPaymentStatus.FORWARDING },
      {
        $set: {
          status: PayLinkPaymentStatus.RECEIVED,
          next_forward_at: nextForwardAt(payment.forward_attempts),
          failure_reason: reason.slice(0, 300),
        },
      },
    );
    this.logger.warn(
      `Pay link payment ${payment.reference}: forward refused (${reason}); will retry`,
    );
  }

  /**
   * Hands a payment to a person. `unsent` says the last attempt is known
   * not to have left the collection account, so it is safe to send again.
   */
  private async toReview(
    payment: PayLinkPaymentDocument,
    reason: string,
    { unsent = false }: { unsent?: boolean } = {},
  ): Promise<void> {
    await this.paymentModel.updateOne(
      { _id: payment._id },
      {
        $set: {
          status: PayLinkPaymentStatus.NEEDS_REVIEW,
          failure_reason: reason.slice(0, 300),
          forward_unsent: unsent,
        },
      },
    );
    this.logger.error(
      `Pay link payment ${payment.reference} needs a person: ${reason}. ${payment.forward_kobo ?? 0} kobo for merchant ${payment.merchant_id} is in the collection account.`,
    );
  }

  /**
   * Hands a forwarded payment to the ledger, which books it into the
   * pocket once the organisation's SafeHaven statement shows it (and only
   * once, however often this is called).
   */
  private async book(payment: PayLinkPaymentDocument): Promise<void> {
    if (!payment.forward_reference) return;
    const merchant = await this.merchantModel
      .findById(payment.merchant_id)
      .select('account_number safehaven_id')
      .lean();
    if (!merchant?.account_number) return;
    try {
      const taken = await this.donations.handleCreditWebhook({
        safehavenAccountId: merchant.safehaven_id ?? undefined,
        creditAccountNumber: merchant.account_number,
        amountNaira: (payment.forward_kobo ?? 0) / 100,
        reference: payment.forward_reference,
        sessionId: payment.forward_session_id ?? undefined,
        payerName: payment.payer_name ?? undefined,
        narration: `BPP:${payment.purpose_id} ${payment.forward_reference}`,
      });
      if (taken) {
        await this.paymentModel.updateOne(
          { _id: payment._id, booked_at: null },
          { $set: { booked_at: new Date() } },
        );
      }
    } catch (err) {
      this.logger.error(
        `Pay link payment ${payment.reference}: could not hand ${payment.forward_reference} to the ledger; the next run retries`,
        err,
      );
    }
  }

  // ─── Scheduled ────────────────────────────────────────────────────────────

  /** Catches whatever a webhook or a crash left undone. */
  @Cron(CronExpression.EVERY_MINUTE)
  async runDue(now = new Date()): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      await this.failStaleCreating(now);
      await this.checkAwaiting(now);
      await this.forwardReceived(now);
      await this.chaseForwarding(now);
      await this.bookCompleted();
    } catch (err) {
      this.logger.error('Pay link payments run failed', err);
    } finally {
      this.running = false;
    }
  }

  private async failStaleCreating(now: Date): Promise<void> {
    await this.paymentModel.updateMany(
      {
        status: PayLinkPaymentStatus.CREATING,
        created_at: { $lt: new Date(now.getTime() - STALE_CREATING_MS) },
      },
      {
        $set: {
          status: PayLinkPaymentStatus.FAILED,
          failure_reason: 'Interrupted while the account number was being made',
        },
      },
    );
  }

  private async checkAwaiting(now: Date): Promise<void> {
    const awaiting = await this.paymentModel
      .find({
        status: PayLinkPaymentStatus.AWAITING,
        $or: [
          { last_checked_at: null },
          {
            last_checked_at: {
              $lt: new Date(now.getTime() - BACKGROUND_CHECK_EVERY_MS),
            },
          },
        ],
      })
      .sort({ last_checked_at: 1 })
      .limit(BATCH);
    for (const payment of awaiting) {
      try {
        await this.check(payment);
        const pastExpiry =
          payment.expires_at &&
          now.getTime() - payment.expires_at.getTime() > EXPIRY_GRACE_MS;
        if (pastExpiry) {
          // Only if that last look found nothing.
          await this.paymentModel.updateOne(
            { _id: payment._id, status: PayLinkPaymentStatus.AWAITING },
            { $set: { status: PayLinkPaymentStatus.EXPIRED } },
          );
        }
      } catch (err) {
        this.logger.warn(`Pay link payment ${payment.reference}: check failed`, err);
      }
    }
  }

  private async forwardReceived(now: Date): Promise<void> {
    const due = await this.paymentModel
      .find({
        status: PayLinkPaymentStatus.RECEIVED,
        $or: [{ next_forward_at: null }, { next_forward_at: { $lte: now } }],
      })
      .limit(BATCH);
    for (const payment of due) await this.forward(payment);
  }

  /** Forwards SafeHaven hasn't given a final answer on. */
  private async chaseForwarding(now: Date): Promise<void> {
    const open = await this.paymentModel
      .find({
        status: PayLinkPaymentStatus.FORWARDING,
        forward_started_at: {
          $lt: new Date(now.getTime() - FORWARD_QUERY_AFTER_MS),
        },
      })
      .limit(BATCH);
    for (const payment of open) {
      const age = now.getTime() - (payment.forward_started_at?.getTime() ?? 0);
      try {
        const answer = await this.safeHavenService
          .transfers()
          .getStatus(
            payment.forward_session_id
              ? { sessionId: payment.forward_session_id }
              : { paymentReference: payment.forward_reference },
          );
        await this.applyForwardStatus(payment, answer.status ?? 'pending');
      } catch (err) {
        // "Unable to locate record" proves nothing: it may yet appear.
        this.logger.warn(
          `Pay link payment ${payment.reference}: status query failed: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
      if (age > FORWARD_REVIEW_AFTER_MS) {
        const still = await this.paymentModel.findOne({
          _id: payment._id,
          status: PayLinkPaymentStatus.FORWARDING,
        });
        if (still) {
          await this.toReview(
            still,
            'No final answer from SafeHaven on the forward within 24 hours',
          );
        }
      }
    }
  }

  /** Forwarded, but the process stopped before the ledger was told. */
  private async bookCompleted(): Promise<void> {
    const unbooked = await this.paymentModel
      .find({ status: PayLinkPaymentStatus.COMPLETED, booked_at: null })
      .limit(BATCH);
    for (const payment of unbooked) await this.book(payment);
  }

  // ─── Admin ────────────────────────────────────────────────────────────────

  private async inReview(id: string): Promise<PayLinkPaymentDocument> {
    const payment = await this.paymentModel.findById(id).catch(() => null);
    if (!payment) throw new NotFoundException('Payment not found');
    if (payment.status !== PayLinkPaymentStatus.NEEDS_REVIEW) {
      throw new CustomException(
        'This payment is not waiting for a person.',
        HttpStatus.CONFLICT,
        ErrorCodes.VALIDATION_ERROR,
      );
    }
    return payment;
  }

  /** What SafeHaven says became of the last attempt to send the money on. */
  private async lastForwardFate(
    payment: PayLinkPaymentDocument,
  ): Promise<'sent' | 'not_sent' | 'unknown'> {
    if (payment.forward_unsent) return 'not_sent';
    if (!payment.forward_reference) return 'not_sent';
    try {
      const answer = await this.safeHavenService
        .transfers()
        .getStatus(
          payment.forward_session_id
            ? { sessionId: payment.forward_session_id }
            : { paymentReference: payment.forward_reference },
        );
      const s = String(answer.status ?? '').toLowerCase();
      if (s === 'completed') return 'sent';
      if (FORWARD_DEAD.includes(s)) return 'not_sent';
      return 'unknown';
    } catch {
      // "Unable to locate record" proves nothing: it may yet appear.
      return 'unknown';
    }
  }

  /**
   * A person's "try again" on a payment in review. SafeHaven is asked
   * about the last attempt first: if it went through after all, the
   * payment is finished and booked, and nothing is sent. It is sent again
   * only when the last attempt is known not to have left, or when the
   * admin confirms they checked the collection account and it is not
   * there (`confirmNotSent`): sending on a guess could pay twice.
   */
  async adminRetry(
    id: string,
    adminId: string,
    input: { confirmNotSent?: boolean; note?: string } = {},
  ) {
    const payment = await this.inReview(id);
    const note = input.note?.trim().slice(0, 500) || null;
    const fate = await this.lastForwardFate(payment);

    if (fate === 'sent') {
      const done = await this.paymentModel.findOneAndUpdate(
        { _id: payment._id, status: PayLinkPaymentStatus.NEEDS_REVIEW },
        {
          $set: {
            status: PayLinkPaymentStatus.COMPLETED,
            forwarded_at: new Date(),
            failure_reason: null,
          },
          $push: {
            review_actions: {
              at: new Date(),
              by: adminId,
              action: PayLinkReviewAction.FOUND_SENT,
              note,
            },
          },
        },
        { new: true },
      );
      if (done) await this.book(done);
      this.logger.log(
        `Pay link payment ${payment.reference}: admin ${adminId} checked; ${payment.forward_reference} had gone through`,
      );
      return { outcome: 'already_sent' as const, status: 'completed' };
    }

    if (fate === 'unknown' && input.confirmNotSent !== true) {
      throw new CustomException(
        `SafeHaven gives no final answer on ${payment.forward_reference}. Sending again could pay the business twice. Look for that reference on the collection account's statement first; if it is not there, confirm and send again.`,
        HttpStatus.CONFLICT,
        ErrorCodes.VALIDATION_ERROR,
      );
    }

    const released = await this.paymentModel.findOneAndUpdate(
      { _id: payment._id, status: PayLinkPaymentStatus.NEEDS_REVIEW },
      {
        $set: {
          status: PayLinkPaymentStatus.RECEIVED,
          forward_attempts: 0,
          next_forward_at: null,
          failure_reason: null,
          forward_unsent: false,
        },
        $push: {
          review_actions: {
            at: new Date(),
            by: adminId,
            action: PayLinkReviewAction.SENT_AGAIN,
            note:
              fate === 'unknown'
                ? `Confirmed ${payment.forward_reference} is not on the collection account's statement.${note ? ` ${note}` : ''}`
                : note,
          },
        },
      },
      { new: true },
    );
    if (!released) {
      throw new CustomException(
        'This payment is not waiting for a person.',
        HttpStatus.CONFLICT,
        ErrorCodes.VALIDATION_ERROR,
      );
    }
    this.logger.warn(
      `Pay link payment ${payment.reference}: admin ${adminId} sent it on again (last attempt ${fate})`,
    );
    await this.forward(released);
    const after = await this.paymentModel.findById(payment._id).lean();
    return {
      outcome: 'sent_again' as const,
      status: after?.status ?? PayLinkPaymentStatus.RECEIVED,
      failure_reason: after?.failure_reason ?? null,
    };
  }

  /**
   * Closes a payment in review that someone paid to the organisation from
   * the dashboard. Nothing is sent or booked here: a transfer made by hand
   * reaches the organisation as an ordinary credit, which the ledger books
   * by itself. The note says how it was paid.
   */
  async adminSettleByHand(id: string, adminId: string, note: string) {
    const payment = await this.inReview(id);
    const now = new Date();
    const closed = await this.paymentModel.findOneAndUpdate(
      { _id: payment._id, status: PayLinkPaymentStatus.NEEDS_REVIEW },
      {
        $set: {
          status: PayLinkPaymentStatus.COMPLETED,
          settled_by_hand: true,
          forwarded_at: now,
          // Not for the ledger to look for: it was not sent under our reference.
          booked_at: now,
          failure_reason: null,
        },
        $push: {
          review_actions: {
            at: now,
            by: adminId,
            action: PayLinkReviewAction.SETTLED_BY_HAND,
            note: note.trim().slice(0, 500),
          },
        },
      },
      { new: true },
    );
    if (!closed) {
      throw new CustomException(
        'This payment is not waiting for a person.',
        HttpStatus.CONFLICT,
        ErrorCodes.VALIDATION_ERROR,
      );
    }
    this.logger.warn(
      `Pay link payment ${payment.reference}: admin ${adminId} closed it as paid by hand`,
    );
    return { outcome: 'settled_by_hand' as const, status: 'completed' };
  }

  /** Payments, newest first; `status` narrows them. For the admin dashboard. */
  async adminList(query: { status?: string; page?: number; limit?: number }) {
    const status = Object.values(PayLinkPaymentStatus).includes(
      query.status as PayLinkPaymentStatus,
    )
      ? (query.status as PayLinkPaymentStatus)
      : null;
    const result = await this.paymentModel.paginate(
      status ? { status } : {},
      {
        page: Math.max(1, Number(query.page) || 1),
        limit: Math.min(100, Math.max(1, Number(query.limit) || 25)),
        sort: { created_at: -1 },
        lean: true,
      },
    );
    const merchants = await this.merchantModel
      .find({ _id: { $in: result.docs.map((p) => p.merchant_id) } })
      .select('name')
      .lean();
    const names = new Map(merchants.map((m) => [m._id.toString(), m.name]));
    const [review, inFlight, earned, collected] = await Promise.all([
      this.paymentModel.countDocuments({
        status: PayLinkPaymentStatus.NEEDS_REVIEW,
      }),
      this.paymentModel.aggregate<{ kobo: number; count: number }>([
        {
          $match: {
            status: {
              $in: [
                PayLinkPaymentStatus.RECEIVED,
                PayLinkPaymentStatus.FORWARDING,
                PayLinkPaymentStatus.NEEDS_REVIEW,
              ],
            },
          },
        },
        {
          $group: {
            _id: null,
            kobo: { $sum: '$forward_kobo' },
            count: { $sum: 1 },
          },
        },
      ]),
      this.paymentModel.aggregate<{ kobo: number; count: number }>([
        { $match: { bridgepay_kobo: { $gt: 0 } } },
        {
          $group: {
            _id: null,
            kobo: { $sum: '$bridgepay_kobo' },
            count: { $sum: 1 },
          },
        },
      ]),
      this.paymentModel.aggregate<{ kobo: number; count: number }>([
        { $match: { status: PayLinkPaymentStatus.COMPLETED } },
        {
          $group: {
            _id: null,
            kobo: { $sum: '$amount_kobo' },
            count: { $sum: 1 },
          },
        },
      ]),
    ]);
    return {
      /** Paid through links and now in the organisations' accounts, ever: the amounts, without fees. */
      collected_kobo: collected[0]?.kobo ?? 0,
      collected_count: collected[0]?.count ?? 0,
      /** BridgePay's fees from link payments, ever: in the collection account. */
      earned_kobo: earned[0]?.kobo ?? 0,
      earned_count: earned[0]?.count ?? 0,
      /** Organisations' money still in the collection account. */
      held_kobo: inFlight[0]?.kobo ?? 0,
      held_count: inFlight[0]?.count ?? 0,
      needs_review_count: review,
      total: result.totalDocs,
      page: result.page,
      pages: result.totalPages,
      payments: result.docs.map((p) => ({
        id: String(p._id),
        reference: p.reference,
        merchant_id: p.merchant_id,
        merchant_name: names.get(p.merchant_id) ?? null,
        status: p.status,
        amount_kobo: p.amount_kobo,
        received_kobo: p.received_kobo,
        charge_kobo: p.charge_kobo,
        forward_kobo: p.forward_kobo,
        /** The fee the payer paid on top; 0 before the fee existed. */
        payer_fee_kobo: p.payer_fee_kobo ?? 0,
        /** BridgePay's part of that fee, after SafeHaven's charge. */
        bridgepay_kobo: p.bridgepay_kobo ?? null,
        payer_name: p.payer_name,
        account_number: p.va_account_number,
        session_id: p.session_id ?? null,
        forward_reference: p.forward_reference ?? null,
        forward_attempts: p.forward_attempts,
        failure_reason: p.failure_reason,
        /** In review: the last attempt is known not to have left. */
        resend_safe: p.forward_unsent === true,
        settled_by_hand: p.settled_by_hand === true,
        review_actions: (p.review_actions ?? []).map((a) => ({
          at: a.at.toISOString(),
          by: a.by,
          action: a.action,
          note: a.note ?? null,
        })),
        created_at: p.created_at.toISOString(),
        received_at: p.received_at?.toISOString() ?? null,
        forwarded_at: p.forwarded_at?.toISOString() ?? null,
      })),
    };
  }
}
