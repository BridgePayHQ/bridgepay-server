import { createCipheriv, createDecipheriv, randomBytes, createHash } from 'crypto';
import { koboToNaira, nairaToKobo } from '@common/utils/money.util';
import {
  Injectable,
  Logger,
  NotFoundException,
  BadRequestException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { ConfigService } from '@nestjs/config';
import { Model, FilterQuery } from 'mongoose';
import { ulid } from 'ulid';
import { OnEvent } from '@nestjs/event-emitter';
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
import { WalletService } from '../../wallets/services/wallet.service';
import { SafeHavenService } from '@common/http/safehaven/safehaven.service';
import { SettingsService, FeeTier } from '../../master/settings/services/settings.service';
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
import { AssistantRegistrationService } from '../../assistants/services/assistant-registration.service';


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
    @InjectModel(Transaction.name)
    private readonly transactionModel: Model<TransactionDocument>,
    @InjectModel(Assistant.name)
    private readonly assistantModel: PaginateModel<AssistantDocument>,
    @InjectModel(AssistantInvite.name)
    private readonly assistantInviteModel: Model<AssistantInviteDocument>,
    @InjectModel(AssistantCard.name)
    private readonly assistantCardModel: Model<AssistantCardDocument>,
    private readonly walletService: WalletService,
    private readonly mailService: MailService,
    private readonly safeHavenService: SafeHavenService,
    private readonly settingsService: SettingsService,
    private readonly notificationService: NotificationService,
    private readonly safeHavenAuditLog: SafeHavenAuditLogService,
    private readonly configService: ConfigService,
  ) {}

  // ── Create ─────────────────────────────────────────────────────────────────

  async create(
    userId: string,
    dto: CreatePaymentRequestDto,
    idempotencyKey: string,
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

    let serviceFeeNgn: number;
    try {
      const feeTiers = await this.settingsService.getPaymentRequestFees();
      const usdEquivalent = dto.target_amount * (fxRate / usdRate);
      const feeInUsd = this.calculateServiceFee(usdEquivalent, feeTiers);
      serviceFeeNgn = Math.round(feeInUsd * usdRate * 100) / 100;
    } catch {
      this.logger.warn('Failed to load fee tiers, falling back to 1% of USD equivalent');
      const usdEquivalent = dto.target_amount * (fxRate / usdRate);
      serviceFeeNgn = Math.round(usdEquivalent * 0.01 * usdRate * 100) / 100;
    }

    const vatNgn = Math.round(serviceFeeNgn * 0.075 * 100) / 100;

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
        vat_ngn: vatNgn,
        status: PaymentRequestStatus.PENDING,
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
      return this.fundViaWallet(userId, pr);
    }

    return this.initiateBankTransfer(userId, pr);
  }

  // ── Wallet funding path ────────────────────────────────────────────────────

  private async fundViaWallet(userId: string, pr: PaymentRequestDocument) {
    const totalNgn = pr.equivalent_ngn_amount + pr.service_fee_ngn + (pr.vat_ngn || 0);
    const totalKobo = nairaToKobo(totalNgn);
    // Principal kobo: equivalent_ngn only (service_fee stored separately as a fee field)
    const principalKobo = nairaToKobo(pr.equivalent_ngn_amount);

    const wallet = await this.walletService.findByUserId(userId);
    if (!wallet || wallet.balance < totalKobo) {
      const shortfallNgn = ((totalKobo - (wallet?.balance ?? 0)) / 100).toFixed(2);
      throw new CustomException(
        `Insufficient wallet balance. Please fund your account with at least ₦${shortfallNgn} to proceed.`,
        400,
        ErrorCodes.INSUFFICIENT_FUNDS,
      );
    }

    const debitResult = await this.walletService.atomicDebit(userId, totalKobo);
    if (!debitResult) {
      throw new CustomException(
        'Insufficient funds',
        400,
        ErrorCodes.INSUFFICIENT_FUNDS,
      );
    }

    const reference = `BPT-PR-${ulid()}`;

    try {
      await this.executePrTransfer(userId, pr, totalNgn, reference);

      const tx = await this.transactionModel.create({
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
        balance: debitResult.balance,
        currency_code: 'NGN',
        description: `Payment Request: ${pr.website_name}`,
        reference,
        type: TransactionType.PAYMENT_REQUEST,
        mode: TransactionMode.DEBIT,
        status: TransactionStatus.COMPLETED,
        meta: {
          payment_request_id: pr._id.toString(),
          website_name: pr.website_name,
          target_amount: pr.target_amount,
          target_currency: pr.target_currency,
          fx_rate: pr.fx_rate_used,
          amount_naira: pr.equivalent_ngn_amount,
        },
      } satisfies Partial<Transaction> as unknown as Transaction);

      const updatedPr = await this.paymentRequestModel.findOneAndUpdate(
        {
          _id: pr._id,
          status: { $in: [PaymentRequestStatus.PENDING, PaymentRequestStatus.FUNDING_INITIATED] },
        },
        {
          status: PaymentRequestStatus.FUNDED,
          funding_method: FundingMethod.WALLET,
          safehaven_debit_reference: reference,
          transaction_id: (tx as TransactionDocument)._id.toString(),
          funding_confirmed_at: new Date(),
        },
        { new: true },
      );

      if (!updatedPr) {
        await this.walletService.atomicCredit(userId, totalKobo);
        this.logger.warn(`PR ${String(pr._id)} already funded by concurrent call — re-credited wallet`);
        return { status: PaymentRequestStatus.FUNDED, message: 'Already funded' };
      }

      await this.notificationService.enqueueNotification({
        receiver_id: userId,
        activity_type: NotificationActivityType.TRANSFER,
        title: 'Payment Request Funded',
        message: `Your payment request for ${pr.website_name} (₦${totalNgn.toLocaleString()}) has been funded successfully.`,
        reference_id: (tx as TransactionDocument)._id.toString(),
        reference_type: 'transaction',
        metadata: { balance: debitResult.balance },
      });

      this.notificationService.emitBalanceUpdate(userId, debitResult.balance);

      this.logger.log(
        `PR ${String(pr._id)} funded via wallet: user=${userId}, amount=₦${totalNgn}, ref=${reference}`,
      );

      return this.formatUserResponse(updatedPr as PaymentRequestDocument);
    } catch (err) {
      await this.walletService.atomicCredit(userId, totalKobo);
      this.logger.error(
        `Wallet funding failed for PR ${String(pr._id)}, re-credited: ${err instanceof Error ? err.message : String(err)}`,
      );
      throw err;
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
        $unset: { assigned_assistant_id: 1 },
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
    const commissionRate = await this.settingsService.getAssistantCommissionRate();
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

    await this.notificationService.enqueueNotification({
      receiver_id: updated.user_id,
      activity_type: NotificationActivityType.TRANSFER,
      title: 'Action Required: Confirm Your Payment',
      message: `Your ₦${totalNgn.toLocaleString('en-NG', { minimumFractionDigits: 2 })} payment to ${updated.website_name} has been processed by your assistant. Please confirm receipt within 24 hours or it will be auto-confirmed. Reference: #${shortRef}`,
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

    const completed = await this.releaseCommission(pr, 'user');
    this.logger.log(`PR ${requestId} confirmed by user ${userId}`);
    return this.formatResponse(completed);
  }

  // ── Cron: Auto-complete after 1-hour window ───────────────────────────────

  async autoCompleteRequest(pr: PaymentRequestDocument): Promise<void> {
    if (!pr.assigned_assistant_id) {
      this.logger.warn(`PR ${String(pr._id)} has no assistant — skipping auto-complete`);
      return;
    }

    await this.releaseCommission(pr, 'auto');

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
    triggeredBy: 'user' | 'auto',
  ): Promise<PaymentRequestDocument> {
    if (!pr.assigned_assistant_id) {
      throw new CustomException(
        'No assistant assigned to this payment request.',
        400,
        ErrorCodes.INVALID_INPUT,
      );
    }

    // A tiny request can earn no commission (25% of ₦0.50 rounds to ₦0.00).
    // SafeHaven rejects a ₦0 transfer, which used to make such a request
    // impossible to confirm: complete it with nothing to pay out.
    if ((pr.commission_kobo ?? 0) <= 0) {
      const completedWithoutPayout = await this.paymentRequestModel.findByIdAndUpdate(
        pr._id,
        {
          status: PaymentRequestStatus.COMPLETED,
          completed_at: new Date(),
          ...(triggeredBy === 'auto' ? { auto_completed: true } : {}),
        },
        { new: true },
      );
      this.logger.log(
        `PR ${String(pr._id)} completed with no commission to pay (commission_kobo=${pr.commission_kobo ?? 0}), triggered_by=${triggeredBy}`,
      );
      return completedWithoutPayout as PaymentRequestDocument;
    }

    const assistant = await this.assistantModel
      .findById(pr.assigned_assistant_id)
      .select('account_number bank safehaven_id firstname lastname');

    if (!assistant?.account_number) {
      throw new CustomException(
        'Assistant does not have a virtual account for commission payout.',
        400,
        ErrorCodes.ACCOUNT_CREATION_FAILED,
      );
    }

    const commissionNgn = koboToNaira(pr.commission_kobo);
    const reference = `ASST-COM-${ulid()}`;

    const prRevenueAccount = this.configService.get<string>('SAFEHAVEN_PR_REVENUE_ACCOUNT');

    if (!prRevenueAccount) {
      throw new CustomException(
        'Payment request revenue account is not configured.',
        500,
        ErrorCodes.INTERNAL_SERVER_ERROR,
      );
    }

    const bankCode = this.configService.get<string>('SAFEHAVEN_BANK_CODE') ?? '999240';

    const enquiry = await this.safeHavenService.transfers().nameEnquiry({
      bankCode,
      accountNumber: assistant.account_number,
    });

    this.safeHavenAuditLog.log({
      user_id: pr.assigned_assistant_id,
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
      amount: commissionNgn,
      narration: `BridgePay Commission: ${pr.website_name}`,
      paymentReference: reference,
      saveBeneficiary: false,
    };

    const transferResponse = await this.safeHavenService.transfers().transfer(transferPayload);

    this.safeHavenAuditLog.log({
      user_id: pr.assigned_assistant_id,
      operation_type: SafeHavenOperationType.TRANSFER,
      request_payload: transferPayload as unknown as Record<string, unknown>,
      raw_response: transferResponse as unknown as Record<string, unknown>,
      outcome: transferResponse.status === 'Failed' ? 'failed' : 'success',
      reference,
    });

    if (transferResponse.status === 'Failed') {
      throw new CustomException(
        transferResponse.message || 'Commission payout transfer failed.',
        400,
        ErrorCodes.PROVIDER_ERROR,
      );
    }

    const commissionTx = await this.transactionModel.create({
      user_id: pr.assigned_assistant_id,
      amount: pr.commission_kobo ?? 0,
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
      description: `Commission: ${pr.website_name}`,
      reference,
      type: TransactionType.PAYMENT_REQUEST_COMMISSION,
      mode: TransactionMode.CREDIT,
      status: TransactionStatus.COMPLETED,
      meta: {
        payment_request_id: String(pr._id),
        website_name: pr.website_name,
        triggered_by: triggeredBy,
      },
    } satisfies Partial<Transaction> as unknown as Transaction);

    const completed = await this.paymentRequestModel.findByIdAndUpdate(
      pr._id,
      {
        status: PaymentRequestStatus.COMPLETED,
        commission_paid_at: new Date(),
        completed_at: new Date(),
        ...(triggeredBy === 'auto' ? { auto_completed: true } : {}),
      },
      { new: true },
    );

    await this.notificationService.enqueueNotification({
      receiver_id: pr.assigned_assistant_id,
      receiver_type: 'assistant',
      activity_type: NotificationActivityType.CREDIT,
      title: 'Commission Paid',
      message: `Your commission of ₦${commissionNgn.toLocaleString('en-NG', { minimumFractionDigits: 2 })} for ${pr.website_name} has been sent to your account.`,
      // The transaction's id: reference_id must be an ObjectId (the transfer
      // reference string made the notification fail to save).
      reference_id: String((commissionTx as unknown as { _id: unknown })._id),
      reference_type: 'transaction',
      metadata: { payment_request_id: String(pr._id), triggered_by: triggeredBy },
    });

    this.logger.log(
      `Commission ₦${commissionNgn} paid to assistant ${pr.assigned_assistant_id} for PR ${String(pr._id)}, ref=${reference}, triggered_by=${triggeredBy}`,
    );

    return completed as PaymentRequestDocument;
  }

  // ── User: Dispute completion ───────────────────────────────────────────────

  async disputeCompletion(userId: string, requestId: string, reason: string) {
    const pr = await this.paymentRequestModel.findOneAndUpdate(
      {
        _id: requestId,
        user_id: userId,
        status: PaymentRequestStatus.AWAITING_CONFIRMATION,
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
      // Re-use confirmCompletion logic but skip user ownership check
      const commissionNgn = koboToNaira(pr.commission_kobo);
      const reference = `ASST-COM-${ulid()}`;

      if (commissionNgn > 0 && pr.assigned_assistant_id) {
        const assistant = await this.assistantModel
          .findById(pr.assigned_assistant_id)
          .select('account_number');

        if (assistant?.account_number) {
          const prAccount =
            this.configService.get<string>('SAFEHAVEN_PR_ACCOUNT') ||
            this.configService.get<string>('SAFEHAVEN_DEBIT_ACCOUNT');

          const bankCode = this.configService.get<string>('SAFEHAVEN_BANK_CODE') ?? '999240';

          if (prAccount) {
            const enquiry = await this.safeHavenService.transfers().nameEnquiry({
              bankCode,
              accountNumber: assistant.account_number,
            });

            const transferPayload = {
              nameEnquiryReference: enquiry.sessionId,
              debitAccountNumber: prAccount,
              beneficiaryAccountNumber: assistant.account_number,
              beneficiaryAccountName: enquiry.accountName,
              beneficiaryBankCode: bankCode,
              amount: commissionNgn,
              narration: `BridgePay Commission (Admin Resolved): ${pr.website_name}`,
              paymentReference: reference,
              saveBeneficiary: false,
            };

            const transferResponse = await this.safeHavenService.transfers().transfer(transferPayload);

            if (transferResponse.status !== 'Failed') {
              const commissionTx = await this.transactionModel.create({
                user_id: pr.assigned_assistant_id,
                amount: pr.commission_kobo ?? 0,
                fee: { bridgepay_fee: 0, vat: 0, total_bridgepay: 0, safehaven_fee: 0, safehaven_vat: 0, safehaven_stamp_duty: 0 },
                balance: undefined,
                currency_code: 'NGN',
                description: `Commission (Admin Resolved): ${pr.website_name}`,
                reference,
                type: TransactionType.PAYMENT_REQUEST_COMMISSION,
                mode: TransactionMode.CREDIT,
                status: TransactionStatus.COMPLETED,
                meta: { payment_request_id: String(pr._id), website_name: pr.website_name, admin_resolved: true, note },
              } satisfies Partial<Transaction> as unknown as Transaction);

              await this.notificationService.enqueueNotification({
                receiver_id: pr.assigned_assistant_id,
                receiver_type: 'assistant',
                activity_type: NotificationActivityType.CREDIT,
                title: 'Commission Paid',
                message: `Your commission of ₦${commissionNgn.toLocaleString()} for ${pr.website_name} has been paid following dispute resolution.`,
                reference_id: String((commissionTx as unknown as { _id: unknown })._id),
                reference_type: 'transaction',
                metadata: {},
              });
            }
          }
        }
      }

      const updated = await this.paymentRequestModel.findByIdAndUpdate(
        pr._id,
        { status: PaymentRequestStatus.COMPLETED, commission_paid_at: new Date(), completed_at: new Date() },
        { new: true },
      );

      await this.notificationService.enqueueNotification({
        receiver_id: pr.user_id,
        activity_type: NotificationActivityType.TRANSFER,
        title: 'Dispute Resolved',
        message: `Your dispute for ${pr.website_name} has been reviewed. The request has been marked as completed.`,
        reference_id: String(pr._id),
        reference_type: 'payment_request',
        metadata: {},
      });

      this.logger.log(`PR ${requestId} dispute resolved as COMPLETE by admin`);
      return this.formatResponse(updated as PaymentRequestDocument);
    }

    // outcome === 'refund'
    const updated = await this.paymentRequestModel.findByIdAndUpdate(
      pr._id,
      {
        status: PaymentRequestStatus.CANCELLED,
        cancellation_reason: `Dispute resolved with refund: ${note ?? ''}`.trim(),
        cancelled_at: new Date(),
      },
      { new: true },
    ) as PaymentRequestDocument;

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

    return this.paymentRequestModel.paginate(filter, {
      page: query.page ?? 1,
      limit: query.limit ?? 20,
      sort: { [query.sort ?? 'created_at']: -1 },
    });
  }

  // ── Admin: Get one ─────────────────────────────────────────────────────────

  async adminFindOne(requestId: string) {
    const pr = await this.paymentRequestModel.findById(requestId);
    if (!pr) throw new NotFoundException('Payment request not found');
    return this.formatResponse(pr);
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

    const needsRefund = (
      [PaymentRequestStatus.FUNDED, PaymentRequestStatus.PROCESSING] as string[]
    ).includes(existing.status);

    const pr = await this.paymentRequestModel.findByIdAndUpdate(
      requestId,
      {
        status: PaymentRequestStatus.CANCELLED,
        cancellation_reason: reason,
        cancelled_at: new Date(),
      },
      { new: true },
    ) as PaymentRequestDocument;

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
      assistants: result.docs,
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
    return assistant;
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

  private async executePrTransfer(
    userId: string,
    pr: PaymentRequestDocument,
    amountNaira: number,
    reference: string,
  ): Promise<void> {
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

    const response = await this.safeHavenService
      .transfers()
      .transfer(transferPayload);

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
  }

  // ── Refund helper ──────────────────────────────────────────────────────────

  private async issueRefund(pr: PaymentRequestDocument, reason: string): Promise<void> {
    const totalNgn = pr.equivalent_ngn_amount + pr.service_fee_ngn + (pr.vat_ngn || 0);
    const totalKobo = nairaToKobo(totalNgn);

    const creditResult = await this.walletService.atomicCredit(pr.user_id, totalKobo);
    if (!creditResult) {
      this.logger.error(`Refund credit failed for PR ${String(pr._id)}, user ${pr.user_id}`);
      return;
    }

    const refundRef = `BPT-REF-${ulid()}`;
    const refundTx = await this.transactionModel.create({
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
      balance: creditResult.balance,
      currency_code: 'NGN',
      description: `Refund: Payment Request ${pr.website_name}`,
      reference: refundRef,
      type: TransactionType.REFUND,
      mode: TransactionMode.CREDIT,
      status: TransactionStatus.COMPLETED,
      meta: {
        payment_request_id: String(pr._id),
        website_name: pr.website_name,
        reason,
      },
    } satisfies Partial<Transaction> as unknown as Transaction);

    await this.notificationService.enqueueNotification({
      receiver_id: pr.user_id,
      activity_type: NotificationActivityType.CREDIT,
      title: 'Payment Request Refunded',
      message: `Your payment request for ${pr.website_name} was unsuccessful. ₦${totalNgn.toLocaleString()} has been refunded to your wallet.`,
      reference_id: String((refundTx as unknown as { _id: unknown })._id),
      reference_type: 'transaction',
      metadata: { balance: creditResult.balance },
    });

    this.notificationService.emitBalanceUpdate(pr.user_id, creditResult.balance);
    this.logger.log(`Refund issued for PR ${String(pr._id)}: ₦${totalNgn} → user ${pr.user_id}`);
  }

  // ── Credential encryption ──────────────────────────────────────────────────

  private calculateServiceFee(usdAmount: number, tiers: FeeTier[]): number {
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
    const { card_used: _omit, ...rest } = this.formatResponse(pr);
    return rest;
  }
}
