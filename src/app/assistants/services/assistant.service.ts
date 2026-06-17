import { createHash } from 'crypto';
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
import { AuthException } from '@common/exceptions/auth.exception';
import { CustomException } from '@common/exceptions/custom.exception';
import { ErrorCodes } from '@common/exceptions/error-codes.enum';
import {
  ResolveAccountDto,
  InitiateWithdrawalDto,
  ConfirmWithdrawalDto,
} from '../dtos/assistant.dto';

@Injectable()
export class AssistantService {
  private readonly logger = new Logger(AssistantService.name);

  constructor(
    @InjectModel(Assistant.name)
    private readonly assistantModel: Model<AssistantDocument>,
    @InjectModel(Transaction.name)
    private readonly transactionModel: Model<TransactionDocument>,
    private readonly safeHavenService: SafeHavenService,
    private readonly safeHavenAuditLog: SafeHavenAuditLogService,
    private readonly settingsService: SettingsService,
  ) {}

  // ─── Dashboard ─────────────────────────────────────────────────────────────

  async getDashboard(assistantId: string) {
    const assistant = await this.assistantModel.findById(assistantId);
    if (!assistant) throw new NotFoundException('Assistant not found');

    let nairaBalance = 0;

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

        nairaBalance = liveAccount.accountBalance ?? 0;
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

    let usdEquivalent = 0;
    try {
      const ratesSetting = await this.settingsService.getManualRates();
      const usdRate = Number(ratesSetting?.value?.USD) || 1500;
      usdEquivalent = parseFloat((nairaBalance / usdRate).toFixed(2));
    } catch {
      usdEquivalent = parseFloat((nairaBalance / 1500).toFixed(2));
    }

    return {
      firstname: assistant.firstname,
      lastname: assistant.lastname,
      naira_balance: nairaBalance,
      usd_equivalent: usdEquivalent,
      account: assistant.account_number
        ? {
            account_number: assistant.account_number,
            bank_name: assistant.bank ?? 'Safe Haven MFB',
          }
        : null,
    };
  }

  // ─── Transactions ──────────────────────────────────────────────────────────

  async getRecentTransactions(assistantId: string) {
    return this.transactionModel
      .find({ user_id: assistantId })
      .sort({ created_at: -1 })
      .limit(10);
  }

  // ─── Banks ────────────────────────────────────────────────────────────────

  async getBanks() {
    return this.safeHavenService.transfers().getBanks();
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

    const amountKobo = Math.round(dto.amount * 100);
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

  // ─── Private helpers ──────────────────────────────────────────────────────

  private formatSummary(tx: TransactionDocument) {
    return {
      _id: tx._id.toString(),
      amount: tx.amount / 100,
      recipient: tx.meta.recipient_name as string,
      bank: tx.meta.bank_name as string,
    };
  }
}
