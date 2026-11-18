import { createHash } from 'crypto';
import { koboToNaira, nairaToKobo } from '@common/utils/money.util';
import * as bcrypt from 'bcrypt';
import {
  Injectable,
  Logger,
  NotFoundException,
  BadRequestException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { ulid } from 'ulid';
import { Assistant, AssistantDocument } from '../schemas/assistant.schema';
import {
  Transaction,
  TransactionDocument,
  TransactionType,
  TransactionMode,
} from '../../transactions/schemas/transaction.schema';
import { TransactionStatus } from '@common/schemas/status.schema';
import { SafeHavenService } from '@common/http/safehaven/safehaven.service';
import {
  SafeHavenAuditLogService,
  SafeHavenOperationType,
} from '../../audit/safehaven-audit-log.service';
import { SettingsService } from '../../master/settings/services/settings.service';
import { NotificationService } from '../../notifications/notification.service';
import { AuthException } from '@common/exceptions/auth.exception';
import { CustomException } from '@common/exceptions/custom.exception';
import { ErrorCodes } from '@common/exceptions/error-codes.enum';
import {
  ResolveAccountDto,
  InitiateWithdrawalDto,
  ConfirmWithdrawalDto,
  AddCardDto,
  SavePayoutAccountDto,
  CommissionsQueryDto,
  InitiateCommissionWithdrawalDto,
} from '../dtos/assistant.dto';
import {
  AssistantCard,
  AssistantCardDocument,
} from '../schemas/assistant-card.schema';
import {
  PaymentRequest,
  PaymentRequestDocument,
  PaymentRequestStatus,
} from '../../payment-requests/schemas/payment-request.schema';
import { logoFor } from '../../merchants/bank-logos';

@Injectable()
export class AssistantService {
  private readonly logger = new Logger(AssistantService.name);

  constructor(
    @InjectModel(Assistant.name)
    private readonly assistantModel: Model<AssistantDocument>,
    @InjectModel(Transaction.name)
    private readonly transactionModel: Model<TransactionDocument>,
    @InjectModel(PaymentRequest.name)
    private readonly paymentRequestModel: Model<PaymentRequestDocument>,
    @InjectModel(AssistantCard.name)
    private readonly assistantCardModel: Model<AssistantCardDocument>,
    private readonly safeHavenService: SafeHavenService,
    private readonly safeHavenAuditLog: SafeHavenAuditLogService,
    private readonly settingsService: SettingsService,
    private readonly notificationService: NotificationService,
  ) {}

  // ─── Dashboard ─────────────────────────────────────────────────────────────

  async getDashboard(assistantId: string) {
    const [assistant, completedPRs, commissionAgg] = await Promise.all([
      this.assistantModel.findById(assistantId),
      this.paymentRequestModel
        .find({
          assigned_assistant_id: assistantId,
          status: PaymentRequestStatus.COMPLETED,
        })
        .select('target_amount fx_rate_used')
        .lean(),
      this.transactionModel.aggregate<{ total_kobo: number }>([
        {
          $match: {
            user_id: assistantId,
            type: TransactionType.PAYMENT_REQUEST_COMMISSION,
            mode: TransactionMode.CREDIT,
            status: TransactionStatus.COMPLETED,
          },
        },
        { $group: { _id: null, total_kobo: { $sum: '$amount' } } },
      ]),
    ]);

    if (!assistant) throw new NotFoundException('Assistant not found');

    // Compute processed volume from completed payment requests
    let total_processed_usd = 0;
    let total_processed_ngn = 0;

    for (const pr of completedPRs) {
      const rate = pr.fx_rate_used || 1500;
      total_processed_usd += pr.target_amount || 0;
      total_processed_ngn += (pr.target_amount || 0) * rate;
    }

    total_processed_usd = parseFloat(total_processed_usd.toFixed(2));
    total_processed_ngn = parseFloat(total_processed_ngn.toFixed(2));

    // Compute commission from actual credited transactions (more reliable than commission_kobo on PRs)
    const total_commission_kobo = commissionAgg[0]?.total_kobo ?? 0;
    const total_commission_ngn = parseFloat((total_commission_kobo / 100).toFixed(2));
    let total_commission_usd = 0;

    // Live SafeHaven wallet balance
    let naira_balance = 0;

    if (assistant.safehaven_id) {
      try {
        const liveAccount = await this.safeHavenService
          .accounts()
          .getAccount(assistant.safehaven_id);

        this.safeHavenAuditLog.log({
          user_id: assistantId,
          operation_type: SafeHavenOperationType.ACCOUNT_FETCH,
          request_payload: { accountId: assistant.safehaven_id },
          raw_response: liveAccount as unknown as Record<string, unknown>,
          outcome: 'success',
          reference: assistant.safehaven_id,
        });

        naira_balance = liveAccount.accountBalance ?? 0;
      } catch (err) {
        this.safeHavenAuditLog.log({
          user_id: assistantId,
          operation_type: SafeHavenOperationType.ACCOUNT_FETCH,
          request_payload: { accountId: assistant.safehaven_id },
          outcome: 'failed',
          error_message: err instanceof Error ? err.message : String(err),
          reference: assistant.safehaven_id,
        });
        this.logger.warn(
          `Failed to fetch SafeHaven account for assistant ${assistantId}: ${String(err)}`,
        );
      }
    }

    let usd_equivalent = 0;
    try {
      const ratesSetting = await this.settingsService.getManualRates();
      const usdRate = Number(ratesSetting?.value?.USD) || 1500;
      usd_equivalent = parseFloat((naira_balance / usdRate).toFixed(2));
      total_commission_usd = parseFloat((total_commission_ngn / usdRate).toFixed(4));
    } catch {
      usd_equivalent = parseFloat((naira_balance / 1500).toFixed(2));
      total_commission_usd = parseFloat((total_commission_ngn / 1500).toFixed(4));
    }

    return {
      firstname: assistant.firstname,
      lastname: assistant.lastname,
      is_online: assistant.is_online ?? false,
      naira_balance,
      usd_equivalent,
      account: assistant.account_number
        ? {
            account_number: assistant.account_number,
            bank_name: assistant.bank ?? 'Safe Haven MFB',
          }
        : null,
      totp_enabled: assistant.totp_enabled,
      total_processed_usd,
      total_processed_ngn,
      total_commission_usd,
      total_commission_ngn,
      notification_preferences: assistant.notification_preferences ?? {
        push_enabled: true,
        email_enabled: true,
        product_updates: true,
        transaction_alerts: true,
      },
    };
  }

  async toggleOnlineStatus(assistantId: string, is_online: boolean): Promise<{ is_online: boolean }> {
    const assistant = await this.assistantModel.findByIdAndUpdate(
      assistantId,
      { $set: { is_online } },
      { new: true },
    );
    if (!assistant) throw new NotFoundException('Assistant not found');

    // Ephemeral socket event — no DB persistence, no email
    this.notificationService.emitSocketEvent(assistantId, 'status_changed', {
      is_online,
      message: is_online
        ? 'You are now online and can take payment requests.'
        : 'You are now offline. You will not receive new requests.',
    });

    return { is_online: assistant.is_online };
  }

  async updateNotificationPreferences(
    assistantId: string,
    dto: Partial<{ push_enabled: boolean; email_enabled: boolean; product_updates: boolean; transaction_alerts: boolean }>,
  ) {
    const update: Record<string, boolean> = {};
    for (const [key, val] of Object.entries(dto)) {
      if (val !== undefined) {
        update[`notification_preferences.${key}`] = val;
      }
    }

    const assistant = await this.assistantModel.findByIdAndUpdate(
      assistantId,
      { $set: update },
      { new: true, select: 'notification_preferences' },
    );

    if (!assistant) throw new NotFoundException('Assistant not found');
    return assistant.notification_preferences;
  }

  // ─── Transactions ──────────────────────────────────────────────────────────

  async getRecentTransactions(assistantId: string) {
    return this.transactionModel
      .find({ user_id: assistantId })
      .sort({ created_at: -1 })
      .limit(10);
  }

  // ─── Banks ────────────────────────────────────────────────────────────────

  /** SafeHaven's banks, each with `logo_url` (see TransfersService.getBanks). */
  async getBanks() {
    const banks = await this.safeHavenService.transfers().getBanks();
    return banks.map((bank) => ({ ...bank, logo_url: logoFor(bank) }));
  }

  // ─── Resolve Account ──────────────────────────────────────────────────────

  async resolveAccount(dto: ResolveAccountDto) {
    const [response, banks] = await Promise.all([
      this.safeHavenService.transfers().nameEnquiry({
        bankCode: dto.bank_code,
        accountNumber: dto.account_number,
      }),
      this.safeHavenService.transfers().getBanks(),
    ]);

    const bank = banks.find(
      (b) => b.bankCode === dto.bank_code || b.code === dto.bank_code,
    );

    return {
      name: response.accountName,
      account_number: response.accountNumber,
      bank_name: bank?.name ?? 'External Bank',
      session_id: response.sessionId,
    };
  }

  // ─── Initiate Withdrawal ──────────────────────────────────────────────────

  async initiateWithdrawal(
    assistantId: string,
    dto: InitiateWithdrawalDto,
    idempotencyKey?: string,
  ) {
    const assistant = await this.assistantModel.findById(assistantId);
    if (!assistant) throw new NotFoundException('Assistant not found');

    if (!assistant.safehaven_id || !assistant.account_number) {
      throw new BadRequestException(
        'Your virtual account is not yet provisioned. Please contact support.',
      );
    }

    if (dto.amount < 100) {
      throw new BadRequestException('Minimum withdrawal amount is ₦100.');
    }

    // Live SafeHaven balance check
    const liveAccount = await this.safeHavenService
      .accounts()
      .getAccount(assistant.safehaven_id);
    const liveBalanceNaira = liveAccount.accountBalance ?? 0;

    if (liveBalanceNaira < dto.amount) {
      throw new CustomException(
        'Insufficient balance for this withdrawal.',
        400,
        ErrorCodes.INSUFFICIENT_FUNDS,
      );
    }

    const amountKobo = nairaToKobo(dto.amount);
    const reference = `ASST-WD-${ulid()}`;
    const hashedIdempotencyKey = idempotencyKey
      ? createHash('sha256').update(idempotencyKey).digest('hex')
      : undefined;

    let pendingTx: TransactionDocument;
    try {
      pendingTx = await this.transactionModel.create({
        user_id: assistantId,
        amount: amountKobo,
        fee: {
          bridgepay_fee: 0,
          vat: 0,
          safehaven_fee: 0,
          safehaven_vat: 0,
          safehaven_stamp_duty: 0,
          total_bridgepay: 0,
        },
        currency_code: 'NGN',
        description: dto.narration || 'Withdrawal',
        reference,
        type: TransactionType.COMMISSION_WITHDRAWAL,
        mode: TransactionMode.DEBIT,
        status: TransactionStatus.PENDING,
        idempotency_key: hashedIdempotencyKey,
        meta: {
          amount_naira: dto.amount,
          recipient_account_number: dto.account_number,
          recipient_name: dto.recipient_name,
          bank_code: dto.bank_code,
          bank_name: dto.bank_name,
          session_id: dto.session_id,
          debit_account_number: assistant.account_number,
        },
      });
    } catch (err) {
      const isMongoDuplicate =
        typeof err === 'object' &&
        err !== null &&
        'code' in err &&
        (err as { code: unknown }).code === 11000;

      if (isMongoDuplicate && hashedIdempotencyKey) {
        const existing = await this.transactionModel
          .findOne({ user_id: assistantId, idempotency_key: hashedIdempotencyKey })
          .select('+idempotency_key');
        if (existing) return this.formatSummary(existing);
      }
      throw err;
    }

    this.logger.log(
      `Withdrawal initiated: ref=${reference}, assistant=${assistantId}, amount=₦${dto.amount}`,
    );

    return this.formatSummary(pendingTx);
  }

  // ─── Confirm Withdrawal ───────────────────────────────────────────────────

  async confirmWithdrawal(
    assistantId: string,
    transactionId: string,
    dto: ConfirmWithdrawalDto,
  ) {
    // Atomic PENDING → PROCESSING lock
    const pendingTx = await this.transactionModel.findOneAndUpdate(
      { _id: transactionId, user_id: assistantId, status: TransactionStatus.PENDING },
      { $set: { status: TransactionStatus.PROCESSING } },
      { new: true },
    );

    if (!pendingTx) {
      const existing = await this.transactionModel.findOne({
        _id: transactionId,
        user_id: assistantId,
      });

      if (!existing) throw new NotFoundException('Withdrawal not found');
      if (existing.status === TransactionStatus.COMPLETED) return existing;
      if (existing.status === TransactionStatus.PROCESSING) {
        throw new CustomException(
          'This withdrawal is being processed. Please wait.',
          409,
          ErrorCodes.IDEMPOTENCY_CONFLICT,
        );
      }
      throw new CustomException(
        `Cannot confirm — status: ${existing.status}`,
        400,
        ErrorCodes.INVALID_TRANSACTION,
      );
    }

    // Verify PIN — release lock back to PENDING on failure so the user can retry
    let assistant: AssistantDocument | null;
    try {
      assistant = await this.assistantModel
        .findById(assistantId)
        .select('+transaction_pin');

      if (!assistant) throw new NotFoundException('Assistant not found');

      if (!assistant.transaction_pin) {
        throw new CustomException(
          'Transaction PIN is not set. Please create a PIN first.',
          400,
          ErrorCodes.PIN_REQUIRED,
        );
      }

      const pinMatch = await bcrypt.compare(dto.pin, assistant.transaction_pin);
      if (!pinMatch) {
        throw new AuthException('Incorrect transaction PIN', ErrorCodes.INVALID_CREDENTIALS);
      }
    } catch (err) {
      await this.transactionModel.findByIdAndUpdate(pendingTx._id, {
        $set: { status: TransactionStatus.PENDING },
      });
      throw err;
    }

    // Fresh name enquiry — session_id from initiate can expire
    let freshSessionId: string;
    try {
      const freshEnquiry = await this.safeHavenService.transfers().nameEnquiry({
        bankCode: pendingTx.meta.bank_code as string,
        accountNumber: pendingTx.meta.recipient_account_number as string,
      });
      this.safeHavenAuditLog.log({
        user_id: assistantId,
        operation_type: SafeHavenOperationType.NAME_ENQUIRY,
        request_payload: {
          bankCode: pendingTx.meta.bank_code,
          accountNumber: pendingTx.meta.recipient_account_number,
        },
        raw_response: freshEnquiry as unknown as Record<string, unknown>,
        outcome: 'success',
        reference: freshEnquiry.sessionId ?? null,
      });
      freshSessionId = freshEnquiry.sessionId;
    } catch (err) {
      await this.transactionModel.findByIdAndUpdate(pendingTx._id, {
        $set: { status: TransactionStatus.FAILED, meta: { ...pendingTx.meta, error: String(err) } },
      });
      throw new CustomException(
        'Failed to verify recipient account. Please try again.',
        400,
        ErrorCodes.PROVIDER_ERROR,
      );
    }

    // Execute SafeHaven transfer from assistant's sub-account
    const transferPayload = {
      nameEnquiryReference: freshSessionId,
      debitAccountNumber: pendingTx.meta.debit_account_number as string,
      beneficiaryAccountNumber: pendingTx.meta.recipient_account_number as string,
      beneficiaryAccountName: pendingTx.meta.recipient_name as string,
      beneficiaryBankCode: pendingTx.meta.bank_code as string,
      amount: pendingTx.meta.amount_naira as number,
      narration: pendingTx.description || 'BridgePay Withdrawal',
      paymentReference: pendingTx.reference,
      saveBeneficiary: false,
    };

    try {
      const safeHavenResponse = await this.safeHavenService
        .transfers()
        .transfer(transferPayload);

      this.safeHavenAuditLog.log({
        user_id: assistantId,
        operation_type: SafeHavenOperationType.TRANSFER,
        request_payload: transferPayload as unknown as Record<string, unknown>,
        raw_response: safeHavenResponse as unknown as Record<string, unknown>,
        outcome: safeHavenResponse.status === 'Failed' ? 'failed' : 'success',
        reference: pendingTx.reference,
      });

      if (safeHavenResponse.status === 'Failed') {
        throw new CustomException(
          safeHavenResponse.message || 'Transfer rejected by provider',
          400,
          ErrorCodes.PROVIDER_ERROR,
        );
      }

      pendingTx.status = TransactionStatus.COMPLETED;
      pendingTx.safehaven_request = transferPayload as unknown as Record<string, unknown>;
      pendingTx.safehaven_response = safeHavenResponse as unknown as Record<string, unknown>;
      await pendingTx.save();

      this.logger.log(
        `Withdrawal completed: ref=${pendingTx.reference}, assistant=${assistantId}, amount=₦${pendingTx.meta.amount_naira}`,
      );

      return pendingTx;
    } catch (error) {
      pendingTx.status = TransactionStatus.FAILED;
      pendingTx.meta = {
        ...pendingTx.meta,
        error: error instanceof Error ? error.message : String(error),
      };
      await pendingTx.save();

      this.logger.error(
        `Withdrawal failed: ref=${pendingTx.reference}, error=${error instanceof Error ? error.message : String(error)}`,
      );

      throw error;
    }
  }

  // ─── Cards ────────────────────────────────────────────────────────────────

  async getCards(assistantId: string) {
    return this.assistantCardModel
      .find({ assistant_id: assistantId })
      .sort({ created_at: -1 })
      .lean();
  }

  async addCard(assistantId: string, dto: AddCardDto) {
    const count = await this.assistantCardModel.countDocuments({ assistant_id: assistantId });
    if (count >= 5) {
      throw new BadRequestException('You can save a maximum of 5 cards.');
    }

    const card = await this.assistantCardModel.create({
      assistant_id: assistantId,
      first_6: dto.first_6,
      last_4: dto.last_4,
      cardholder_name: dto.cardholder_name.toUpperCase(),
      expiry_month: dto.expiry_month,
      expiry_year: dto.expiry_year,
      card_brand: dto.card_brand,
      card_type: dto.card_type,
      bank_name: dto.bank_name,
      nickname: dto.nickname,
    });

    return card;
  }

  async removeCard(assistantId: string, cardId: string) {
    const card = await this.assistantCardModel.findOneAndDelete({
      _id: cardId,
      assistant_id: assistantId,
    });

    if (!card) throw new NotFoundException('Card not found');
    return null;
  }

  // ─── Commissions ──────────────────────────────────────────────────────────

  async getCommissions(assistantId: string, query: CommissionsQueryDto) {
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    const skip = (page - 1) * limit;

    const baseFilter: Record<string, unknown> = {
      user_id: assistantId,
      type: { $in: [TransactionType.PAYMENT_REQUEST_COMMISSION, TransactionType.COMMISSION_WITHDRAWAL] },
    };
    if (query.status) {
      baseFilter.status = query.status;
    }

    const [docs, totalDocs, statsAgg, assistant] = await Promise.all([
      this.transactionModel
        .find(baseFilter)
        .sort({ created_at: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      this.transactionModel.countDocuments(baseFilter),
      this.transactionModel.aggregate([
        {
          $match: {
            user_id: assistantId,
            status: TransactionStatus.COMPLETED,
          },
        },
        {
          $group: {
            _id: null,
            total_earned_kobo: {
              $sum: {
                $cond: [
                  { $eq: ['$type', TransactionType.PAYMENT_REQUEST_COMMISSION] },
                  '$amount',
                  0,
                ],
              },
            },
            total_withdrawn_kobo: {
              $sum: {
                $cond: [
                  { $eq: ['$type', TransactionType.COMMISSION_WITHDRAWAL] },
                  '$amount',
                  0,
                ],
              },
            },
          },
        },
      ]),
      this.assistantModel.findById(assistantId).lean(),
    ]);

    type StatsRow = { total_earned_kobo?: number; total_withdrawn_kobo?: number };
    const row = (statsAgg[0] ?? {}) as StatsRow;

    let balance_kobo = 0;
    if (assistant?.safehaven_id) {
      try {
        const liveAccount = await this.safeHavenService
          .accounts()
          .getAccount(assistant.safehaven_id);
        balance_kobo = nairaToKobo(liveAccount.accountBalance ?? 0);
      } catch {
        this.logger.warn(`Could not fetch live balance for assistant=${assistantId}`);
      }
    }

    const totalPages = Math.ceil(totalDocs / limit);

    return {
      stats: {
        total_earned_kobo: row.total_earned_kobo ?? 0,
        total_withdrawn_kobo: row.total_withdrawn_kobo ?? 0,
        balance_kobo,
      },
      payout_account: assistant?.payout_account ?? null,
      docs,
      totalDocs,
      page,
      limit,
      totalPages,
      hasNextPage: page < totalPages,
      hasPrevPage: page > 1,
    };
  }

  // ─── Payout Account ────────────────────────────────────────────────────────

  async getPayoutAccount(assistantId: string) {
    const assistant = await this.assistantModel
      .findById(assistantId)
      .select('payout_account')
      .lean();
    if (!assistant) throw new NotFoundException('Assistant not found');
    return assistant.payout_account ?? null;
  }

  async savePayoutAccount(assistantId: string, dto: SavePayoutAccountDto) {
    const assistant = await this.assistantModel.findByIdAndUpdate(
      assistantId,
      {
        $set: {
          payout_account: {
            account_number: dto.account_number,
            account_name: dto.account_name,
            bank_name: dto.bank_name,
            bank_code: dto.bank_code,
          },
        },
      },
      { new: true },
    );
    if (!assistant) throw new NotFoundException('Assistant not found');
    return assistant.payout_account;
  }

  async deletePayoutAccount(assistantId: string) {
    await this.assistantModel.findByIdAndUpdate(assistantId, {
      $set: { payout_account: null },
    });
    return null;
  }

  // ─── Commission Withdrawal ─────────────────────────────────────────────────

  async initiateCommissionWithdrawal(
    assistantId: string,
    dto: InitiateCommissionWithdrawalDto,
    idempotencyKey?: string,
  ) {
    const assistant = await this.assistantModel.findById(assistantId);
    if (!assistant) throw new NotFoundException('Assistant not found');

    if (!assistant.payout_account) {
      throw new BadRequestException(
        'No payout account linked. Please add a payout account first.',
      );
    }

    if (!assistant.safehaven_id || !assistant.account_number) {
      throw new BadRequestException(
        'Your virtual account is not yet provisioned. Please contact support.',
      );
    }

    const liveAccount = await this.safeHavenService
      .accounts()
      .getAccount(assistant.safehaven_id);
    const liveBalanceNaira = liveAccount.accountBalance ?? 0;

    if (liveBalanceNaira < dto.amount) {
      throw new CustomException(
        'Insufficient balance for this withdrawal.',
        400,
        ErrorCodes.INSUFFICIENT_FUNDS,
      );
    }

    // Fresh name enquiry to get a valid session_id for the transfer
    const enquiry = await this.safeHavenService.transfers().nameEnquiry({
      bankCode: assistant.payout_account.bank_code,
      accountNumber: assistant.payout_account.account_number,
    });

    const amountKobo = nairaToKobo(dto.amount);
    const reference = `ASST-CWD-${ulid()}`;
    const hashedIdempotencyKey = idempotencyKey
      ? createHash('sha256').update(idempotencyKey).digest('hex')
      : undefined;

    let pendingTx: TransactionDocument;
    try {
      pendingTx = await this.transactionModel.create({
        user_id: assistantId,
        amount: amountKobo,
        fee: { bridgepay_fee: 0, vat: 0, safehaven_fee: 0, safehaven_vat: 0, safehaven_stamp_duty: 0, total_bridgepay: 0 },
        currency_code: 'NGN',
        description: 'Commission Withdrawal',
        reference,
        type: TransactionType.COMMISSION_WITHDRAWAL,
        mode: TransactionMode.DEBIT,
        status: TransactionStatus.PENDING,
        idempotency_key: hashedIdempotencyKey,
        meta: {
          amount_naira: dto.amount,
          recipient_account_number: assistant.payout_account.account_number,
          recipient_name: assistant.payout_account.account_name,
          bank_code: assistant.payout_account.bank_code,
          bank_name: assistant.payout_account.bank_name,
          session_id: enquiry.sessionId,
          debit_account_number: assistant.account_number,
        },
      });
    } catch (err) {
      const isMongoDuplicate =
        typeof err === 'object' && err !== null && 'code' in err &&
        (err as { code: unknown }).code === 11000;

      if (isMongoDuplicate && hashedIdempotencyKey) {
        const existing = await this.transactionModel
          .findOne({ user_id: assistantId, idempotency_key: hashedIdempotencyKey })
          .select('+idempotency_key');
        if (existing) return this.formatCommissionWithdrawalSummary(existing, assistant.payout_account);
      }
      throw err;
    }

    this.logger.log(
      `Commission withdrawal initiated: ref=${reference}, assistant=${assistantId}, amount=₦${dto.amount}`,
    );

    return this.formatCommissionWithdrawalSummary(pendingTx, assistant.payout_account);
  }

  async confirmCommissionWithdrawal(
    assistantId: string,
    transactionId: string,
    dto: ConfirmWithdrawalDto,
  ) {
    // Atomic PENDING → PROCESSING lock to prevent double-execution
    const pendingTx = await this.transactionModel.findOneAndUpdate(
      { _id: transactionId, user_id: assistantId, status: TransactionStatus.PENDING },
      { $set: { status: TransactionStatus.PROCESSING } },
      { new: true },
    );

    if (!pendingTx) {
      const existing = await this.transactionModel.findOne({
        _id: transactionId,
        user_id: assistantId,
      });
      if (!existing) throw new NotFoundException('Withdrawal not found');
      if (existing.status === TransactionStatus.COMPLETED) return existing;
      if (existing.status === TransactionStatus.PROCESSING) {
        throw new CustomException(
          'This withdrawal is being processed. Please wait.',
          409,
          ErrorCodes.IDEMPOTENCY_CONFLICT,
        );
      }
      throw new CustomException(
        `Cannot confirm — status: ${existing.status}`,
        400,
        ErrorCodes.INVALID_TRANSACTION,
      );
    }

    // Verify PIN — release lock on failure so the user can retry
    let assistant: AssistantDocument | null;
    try {
      assistant = await this.assistantModel.findById(assistantId).select('+transaction_pin');
      if (!assistant) throw new NotFoundException('Assistant not found');

      if (!assistant.transaction_pin) {
        throw new CustomException(
          'Transaction PIN is not set. Please create a PIN first.',
          400,
          ErrorCodes.PIN_REQUIRED,
        );
      }

      const pinMatch = await bcrypt.compare(dto.pin, assistant.transaction_pin);
      if (!pinMatch) {
        throw new AuthException('Incorrect transaction PIN', ErrorCodes.INVALID_CREDENTIALS);
      }
    } catch (err) {
      await this.transactionModel.findByIdAndUpdate(pendingTx._id, {
        $set: { status: TransactionStatus.PENDING },
      });
      throw err;
    }

    // Fresh name enquiry — session_id from initiate can expire
    let freshSessionId: string;
    try {
      const freshEnquiry = await this.safeHavenService.transfers().nameEnquiry({
        bankCode: pendingTx.meta.bank_code as string,
        accountNumber: pendingTx.meta.recipient_account_number as string,
      });
      this.safeHavenAuditLog.log({
        user_id: assistantId,
        operation_type: SafeHavenOperationType.NAME_ENQUIRY,
        request_payload: { bankCode: pendingTx.meta.bank_code, accountNumber: pendingTx.meta.recipient_account_number },
        raw_response: freshEnquiry as unknown as Record<string, unknown>,
        outcome: 'success',
        reference: freshEnquiry.sessionId ?? null,
      });
      freshSessionId = freshEnquiry.sessionId;
    } catch (err) {
      await this.transactionModel.findByIdAndUpdate(pendingTx._id, {
        $set: { status: TransactionStatus.FAILED, meta: { ...pendingTx.meta, error: String(err) } },
      });
      throw new CustomException(
        'Failed to verify recipient account. Please try again.',
        400,
        ErrorCodes.PROVIDER_ERROR,
      );
    }

    const transferPayload = {
      nameEnquiryReference: freshSessionId,
      debitAccountNumber: pendingTx.meta.debit_account_number as string,
      beneficiaryAccountNumber: pendingTx.meta.recipient_account_number as string,
      beneficiaryAccountName: pendingTx.meta.recipient_name as string,
      beneficiaryBankCode: pendingTx.meta.bank_code as string,
      amount: pendingTx.meta.amount_naira as number,
      narration: 'BridgePay Commission Withdrawal',
      paymentReference: pendingTx.reference,
      saveBeneficiary: false,
    };

    try {
      const safeHavenResponse = await this.safeHavenService.transfers().transfer(transferPayload);

      this.safeHavenAuditLog.log({
        user_id: assistantId,
        operation_type: SafeHavenOperationType.TRANSFER,
        request_payload: transferPayload as unknown as Record<string, unknown>,
        raw_response: safeHavenResponse as unknown as Record<string, unknown>,
        outcome: safeHavenResponse.status === 'Failed' ? 'failed' : 'success',
        reference: pendingTx.reference,
      });

      if (safeHavenResponse.status === 'Failed') {
        throw new CustomException(
          safeHavenResponse.message || 'Transfer rejected by provider',
          400,
          ErrorCodes.PROVIDER_ERROR,
        );
      }

      pendingTx.status = TransactionStatus.COMPLETED;
      pendingTx.safehaven_request = transferPayload as unknown as Record<string, unknown>;
      pendingTx.safehaven_response = safeHavenResponse as unknown as Record<string, unknown>;
      await pendingTx.save();

      this.logger.log(
        `Commission withdrawal completed: ref=${pendingTx.reference}, assistant=${assistantId}, amount=₦${pendingTx.meta.amount_naira}`,
      );

      return pendingTx;
    } catch (error) {
      pendingTx.status = TransactionStatus.FAILED;
      pendingTx.meta = { ...pendingTx.meta, error: error instanceof Error ? error.message : String(error) };
      await pendingTx.save();
      throw error;
    }
  }

  // ─── Private helpers ──────────────────────────────────────────────────────

  private formatSummary(tx: TransactionDocument) {
    return {
      _id: tx._id.toString(),
      amount: koboToNaira(tx.amount),
      recipient: tx.meta.recipient_name as string,
      bank: tx.meta.bank_name as string,
    };
  }

  private formatCommissionWithdrawalSummary(
    tx: TransactionDocument,
    payoutAccount: { account_number: string; account_name: string; bank_name: string; bank_code: string } | null | undefined,
  ) {
    return {
      transaction_id: tx._id.toString(),
      amount: koboToNaira(tx.amount),
      recipient_name: payoutAccount?.account_name ?? (tx.meta.recipient_name as string),
      bank_name: payoutAccount?.bank_name ?? (tx.meta.bank_name as string),
      account_number: payoutAccount?.account_number ?? (tx.meta.recipient_account_number as string),
    };
  }
}
