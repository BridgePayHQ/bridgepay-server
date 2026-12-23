import { createCipheriv, createDecipheriv, randomBytes, createHash } from 'crypto';
import { PricingService } from '../../pricing/pricing.service';
import type { AssistantFeeTier } from '../../pricing/pricing-schedule';
import { koboToNaira, nairaToKobo } from '@common/utils/money.util';
import { withMaskedIdentity } from '@common/utils/mask-identity.util';
import {
  Injectable,
  Logger,
  NotFoundException,
  BadRequestException,
  HttpStatus,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { ConfigService } from '@nestjs/config';
import { Model, FilterQuery, Types } from 'mongoose';
import type { PaginateResult } from 'mongoose';
import { ulid } from 'ulid';
import { EventEmitter2, OnEvent } from '@nestjs/event-emitter';
import {
  ReferralEvents,
  type ReferralTransactionCompletedPayload,
} from '../../referral/events/referral.events';
import { Cron, CronExpression } from '@nestjs/schedule';
import {
  PaymentRequest,
  PaymentRequestDocument,
  PaymentRequestStatus,
  FundingMethod,
  EncryptedCredentials,
} from '../schemas/payment-request.schema';
import { Account, AccountDocument } from '../../auth/schemas/account.schema';
import {
  Transaction,
  TransactionDocument,
  TransactionType,
  TransactionMode,
} from '../../transactions/schemas/transaction.schema';
import { TransactionStatus } from '@common/schemas/status.schema';
import {
  HoldResult,
  WalletLedgerService,
} from '../../wallets/services/wallet-ledger.service';
import { HoldKind } from '../../wallets/schemas/balance-hold.schema';
import { SafeHavenService } from '@common/http/safehaven/safehaven.service';
import type { TransferResponse } from '@common/http/safehaven/resources/transfers/transfers.resource';
import {
  UnconfirmedTransferError,
  classifyProviderFailure,
} from '../../merchants/provider-outcome';
import {
  NOT_FOUND_RELEASE_AFTER_MS,
  TransferLookupService,
} from '../../wallets/services/transfer-lookup.service';
import { isSafeHavenMocked } from '../../merchants/safehaven-mock';
import { chargesFromAnswer } from '../../transfers/safehaven-charges';
import { SettingsService } from '../../master/settings/services/settings.service';
import { NotificationService } from '../../notifications/notification.service';
import { NotificationActivityType } from '../../notifications/schemas/notification.schema';
import {
  SafeHavenAuditLogService,
  SafeHavenOperationType,
} from '../../audit/safehaven-audit-log.service';
import { CustomException } from '@common/exceptions/custom.exception';
import { ErrorCodes } from '@common/exceptions/error-codes.enum';
import {
  CreatePaymentRequestDto,
  FundPaymentRequestDto,
  QueryPaymentRequestsDto,
} from '../dtos/payment-requests.dto';
import {
  CompletePaymentRequestDto,
  RejectPaymentRequestDto,
  SavePaymentRequestDetailsDto,
  AssistantHistoryQueryDto,
} from '../dtos/assistant-payment-requests.dto';
import {
  AdminCreatePaymentRequestDto,
  AdminQueryPaymentRequestsDto,
  AssignPaymentRequestDto,
  GetAssistantsDto,
} from '../dtos/admin-payment-requests.dto';
import {
  Assistant,
  AssistantDocument,
} from '../../assistants/schemas/assistant.schema';
import {
  AssistantInvite,
  AssistantInviteDocument,
  AssistantInviteStatus,
} from '../../assistants/schemas/assistant-invite.schema';
import {
  AssistantCard,
  AssistantCardDocument,
} from '../../assistants/schemas/assistant-card.schema';
import { UserStatus } from '@common/enums/status.enum';
import { MailService } from '../../modules/mail/mail.service';
import { User, UserDocument } from '../../users/schemas/user.schema';
import { verifyTransactionPin } from '@common/utils/transaction-pin-attempts';
import { AssistantRegistrationService } from '../../assistants/services/assistant-registration.service';
import { SavingsLedgerService } from '../../savings/services/savings-ledger.service';
import { REVIEW_AFTER_MS } from '../../../common/constants/time';


/** A wallet funding with no final answer from SafeHaven after this goes to review (still held). */
const FUNDING_REVIEW_AFTER_MS = REVIEW_AFTER_MS;
/** Leave a funding alone this long: its own request may still be running. */
const FUNDING_QUIET_MS = 2 * 60 * 1_000;
/** A refund SafeHaven refused (or never got) is sent again after this, doubling, up to 6 hours. */
const REFUND_RETRY_BASE_MS = 10 * 60 * 1_000;
const REFUND_RETRY_MAX_MS = 6 * 60 * 60 * 1_000;
/** Still not back after this: flagged for operations (it keeps being retried). */
const REFUND_REVIEW_AFTER_MS = REVIEW_AFTER_MS;

export function nextRefundAttemptAt(attempts: number, now = new Date()): Date {
  const wait = Math.min(REFUND_RETRY_MAX_MS, REFUND_RETRY_BASE_MS * 2 ** Math.max(0, attempts - 1));
  return new Date(now.getTime() + wait);
}

// Emitted by SafeHavenWebhookService after a bank transfer credit is confirmed
export interface WalletCreditedEvent {
  user_id: string;
  balance_kobo: number;
}

type PaginateModel<T> = Model<T> & {
  paginate(
    query?: Record<string, unknown>,
    options?: Record<string, unknown>,
  ): Promise<unknown>;
};

@Injectable()
export class PaymentRequestsService {
  private readonly logger = new Logger(PaymentRequestsService.name);

  constructor(
    @InjectModel(PaymentRequest.name)
    private readonly paymentRequestModel: PaginateModel<PaymentRequestDocument>,
    @InjectModel(Account.name)
    private readonly accountModel: Model<AccountDocument>,
    @InjectModel(User.name)
    private readonly userModel: Model<UserDocument>,
    @InjectModel(Transaction.name)
    private readonly transactionModel: Model<TransactionDocument>,
    @InjectModel(Assistant.name)
    private readonly assistantModel: PaginateModel<AssistantDocument>,
    @InjectModel(AssistantInvite.name)
    private readonly assistantInviteModel: Model<AssistantInviteDocument>,
    @InjectModel(AssistantCard.name)
    private readonly assistantCardModel: Model<AssistantCardDocument>,
    private readonly walletLedger: WalletLedgerService,
    private readonly mailService: MailService,
    private readonly safeHavenService: SafeHavenService,
    private readonly settingsService: SettingsService,
    private readonly pricing: PricingService,
    private readonly notificationService: NotificationService,
    private readonly safeHavenAuditLog: SafeHavenAuditLogService,
    private readonly configService: ConfigService,
    private readonly savingsLedger: SavingsLedgerService,
    private readonly transferLookup: TransferLookupService,
    private readonly eventEmitter: EventEmitter2,
  ) {}

  private recoveringFunding = false;
  private recoveringRefunds = false;
  private recoveringCommissions = false;

  // ── Create ─────────────────────────────────────────────────────────────────

  async create(
    userId: string,
    dto: CreatePaymentRequestDto,
    idempotencyKey: string,
    createdByAdminId: string | null = null,
  ) {
    const currency = dto.target_currency.toUpperCase();

    let fxRate: number;
    let usdRate: number;
    try {
      const ratesSetting = await this.settingsService.getManualRates();
      const rates = ratesSetting.value as Record<string, number>;
      fxRate = rates[currency];
      usdRate = rates['USD'];
    } catch {
      throw new CustomException(
        'Exchange rates are temporarily unavailable. Please try again shortly.',
        503,
        ErrorCodes.PROVIDER_UNAVAILABLE,
      );
    }

    if (currency === 'NGN') {
      fxRate = 1;
    } else if (!fxRate) {
      throw new CustomException(
        `Currency ${currency} is not supported. Supported: USD, CAD, EUR, GBP, NGN.`,
        400,
        ErrorCodes.INVALID_INPUT,
      );
    }

    const equivalentNgn = Math.round(dto.target_amount * fxRate * 100) / 100;

    // The Pricing page's Payment Assistant section: the fee tiers and VAT.
    const assistantPricing = this.pricing.current().schedule.payment_assistant;
    const usdEquivalent = dto.target_amount * (fxRate / usdRate);
    const feeInUsd = this.calculateServiceFee(usdEquivalent, assistantPricing.tiers);
    const serviceFeeNgn = Math.round(feeInUsd * usdRate * 100) / 100;

    const vatNgn =
      Math.round(serviceFeeNgn * (assistantPricing.vat_bps / 10_000) * 100) / 100;

    const encryptedCredentials =
      !dto.is_checkout_session && dto.password
        ? this.encryptCredentials({
            username: dto.username ?? '',
            password: dto.password,
          })
        : undefined;

    const hashedKey = createHash('sha256').update(idempotencyKey).digest('hex');

    try {
      const pr = await this.paymentRequestModel.create({
        user_id: userId,
        idempotency_key: hashedKey,
        website_name: dto.website_name,
        website_url: dto.website_url,
        is_checkout_session: dto.is_checkout_session ?? false,
        encrypted_credentials: encryptedCredentials,
        comments: dto.comments,
        target_amount: dto.target_amount,
        target_currency: currency,
        fx_rate_used: fxRate,
        equivalent_ngn_amount: equivalentNgn,
        service_fee_ngn: serviceFeeNgn,
        service_fee_usd: Math.round(feeInUsd * 100) / 100,
        usd_rate_used: usdRate,
        vat_ngn: vatNgn,
        status: PaymentRequestStatus.PENDING,
        created_by_admin_id: createdByAdminId,
      });

      this.logger.log(
        `Payment request created: id=${String(pr._id)}, user=${userId}, site=${dto.website_name}, amount=${dto.target_amount} ${currency}`,
      );

      return this.formatUserResponse(pr as PaymentRequestDocument);
    } catch (err) {
      if (
        err &&
        typeof err === 'object' &&
        'code' in err &&
        (err as { code: number }).code === 11000
      ) {
        const existing = await this.paymentRequestModel.findOne({
          idempotency_key: hashedKey,
        });
        if (existing) return this.formatUserResponse(existing as PaymentRequestDocument);
      }
      throw err;
    }
  }

  // ── Fund ───────────────────────────────────────────────────────────────────

  async fund(
    userId: string,
    requestId: string,
    dto: FundPaymentRequestDto,
  ) {
    const pr = await this.paymentRequestModel.findOne({
      _id: requestId,
      user_id: userId,
    });

    if (!pr) throw new NotFoundException('Payment request not found');

    // Idempotent re-fetch: client is asking for bank details on an already-initiated transfer
    if (
      pr.status === PaymentRequestStatus.FUNDING_INITIATED &&
      pr.funding_method === FundingMethod.BANK_TRANSFER &&
      dto.funding_method === FundingMethod.BANK_TRANSFER
    ) {
      return this.initiateBankTransfer(userId, pr);
    }

    if (pr.status !== PaymentRequestStatus.PENDING) {
      const statusMessages: Partial<Record<PaymentRequestStatus, string>> = {
        [PaymentRequestStatus.FUNDING_INITIATED]:
          'This payment request is already awaiting your bank transfer. Please complete the transfer, or cancel this request to fund it a different way.',
        [PaymentRequestStatus.FUNDED]:
          'This payment request has already been funded.',
        [PaymentRequestStatus.PROCESSING]:
          'This payment request is currently being processed and cannot be modified.',
        [PaymentRequestStatus.COMPLETED]:
          'This payment request has already been completed.',
        [PaymentRequestStatus.CANCELLED]:
          'This payment request has been cancelled and can no longer be funded.',
      };
      throw new CustomException(
        statusMessages[pr.status] ?? 'This payment request cannot be funded in its current state.',
        400,
        ErrorCodes.INVALID_TRANSACTION,
      );
    }

    if (dto.funding_method === FundingMethod.WALLET) {
      // Paying from the wallet moves the user's money: the same PIN check
      // (attempt counter and lockout) as a bank transfer.
      await this.checkTransactionPin(userId, dto.pin);
      return this.fundViaWallet(userId, pr);
    }

    return this.initiateBankTransfer(userId, pr);
  }

  private async checkTransactionPin(userId: string, pin: string | undefined) {
    if (!pin) {
      throw new CustomException(
        'Enter your transaction PIN to pay from your wallet.',
        400,
        ErrorCodes.PIN_REQUIRED,
      );
    }
    const user = await this.userModel.findById(userId).select('+transaction_pin');
    if (!user) throw new NotFoundException('User not found');
    if (!user.transaction_pin) {
      throw new CustomException(
        'Transaction PIN is not set. Please create a PIN first.',
        400,
        ErrorCodes.PIN_REQUIRED,
      );
    }
    await verifyTransactionPin(this.userModel, userId, user.transaction_pin, pin);
  }

  // ── Wallet funding path ────────────────────────────────────────────────────

  /**
   * Funds the request from the wallet (WALLET_BALANCE_MODEL.md): claim the
   * request (one funding at a time), live sync + guarded hold of the total,
   * send it from the user's sub-account to the payment-request account,
   * then capture the hold on "Completed". A definite failure releases the
   * hold; no answer keeps it held for the recovery job (status query),
   * never released on a guess.
   */
  private async fundViaWallet(userId: string, pr: PaymentRequestDocument) {
    const totalNgn = pr.equivalent_ngn_amount + pr.service_fee_ngn + (pr.vat_ngn || 0);
    const totalKobo = nairaToKobo(totalNgn);
    // Principal kobo: equivalent_ngn only (service_fee stored separately as a fee field)
    const principalKobo = nairaToKobo(pr.equivalent_ngn_amount);
    const reference = `BPT-PR-${ulid()}`;

    // The claim: a second funding of the same request can never send twice.
    const claimed = await this.paymentRequestModel.findOneAndUpdate(
      {
        _id: pr._id,
        status: { $in: [PaymentRequestStatus.PENDING, PaymentRequestStatus.FUNDING_INITIATED] },
        safehaven_debit_reference: null,
      },
      { $set: { safehaven_debit_reference: reference } },
      { new: true },
    );
    if (!claimed) {
      throw new CustomException(
        'This payment request is already being funded. Check it again in a moment.',
        409,
        ErrorCodes.IDEMPOTENCY_CONFLICT,
      );
    }
    const unclaim = () =>
      this.paymentRequestModel.updateOne(
        { _id: pr._id, safehaven_debit_reference: reference },
        { $unset: { safehaven_debit_reference: 1 } },
      );

    // The wallet is the available balance: savings are never spent. The
    // error carries available / shortfall / Flexible savings for the apps.
    let held: HoldResult;
    try {
      held = await this.walletLedger.reserve(
        userId,
        reference,
        totalKobo,
        HoldKind.PAYMENT_REQUEST,
        { takenKobo: totalKobo },
      );
    } catch (err) {
      await unclaim();
      throw err;
    }
    if (!held.held) {
      await unclaim();
      const shortfallNgn = ((totalKobo - Math.max(0, held.wallet?.balance ?? 0)) / 100).toFixed(2);
      throw await this.savingsLedger.insufficientFunds(
        userId,
        totalKobo,
        `Insufficient wallet balance. Please fund your account with at least ₦${shortfallNgn} to proceed.`,
      );
    }

    // The debit row first (PROCESSING): the recovery jobs read it.
    const tx = (await this.transactionModel.create({
      user_id: userId,
      amount: principalKobo,
      fee: {
        bridgepay_fee: pr.service_fee_ngn,
        vat: pr.vat_ngn || 0,
        total_bridgepay: pr.service_fee_ngn + (pr.vat_ngn || 0),
        safehaven_fee: 0,
        safehaven_vat: 0,
        safehaven_stamp_duty: 0,
      },
      balance: held.wallet?.balance ?? undefined,
      currency_code: 'NGN',
      description: `Payment Request: ${pr.website_name}`,
      reference,
      type: TransactionType.PAYMENT_REQUEST,
      mode: TransactionMode.DEBIT,
      status: TransactionStatus.PROCESSING,
      meta: {
        payment_request_id: pr._id.toString(),
        website_name: pr.website_name,
        target_amount: pr.target_amount,
        target_currency: pr.target_currency,
        fx_rate: pr.fx_rate_used,
        amount_naira: pr.equivalent_ngn_amount,
        held_kobo: totalKobo,
      },
    } satisfies Partial<Transaction> as unknown as Transaction)) as TransactionDocument;

    let response: TransferResponse;
    try {
      response = await this.executePrTransfer(userId, pr, totalNgn, reference);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (err instanceof UnconfirmedTransferError) {
        await this.transactionModel.updateOne(
          { _id: tx._id },
          { $set: { 'meta.outcome_unknown': true, 'meta.error': message } },
        );
        this.logger.error(
          `PR ${String(pr._id)} wallet funding ${reference}: no definite answer from SafeHaven (${message}); held until the status query settles it`,
        );
        throw new CustomException(
          'We couldn’t confirm with the bank whether this payment went through. The money is held while BridgePay checks, and it will not be sent twice.',
          502,
          ErrorCodes.PROVIDER_ERROR,
        );
      }
      // Definitely not sent: the hold goes, the money never left master.
      await this.walletLedger.release(reference, message);
      await this.transactionModel.updateOne(
        { _id: tx._id, status: TransactionStatus.PROCESSING },
        {
          $set: {
            status: TransactionStatus.FAILED,
            transaction_status: TransactionStatus.FAILED,
            'meta.error': message,
          },
        },
      );
      await unclaim();
      this.logger.error(
        `Wallet funding failed for PR ${String(pr._id)}, hold released: ${message}`,
      );
      throw err;
    }

    if (response.status !== 'Completed') {
      // Accepted but not completed ("Pending"): held until the status query.
      await this.transactionModel.updateOne(
        { _id: tx._id },
        {
          $set: {
            'meta.provider_status': response.status ?? null,
            'meta.provider_session_id': response.sessionId ?? null,
            'meta.awaiting_bank': true,
          },
        },
      );
      this.logger.log(
        `PR ${String(pr._id)} wallet funding ${reference}: SafeHaven answered ${response.status}; held until confirmed`,
      );
      return {
        status: claimed.status,
        message:
          'Your payment is being confirmed with the bank. The money is held and will not be sent twice.',
      };
    }
    return this.completeWalletFunding(
      pr,
      tx,
      response as unknown as Record<string, unknown>,
    );
  }

  /**
   * SafeHaven confirmed the wallet funding: capture the hold, complete the
   * debit row and mark the request FUNDED (once each).
   */
  private async completeWalletFunding(
    pr: PaymentRequestDocument,
    tx: TransactionDocument,
    answer: Record<string, unknown> | null,
  ) {
    const totalKobo = Number(tx.meta?.held_kobo ?? 0);
    const charges = chargesFromAnswer(answer);
    const captured = await this.walletLedger.capture(tx.reference, {
      takenKobo: totalKobo + (charges?.total_kobo ?? 0),
    });
    const balance = captured.wallet?.balance ?? null;
    const done = await this.transactionModel.findOneAndUpdate(
      { _id: tx._id, status: TransactionStatus.PROCESSING },
      {
        $set: {
          status: TransactionStatus.COMPLETED,
          transaction_status: TransactionStatus.COMPLETED,
          balance,
          'meta.provider_confirmed_at': new Date().toISOString(),
        },
      },
      { new: true },
    );
    const totalNgn = koboToNaira(totalKobo);

    const updatedPr = await this.paymentRequestModel.findOneAndUpdate(
      {
        _id: pr._id,
        status: { $in: [PaymentRequestStatus.PENDING, PaymentRequestStatus.FUNDING_INITIATED] },
        safehaven_debit_reference: tx.reference,
      },
      {
        status: PaymentRequestStatus.FUNDED,
        funding_method: FundingMethod.WALLET,
        transaction_id: tx._id.toString(),
        funding_confirmed_at: new Date(),
      },
      { new: true },
    );

    if (!updatedPr) {
      // The money reached the payment-request account but the request had
      // moved on (cancelled while the transfer was in flight, by an older
      // app or an admin). A cancelled request is refunded straight away
      // (once: refund_reference is the claim); anything else needs a person.
      const current = await this.paymentRequestModel.findById(pr._id);
      if (current?.status === PaymentRequestStatus.CANCELLED) {
        await this.transactionModel.updateOne(
          { _id: tx._id },
          { $set: { 'meta.refunded_after_cancel': true } },
        );
        this.logger.warn(
          `PR ${String(pr._id)} funding ${tx.reference} completed after the request was cancelled; refunding it`,
        );
        await this.issueRefund(current, 'Cancelled while the payment was in flight');
        const refreshed = await this.paymentRequestModel.findById(pr._id);
        return this.formatUserResponse(refreshed ?? current);
      }
      await this.transactionModel.updateOne(
        { _id: tx._id },
        {
          $set: {
            'meta.needs_review': true,
            'meta.review_reason': `Funded at SafeHaven but the request is ${current?.status ?? 'gone'}`,
          },
        },
      );
      this.logger.error(
        `OPS ALERT: PR ${String(pr._id)} funding ${tx.reference} completed at SafeHaven but the request is ${current?.status ?? 'gone'}; check it`,
      );
      return current
        ? this.formatUserResponse(current)
        : { status: PaymentRequestStatus.CANCELLED, message: 'Payment request no longer active' };
    }

    if (done) {
      await this.notificationService.enqueueNotification({
        receiver_id: pr.user_id,
        activity_type: NotificationActivityType.TRANSFER,
        title: 'Payment Request Funded',
        message: `Your payment request for ${pr.website_name} (₦${totalNgn.toLocaleString()}) has been funded successfully.`,
        reference_id: tx._id.toString(),
        reference_type: 'transaction',
        metadata: { balance: Math.max(0, balance ?? 0) },
      });
      this.notificationService.emitBalanceUpdate(pr.user_id, Math.max(0, balance ?? 0));
      this.logger.log(
        `PR ${String(pr._id)} funded via wallet: user=${pr.user_id}, amount=₦${totalNgn}, ref=${tx.reference}`,
      );
    }
    return this.formatUserResponse(updatedPr as PaymentRequestDocument);
  }

  /**
   * Wallet fundings SafeHaven hasn't given a final answer on (no answer, or
   * "Pending"): status query, then capture or release. Still unknown after
   * 24 hours: flagged for a person, still held.
   */
  @Cron(CronExpression.EVERY_5_MINUTES)
  async recoverHeldFunding(now = new Date()): Promise<void> {
    if (this.recoveringFunding) return;
    this.recoveringFunding = true;
    try {
      const held = await this.transactionModel
        .find({
          type: TransactionType.PAYMENT_REQUEST,
          mode: TransactionMode.DEBIT,
          status: TransactionStatus.PROCESSING,
          updated_at: { $lt: new Date(now.getTime() - FUNDING_QUIET_MS) },
        })
        .limit(100);
      for (const tx of held) {
        try {
          await this.recoverFunding(tx, now);
        } catch (err) {
          this.logger.error(`Recovering PR funding ${tx.reference} failed`, err);
        }
      }
    } finally {
      this.recoveringFunding = false;
    }
  }

  private async recoverFunding(tx: TransactionDocument, now: Date): Promise<void> {
    // By session id, or via the user's statement when the answer was lost
    // (live SafeHaven can't find a transfer by our reference).
    const known = (tx.meta?.provider_session_id as string | undefined) ?? null;
    const found = await this.transferLookup.lookup({
      reference: tx.reference,
      sessionId: known,
      userId: tx.user_id,
      side: 'Debit',
      at: tx.created_at,
    });
    if (found.sessionId && found.sessionId !== known) {
      await this.transactionModel.updateOne(
        { _id: tx._id },
        { $set: { 'meta.provider_session_id': found.sessionId } },
      );
    }
    if (found.status === 'pending' && found.detail) {
      this.logger.warn(`No final status yet for PR funding ${tx.reference}: ${found.detail}`);
    }
    const answer = found.answer;
    // Nothing at SafeHaven and nothing on the statement after a while: never sent.
    const neverSent =
      found.status === 'not_found' &&
      now.getTime() - tx.created_at.getTime() >= NOT_FOUND_RELEASE_AFTER_MS;
    const status = neverSent ? 'failed' : found.status;
    const pr = await this.paymentRequestModel.findById(tx.meta?.payment_request_id);
    if (status === 'completed' && pr) {
      await this.completeWalletFunding(pr, tx, answer);
      return;
    }
    if (['failed', 'reversed', 'canceled', 'cancelled'].includes(status)) {
      const failed = await this.transactionModel.findOneAndUpdate(
        { _id: tx._id, status: TransactionStatus.PROCESSING },
        {
          $set: {
            status: TransactionStatus.FAILED,
            transaction_status: TransactionStatus.FAILED,
            'meta.error': `SafeHaven reported ${status}`,
          },
        },
      );
      if (!failed) return;
      await this.walletLedger.release(tx.reference, `SafeHaven reported ${status}`);
      await this.paymentRequestModel.updateOne(
        { _id: tx.meta?.payment_request_id, safehaven_debit_reference: tx.reference },
        { $unset: { safehaven_debit_reference: 1 } },
      );
      this.logger.warn(`PR funding ${tx.reference} failed at SafeHaven; hold released`);
      return;
    }
    if (
      now.getTime() - tx.created_at.getTime() > FUNDING_REVIEW_AFTER_MS &&
      !tx.meta?.needs_review
    ) {
      await this.transactionModel.updateOne(
        { _id: tx._id },
        {
          $set: {
            'meta.needs_review': true,
            'meta.review_reason': 'No final status from SafeHaven within 24 hours; the money is held',
          },
        },
      );
      this.logger.error(`PR funding ${tx.reference} needs review (still held)`);
    } else {
      await this.transactionModel.updateOne(
        { _id: tx._id },
        { $inc: { 'meta.status_checks': 1 } },
      );
    }
  }

  // ── Bank transfer path ─────────────────────────────────────────────────────

  private async initiateBankTransfer(userId: string, pr: PaymentRequestDocument) {
    const account = await this.accountModel.findOne({ user_id: userId });
    if (!account) {
      throw new CustomException(
        'No virtual account found for your profile.',
        400,
        ErrorCodes.ACCOUNT_CREATION_FAILED,
      );
    }

    await this.paymentRequestModel.findByIdAndUpdate(pr._id, {
      status: PaymentRequestStatus.FUNDING_INITIATED,
      funding_method: FundingMethod.BANK_TRANSFER,
    });

    const totalNgn = pr.equivalent_ngn_amount + pr.service_fee_ngn + (pr.vat_ngn || 0);
    // SafeHaven charges 0.5% on incoming NIP transfers, minimum ₦5, capped at ₦75.
    const bankingPartnerFee = Math.max(Math.min(Math.ceil(totalNgn * 0.005 * 100) / 100, 75), 5);
    const amountToSend = totalNgn + bankingPartnerFee;

    this.logger.log(
      `PR ${String(pr._id)} awaiting bank transfer: user=${userId}, amount=₦${amountToSend} (incl. ₦${bankingPartnerFee} banking partner fee)`,
    );

    return {
      status: PaymentRequestStatus.FUNDING_INITIATED,
      total_ngn_amount: amountToSend,
      banking_partner_fee: bankingPartnerFee,
      account_details: {
        bank: account.bank,
        account_number: account.account_number,
        account_name: account.name,
      },
      message:
        'Transfer ₦' +
        amountToSend.toLocaleString() +
        ' to your virtual account. Your payment request will be funded automatically once the transfer is confirmed.',
    };
  }

  // ── Auto-fund on bank transfer credit ──────────────────────────────────────

  @OnEvent('wallet.credited')
  async handleWalletCredited(event: WalletCreditedEvent): Promise<void> {
    try {
      const pendingPr = await this.paymentRequestModel.findOne({
        user_id: event.user_id,
        status: PaymentRequestStatus.FUNDING_INITIATED,
        funding_method: FundingMethod.BANK_TRANSFER,
      }).sort({ created_at: -1 }) as PaymentRequestDocument | null;

      if (!pendingPr) return;

      const totalKobo = Math.round(
        (pendingPr.equivalent_ngn_amount + pendingPr.service_fee_ngn + (pendingPr.vat_ngn || 0)) * 100,
      );

      if (event.balance_kobo < totalKobo) {
        this.logger.debug(
          `wallet.credited: balance ${event.balance_kobo} kobo insufficient for PR ${String(pendingPr._id)} (needs ${totalKobo} kobo)`,
        );
        return;
      }

      this.logger.log(
        `wallet.credited: auto-funding PR ${String(pendingPr._id)} for user ${event.user_id}`,
      );

      await this.fundViaWallet(event.user_id, pendingPr);
    } catch (err) {
      this.logger.error(
        `Auto-fund failed for user ${event.user_id}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  // ── List ───────────────────────────────────────────────────────────────────

  async findAll(userId: string, query: QueryPaymentRequestsDto) {
    const filter: Record<string, unknown> = { user_id: userId };
    if (query.status) filter.status = query.status;

    return this.paymentRequestModel.paginate(filter, {
      page: query.page ?? 1,
      limit: query.limit ?? 10,
      sort: { [query.sort ?? 'created_at']: -1 },
      select: { card_used: 0 },
    });
  }

  // ── Get One ────────────────────────────────────────────────────────────────

  async findOne(userId: string, requestId: string) {
    const pr = await this.paymentRequestModel.findOne({
      _id: requestId,
      user_id: userId,
    });

    if (!pr) throw new NotFoundException('Payment request not found');

    return this.formatUserResponse(pr);
  }

  // ── Cancel ─────────────────────────────────────────────────────────────────

  async cancel(userId: string, requestId: string) {
    const pr = await this.paymentRequestModel.findOneAndUpdate(
      {
        _id: requestId,
        user_id: userId,
        status: {
          $in: [
            PaymentRequestStatus.PENDING,
            PaymentRequestStatus.FUNDING_INITIATED,
          ],
        },
        // Not while the wallet payment is on its way: it could complete
        // after the cancel and take the money for a dead request.
        safehaven_debit_reference: null,
      },
      {
        status: PaymentRequestStatus.CANCELLED,
        cancellation_reason: 'Cancelled by user',
        cancelled_at: new Date(),
      },
      { new: true },
    );

    if (!pr) {
      const existing = await this.paymentRequestModel.findOne({
        _id: requestId,
        user_id: userId,
      });
      if (!existing) throw new NotFoundException('Payment request not found');
      if ((existing as PaymentRequestDocument).safehaven_debit_reference) {
        throw new CustomException(
          'Your payment for this request is still being processed. You can cancel it once it is confirmed, and the money will be refunded.',
          HttpStatus.CONFLICT,
          ErrorCodes.INVALID_TRANSACTION,
        );
      }
      throw new CustomException(
        `Cannot cancel a request with status: ${(existing as PaymentRequestDocument).status}`,
        400,
        ErrorCodes.INVALID_TRANSACTION,
      );
    }

    this.logger.log(`PR ${requestId} cancelled by user ${userId}`);
    return this.formatUserResponse(pr);
  }

  // ── Assistant: Global FUNDED queue ────────────────────────────────────────

  async getQueue(query: QueryPaymentRequestsDto) {
    return this.paymentRequestModel.paginate(
      { status: PaymentRequestStatus.FUNDED },
      {
        page: query.page ?? 1,
        limit: query.limit ?? 20,
        sort: { created_at: 1 },
      },
    );
  }

  // ── Assistant: Own PROCESSING queue ───────────────────────────────────────

  async getMyQueue(assistantId: string, query: QueryPaymentRequestsDto) {
    return this.paymentRequestModel.paginate(
      {
        assigned_assistant_id: assistantId,
        status: { $in: [PaymentRequestStatus.PROCESSING, PaymentRequestStatus.AWAITING_CONFIRMATION] },
      },
      {
        page: query.page ?? 1,
        limit: query.limit ?? 20,
        sort: { created_at: 1 },
      },
    );
  }

  // ── Assistant: Pick a request ──────────────────────────────────────────────

  async pickRequest(assistantId: string, requestId: string) {
    const pr = await this.paymentRequestModel.findOneAndUpdate(
      { _id: requestId, status: PaymentRequestStatus.FUNDED },
      {
        status: PaymentRequestStatus.PROCESSING,
        assigned_assistant_id: assistantId,
      },
      { new: true },
    );

    if (!pr) {
      const existing = await this.paymentRequestModel.findById(requestId);
      if (!existing) throw new NotFoundException('Payment request not found');
      throw new CustomException(
        `Cannot pick request — current status: ${existing.status}`,
        400,
        ErrorCodes.INVALID_TRANSACTION,
      );
    }

    // Set assigned_at timestamp now that we know the update succeeded
    await this.paymentRequestModel.updateOne({ _id: requestId }, { assigned_at: new Date() });

    await this.notificationService.enqueueNotification({
      receiver_id: pr.user_id,
      activity_type: NotificationActivityType.TRANSFER,
      title: 'Request Processing',
      message: `Your payment request for ${pr.website_name} has been accepted by an assistant and is now processing.`,
      reference_id: String(pr._id),
      reference_type: 'payment_request',
      metadata: {},
    });

    this.logger.log(`PR ${requestId} picked by assistant ${assistantId}`);
    return this.formatResponse(pr);
  }

  // ── Assistant: Drop a request back to FUNDED pool ─────────────────────────

  async dropRequest(assistantId: string, requestId: string) {
    const pr = await this.paymentRequestModel.findOneAndUpdate(
      {
        _id: requestId,
        assigned_assistant_id: assistantId,
        status: PaymentRequestStatus.PROCESSING,
      },
      {
        status: PaymentRequestStatus.FUNDED,
        // Back in the queue: clearing queue_alerted_at announces it again.
        $unset: { assigned_assistant_id: 1, queue_alerted_at: 1 },
      },
      { new: true },
    );

    if (!pr) throw new NotFoundException('Payment request not found or not assigned to you');

    this.logger.log(`PR ${requestId} dropped back to queue by assistant ${assistantId}`);
    return this.formatResponse(pr);
  }

  // ── Assistant: Complete a request ──────────────────────────────────────────

  async completeRequest(
    assistantId: string,
    requestId: string,
    dto: CompletePaymentRequestDto,
  ) {
    const commissionRate =
      this.pricing.current().schedule.payment_assistant.assistant_commission_bps / 10_000;
    const pr = await this.paymentRequestModel.findOne({
      _id: requestId,
      assigned_assistant_id: assistantId,
      status: PaymentRequestStatus.PROCESSING,
    });

    if (!pr) throw new NotFoundException('Payment request not found or not assigned to you');

    // Merge card from DTO over any pre-saved card on the PR
    const cardFirst6 = dto.first_6 ?? pr.card_used?.first_6;
    const cardLast4 = dto.last_4 ?? pr.card_used?.last_4;
    if (!cardFirst6 || !cardLast4) {
      throw new BadRequestException('Card details are required to complete this request. Select a card first.');
    }

    const commissionKobo = Math.round(pr.service_fee_ngn * 100 * commissionRate);

    const mergedCard = {
      ...(pr.card_used ?? {}),
      first_6: cardFirst6,
      last_4: cardLast4,
      ...(dto.bank_name !== undefined && { bank_name: dto.bank_name }),
      ...(dto.cardholder_name !== undefined && { cardholder_name: dto.cardholder_name }),
      ...(dto.expiry_month !== undefined && { expiry_month: dto.expiry_month }),
      ...(dto.expiry_year !== undefined && { expiry_year: dto.expiry_year }),
      ...(dto.card_brand !== undefined && { card_brand: dto.card_brand }),
      ...(dto.card_type !== undefined && { card_type: dto.card_type }),
    };

    const updated = await this.paymentRequestModel.findOneAndUpdate(
      { _id: requestId, status: PaymentRequestStatus.PROCESSING },
      {
        status: PaymentRequestStatus.AWAITING_CONFIRMATION,
        card_used: mergedCard,
        commission_kobo: commissionKobo,
        assistant_completed_at: new Date(),
      },
      { new: true },
    );

    if (!updated) throw new NotFoundException('Payment request not found or not assigned to you');

    // Save new card if requested and full required fields are present
    if (
      dto.save_card === true &&
      dto.first_6 && dto.last_4 && dto.cardholder_name &&
      dto.expiry_month && dto.expiry_year
    ) {
      const exists = await this.assistantCardModel.findOne({
        assistant_id: assistantId,
        first_6: dto.first_6,
        last_4: dto.last_4,
      });
      if (!exists) {
        await this.assistantCardModel.create({
          assistant_id: assistantId,
          first_6: dto.first_6,
          last_4: dto.last_4,
          cardholder_name: dto.cardholder_name,
          expiry_month: dto.expiry_month,
          expiry_year: dto.expiry_year,
          card_brand: dto.card_brand ?? 'other',
          card_type: dto.card_type ?? 'bank',
          bank_name: dto.bank_name,
        });
      }
    }

    // Transfer fee and VAT to revenue account
    const prAccount =
      this.configService.get<string>('SAFEHAVEN_PR_ACCOUNT') ||
      this.configService.get<string>('SAFEHAVEN_DEBIT_ACCOUNT');
    
    const revenueAccount = this.configService.get<string>('SAFEHAVEN_PR_REVENUE_ACCOUNT');

    if (prAccount && revenueAccount && (updated.service_fee_ngn > 0 || updated.vat_ngn > 0)) {
      const bankCode = this.configService.get<string>('SAFEHAVEN_BANK_CODE') ?? '999240';
      const revenueNgn = updated.service_fee_ngn + (updated.vat_ngn || 0);

      try {
        const enquiry = await this.safeHavenService.transfers().nameEnquiry({
          bankCode,
          accountNumber: revenueAccount,
        });

        const transferPayload = {
          nameEnquiryReference: enquiry.sessionId,
          debitAccountNumber: prAccount,
          beneficiaryAccountNumber: revenueAccount,
          beneficiaryAccountName: enquiry.accountName,
          beneficiaryBankCode: bankCode,
          amount: revenueNgn,
          narration: `BridgePay PR Revenue: ${updated.website_name}`,
          paymentReference: `PR-REV-${ulid()}`,
          saveBeneficiary: false,
        };

        await this.safeHavenService.transfers().transfer(transferPayload);
        this.logger.log(`Transferred ₦${revenueNgn} fee+vat to revenue account for PR ${requestId}`);
      } catch (err) {
        this.logger.error(`Failed to transfer fee+vat to revenue account for PR ${requestId}`, err);
      }
    }

    const totalNgn = updated.equivalent_ngn_amount + updated.service_fee_ngn + (updated.vat_ngn || 0);
    const shortRef = String(updated._id).substring(0, 8).toUpperCase();

    const staffConfirms = !!updated.created_by_admin_id;
    await this.notificationService.enqueueNotification({
      receiver_id: updated.user_id,
      activity_type: NotificationActivityType.TRANSFER,
      title: staffConfirms ? 'Your Payment Has Been Made' : 'Action Required: Confirm Your Payment',
      message: staffConfirms
        ? `Your ₦${totalNgn.toLocaleString('en-NG', { minimumFractionDigits: 2 })} payment to ${updated.website_name} has been made. Our team will confirm it with you. If anything is wrong, open the request and report a problem. Reference: #${shortRef}`
        : `Your ₦${totalNgn.toLocaleString('en-NG', { minimumFractionDigits: 2 })} payment to ${updated.website_name} has been processed by your assistant. Please confirm receipt within 24 hours or it will be auto-confirmed. Reference: #${shortRef}`,
      reference_id: String(updated._id),
      reference_type: 'payment_request',
      metadata: {
        payment_request_id: String(updated._id),
        website_name: updated.website_name,
        website_url: updated.website_url,
        total_ngn: totalNgn,
      },
    });

    this.logger.log(
      `PR ${requestId} moved to AWAITING_CONFIRMATION by assistant ${assistantId}, commission_kobo=${commissionKobo}`,
    );
    return this.formatResponse(updated);
  }

  // ── User: Confirm receipt → release commission ────────────────────────────

  async confirmCompletion(userId: string, requestId: string) {
    const pr = await this.paymentRequestModel.findOne({
      _id: requestId,
      user_id: userId,
      status: PaymentRequestStatus.AWAITING_CONFIRMATION,
    });

    if (!pr) throw new NotFoundException('Payment request not found or not awaiting confirmation');
    if (!pr.assigned_assistant_id) {
      throw new NotFoundException('No assistant assigned to this payment request');
    }

    const { pr: current } = await this.releaseCommission(pr, 'user');
    this.logger.log(`PR ${requestId} confirmed by user ${userId}`);
    return this.formatResponse(current);
  }

  // ── Cron: Auto-complete after 1-hour window ───────────────────────────────

  async autoCompleteRequest(pr: PaymentRequestDocument): Promise<void> {
    if (!pr.assigned_assistant_id) {
      this.logger.warn(`PR ${String(pr._id)} has no assistant — skipping auto-complete`);
      return;
    }

    const { outcome } = await this.releaseCommission(pr, 'auto');
    if (outcome !== 'completed') return; // in flight, or someone else got there first

    // What the user actually paid: principal + service fee + VAT (matches the debit).
    const totalNgn = pr.equivalent_ngn_amount + pr.service_fee_ngn + (pr.vat_ngn || 0);
    const shortRef = String(pr._id).substring(0, 8).toUpperCase();

    await this.notificationService.enqueueNotification({
      receiver_id: pr.user_id,
      activity_type: NotificationActivityType.TRANSFER,
      title: 'Payment Auto-Confirmed',
      message: `Your ₦${totalNgn.toLocaleString('en-NG', { minimumFractionDigits: 2 })} payment to ${pr.website_name} was automatically confirmed after 24 hours of inactivity. The assistant's commission has been released. Reference: #${shortRef}`,
      reference_id: String(pr._id),
      reference_type: 'payment_request',
      metadata: { payment_request_id: String(pr._id), auto_completed: true },
    });

    this.logger.log(`PR ${String(pr._id)} auto-completed by cron after 24-hour timeout`);
  }

  // ── Private: Commission payout shared by user confirm & auto-complete ────

  private async releaseCommission(
    pr: PaymentRequestDocument,
    triggeredBy: 'user' | 'auto' | 'admin',
    from: PaymentRequestStatus = PaymentRequestStatus.AWAITING_CONFIRMATION,
    note?: string,
  ): Promise<{ pr: PaymentRequestDocument; outcome: 'completed' | 'pending' | 'skipped' }> {
    if (!pr.assigned_assistant_id) {
      throw new CustomException(
        'No assistant assigned to this payment request.',
        400,
        ErrorCodes.INVALID_INPUT,
      );
    }

    // A tiny request can earn no commission (25% of ₦0.50 rounds to ₦0.00).
    // SafeHaven rejects a ₦0 transfer: complete it with nothing to pay out.
    if ((pr.commission_kobo ?? 0) <= 0) {
      const completedWithoutPayout = await this.paymentRequestModel.findOneAndUpdate(
        { _id: pr._id, status: from, commission_reference: null },
        {
          status: PaymentRequestStatus.COMPLETED,
          completed_at: new Date(),
          ...(triggeredBy === 'auto' ? { auto_completed: true } : {}),
        },
        { new: true },
      );
      if (!completedWithoutPayout) {
        return { pr: (await this.paymentRequestModel.findById(pr._id)) ?? pr, outcome: 'skipped' };
      }
      this.logger.log(
        `PR ${String(pr._id)} completed with no commission to pay (commission_kobo=${pr.commission_kobo ?? 0}), triggered_by=${triggeredBy}`,
      );
      this.announceCompleted(completedWithoutPayout);
      return { pr: completedWithoutPayout, outcome: 'completed' };
    }

    // 1. Claim the payout: one reference, once. Whoever loses (a double tap,
    //    the cron at the same moment, an admin) sends nothing.
    const reference = `ASST-COM-${ulid()}`;
    const claimed = await this.paymentRequestModel.findOneAndUpdate(
      {
        _id: pr._id,
        status: from,
        commission_reference: null,
        $or: [{ commission_next_attempt_at: null }, { commission_next_attempt_at: { $lte: new Date() } }],
      },
      { $set: { commission_reference: reference }, $inc: { commission_attempts: 1 } },
      { new: true },
    );
    if (!claimed) {
      this.logger.log(`PR ${String(pr._id)}: commission already being paid (or not due); nothing sent`);
      return { pr: (await this.paymentRequestModel.findById(pr._id)) ?? pr, outcome: 'skipped' };
    }

    // 2. The record first, so a payout is never sent without one.
    const commissionTx = (await this.transactionModel.create({
      user_id: pr.assigned_assistant_id,
      amount: pr.commission_kobo ?? 0,
      fee: { bridgepay_fee: 0, vat: 0, total_bridgepay: 0, safehaven_fee: 0, safehaven_vat: 0, safehaven_stamp_duty: 0 },
      balance: undefined,
      currency_code: 'NGN',
      description: `Commission: ${pr.website_name}`,
      reference,
      type: TransactionType.PAYMENT_REQUEST_COMMISSION,
      mode: TransactionMode.CREDIT,
      status: TransactionStatus.PROCESSING,
      meta: {
        payment_request_id: String(pr._id),
        website_name: pr.website_name,
        triggered_by: triggeredBy,
        from_status: from,
        ...(note ? { note } : {}),
      },
    } satisfies Partial<Transaction> as unknown as Transaction)) as TransactionDocument;

    // 3. Send it. Only a definite "no" frees the claim; anything uncertain
    //    stays PROCESSING for the commission job to settle with SafeHaven.
    let status: 'completed' | 'pending' | 'failed';
    let problem: string | null = null;
    let sessionId: string | null = null;
    try {
      const sent = await this.sendCommission(claimed, reference);
      status = sent.status;
      sessionId = sent.sessionId;
    } catch (err) {
      problem = err instanceof Error ? err.message : String(err);
      status = err instanceof UnconfirmedTransferError ? 'pending' : 'failed';
    }
    await this.transactionModel.updateOne(
      { _id: commissionTx._id },
      { $set: { 'meta.sent_at': new Date().toISOString(), 'meta.provider_session_id': sessionId, 'meta.last_error': problem } },
    );

    if (status === 'failed') {
      await this.failCommission(commissionTx, claimed, problem ?? 'Refused by SafeHaven');
      throw new CustomException(
        problem || 'Commission payout transfer failed.',
        400,
        ErrorCodes.PROVIDER_ERROR,
      );
    }
    if (status === 'pending') {
      this.logger.warn(
        `Commission ${reference} for PR ${String(pr._id)} has no final answer yet${problem ? ` (${problem})` : ''}; the commission job settles it`,
      );
      return { pr: claimed, outcome: 'pending' };
    }
    const completed = await this.completeCommission(commissionTx, claimed);
    return { pr: completed ?? claimed, outcome: 'completed' };
  }

  /** The payout transfer: PR revenue account → the assistant's account. */
  private async sendCommission(
    pr: PaymentRequestDocument,
    reference: string,
  ): Promise<{ status: 'completed' | 'pending'; sessionId: string | null }> {
    const assistant = await this.assistantModel
      .findById(pr.assigned_assistant_id)
      .select('account_number bank safehaven_id firstname lastname');
    if (!assistant?.account_number) {
      throw new Error('Assistant does not have a virtual account for commission payout.');
    }
    const prRevenueAccount = this.configService.get<string>('SAFEHAVEN_PR_REVENUE_ACCOUNT');
    if (!prRevenueAccount) throw new Error('Payment request revenue account is not configured.');
    if (isSafeHavenMocked(this.configService)) return { status: 'completed', sessionId: null };

    const bankCode = this.configService.get<string>('SAFEHAVEN_BANK_CODE') ?? '999240';
    const enquiry = await this.safeHavenService.transfers().nameEnquiry({
      bankCode,
      accountNumber: assistant.account_number,
    });
    this.safeHavenAuditLog.log({
      user_id: pr.assigned_assistant_id!,
      operation_type: SafeHavenOperationType.NAME_ENQUIRY,
      request_payload: { bankCode, accountNumber: assistant.account_number },
      raw_response: enquiry as unknown as Record<string, unknown>,
      outcome: 'success',
      reference: enquiry.sessionId ?? null,
    });
    const transferPayload = {
      nameEnquiryReference: enquiry.sessionId,
      debitAccountNumber: prRevenueAccount,
      beneficiaryAccountNumber: assistant.account_number,
      beneficiaryAccountName: enquiry.accountName,
      beneficiaryBankCode: bankCode,
      amount: koboToNaira(pr.commission_kobo ?? 0),
      narration: `BridgePay Commission: ${pr.website_name}`.slice(0, 100),
      paymentReference: reference,
      saveBeneficiary: false,
    };
    let response: TransferResponse;
    try {
      response = await this.safeHavenService.transfers().transfer(transferPayload);
    } catch (err) {
      if (classifyProviderFailure(err) === 'unknown') throw new UnconfirmedTransferError(err);
      throw err;
    }
    this.safeHavenAuditLog.log({
      user_id: pr.assigned_assistant_id!,
      operation_type: SafeHavenOperationType.TRANSFER,
      request_payload: transferPayload as unknown as Record<string, unknown>,
      raw_response: response as unknown as Record<string, unknown>,
      outcome: response.status === 'Failed' ? 'failed' : 'success',
      reference,
    });
    if (response.status === 'Failed') {
      throw new Error(response.message || 'Commission payout transfer failed.');
    }
    return {
      status: response.status === 'Completed' ? 'completed' : 'pending',
      sessionId: response.sessionId ?? null,
    };
  }

  /** SafeHaven paid the commission: the row, the request and the assistant, once. */
  private async completeCommission(
    commissionTx: TransactionDocument,
    pr: PaymentRequestDocument,
  ): Promise<PaymentRequestDocument | null> {
    const won = await this.transactionModel.findOneAndUpdate(
      { _id: commissionTx._id, status: TransactionStatus.PROCESSING },
      { $set: { status: TransactionStatus.COMPLETED, transaction_status: TransactionStatus.COMPLETED, 'meta.needs_review': false } },
      { new: true },
    );
    const triggeredBy = (commissionTx.meta?.triggered_by as string | undefined) ?? 'user';
    const from = (commissionTx.meta?.from_status as PaymentRequestStatus | undefined) ?? PaymentRequestStatus.AWAITING_CONFIRMATION;
    const completed = await this.paymentRequestModel.findOneAndUpdate(
      { _id: pr._id, commission_reference: commissionTx.reference, status: from },
      {
        status: PaymentRequestStatus.COMPLETED,
        commission_paid_at: new Date(),
        completed_at: new Date(),
        ...(triggeredBy === 'auto' ? { auto_completed: true } : {}),
      },
      { new: true },
    );
    if (completed) this.announceCompleted(completed);
    if (!won) return completed;
    const commissionNgn = koboToNaira(pr.commission_kobo ?? 0);
    await this.notificationService.enqueueNotification({
      receiver_id: pr.assigned_assistant_id!,
      receiver_type: 'assistant',
      activity_type: NotificationActivityType.CREDIT,
      title: 'Commission Paid',
      message: `Your commission of ₦${commissionNgn.toLocaleString('en-NG', { minimumFractionDigits: 2 })} for ${pr.website_name} has been sent to your account.`,
      // The transaction's id: reference_id must be an ObjectId.
      reference_id: String(commissionTx._id),
      reference_type: 'transaction',
      metadata: { payment_request_id: String(pr._id), triggered_by: triggeredBy },
    });
    this.logger.log(
      `Commission ₦${commissionNgn} paid to assistant ${pr.assigned_assistant_id} for PR ${String(pr._id)}, ref=${commissionTx.reference}, triggered_by=${triggeredBy}`,
    );
    return completed;
  }

  /**
   * A request just became COMPLETED (exactly once: callers only announce the
   * update that moved it there). Whoever referred the customer earns their
   * referral commission on its service fee, as on an interbank transfer.
   */
  private announceCompleted(pr: PaymentRequestDocument): void {
    try {
      this.eventEmitter.emit(ReferralEvents.PAYMENT_REQUEST_COMPLETED, {
        user_id: String(pr.user_id),
        transaction_id: String(pr._id),
        bridgepay_fee_naira: pr.service_fee_ngn || 0,
        amount_kobo: nairaToKobo(pr.equivalent_ngn_amount || 0),
        source: 'payment_request',
      } satisfies ReferralTransactionCompletedPayload);
    } catch (err) {
      this.logger.error(
        `PR ${String(pr._id)} completed but the referral programme wasn't told: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  /**
   * SafeHaven definitely did not pay it: the row is failed and the claim
   * freed, with a growing wait before the next attempt (the 24-hour
   * auto-complete, the user or an admin sends it again).
   */
  private async failCommission(
    commissionTx: TransactionDocument,
    pr: PaymentRequestDocument,
    reason: string,
  ): Promise<void> {
    const won = await this.transactionModel.findOneAndUpdate(
      { _id: commissionTx._id, status: TransactionStatus.PROCESSING },
      { $set: { status: TransactionStatus.FAILED, transaction_status: TransactionStatus.FAILED, 'meta.error': reason } },
    );
    if (!won) return;
    await this.paymentRequestModel.updateOne(
      { _id: pr._id, commission_reference: commissionTx.reference },
      {
        $set: {
          commission_reference: null,
          commission_next_attempt_at: nextRefundAttemptAt(pr.commission_attempts ?? 1),
        },
      },
    );
    this.logger.error(
      `OPS ALERT: commission ${commissionTx.reference} for PR ${String(pr._id)} was not paid (${reason}); it will be sent again`,
    );
  }

  /**
   * Settles commission payouts left PROCESSING (no final answer when sent):
   * completed or failed on SafeHaven's word, found by session id or on the
   * assistant's statement. Never re-sent on a guess.
   */
  @Cron(CronExpression.EVERY_5_MINUTES)
  async recoverCommissions(now = new Date()): Promise<void> {
    if (this.recoveringCommissions || isSafeHavenMocked(this.configService)) return;
    this.recoveringCommissions = true;
    try {
      const open = await this.transactionModel
        .find({
          type: TransactionType.PAYMENT_REQUEST_COMMISSION,
          status: TransactionStatus.PROCESSING,
          updated_at: { $lt: new Date(now.getTime() - FUNDING_QUIET_MS) },
        })
        .limit(100);
      for (const tx of open) {
        try {
          const pr = await this.paymentRequestModel.findById(tx.meta?.payment_request_id);
          if (!pr) continue;
          const assistant = await this.assistantModel.findById(tx.user_id).select('safehaven_id');
          const known = (tx.meta?.provider_session_id as string | undefined) ?? null;
          const sentAt = new Date((tx.meta?.sent_at as string | undefined) ?? tx.created_at);
          const found = await this.transferLookup.lookup({
            reference: tx.reference,
            sessionId: known,
            accountId: assistant?.safehaven_id ?? null,
            side: 'Credit',
            at: sentAt,
          });
          if (found.sessionId && found.sessionId !== known) {
            await this.transactionModel.updateOne({ _id: tx._id }, { $set: { 'meta.provider_session_id': found.sessionId } });
          }
          if (found.status === 'completed') {
            await this.completeCommission(tx, pr);
          } else if (
            found.status === 'failed' ||
            (found.status === 'not_found' && now.getTime() - sentAt.getTime() >= NOT_FOUND_RELEASE_AFTER_MS)
          ) {
            await this.failCommission(tx, pr, found.detail || `SafeHaven reported ${found.rawStatus}`);
          } else if (now.getTime() - tx.created_at.getTime() > FUNDING_REVIEW_AFTER_MS && !tx.meta?.needs_review) {
            await this.transactionModel.updateOne(
              { _id: tx._id },
              { $set: { 'meta.needs_review': true, 'meta.review_reason': 'Commission payout: no final status from SafeHaven within 24 hours' } },
            );
          }
        } catch (err) {
          this.logger.error(`Recovering commission ${tx.reference} failed`, err);
        }
      }
    } finally {
      this.recoveringCommissions = false;
    }
  }

  // ── User: Dispute completion ───────────────────────────────────────────────

  async disputeCompletion(userId: string, requestId: string, reason: string) {
    const pr = await this.paymentRequestModel.findOneAndUpdate(
      {
        _id: requestId,
        user_id: userId,
        status: PaymentRequestStatus.AWAITING_CONFIRMATION,
        // The commission is already on its way: too late to dispute.
        commission_reference: null,
      },
      {
        status: PaymentRequestStatus.DISPUTED,
        dispute_reason: reason,
        disputed_at: new Date(),
      },
      { new: true },
    );

    if (!pr) throw new NotFoundException('Payment request not found or not awaiting confirmation');

    await this.notificationService.enqueueNotification({
      receiver_id: userId,
      activity_type: NotificationActivityType.TRANSFER,
      title: 'Dispute Received',
      message: `Your dispute for ${pr.website_name} has been received. Our team will review and resolve within 24–48 hours.`,
      reference_id: String(pr._id),
      reference_type: 'payment_request',
      metadata: {},
    });

    this.logger.log(
      `PR ${requestId} disputed by user ${userId}: ${reason}`,
    );
    return this.formatResponse(pr);
  }

  // ── Admin: Resolve a dispute ───────────────────────────────────────────────

  async adminResolveDispute(
    requestId: string,
    outcome: 'complete' | 'refund',
    note?: string,
  ) {
    const pr = await this.paymentRequestModel.findOne({
      _id: requestId,
      status: PaymentRequestStatus.DISPUTED,
    });

    if (!pr) throw new NotFoundException('Disputed payment request not found');

    if (outcome === 'complete') {
      // The same single-claim payout as a user confirming (from the PR
      // revenue account, never the payment-request account that holds
      // other users' money).
      const { pr: updated } = await this.releaseCommission(pr, 'admin', PaymentRequestStatus.DISPUTED, note);

      await this.notificationService.enqueueNotification({
        receiver_id: pr.user_id,
        activity_type: NotificationActivityType.TRANSFER,
        title: 'Dispute Resolved',
        message: `Your dispute for ${pr.website_name} has been reviewed. The request has been marked as completed.`,
        reference_id: String(pr._id),
        reference_type: 'payment_request',
        metadata: {},
      });

      this.logger.log(`PR ${requestId} dispute resolved as COMPLETE by admin (${updated.status})`);
      return this.formatResponse(updated);
    }

    // outcome === 'refund'
    const updated = await this.paymentRequestModel.findOneAndUpdate(
      { _id: pr._id, status: PaymentRequestStatus.DISPUTED, commission_reference: null },
      {
        status: PaymentRequestStatus.CANCELLED,
        cancellation_reason: `Dispute resolved with refund: ${note ?? ''}`.trim(),
        cancelled_at: new Date(),
      },
      { new: true },
    );
    if (!updated) {
      throw new CustomException(
        'This dispute changed while resolving it (or its commission is being paid); reload and try again.',
        HttpStatus.CONFLICT,
        ErrorCodes.INVALID_TRANSACTION,
      );
    }

    await this.issueRefund(updated, `Dispute resolved with refund by admin`);

    this.logger.log(`PR ${requestId} dispute resolved as REFUND by admin`);
    return this.formatResponse(updated);
  }

  // ── Assistant: Reject a request (triggers refund) ─────────────────────────

  async rejectRequest(
    assistantId: string,
    requestId: string,
    dto: RejectPaymentRequestDto,
  ) {
    const pr = await this.paymentRequestModel.findOneAndUpdate(
      {
        _id: requestId,
        assigned_assistant_id: assistantId,
        status: PaymentRequestStatus.PROCESSING,
      },
      {
        status: PaymentRequestStatus.CANCELLED,
        cancellation_reason: dto.reason,
        cancelled_at: new Date(),
      },
      { new: true },
    );

    if (!pr) throw new NotFoundException('Payment request not found or not assigned to you');

    await this.issueRefund(pr, dto.reason);
    this.logger.log(`PR ${requestId} rejected by assistant ${assistantId}: ${dto.reason}`);
    return this.formatResponse(pr);
  }

  // ── Assistant: Payment history (all assigned PRs + stats) ─────────────────

  async getAssistantHistory(assistantId: string, query: AssistantHistoryQueryDto) {
    const page = query.page ?? 1;
    const limit = query.limit ?? 10;
    const skip = (page - 1) * limit;

    // Build status filter
    const statusFilter: Record<string, unknown> = {};
    if (query.tab === 'completed') {
      statusFilter.status = { $in: [PaymentRequestStatus.AWAITING_CONFIRMATION, PaymentRequestStatus.COMPLETED] };
    } else if (query.tab === 'processing') {
      statusFilter.status = PaymentRequestStatus.PROCESSING;
    } else if (query.tab === 'cancelled') {
      statusFilter.status = PaymentRequestStatus.CANCELLED;
    }

    const baseMatch: Record<string, unknown> = { assigned_assistant_id: assistantId };
    if (query.search) {
      baseMatch.website_name = { $regex: query.search, $options: 'i' };
    }

    const listMatch = { ...baseMatch, ...statusFilter };

    const [docs, totalDocs, statsAgg, counts] = await Promise.all([
      // Paginated list with user info lookup
      this.paymentRequestModel.aggregate([
        { $match: listMatch },
        { $lookup: {
            from: 'users',
            let: { uid: '$user_id' },
            pipeline: [
              { $match: { $expr: { $eq: [{ $toString: '$_id' }, '$$uid'] } } },
              { $project: { email: 1, firstname: 1, lastname: 1, _id: 0 } },
            ],
            as: '_user',
        } },
        { $addFields: { user_info: { $arrayElemAt: ['$_user', 0] } } },
        { $unset: '_user' },
        { $sort: { created_at: -1 } },
        { $skip: skip },
        { $limit: limit },
      ]),

      // Total matching docs count
      this.paymentRequestModel.countDocuments(listMatch),

      // Stats (always over all assigned PRs, ignoring tab filter)
      this.paymentRequestModel.aggregate([
        { $match: { assigned_assistant_id: assistantId } },
        { $facet: {
            processed: [
              { $match: { status: { $in: [PaymentRequestStatus.AWAITING_CONFIRMATION, PaymentRequestStatus.COMPLETED] } } },
              { $group: { _id: null, total_usd: { $sum: '$target_amount' }, total_ngn: { $sum: { $multiply: ['$target_amount', '$fx_rate_used'] } }, commission_kobo: { $sum: '$commission_kobo' }, commission_usd: { $sum: { $divide: [{ $ifNull: ['$commission_kobo', 0] }, { $multiply: [{ $cond: [{ $gt: ['$fx_rate_used', 0] }, '$fx_rate_used', 1500] }, 100] }] } } } },
            ],
            timings: [
              { $match: { status: { $in: [PaymentRequestStatus.AWAITING_CONFIRMATION, PaymentRequestStatus.COMPLETED] }, assigned_at: { $exists: true, $ne: null }, assistant_completed_at: { $exists: true, $ne: null } } },
              { $project: { hours: { $divide: [{ $subtract: ['$assistant_completed_at', '$assigned_at'] }, 3600000] } } },
              { $group: { _id: null, avg_hours: { $avg: '$hours' } } },
            ],
        } },
      ]),

      // Status counts
      Promise.all([
        this.paymentRequestModel.countDocuments({ assigned_assistant_id: assistantId }),
        this.paymentRequestModel.countDocuments({ assigned_assistant_id: assistantId, status: { $in: [PaymentRequestStatus.AWAITING_CONFIRMATION, PaymentRequestStatus.COMPLETED] } }),
        this.paymentRequestModel.countDocuments({ assigned_assistant_id: assistantId, status: PaymentRequestStatus.PROCESSING }),
        this.paymentRequestModel.countDocuments({ assigned_assistant_id: assistantId, status: PaymentRequestStatus.CANCELLED }),
        this.paymentRequestModel.countDocuments({ status: PaymentRequestStatus.FUNDED, assigned_assistant_id: { $exists: false } }),
      ]),
    ]);

    type StatsProcessed = { total_usd?: number; total_ngn?: number; commission_kobo?: number; commission_usd?: number };
    type StatsTiming = { avg_hours?: number };
    type StatsFacet = { processed?: StatsProcessed[]; timings?: StatsTiming[] };

    const facet = (statsAgg[0] ?? {}) as StatsFacet;
    const processed: StatsProcessed = (facet.processed ?? [])[0] ?? { total_usd: 0, commission_kobo: 0, commission_usd: 0 };
    const avgHours: number = ((facet.timings ?? [])[0] ?? { avg_hours: 0 }).avg_hours ?? 0;
    const [countAll, countCompleted, countProcessing, countCancelled, countQueue] = counts as number[];

    const successRate = countCompleted + countCancelled > 0
      ? Math.round((countCompleted / (countCompleted + countCancelled)) * 100)
      : 0;

    return {
      docs,
      totalDocs,
      page,
      limit,
      totalPages: Math.ceil(totalDocs / limit),
      hasNextPage: page * limit < totalDocs,
      hasPrevPage: page > 1,
      stats: {
        total_processed_usd: processed.total_usd ?? 0,
        total_processed_ngn: parseFloat((processed.total_ngn ?? 0).toFixed(2)),
        commission_ngn: koboToNaira(processed.commission_kobo),
        commission_usd: parseFloat((processed.commission_usd ?? 0).toFixed(2)),
        avg_processing_hours: Math.round(avgHours * 10) / 10,
        payment_success_rate: successRate,
      },
      counts: {
        all: countAll,
        completed: countCompleted,
        processing: countProcessing,
        cancelled: countCancelled,
        queue: countQueue,
      },
    };
  }

  // ── Assistant: Get single PR detail ───────────────────────────────────────

  async getAssistantPaymentRequest(assistantId: string, requestId: string) {
    const pr = await this.paymentRequestModel.findOne({
      _id: requestId,
      $or: [
        { assigned_assistant_id: assistantId },
        { status: PaymentRequestStatus.FUNDED, assigned_assistant_id: { $exists: false } },
      ],
    });

    if (!pr) throw new NotFoundException('Payment request not found');
    return this.formatResponse(pr);
  }

  // ── Assistant: Save draft details (card + note) ────────────────────────────

  async saveAssistantDetails(
    assistantId: string,
    requestId: string,
    dto: SavePaymentRequestDetailsDto,
  ) {
    const pr = await this.paymentRequestModel.findOne({
      _id: requestId,
      assigned_assistant_id: assistantId,
      status: PaymentRequestStatus.PROCESSING,
    });

    if (!pr) throw new NotFoundException('Payment request not found or not assigned to you');

    const updates: Record<string, unknown> = {};

    if (dto.assistant_note !== undefined) {
      updates.assistant_note = dto.assistant_note;
    }

    if (dto.first_6 && dto.last_4) {
      updates.card_used = {
        first_6: dto.first_6,
        last_4: dto.last_4,
        card_id: dto.card_id,
        bank_name: dto.bank_name,
        cardholder_name: dto.cardholder_name,
      };
    }

    const updated = await this.paymentRequestModel.findByIdAndUpdate(
      requestId,
      { $set: updates },
      { new: true },
    );

    this.logger.log(`PR ${requestId} details saved by assistant ${assistantId}`);
    return this.formatResponse(updated as PaymentRequestDocument);
  }

  // ── Assistant: Get decrypted credentials ──────────────────────────────────

  async getCredentials(assistantId: string, requestId: string) {
    const pr = await this.paymentRequestModel
      .findOne({
        _id: requestId,
        assigned_assistant_id: assistantId,
        status: PaymentRequestStatus.PROCESSING,
      })
      .select('+encrypted_credentials');

    if (!pr) throw new NotFoundException('Payment request not found or not assigned to you');

    if (pr.is_checkout_session || !pr.encrypted_credentials) {
      throw new CustomException(
        'No credentials stored for this payment request.',
        400,
        ErrorCodes.INVALID_INPUT,
      );
    }

    const credentials = this.decryptCredentials(pr.encrypted_credentials);
    return { username: credentials.username, password: credentials.password };
  }

  // ── Admin: Metrics ────────────────────────────────────────────────────────

  async getPaymentRequestMetrics() {
    const [total, pending, funded, processing, awaitingConfirmation, disputed, completed, cancelled, volumeResult, revenueResult] =
      await Promise.all([
        this.paymentRequestModel.countDocuments(),
        this.paymentRequestModel.countDocuments({ status: PaymentRequestStatus.PENDING }),
        this.paymentRequestModel.countDocuments({ status: PaymentRequestStatus.FUNDED }),
        this.paymentRequestModel.countDocuments({ status: PaymentRequestStatus.PROCESSING }),
        this.paymentRequestModel.countDocuments({ status: PaymentRequestStatus.AWAITING_CONFIRMATION }),
        this.paymentRequestModel.countDocuments({ status: PaymentRequestStatus.DISPUTED }),
        this.paymentRequestModel.countDocuments({ status: PaymentRequestStatus.COMPLETED }),
        this.paymentRequestModel.countDocuments({ status: PaymentRequestStatus.CANCELLED }),
        this.paymentRequestModel.aggregate<{ totalVolume: number }>([
          { $match: { status: PaymentRequestStatus.COMPLETED } },
          {
            $group: {
              _id: null,
              totalVolume: {
                // Matches what users are debited: principal + service fee + VAT.
                $sum: {
                  $add: [
                    '$equivalent_ngn_amount',
                    '$service_fee_ngn',
                    { $ifNull: ['$vat_ngn', 0] },
                  ],
                },
              },
            },
          },
        ]),
        this.paymentRequestModel.aggregate<{ totalRevenue: number }>([
          { $match: { status: PaymentRequestStatus.COMPLETED } },
          {
            $group: {
              _id: null,
              totalRevenue: {
                $sum: {
                  $subtract: [
                    '$service_fee_ngn',
                    { $divide: [{ $ifNull: ['$commission_kobo', 0] }, 100] },
                  ],
                },
              },
            },
          },
        ]),
      ]);

    return {
      total,
      pending,
      funded,
      processing,
      awaitingConfirmation,
      disputed,
      completed,
      cancelled,
      totalVolumeNgn: volumeResult[0]?.totalVolume ?? 0,
      totalRevenueNgn: revenueResult[0]?.totalRevenue ?? 0,
    };
  }

  // ── Admin: List all ───────────────────────────────────────────────────────

  async adminFindAll(query: AdminQueryPaymentRequestsDto) {
    const filter: Record<string, unknown> = {};
    if (query.user_id) filter.user_id = query.user_id;
    if (query.assigned_assistant_id) filter.assigned_assistant_id = query.assigned_assistant_id;
    if (query.status) filter.status = query.status;
    if (query.created_by_staff === true) filter.created_by_admin_id = { $ne: null };
    if (query.created_by_staff === false) filter.created_by_admin_id = null;

    const result = (await this.paymentRequestModel.paginate(filter, {
      page: query.page ?? 1,
      limit: query.limit ?? 20,
      sort: { [query.sort ?? 'created_at']: -1 },
    })) as PaginateResult<PaymentRequestDocument>;
    const names = await this.customerNames(result.docs.map((d) => d.user_id));
    return {
      ...result,
      docs: result.docs.map((d) => ({
        ...this.adminView(d),
        customer_name: names.get(String(d.user_id))?.name ?? null,
      })),
    };
  }

  /** Customers by id: their name (and contact) for the admin screens. */
  private async customerNames(userIds: string[]) {
    const ids = [...new Set(userIds.map(String))].filter((id) => Types.ObjectId.isValid(id));
    const users = await this.userModel
      .find({ _id: { $in: ids } })
      .select('firstname lastname email phone')
      .lean();
    return new Map(
      users.map((u) => [
        String(u._id),
        {
          name: [u.firstname, u.lastname].filter(Boolean).join(' ') || null,
          email: u.email ?? null,
          phone: u.phone ?? null,
        },
      ]),
    );
  }

  /**
   * One request for the admin screens, with the service fee in USD and as a
   * percentage of the NGN amount. Older requests did not record the USD fee:
   * it is worked out from the rate when the request is in USD, else null.
   */
  private adminView(pr: PaymentRequestDocument) {
    const view = this.formatResponse(pr);
    const feeNgn = pr.service_fee_ngn ?? 0;
    const usdRate =
      pr.usd_rate_used ?? (pr.target_currency === 'USD' ? pr.fx_rate_used : null);
    const feeUsd =
      pr.service_fee_usd ??
      (usdRate ? Math.round((feeNgn / usdRate) * 100) / 100 : null);
    return {
      ...view,
      service_fee_usd: feeUsd,
      usd_rate_used: usdRate ?? null,
      service_fee_percent:
        pr.equivalent_ngn_amount > 0
          ? Math.round((feeNgn / pr.equivalent_ngn_amount) * 10_000) / 100
          : null,
    };
  }

  // ── Admin: Get one ─────────────────────────────────────────────────────────

  async adminFindOne(requestId: string) {
    const pr = await this.paymentRequestModel.findById(requestId);
    if (!pr) throw new NotFoundException('Payment request not found');
    const customer = (await this.customerNames([pr.user_id])).get(String(pr.user_id));
    return {
      ...this.adminView(pr),
      /** Who made the request; null if the account no longer exists. */
      customer: customer ? { id: String(pr.user_id), ...customer } : null,
    };
  }

  // ── Admin: Create on a customer's behalf ──────────────────────────────────

  /**
   * Staff create a payment request for a customer (e.g. one at a support
   * desk). Nothing moves yet: it is PENDING like any new request, and the
   * customer approves it in their app by paying with their transaction PIN.
   */
  async adminCreate(
    adminId: string,
    dto: AdminCreatePaymentRequestDto,
    idempotencyKey: string,
  ) {
    const { user_id: userId, ...request } = dto;
    if (!Types.ObjectId.isValid(userId)) throw new NotFoundException('Customer not found');
    const user = await this.userModel
      .findById(userId)
      .select('status firstname')
      .lean<{ status: UserStatus; firstname?: string }>();
    if (!user) throw new NotFoundException('Customer not found');
    if (user.status !== UserStatus.ACTIVE) {
      throw new CustomException(
        'This customer\'s account is not active, so a request cannot be created for them.',
        400,
        ErrorCodes.INVALID_INPUT,
      );
    }

    const view = await this.create(userId, request, `admin:${adminId}:${idempotencyKey}`, adminId);
    const totalNgn = (view.equivalent_ngn_amount || 0) + (view.service_fee_ngn || 0) + (view.vat_ngn || 0);

    await this.notificationService.enqueueNotification({
      receiver_id: userId,
      activity_type: NotificationActivityType.TRANSFER,
      title: 'Approve Your Payment Request',
      message: `BridgePay support created a ₦${totalNgn.toLocaleString('en-NG', { minimumFractionDigits: 2 })} payment request to ${view.website_name} for you. Open it to review and approve with your PIN, or cancel it if you did not ask for this.`,
      reference_id: String(view._id),
      reference_type: 'payment_request',
      metadata: { payment_request_id: String(view._id), website_name: view.website_name, created_by_staff: true },
    });

    this.logger.log(`PR ${String(view._id)} created for user ${userId} by admin ${adminId}`);
    return view;
  }

  // ── Admin: Confirm a staff-created request with the customer ──────────────

  /**
   * The customer's "confirm" step for requests staff created: once staff have
   * checked with the customer that the payment went through, they mark it
   * completed and the assistant's commission is released.
   */
  async adminConfirm(adminId: string, requestId: string) {
    const pr = await this.paymentRequestModel.findOne({
      _id: requestId,
      status: PaymentRequestStatus.AWAITING_CONFIRMATION,
    });
    if (!pr) throw new NotFoundException('Payment request not found or not awaiting confirmation');
    if (!pr.created_by_admin_id) {
      throw new CustomException(
        'The customer confirms requests they created themselves.',
        400,
        ErrorCodes.INVALID_TRANSACTION,
      );
    }

    const { pr: current, outcome } = await this.releaseCommission(pr, 'admin', undefined, `Confirmed by staff ${adminId}`);
    if (outcome !== 'skipped') {
      await this.paymentRequestModel.updateOne({ _id: pr._id }, { $set: { admin_confirmed_by: adminId } });
    }
    if (outcome === 'completed') {
      const totalNgn = pr.equivalent_ngn_amount + pr.service_fee_ngn + (pr.vat_ngn || 0);
      await this.notificationService.enqueueNotification({
        receiver_id: pr.user_id,
        activity_type: NotificationActivityType.TRANSFER,
        title: 'Payment Completed',
        message: `Your ₦${totalNgn.toLocaleString('en-NG', { minimumFractionDigits: 2 })} payment to ${pr.website_name} is complete. Reference: #${String(pr._id).substring(0, 8).toUpperCase()}`,
        reference_id: String(pr._id),
        reference_type: 'payment_request',
        metadata: { payment_request_id: String(pr._id) },
      });
    }
    this.logger.log(`PR ${requestId} confirmed by admin ${adminId} (${outcome})`);
    return this.adminView((await this.paymentRequestModel.findById(pr._id)) ?? current);
  }

  // ── Admin: Assign to assistant ────────────────────────────────────────────

  async adminAssign(requestId: string, dto: AssignPaymentRequestDto) {
    const assistant = await this.assistantModel.findById(dto.assistant_id).select('status').lean();
    if (!assistant) throw new NotFoundException('Payment assistant not found');
    if (assistant.status !== UserStatus.ACTIVE) {
      throw new BadRequestException('Cannot assign to an inactive assistant');
    }

    const pr = await this.paymentRequestModel.findOneAndUpdate(
      { _id: requestId, status: PaymentRequestStatus.FUNDED },
      {
        status: PaymentRequestStatus.PROCESSING,
        assigned_assistant_id: dto.assistant_id,
      },
      { new: true },
    );

    if (!pr) {
      const existing = await this.paymentRequestModel.findById(requestId);
      if (!existing) throw new NotFoundException('Payment request not found');
      throw new CustomException(
        `Cannot assign — current status: ${existing.status}`,
        400,
        ErrorCodes.INVALID_TRANSACTION,
      );
    }

    this.logger.log(
      `PR ${requestId} assigned to assistant ${dto.assistant_id} by admin`,
    );

    const totalNgn = ((pr.equivalent_ngn_amount || 0) + (pr.service_fee_ngn || 0)).toLocaleString('en-NG', { minimumFractionDigits: 2 });
    void this.notificationService.enqueueNotification({
      receiver_id: dto.assistant_id,
      receiver_type: 'assistant',
      activity_type: NotificationActivityType.ACCOUNT,
      title: 'New Request Assigned',
      message: `Admin has assigned a payment request for ${pr.website_name} (₦${totalNgn}) to you. Please check your queue.`,
      reference_id: String(pr._id),
      reference_type: 'payment_request',
      metadata: { payment_request_id: String(pr._id), website_name: pr.website_name },
    });

    return this.formatResponse(pr);
  }

  // ── Admin: Cancel (with refund if needed) ────────────────────────────────

  async adminCancel(requestId: string, reason: string) {
    const existing = await this.paymentRequestModel.findById(requestId);
    if (!existing) throw new NotFoundException('Payment request not found');

    if (existing.status === PaymentRequestStatus.CANCELLED) {
      throw new CustomException(
        'Payment request is already cancelled.',
        400,
        ErrorCodes.INVALID_TRANSACTION,
      );
    }

    if (existing.safehaven_debit_reference && !([PaymentRequestStatus.FUNDED, PaymentRequestStatus.PROCESSING] as string[]).includes(existing.status)) {
      // The user's payment is still on its way; once it's confirmed the
      // request is FUNDED and can be cancelled with a refund.
      throw new CustomException(
        'The user\'s payment for this request is still being processed. Cancel it once it is confirmed (it will then be refunded).',
        HttpStatus.CONFLICT,
        ErrorCodes.INVALID_TRANSACTION,
      );
    }

    const needsRefund = (
      [PaymentRequestStatus.FUNDED, PaymentRequestStatus.PROCESSING] as string[]
    ).includes(existing.status);

    // Guarded on the status just read: an assistant completing, or the
    // commission being paid, at the same moment can't be cancelled over.
    const pr = await this.paymentRequestModel.findOneAndUpdate(
      { _id: requestId, status: existing.status, commission_reference: null },
      {
        status: PaymentRequestStatus.CANCELLED,
        cancellation_reason: reason,
        cancelled_at: new Date(),
      },
      { new: true },
    );
    if (!pr) {
      throw new CustomException(
        'This request changed while cancelling it (or its commission is being paid); reload and try again.',
        HttpStatus.CONFLICT,
        ErrorCodes.INVALID_TRANSACTION,
      );
    }

    if (needsRefund) {
      await this.issueRefund(pr, reason);
    }

    this.logger.log(`PR ${requestId} cancelled by admin: ${reason}`);
    return this.formatResponse(pr);
  }

  // ── Admin: Assistant management ────────────────────────────────────────────

  async getAssistants(query: GetAssistantsDto) {
    // Invited tab: query the assistant_invites collection for pending invites
    if (query.status === UserStatus.INVITED) {
      const filter: FilterQuery<AssistantInviteDocument> = {
        status: AssistantInviteStatus.PENDING,
      };

      if (query.search) {
        const regex = new RegExp(query.search, 'i');
        filter.$or = [{ email: regex }, { firstname: regex }, { lastname: regex }];
      }

      const page = query.page ?? 1;
      const limit = query.limit ?? 20;
      const skip = (page - 1) * limit;

      const [invites, totalDocs] = await Promise.all([
        this.assistantInviteModel
          .find(filter)
          .sort({ created_at: -1 })
          .skip(skip)
          .limit(limit)
          .lean(),
        this.assistantInviteModel.countDocuments(filter),
      ]);

      const totalPages = Math.ceil(totalDocs / limit);
      return {
        assistants: invites.map((inv) => ({
          _id: inv._id,
          email: inv.email,
          firstname: inv.firstname,
          lastname: inv.lastname,
          status: 'INVITED',
          expires_at: inv.expires_at,
          created_at: inv.created_at,
          _isInvite: true,
        })),
        meta: {
          total: totalDocs,
          page,
          limit,
          totalPages,
          totalItems: totalDocs,
          totalDocs,
          hasNextPage: page < totalPages,
          hasPrevPage: page > 1,
        },
      };
    }

    // All other tabs: query the assistants collection
    const filter: FilterQuery<AssistantDocument> = {};

    if (query.status) {
      filter.status = query.status;
    }

    if (query.is_online !== undefined) {
      filter.is_online = query.is_online;
    }

    if (query.search) {
      const regex = new RegExp(query.search, 'i');
      filter.$or = [
        { email: regex },
        { firstname: regex },
        { lastname: regex },
      ];
    }

    const result = await this.assistantModel.paginate(filter, {
      page: query.page ?? 1,
      limit: query.limit ?? 20,
      select: '-password -login_otp -login_otp_expires_at -login_otp_attempts -security_otp -security_otp_expires_at -security_otp_attempts -transaction_pin',
      sort: { created_at: -1 },
    }) as { docs: AssistantDocument[]; totalDocs: number; page: number; limit: number; totalPages: number; hasNextPage: boolean; hasPrevPage: boolean };

    return {
      assistants: result.docs.map(withMaskedIdentity),
      meta: {
        total: result.totalDocs,
        page: result.page,
        limit: result.limit,
        totalPages: result.totalPages,
        totalItems: result.totalDocs,
        totalDocs: result.totalDocs,
        hasNextPage: result.hasNextPage,
        hasPrevPage: result.hasPrevPage,
      },
    };
  }

  async getAssistantById(assistantId: string) {
    const assistant = await this.assistantModel
      .findById(assistantId)
      .select('-password -login_otp -login_otp_expires_at -login_otp_attempts -security_otp -security_otp_expires_at -security_otp_attempts -transaction_pin');
    if (!assistant) throw new NotFoundException('Payment assistant not found');
    return withMaskedIdentity(assistant);
  }

  async suspendAssistant(assistantId: string) {
    const assistant = await this.assistantModel.findById(assistantId);
    if (!assistant) throw new NotFoundException('Payment assistant not found');
    await this.assistantModel.updateOne(
      { _id: assistantId },
      { $set: { status: UserStatus.SUSPENDED } },
    );
    return { success: true, message: 'Payment assistant suspended successfully' };
  }

  async deactivateAssistant(assistantId: string) {
    const assistant = await this.assistantModel.findById(assistantId);
    if (!assistant) throw new NotFoundException('Payment assistant not found');
    await this.assistantModel.updateOne(
      { _id: assistantId },
      { $set: { status: UserStatus.DEACTIVATED, is_deactivated: true, deactivated_at: new Date() } },
    );
    return { success: true, message: 'Payment assistant deactivated successfully' };
  }

  async activateAssistant(assistantId: string) {
    const assistant = await this.assistantModel.findById(assistantId);
    if (!assistant) throw new NotFoundException('Payment assistant not found');
    await this.assistantModel.updateOne(
      { _id: assistantId },
      { $set: { status: UserStatus.ACTIVE, is_deactivated: false }, $unset: { deactivated_at: 1 } },
    );
    return { success: true, message: 'Payment assistant activated successfully' };
  }

  async getAssistantsMetrics() {
    const [totalAssistants, activeAssistants, inactiveAssistants, pendingInvites] =
      await Promise.all([
        this.assistantModel.countDocuments(),
        this.assistantModel.countDocuments({ status: UserStatus.ACTIVE }),
        this.assistantModel.countDocuments({ status: { $ne: UserStatus.ACTIVE } }),
        this.assistantInviteModel.countDocuments({ status: AssistantInviteStatus.PENDING }),
      ]);

    return { totalAssistants, activeAssistants, inactiveAssistants, pendingInvites };
  }

  async inviteAssistant(
    adminId: string,
    dto: { email: string; firstname: string; lastname: string },
  ) {
    const email = dto.email.toLowerCase().trim();

    const existingAssistant = await this.assistantModel.findOne({ email });
    if (existingAssistant) {
      throw new NotFoundException(
        'A payment assistant account with this email already exists.',
      );
    }

    // Cancel any existing pending invite for this email before creating a new one
    await this.assistantInviteModel.deleteMany({ email, status: AssistantInviteStatus.PENDING });

    const token = AssistantRegistrationService.generateToken();
    await this.assistantInviteModel.create({
      email,
      firstname: dto.firstname,
      lastname: dto.lastname,
      token,
      invited_by_id: adminId,
    });

    const registrationUrl = `https://assistant.bridgepay.com.ng/register?token=${token}`;

    await this.mailService.sendMail({
      from: this.configService.get<string>('MAIL_FROM', 'noreply@bridgepay.com.ng'),
      to: email,
      subject: "You're invited to join BridgePay as a Payment Assistant",
      html: `
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>BridgePay Payment Assistant Invitation</title>
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
  <link href="https://fonts.googleapis.com/css2?family=Rethink+Sans:ital,wght@0,400..800;1,400..800&display=swap" rel="stylesheet">
  <style>
    body, table, td, p, a, li, h1, h2, h3, h4, h5, h6, div, span, strong {
      font-family: 'Rethink Sans', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif !important;
    }
  </style>
</head>
<body style="margin:0;padding:0;background-color:#f4f4f7;">
  <table width="100%" cellpadding="0" cellspacing="0" style="background-color:#f4f4f7;padding:40px 0;">
    <tr>
      <td align="center">
        <table width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background-color:#ffffff;border-radius:12px;overflow:hidden;box-shadow:0 4px 12px rgba(0,0,0,0.05);border:1px solid #eef0f3;">
          <tr>
            <td style="background-color:#6c63ff;height:6px;font-size:0;line-height:0;">&nbsp;</td>
          </tr>
          <tr>
            <td style="padding:32px 40px 16px 40px;">
              <table width="100%" cellpadding="0" cellspacing="0">
                <tr>
                  <td style="vertical-align:middle;padding-right:8px;">
                    <img src="https://api.bridgepay.com.ng/public/Bridgepay_logo.png" alt="BridgePay" style="height:24px;width:auto;display:block;" />
                  </td>
                  <td style="vertical-align:middle;">
                    <div style="font-size:22px;font-weight:800;color:#1a1a2e;letter-spacing:-0.5px;line-height:24px;margin-bottom:2px;">BridgePay</div>
                    <div style="font-size:11px;color:#6c63ff;font-weight:700;text-transform:uppercase;letter-spacing:1px;line-height:1;">Payment Assistant Invitation</div>
                  </td>
                </tr>
              </table>
              <div style="border-bottom:1px dashed #e5e5ed;margin-top:20px;height:0;line-height:0;font-size:0;">&nbsp;</div>
            </td>
          </tr>
          <tr>
            <td style="padding:16px 40px 32px 40px;">
              <h2 style="margin:0 0 16px;color:#1a1a2e;font-size:20px;font-weight:700;">Hi ${dto.firstname},</h2>
              <p style="margin:0 0 20px;font-size:15px;color:#4f4f66;line-height:1.6;">
                You have been invited to join BridgePay as a <strong style="color:#1a1a2e;">Payment Assistant</strong>. Click the button below to set up your account — you'll verify your identity with your BVN or NIN and create a secure password.
              </p>
              <p style="margin:0 0 12px;font-size:13px;color:#88889d;">
                This invite link expires in <strong>7 days</strong>.
              </p>
              <div style="text-align:center;margin:32px 0;">
                <a href="${registrationUrl}" target="_blank"
                   style="display:inline-block;background-color:#6c63ff;color:#ffffff;padding:14px 28px;border-radius:8px;text-decoration:none;font-weight:700;font-size:15px;box-shadow:0 2px 6px rgba(108,99,255,0.25);">
                  Set Up My Account
                </a>
              </div>
              <div style="background-color:#fffdf6;border:1px solid #ffeeba;border-radius:8px;padding:16px;margin-bottom:24px;">
                <p style="margin:0;font-size:13px;color:#856404;line-height:1.6;">
                  🔒&nbsp; If the button doesn't work, copy and paste this link into your browser:<br>
                  <a href="${registrationUrl}" style="color:#6c63ff;word-break:break-all;">${registrationUrl}</a>
                </p>
              </div>
              <p style="margin:0;font-size:13px;color:#a3a3bb;line-height:1.5;">
                If you did not expect this invitation, you can safely ignore this email.
              </p>
            </td>
          </tr>
          <tr>
            <td style="padding:24px 40px;background-color:#f9f9fb;border-top:1px solid #eef0f3;text-align:center;">
              <p style="margin:0 0 12px;font-size:12px;color:#88889d;line-height:1.8;">
                &#x2709;&nbsp; <a href="mailto:support@bridgepay.com.ng" style="color:#6c63ff;text-decoration:none;">support@bridgepay.com.ng</a>&nbsp;&nbsp;
                &#x1F4DE;&nbsp; <a href="https://wa.me/2349133820885" style="color:#6c63ff;text-decoration:none;">+234 913 382 0885</a>
              </p>
              <p style="margin:0;font-size:12px;color:#a3a3bb;">
                &copy; ${new Date().getFullYear()} BridgePay. All rights reserved.
              </p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`,
    });

    this.logger.log(`Assistant invite sent to ${email} by admin ${adminId}`);
    return { success: true, message: `Invitation sent to ${email}` };
  }

  // ── SafeHaven transfer helper ──────────────────────────────────────────────

  /**
   * Sends the funding from the user's sub-account to the payment-request
   * account. Throws UnconfirmedTransferError when SafeHaven may have paid
   * (no definite answer); any other error means nothing was sent.
   */
  private async executePrTransfer(
    userId: string,
    pr: PaymentRequestDocument,
    amountNaira: number,
    reference: string,
  ): Promise<TransferResponse> {
    const senderAccount = await this.accountModel.findOne({ user_id: userId });
    if (!senderAccount?.account_number) {
      throw new CustomException(
        'No virtual account found for your profile.',
        400,
        ErrorCodes.TRANSFER_FAILED,
      );
    }

    const prAccount =
      this.configService.get<string>('SAFEHAVEN_PR_ACCOUNT') ||
      this.configService.get<string>('SAFEHAVEN_DEBIT_ACCOUNT');

    if (!prAccount) {
      throw new CustomException(
        'Payment request funding account is not configured.',
        500,
        ErrorCodes.INTERNAL_SERVER_ERROR,
      );
    }

    const bankCode =
      this.configService.get<string>('SAFEHAVEN_BANK_CODE') ?? '999240';

    const enquiry = await this.safeHavenService.transfers().nameEnquiry({
      bankCode,
      accountNumber: prAccount,
    });

    this.safeHavenAuditLog.log({
      user_id: userId,
      operation_type: SafeHavenOperationType.NAME_ENQUIRY,
      request_payload: { bankCode, accountNumber: prAccount },
      raw_response: enquiry as unknown as Record<string, unknown>,
      outcome: 'success',
      reference: enquiry.sessionId ?? null,
    });

    const transferPayload = {
      nameEnquiryReference: enquiry.sessionId,
      debitAccountNumber: senderAccount.account_number,
      beneficiaryAccountNumber: prAccount,
      beneficiaryAccountName: enquiry.accountName,
      beneficiaryBankCode: bankCode,
      amount: amountNaira,
      narration: `BridgePay Payment Request: ${pr.website_name}`,
      paymentReference: reference,
      saveBeneficiary: false,
    };

    let response: TransferResponse;
    try {
      response = await this.safeHavenService
        .transfers()
        .transfer(transferPayload);
    } catch (err) {
      this.safeHavenAuditLog.log({
        user_id: userId,
        operation_type: SafeHavenOperationType.TRANSFER,
        request_payload: transferPayload as unknown as Record<string, unknown>,
        outcome: 'failed',
        error_message: err instanceof Error ? err.message : String(err),
        reference,
      });
      if (classifyProviderFailure(err) === 'unknown') {
        throw new UnconfirmedTransferError(err);
      }
      throw err;
    }

    this.safeHavenAuditLog.log({
      user_id: userId,
      operation_type: SafeHavenOperationType.TRANSFER,
      request_payload: transferPayload as unknown as Record<string, unknown>,
      raw_response: response as unknown as Record<string, unknown>,
      outcome: response.status === 'Failed' ? 'failed' : 'success',
      reference,
    });

    if (response.status === 'Failed') {
      throw new CustomException(
        response.message || 'Transfer to payment request account failed.',
        400,
        ErrorCodes.PROVIDER_ERROR,
      );
    }
    return response;
  }

  // ── Refund helper ──────────────────────────────────────────────────────────

  /**
   * Gives a funded request's money back. The money is in the
   * payment-request account, so the refund is a real SafeHaven transfer
   * back to the user's sub-account (BPT-REF-…); their balance then follows
   * SafeHaven (a sync; mocked: the amount is added to master once). Once
   * per request (`refund_reference` is the claim). A refused or unanswered
   * refund transfer is left PROCESSING for a person, never credited on a
   * guess.
   */
  private async issueRefund(pr: PaymentRequestDocument, reason: string): Promise<void> {
    const totalNgn = pr.equivalent_ngn_amount + pr.service_fee_ngn + (pr.vat_ngn || 0);
    const totalKobo = nairaToKobo(totalNgn);
    const refundRef = `BPT-REF-${ulid()}`;

    const claimed = await this.paymentRequestModel.findOneAndUpdate(
      { _id: pr._id, refund_reference: null },
      { $set: { refund_reference: refundRef } },
      { new: true },
    );
    if (!claimed) {
      this.logger.warn(`PR ${String(pr._id)} was already refunded; not refunded again`);
      return;
    }

    const refundTx = (await this.transactionModel.create({
      user_id: pr.user_id,
      amount: totalKobo,
      fee: {
        bridgepay_fee: 0,
        vat: 0,
        total_bridgepay: 0,
        safehaven_fee: 0,
        safehaven_vat: 0,
        safehaven_stamp_duty: 0,
      },
      balance: undefined,
      currency_code: 'NGN',
      description: `Refund: Payment Request ${pr.website_name}`,
      reference: refundRef,
      type: TransactionType.REFUND,
      mode: TransactionMode.CREDIT,
      status: TransactionStatus.PROCESSING,
      meta: {
        payment_request_id: String(pr._id),
        website_name: pr.website_name,
        reason,
      },
    } satisfies Partial<Transaction> as unknown as Transaction)) as TransactionDocument;

    const outcome = await this.attemptRefund(pr, refundTx, totalNgn, refundRef);
    if (outcome === 'completed') {
      await this.completeRefund(refundTx, pr);
      return;
    }
    // Refused or unanswered: it stays PROCESSING and the refund job finishes
    // it (completes it from SafeHaven, or sends it again once SafeHaven has
    // definitely not paid it). The user's money is never left behind.
    await this.notificationService.enqueueNotification({
      receiver_id: pr.user_id,
      activity_type: NotificationActivityType.CREDIT,
      title: 'Payment Request Refund on its way',
      message: `Your payment request for ${pr.website_name} was unsuccessful. A refund of ₦${totalNgn.toLocaleString()} is on its way to your wallet.`,
      reference_id: String(refundTx._id),
      reference_type: 'transaction',
      metadata: {},
    });
  }

  /**
   * Sends one refund attempt and records it on the refund row: the session
   * id, when it was sent, and, if SafeHaven refused it, when to try again.
   */
  private async attemptRefund(
    pr: PaymentRequestDocument,
    refundTx: TransactionDocument,
    totalNgn: number,
    reference: string,
  ): Promise<'completed' | 'pending' | 'failed'> {
    const attempts = Number(refundTx.meta?.attempts ?? 0) + 1;
    await this.transactionModel.updateOne(
      { _id: refundTx._id },
      { $set: { 'meta.sent_at': new Date().toISOString(), 'meta.attempts': attempts, 'meta.next_attempt_at': null } },
    );
    let outcome: 'completed' | 'pending' | 'failed';
    let problem: string | null = null;
    let sessionId: string | null = null;
    try {
      const sent = await this.sendRefund(pr, totalNgn, reference);
      outcome = sent.status;
      sessionId = sent.sessionId;
    } catch (err) {
      problem = err instanceof Error ? err.message : String(err);
      outcome = err instanceof UnconfirmedTransferError ? 'pending' : 'failed';
    }
    await this.transactionModel.updateOne(
      { _id: refundTx._id },
      {
        $set: {
          'meta.provider_session_id': sessionId,
          'meta.last_error': problem,
          ...(outcome === 'failed' && { 'meta.next_attempt_at': nextRefundAttemptAt(attempts).toISOString() }),
        },
      },
    );
    if (outcome !== 'completed') {
      this.logger.warn(
        `Refund ${reference} for PR ${String(pr._id)} (user ${pr.user_id}, ₦${totalNgn}) is ${outcome}${problem ? `: ${problem}` : ''}; the refund job finishes it`,
      );
    }
    return outcome;
  }

  /** The refund reached the user: their balance follows SafeHaven; mark it and tell them. Once. */
  private async completeRefund(refundTx: TransactionDocument, pr: PaymentRequestDocument): Promise<void> {
    const won = await this.transactionModel.findOneAndUpdate(
      { _id: refundTx._id, status: TransactionStatus.PROCESSING },
      {
        $set: {
          status: TransactionStatus.COMPLETED,
          transaction_status: TransactionStatus.COMPLETED,
          'meta.needs_review': false,
        },
      },
      { new: true },
    );
    if (!won) return;
    const totalKobo = won.amount;
    const totalNgn = totalKobo / 100;
    const refundRef = won.reference;
    const wallet = await this.walletLedger.creditReceived(
      pr.user_id,
      refundRef,
      totalKobo,
      `payment request refund ${refundRef}`,
    );
    const balance = wallet?.balance ?? null;
    await this.transactionModel.updateOne({ _id: refundTx._id }, { $set: { balance } });

    await this.notificationService.enqueueNotification({
      receiver_id: pr.user_id,
      activity_type: NotificationActivityType.CREDIT,
      title: 'Payment Request Refunded',
      message: `Your payment request for ${pr.website_name} was unsuccessful. ₦${totalNgn.toLocaleString()} has been refunded to your wallet.`,
      reference_id: String(refundTx._id),
      reference_type: 'transaction',
      metadata: { balance: Math.max(0, balance ?? 0) },
    });

    this.notificationService.emitBalanceUpdate(pr.user_id, Math.max(0, balance ?? 0));
    this.logger.log(`Refund issued for PR ${String(pr._id)}: ₦${totalNgn} → user ${pr.user_id}`);
  }

  /** The refund transfer: payment-request account → the user's sub-account. */
  private async sendRefund(
    pr: PaymentRequestDocument,
    amountNaira: number,
    reference: string,
  ): Promise<{ status: 'completed' | 'pending'; sessionId: string | null }> {
    if (isSafeHavenMocked(this.configService)) return { status: 'completed', sessionId: null };
    const prAccount =
      this.configService.get<string>('SAFEHAVEN_PR_ACCOUNT') ||
      this.configService.get<string>('SAFEHAVEN_DEBIT_ACCOUNT');
    const userAccount = await this.accountModel.findOne({ user_id: pr.user_id });
    if (!prAccount || !userAccount?.account_number) {
      throw new Error(
        prAccount ? 'The user has no SafeHaven account number' : 'No payment-request account configured',
      );
    }
    const bankCode = this.configService.get<string>('SAFEHAVEN_BANK_CODE') ?? '999240';
    const enquiry = await this.safeHavenService.transfers().nameEnquiry({
      bankCode,
      accountNumber: userAccount.account_number,
    });
    const payload = {
      nameEnquiryReference: enquiry.sessionId,
      debitAccountNumber: prAccount,
      beneficiaryAccountNumber: userAccount.account_number,
      beneficiaryAccountName: enquiry.accountName,
      beneficiaryBankCode: bankCode,
      amount: amountNaira,
      narration: `BridgePay Refund: ${pr.website_name}`.slice(0, 100),
      paymentReference: reference,
      saveBeneficiary: false,
    };
    let response: TransferResponse;
    try {
      response = await this.safeHavenService.transfers().transfer(payload);
    } catch (err) {
      if (classifyProviderFailure(err) === 'unknown') throw new UnconfirmedTransferError(err);
      throw err;
    }
    this.safeHavenAuditLog.log({
      user_id: pr.user_id,
      operation_type: SafeHavenOperationType.TRANSFER,
      request_payload: payload as unknown as Record<string, unknown>,
      raw_response: response as unknown as Record<string, unknown>,
      outcome: response.status === 'Failed' ? 'failed' : 'success',
      reference,
    });
    if (response.status === 'Failed') {
      throw new Error(response.message || 'Refund transfer rejected by SafeHaven');
    }
    return {
      status: response.status === 'Completed' ? 'completed' : 'pending',
      sessionId: response.sessionId ?? null,
    };
  }

  /**
   * Finishes every refund still on its way (REFUND rows in PROCESSING):
   *  - SafeHaven paid it (status query by session id, or found on the
   *    user's statement): completed;
   *  - SafeHaven definitely didn't (refused, failed, or no record and not on
   *    the statement after a while): sent again under a new reference, with
   *    a growing wait, until it goes through;
   *  - no definite answer: asked again next run (never re-sent on a guess).
   * After 24 hours it is flagged for operations, and still retried.
   */
  @Cron(CronExpression.EVERY_5_MINUTES)
  async recoverRefunds(now = new Date()): Promise<void> {
    if (this.recoveringRefunds || isSafeHavenMocked(this.configService)) return;
    this.recoveringRefunds = true;
    try {
      const open = await this.transactionModel
        .find({
          type: TransactionType.REFUND,
          mode: TransactionMode.CREDIT,
          status: TransactionStatus.PROCESSING,
          'meta.payment_request_id': { $exists: true },
          updated_at: { $lt: new Date(now.getTime() - FUNDING_QUIET_MS) },
        })
        .limit(100);
      for (const tx of open) {
        try {
          await this.recoverRefund(tx, now);
        } catch (err) {
          this.logger.error(`Recovering refund ${tx.reference} failed`, err);
        }
      }
    } finally {
      this.recoveringRefunds = false;
    }
  }

  private async recoverRefund(tx: TransactionDocument, now: Date): Promise<void> {
    const pr = await this.paymentRequestModel.findById(tx.meta?.payment_request_id);
    if (!pr) {
      this.logger.error(`Refund ${tx.reference}: its payment request is gone; needs a person`);
      return;
    }
    const nextAttempt = tx.meta?.next_attempt_at ? new Date(tx.meta.next_attempt_at as string) : null;
    let resend = false;
    if (nextAttempt) {
      // SafeHaven refused the last attempt: nothing was paid. Send again when due.
      resend = nextAttempt <= now;
    } else {
      const known = (tx.meta?.provider_session_id as string | undefined) ?? null;
      const sentAt = new Date((tx.meta?.sent_at as string | undefined) ?? tx.created_at);
      const found = await this.transferLookup.lookup({
        reference: tx.reference,
        sessionId: known,
        userId: tx.user_id,
        side: 'Credit', // the refund arrives on the user's sub-account
        at: sentAt,
      });
      if (found.sessionId && found.sessionId !== known) {
        await this.transactionModel.updateOne({ _id: tx._id }, { $set: { 'meta.provider_session_id': found.sessionId } });
      }
      if (found.status === 'completed') {
        await this.completeRefund(tx, pr);
        return;
      }
      resend =
        found.status === 'failed' ||
        (found.status === 'not_found' && now.getTime() - sentAt.getTime() >= NOT_FOUND_RELEASE_AFTER_MS);
    }
    if (resend) {
      const previous = tx.reference;
      const reference = `BPT-REF-${ulid()}`;
      const moved = await this.paymentRequestModel.updateOne(
        { _id: pr._id, refund_reference: previous },
        { $set: { refund_reference: reference } },
      );
      if (moved.modifiedCount !== 1) {
        this.logger.error(`Refund ${previous}: its payment request no longer points at it; needs a person`);
        return;
      }
      const claimed = await this.transactionModel.findOneAndUpdate(
        { _id: tx._id, status: TransactionStatus.PROCESSING, reference: previous },
        { $set: { reference }, $push: { 'meta.previous_references': previous } },
        { new: true },
      );
      if (!claimed) {
        this.logger.error(`Refund ${previous}: changed while claiming a new attempt; needs a person`);
        return;
      }
      const outcome = await this.attemptRefund(pr, claimed, claimed.amount / 100, reference);
      if (outcome === 'completed') {
        await this.completeRefund(claimed, pr);
        return;
      }
    }
    if (now.getTime() - tx.created_at.getTime() > REFUND_REVIEW_AFTER_MS && !tx.meta?.needs_review) {
      await this.transactionModel.updateOne(
        { _id: tx._id },
        {
          $set: {
            'meta.needs_review': true,
            'meta.review_reason': `Refund not back after 24 hours (${(tx.meta?.last_error as string | undefined) ?? 'no final answer from SafeHaven'}); still being retried`,
          },
        },
      );
      this.logger.error(`OPS ALERT: refund ${tx.reference} for user ${tx.user_id} is not back after 24 hours`);
    }
  }

  // ── Credential encryption ──────────────────────────────────────────────────

  private calculateServiceFee(usdAmount: number, tiers: AssistantFeeTier[]): number {
    const tier = tiers.find(
      (t) => usdAmount >= t.min && (t.max === null || usdAmount <= t.max),
    );
    if (!tier) {
      this.logger.warn(
        `No fee tier matched for USD amount ${usdAmount}, falling back to 1%`,
      );
      return usdAmount * 0.01;
    }
    return tier.type === 'flat' ? tier.fee : (tier.fee / 100) * usdAmount;
  }

  private encryptCredentials(data: {
    username: string;
    password: string;
  }): EncryptedCredentials {
    const keyHex = this.configService.get<string>(
      'PAYMENT_REQUEST_ENCRYPTION_KEY',
    );

    if (!keyHex || keyHex.length < 64) {
      throw new CustomException(
        'Credential encryption is not configured. Contact support.',
        500,
        ErrorCodes.INTERNAL_SERVER_ERROR,
      );
    }

    const iv = randomBytes(16);
    const cipher = createCipheriv(
      'aes-256-cbc',
      Buffer.from(keyHex, 'hex'),
      iv,
    );
    let encrypted = cipher.update(JSON.stringify(data), 'utf8', 'hex');
    encrypted += cipher.final('hex');

    return { encrypted_data: encrypted, iv: iv.toString('hex') };
  }

  // ── Credential decryption ─────────────────────────────────────────────────

  private decryptCredentials(
    encrypted: EncryptedCredentials,
  ): { username: string; password: string } {
    const keyHex = this.configService.get<string>(
      'PAYMENT_REQUEST_ENCRYPTION_KEY',
    );

    if (!keyHex || keyHex.length < 64) {
      throw new CustomException(
        'Credential decryption is not configured. Contact support.',
        500,
        ErrorCodes.INTERNAL_SERVER_ERROR,
      );
    }

    const decipher = createDecipheriv(
      'aes-256-cbc',
      Buffer.from(keyHex, 'hex'),
      Buffer.from(encrypted.iv, 'hex'),
    );
    let decrypted = decipher.update(encrypted.encrypted_data, 'hex', 'utf8');
    decrypted += decipher.final('utf8');

    return JSON.parse(decrypted) as { username: string; password: string };
  }

  // ── Response formatter ─────────────────────────────────────────────────────

  private formatResponse(pr: PaymentRequestDocument) {
    return pr.toObject({ virtuals: true });
  }

  // Strips card_used before returning to the user-facing endpoints
  private formatUserResponse(pr: PaymentRequestDocument) {
    const {
      card_used: _omit,
      created_by_admin_id: createdBy,
      admin_confirmed_by: _confirmedBy,
      ...rest
    } = this.formatResponse(pr);
    /** Staff created it for the customer; staff also confirm it with them. */
    return { ...rest, created_by_staff: !!createdBy };
  }
}
