import { createHash } from 'crypto';
import { formatKobo, koboToNaira, nairaToKobo } from '@common/utils/money.util';
import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { ConfigService } from '@nestjs/config';
import { Model } from 'mongoose';
import * as bcrypt from 'bcrypt';
import { ulid } from 'ulid';
import { EventEmitter2 } from '@nestjs/event-emitter';
import {
  ReferralEvents,
  ReferralTransactionCompletedPayload,
} from '../../referral/events/referral.events';

import { User, UserDocument } from '../../users/schemas/user.schema';
import { WalletService } from '../../wallets/services/wallet.service';
import { Account, AccountDocument } from '../../auth/schemas/account.schema';
import {
  Transaction,
  TransactionDocument,
  TransactionType,
  TransactionMode,
} from '../../transactions/schemas/transaction.schema';
import { TransactionStatus } from '@common/schemas/status.schema';
import { UsersService } from '../../users/services/users.service';
import { AuthException } from '@common/exceptions/auth.exception';
import { CustomException } from '@common/exceptions/custom.exception';
import { ErrorCodes } from '@common/exceptions/error-codes.enum';
import { SafeHavenService } from '@common/http/safehaven/safehaven.service';
import {
  InitiateTransferDto,
  ConfirmTransferDto,
  ResolveRecipientDto,
} from '../dtos/transfers.dto';
import { NotificationService } from '../../notifications/notification.service';
import { NotificationActivityType } from '../../notifications/schemas/notification.schema';
import {
  SafeHavenAuditLogService,
  SafeHavenOperationType,
} from '../../audit/safehaven-audit-log.service';
import { TierService } from '../../master/kyc/services/tier.service';
import { TierLevel } from '../../master/kyc/schemas/tier.schema';
import { FeeService, FeeBreakdown } from './fee.service';
import { logoFor } from '../../merchants/bank-logos';

@Injectable()
export class TransfersService {
  private readonly logger = new Logger(TransfersService.name);

  constructor(
    @InjectModel(User.name) private readonly userModel: Model<UserDocument>,
    @InjectModel(Account.name)
    private readonly accountModel: Model<AccountDocument>,
    @InjectModel(Transaction.name)
    private readonly transactionModel: Model<TransactionDocument>,
    private readonly walletService: WalletService,
    private readonly usersService: UsersService,
    private readonly safeHavenService: SafeHavenService,
    private readonly notificationService: NotificationService,
    private readonly configService: ConfigService,
    private readonly safeHavenAuditLog: SafeHavenAuditLogService,
    private readonly tierService: TierService,
    private readonly feeService: FeeService,
    private readonly eventEmitter: EventEmitter2,
  ) {}

  // ── Step 0: Bank List ────────────────────────────────────────────────────

  /**
   * SafeHaven's banks, each with `logo_url`: a path on this server
   * (/public/bank-logos/…) or null, the same logos the merchant bank list
   * carries. The apps prefix it with the server origin.
   */
  async getBanks() {
    const banks = await this.safeHavenService.transfers().getBanks();
    return banks.map((bank) => ({ ...bank, logo_url: logoFor(bank) }));
  }

  // ── Step 1: Resolve Recipient ─────────────────────────────────────────────

  async resolveRecipient(dto: ResolveRecipientDto) {
    if (dto.bank_code) {
      // External bank transfer — always goes through SafeHaven NIP
      const [response, banks] = await Promise.all([
        this.safeHavenService.transfers().nameEnquiry({
          bankCode: dto.bank_code,
          accountNumber: dto.identifier,
        }),
        this.safeHavenService.transfers().getBanks(),
      ]);

      const bank = banks.find(
        (b) => b.bankCode === dto.bank_code || b.code === dto.bank_code,
      );

      return {
        user_id: null,
        name: response.accountName,
        username: null,
        account_number: response.accountNumber,
        bank_name: bank?.name ?? 'External Bank',
        bank_code: response.bankCode,
        session_id: response.sessionId,
      };
    }

    // Book transfer — resolve by email or username only
    const user = await this.usersService.findByIdentifier(dto.identifier);
    if (!user) {
      throw new NotFoundException('Recipient not found');
    }

    const account = await this.accountModel.findOne({
      user_id: user._id.toString(),
    });

    return {
      user_id: user._id.toString(),
      name:
        `${user.firstname ?? ''} ${user.lastname ?? ''}`.trim() ||
        'BridgePay User',
      username: user.username ? `@${user.username}` : null,
      account_number: account?.account_number ?? null,
      bank_name: account ? 'BridgePay' : null,
      bank_code: null,
      session_id: null,
    };
  }

  // ── Step 2: Initiate Transfer (PENDING) ───────────────────────────────────

  async initiateTransfer(
    senderId: string,
    dto: InitiateTransferDto,
    idempotencyKey?: string,
  ) {
    let recipient: UserDocument | null = null;
    let type = TransactionType.BOOK_TRANSFER;
    let meta: Record<string, unknown> = { amount_naira: dto.amount };

    if (dto.bank_code) {
      // External (NIP) transfer
      if (!dto.session_id) {
        throw new CustomException(
          'session_id is required for external transfers',
          400,
          ErrorCodes.INVALID_INPUT,
        );
      }
      type = TransactionType.BANK_TRANSFER;

      let recipientName = dto.recipient_name ?? null;
      let bankName = dto.bank_name ?? null;

      if (!recipientName && !bankName) {
        const [enquiry, banks] = await Promise.all([
          this.safeHavenService.transfers().nameEnquiry({
            bankCode: dto.bank_code,
            accountNumber: dto.identifier,
          }),
          this.safeHavenService.transfers().getBanks(),
        ]);
        recipientName = enquiry.accountName;
        const matched = banks.find(
          (b) => b.bankCode === dto.bank_code || b.code === dto.bank_code,
        );
        bankName = matched?.name ?? null;
      } else if (!recipientName) {
        const enquiry = await this.safeHavenService.transfers().nameEnquiry({
          bankCode: dto.bank_code,
          accountNumber: dto.identifier,
        });
        recipientName = enquiry.accountName;
      } else if (!bankName) {
        const banks = await this.safeHavenService.transfers().getBanks();
        const matched = banks.find(
          (b) => b.bankCode === dto.bank_code || b.code === dto.bank_code,
        );
        bankName = matched?.name ?? null;
      }

      meta = {
        ...meta,
        account_number: dto.identifier,
        recipient_name: recipientName,
        bank_code: dto.bank_code,
        bank_name: bankName,
        session_id: dto.session_id,
      };
    } else {
      // Book transfer — resolve by email or username
      recipient = await this.usersService.findByIdentifier(dto.identifier);
      if (!recipient) {
        throw new NotFoundException('Recipient not found');
      }

      const recipientId = recipient._id.toString();

      if (senderId === recipientId) {
        throw new CustomException(
          'You cannot transfer to yourself',
          400,
          ErrorCodes.SELF_TRANSFER,
        );
      }

      const recipientAccount = await this.accountModel.findOne({
        user_id: recipientId,
      });

      if (!recipientAccount?.account_number) {
        throw new CustomException(
          'Recipient does not have a virtual account',
          400,
          ErrorCodes.TRANSFER_FAILED,
        );
      }

      meta = {
        ...meta,
        recipient_name:
          `${recipient.firstname ?? ''} ${recipient.lastname ?? ''}`.trim() ||
          'BridgePay User',
        recipient_username: recipient.username
          ? `@${recipient.username}`
          : null,
        account_number: recipientAccount.account_number,
      };
    }

    const amountInKobo = nairaToKobo(dto.amount);

    const sender = await this.userModel.findById(senderId);
    if (!sender) {
      throw new NotFoundException('Sender not found');
    }

    // 3b. Tier guards — single-tx limit and daily volume
    const [limitCheck, dailyCheck] = await Promise.all([
      this.tierService.checkTransactionLimit(sender.tier, amountInKobo),
      this.tierService.checkDailyVolume(senderId, amountInKobo, sender.tier),
    ]);

    if (!limitCheck.allowed) {
      throw new CustomException(
        limitCheck.reason ??
          'Transaction limit exceeded. Upgrade your KYC tier to continue.',
        403,
        ErrorCodes.TIER_LIMIT_EXCEEDED,
      );
    }

    if (!dailyCheck.allowed) {
      throw new CustomException(
        dailyCheck.reason ??
          'Daily transfer limit exceeded. Upgrade your KYC tier to continue.',
        403,
        ErrorCodes.TIER_LIMIT_EXCEEDED,
      );
    }

    const fees = this.feeService.calculate(
      sender.tier as TierLevel,
      type,
      dto.amount,
    );
    const feeKobo = nairaToKobo(fees.total_bridgepay);

    const senderWallet = await this.walletService.findByUserId(senderId);
    if (!senderWallet || senderWallet.balance < amountInKobo + feeKobo) {
      throw new CustomException(
        'Insufficient funds',
        400,
        ErrorCodes.INSUFFICIENT_FUNDS,
      );
    }

    const reference = `BPT-DR-${ulid()}`;
    const hashedIdempotencyKey = idempotencyKey
      ? createHash('sha256').update(idempotencyKey).digest('hex')
      : undefined;

    const senderAccount = await this.accountModel.findOne({ user_id: senderId });

    meta = {
      ...meta,
      sender_name: `${sender.firstname ?? ''} ${sender.lastname ?? ''}`.trim() || 'BridgePay User',
      sender_account_number: senderAccount?.account_number ?? null,
      sender_bank_name: senderAccount ? 'BridgePay' : null,
    };

    let pendingTx: TransactionDocument;
    try {
      pendingTx = await this.transactionModel.create({
        user_id: senderId,
        amount: amountInKobo,
        fee: fees,
        currency_code: 'NGN',
        description: dto.remark || 'BridgePay Transfer',
        reference,
        type,
        mode: TransactionMode.DEBIT,
        status: TransactionStatus.PENDING,
        idempotency_key: hashedIdempotencyKey,
        recipient_id: recipient ? recipient._id.toString() : null,
        meta,
      });
    } catch (err) {
      // Duplicate idempotency_key — Redis cache miss after TTL expiry or a
      // rare cache-write failure. Return the original transaction so the
      // client gets an identical response and can safely proceed to confirm.
      const isMongoDuplicate =
        typeof err === 'object' &&
        err !== null &&
        'code' in err &&
        (err as { code: unknown }).code === 11000;

      if (isMongoDuplicate && hashedIdempotencyKey) {
        const existing = await this.transactionModel
          .findOne({ user_id: senderId, idempotency_key: hashedIdempotencyKey })
          .select('+idempotency_key');

        if (existing) {
          this.logger.warn(
            `Duplicate idempotency key resolved from DB: sender=${senderId}, ref=${existing.reference}`,
          );
          return this.formatTxResponse(existing);
        }
      }
      throw err;
    }

    this.logger.log(
      `Pending ${type} created: ref=${reference}, sender=${senderId}, recipient=${dto.identifier}, amount=₦${dto.amount}`,
    );

    return this.formatTxResponse(pendingTx);
  }

  // ── Step 3: Confirm Transfer (PIN → Execute) ──────────────────────────────

  async confirmTransfer(
    senderId: string,
    transactionId: string,
    dto: ConfirmTransferDto,
  ): Promise<Record<string, unknown>> {
    // 1. Atomically claim the transaction by transitioning PENDING → PROCESSING.
    // This is the DB-level exclusive lock: only one caller can win this update.
    // Concurrent or duplicate confirm calls will find no PENDING row and take
    // the fallback path below.
    const pendingTx = await this.transactionModel.findOneAndUpdate(
      {
        _id: transactionId,
        user_id: senderId,
        status: TransactionStatus.PENDING,
      },
      { $set: { status: TransactionStatus.PROCESSING } },
      { new: true },
    );

    if (!pendingTx) {
      const existingTx = await this.transactionModel.findOne({
        _id: transactionId,
        user_id: senderId,
      });

      if (!existingTx) {
        throw new NotFoundException('Transfer not found');
      }

      if (existingTx.status === TransactionStatus.COMPLETED) {
        this.logger.log(
          `Transfer already completed (idempotent re-call): ref=${existingTx.reference}`,
        );
        return this.formatTxResponse(existingTx);
      }

      if (existingTx.status === TransactionStatus.PROCESSING) {
        throw new CustomException(
          'This transfer is currently being processed. Please wait and check your transaction history.',
          409,
          ErrorCodes.IDEMPOTENCY_CONFLICT,
        );
      }

      throw new CustomException(
        `Transfer cannot be confirmed — current status: ${existingTx.status}`,
        400,
        ErrorCodes.INVALID_TRANSACTION,
      );
    }

    // 2. Verify PIN — if PIN check fails, release the lock back to PENDING so
    // the user can retry with the correct PIN.
    let sender: UserDocument | null;
    try {
      sender = await this.userModel
        .findById(senderId)
        .select('+transaction_pin');

      if (!sender) {
        throw new NotFoundException('Sender not found');
      }

      if (!sender.transaction_pin) {
        throw new CustomException(
          'Transaction PIN is not set. Please create a PIN first.',
          400,
          ErrorCodes.PIN_REQUIRED,
        );
      }

      const pinMatch = await bcrypt.compare(dto.pin, sender.transaction_pin);
      if (!pinMatch) {
        throw new AuthException(
          'Incorrect transaction PIN',
          ErrorCodes.INVALID_CREDENTIALS,
        );
      }
    } catch (err) {
      await this.transactionModel.findByIdAndUpdate(pendingTx._id, {
        $set: { status: TransactionStatus.PENDING },
      });
      throw err;
    }

    const amount = pendingTx.amount;

    // 4. Calculate BridgePay fee
    const fees = this.feeService.calculate(
      sender.tier as TierLevel,
      pendingTx.type,
      koboToNaira(amount),
    );
    const feeKobo = nairaToKobo(fees.total_bridgepay);
    const totalDebit = amount + feeKobo;

    // 5. Balance sufficiency check — fail fast before any external calls
    const wallet = await this.walletService.findByUserId(senderId);
    if (!wallet || wallet.balance < totalDebit) {
      await this.transactionModel.findByIdAndUpdate(pendingTx._id, {
        $set: { status: TransactionStatus.PENDING },
      });
      throw new CustomException(
        'Insufficient balance to complete this transfer.',
        400,
        ErrorCodes.INSUFFICIENT_FUNDS,
      );
    }

    // 6. Handle by Transfer Type
    if (pendingTx.type === TransactionType.BANK_TRANSFER) {
      return this.confirmBankTransfer(senderId, pendingTx, amount, fees);
    } else {
      return this.confirmBookTransfer(
        senderId,
        sender,
        pendingTx,
        amount,
        fees,
      );
    }
  }

  // ─── External (NIP) Transfer ──────────────────────────────────────────────

  private async confirmBankTransfer(
    senderId: string,
    pendingTx: TransactionDocument,
    amount: number,
    fees: FeeBreakdown,
  ): Promise<Record<string, unknown>> {
    // Step A: Debit sender atomically — amount + BridgePay fee (in kobo)
    const feeKobo = nairaToKobo(fees.total_bridgepay);
    const debitResult = await this.walletService.atomicDebit(
      senderId,
      amount + feeKobo,
    );
    if (!debitResult) {
      throw new CustomException(
        'Insufficient funds',
        400,
        ErrorCodes.INSUFFICIENT_FUNDS,
      );
    }

    try {
      // Step B: Use sender's own subaccount as the debit source
      const senderAccount = await this.accountModel.findOne({
        user_id: senderId,
      });
      if (!senderAccount?.account_number) {
        throw new CustomException(
          'No virtual account found for sender',
          400,
          ErrorCodes.TRANSFER_FAILED,
        );
      }

      // Pre-check the SafeHaven subaccount balance before attempting the NIP.
      // The BridgePay wallet and the SafeHaven subaccount must stay in sync —
      // they diverge when wallet credits are seeded directly (e.g. test/admin)
      // instead of coming through SafeHaven's deposit webhook. If the subaccount
      // is short, SafeHaven will reject with a 400 and the wallet rolls back.
      if (senderAccount.safehaven_id) {
        try {
          const shAccount = await this.safeHavenService
            .accounts()
            .getAccount(senderAccount.safehaven_id);
          this.safeHavenAuditLog.log({
            user_id: senderId,
            operation_type: SafeHavenOperationType.ACCOUNT_FETCH,
            request_payload: { accountId: senderAccount.safehaven_id },
            raw_response: shAccount as unknown as Record<string, unknown>,
            outcome: 'success',
            reference: senderAccount.safehaven_id,
          });
          const shBalanceKobo = nairaToKobo(shAccount.accountBalance ?? 0);
          if (shBalanceKobo < amount) {
            throw new CustomException(
              'Your virtual account balance at SafeHaven is insufficient for this transfer. ' +
                'Please fund your account via your virtual account number and try again.',
              400,
              ErrorCodes.INSUFFICIENT_FUNDS,
            );
          }
        } catch (err) {
          // If it's our own exception, re-throw. For SafeHaven API errors
          // (e.g. network issues fetching balance), log and proceed — we'll
          // let SafeHaven itself reject the transfer if the balance is truly short.
          if (err instanceof CustomException) throw err;
          this.safeHavenAuditLog.log({
            user_id: senderId,
            operation_type: SafeHavenOperationType.ACCOUNT_FETCH,
            request_payload: { accountId: senderAccount.safehaven_id },
            outcome: 'failed',
            error_message: err instanceof Error ? err.message : String(err),
            reference: senderAccount.safehaven_id,
          });
          this.logger.warn(
            `Could not pre-check SafeHaven subaccount balance for ${senderAccount.safehaven_id}: ${err instanceof Error ? err.message : String(err)}`,
          );
        }
      }

      // Always do a fresh name enquiry here — the session_id stored during
      // initiateTransfer (sourced from the frontend's resolveRecipient call)
      // can expire at SafeHaven before confirmTransfer is called, causing a
      // 400 "Invalid reference" rejection that silently rolls back the wallet.
      const freshEnquiry = await this.safeHavenService.transfers().nameEnquiry({
        bankCode: pendingTx.meta.bank_code as string,
        accountNumber: (pendingTx.meta.account_number ?? pendingTx.meta.recipient_account_number) as string,
      });
      this.safeHavenAuditLog.log({
        user_id: senderId,
        operation_type: SafeHavenOperationType.NAME_ENQUIRY,
        request_payload: {
          bankCode: pendingTx.meta.bank_code,
          accountNumber: pendingTx.meta.recipient_account_number,
        },
        raw_response: freshEnquiry as unknown as Record<string, unknown>,
        outcome: 'success',
        reference: freshEnquiry.sessionId ?? null,
      });

      const transferPayload = {
        nameEnquiryReference: freshEnquiry.sessionId,
        debitAccountNumber: senderAccount.account_number,
        beneficiaryAccountNumber: (pendingTx.meta.account_number ?? pendingTx.meta.recipient_account_number) as string,
        beneficiaryAccountName: freshEnquiry.accountName,
        beneficiaryBankCode: pendingTx.meta.bank_code as string,
        amount: pendingTx.meta.amount_naira as number,
        narration: pendingTx.description || 'BridgePay Transfer',
        paymentReference: pendingTx.reference,
        saveBeneficiary: false,
      };
      const safeHavenResponse = await this.safeHavenService
        .transfers()
        .transfer(transferPayload);
      this.safeHavenAuditLog.log({
        user_id: senderId,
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

      // Step C: Mark COMPLETED immediately after SafeHaven accepts the transfer.
      // SafeHaven's accountBalance is the authoritative source of funds; we do
      // not wait for the account.debit webhook. When the webhook arrives it will
      // find a COMPLETED transaction and become a no-op.
      pendingTx.status = TransactionStatus.COMPLETED;

      const shResp = safeHavenResponse as unknown as Record<string, unknown>;
      const shFeesNaira = (shResp.fees as number) ?? 0;
      const shVatNaira = (shResp.vat as number) ?? 0;
      const shStampDutyNaira = (shResp.stampDuty as number) ?? 0;
      // Convert each component to kobo before summing — float naira sums
      // (e.g. 10.75 + 0.81) can drift before rounding.
      const shTotalChargesKobo =
        nairaToKobo(shFeesNaira) +
        nairaToKobo(shVatNaira) +
        nairaToKobo(shStampDutyNaira);

      let finalBalanceKobo = debitResult.balance;
      if (shTotalChargesKobo > 0) {
        const updatedWallet = await this.walletService.forceDebit(
          senderId,
          shTotalChargesKobo,
        );
        if (updatedWallet) {
          finalBalanceKobo = updatedWallet.balance;
          this.notificationService.emitBalanceUpdate(senderId, finalBalanceKobo);
        }
      }

      pendingTx.balance = finalBalanceKobo;
      pendingTx.fee = {
        ...fees,
        safehaven_fee: shFeesNaira,
        safehaven_vat: shVatNaira,
        safehaven_stamp_duty: shStampDutyNaira,
      };
      pendingTx.safehaven_request = transferPayload as unknown as Record<
        string,
        unknown
      >;
      pendingTx.safehaven_response = shResp;
      await pendingTx.save();

      this.logger.log(
        `External transfer accepted by SafeHaven (COMPLETED): ref=${pendingTx.reference}, provider_status=${safeHavenResponse.status}, bp_fee=₦${fees.total_bridgepay}`,
      );

      this.eventEmitter.emit(ReferralEvents.TRANSACTION_COMPLETED, {
        user_id: senderId,
        transaction_id: pendingTx._id.toString(),
        bridgepay_fee_naira: fees.total_bridgepay,
        amount_kobo: amount,
      } satisfies ReferralTransactionCompletedPayload);

      // Step D: Sweep the BridgePay fee to the master revenue account
      if (fees.total_bridgepay > 0) {
        this.executeFeeSweep(
          senderId,
          senderAccount.account_number,
          fees.total_bridgepay,
          pendingTx.reference,
        ).catch((err) =>
          this.logger.error(
            `Critical: Fee sweep failed for ref=${pendingTx.reference}: ${err instanceof Error ? err.message : String(err)}`,
          ),
        );
      }

      await this.notificationService.enqueueNotification({
        receiver_id: senderId,
        activity_type: NotificationActivityType.TRANSFER,
        title: 'Transfer Successful',
        message: `Your transfer of ₦${pendingTx.meta.amount_naira} to ${pendingTx.meta.recipient_name} was successful.`,
        reference_id: pendingTx._id.toString(),
        reference_type: 'transaction',
        metadata: {
          balance: `₦${formatKobo(pendingTx.balance)}`,
        },
      });

      // Immediate balance update for sender
      this.notificationService.emitBalanceUpdate(senderId, pendingTx.balance);

      return this.formatTxResponse(pendingTx);
    } catch (error) {
      // Re-credit the full debited amount (transfer + fee)
      const feeKobo = nairaToKobo(fees.total_bridgepay);
      await this.walletService.atomicCredit(senderId, amount + feeKobo);
      this.logger.error(
        `External transfer failed, sender re-credited: ref=${pendingTx.reference}, error=${error instanceof Error ? error.message : String(error)}`,
      );

      pendingTx.status = TransactionStatus.FAILED;
      pendingTx.meta = {
        ...pendingTx.meta,
        error: error instanceof Error ? error.message : String(error),
      };
      await pendingTx.save();

      await this.notificationService.enqueueNotification({
        receiver_id: senderId,
        activity_type: NotificationActivityType.TRANSFER,
        title: 'Transfer Failed',
        message: `Your transfer of ₦${pendingTx.meta.amount_naira} to ${pendingTx.meta.recipient_name} failed. Your wallet has been re-credited.`,
        reference_id: pendingTx._id.toString(),
        reference_type: 'transaction',
      });

      throw error;
    }
  }

  /**
   * Move the BridgePay fee from the user's virtual account to the central revenue account.
   */
  private async executeFeeSweep(
    senderId: string,
    senderAccountNumber: string,
    feeNaira: number,
    originalRef: string,
  ): Promise<void> {
    const revenueAccount =
      this.configService.get<string>('SAFEHAVEN_REVENUE_ACCOUNT') ||
      this.configService.get<string>('SAFEHAVEN_DEBIT_ACCOUNT');
    const bankCode =
      this.configService.get<string>('SAFEHAVEN_BANK_CODE') || '999240';

    if (!revenueAccount) {
      throw new Error(
        'Neither SAFEHAVEN_REVENUE_ACCOUNT nor SAFEHAVEN_DEBIT_ACCOUNT is configured',
      );
    }

    const reference = `BPT-SWP-${originalRef}`;

    try {
      // 1. Resolve master account to get session ID
      const enquiry = await this.safeHavenService.transfers().nameEnquiry({
        bankCode,
        accountNumber: revenueAccount,
      });

      // 2. Transfer from user sub-account to revenue account
      const response = await this.safeHavenService.transfers().transfer({
        nameEnquiryReference: enquiry.sessionId,
        debitAccountNumber: senderAccountNumber,
        beneficiaryAccountNumber: revenueAccount,
        beneficiaryAccountName: enquiry.accountName,
        beneficiaryBankCode: bankCode,
        amount: feeNaira,
        narration: `BridgePay Fee Sweep: ${originalRef}`,
        paymentReference: reference,
        saveBeneficiary: false,
      });

      this.safeHavenAuditLog.log({
        user_id: senderId,
        operation_type: SafeHavenOperationType.TRANSFER,
        request_payload: {
          amount: feeNaira,
          debit: senderAccountNumber,
          credit: revenueAccount,
        },
        raw_response: response as unknown as Record<string, unknown>,
        outcome: response.status === 'Failed' ? 'failed' : 'success',
        reference,
      });

      if (response.status !== 'Failed') {
        this.logger.log(
          `Fee sweep successful: ref=${reference}, amount=₦${feeNaira}`,
        );
      }
    } catch (err) {
      this.logger.error(
        `Fee sweep failed for ${originalRef}: ${err instanceof Error ? err.message : String(err)}`,
      );
      throw err;
    }
  }

  // ─── Response formatter ───────────────────────────────────────────────────

  private formatTxResponse(
    tx: TransactionDocument | Record<string, unknown>,
  ): Record<string, unknown> {
    const obj =
      'toObject' in tx &&
      typeof (tx as TransactionDocument).toObject === 'function'
        ? ((tx as TransactionDocument).toObject() as Record<string, unknown>)
        : (tx as Record<string, unknown>);

    const amountKobo = obj.amount as number;
    const balanceKobo = obj.balance as number | null | undefined;
    const fee = (obj.fee ?? {}) as Record<string, unknown>;
    const totalBridgepayFee = (fee.total_bridgepay as number) ?? 0;

    return {
      ...obj,
      amount: koboToNaira(amountKobo),
      balance:
        balanceKobo != null && balanceKobo !== undefined
          ? koboToNaira(balanceKobo)
          : null,
      total_deductible: koboToNaira(amountKobo) + totalBridgepayFee,
    };
  }

  // ─── Book Transfer (SafeHaven intra-bank NIP under the hood) ─────────────

  private async confirmBookTransfer(
    senderId: string,
    sender: UserDocument,
    pendingTx: TransactionDocument,
    amount: number,
    fees: FeeBreakdown,
  ): Promise<Record<string, unknown>> {
    const recipientId = pendingTx.recipient_id;
    if (!recipientId) {
      throw new CustomException(
        'Transfer recipient is missing — cannot process book transfer',
        400,
        ErrorCodes.INVALID_TRANSACTION,
      );
    }

    const recipientAccountNumber = (pendingTx.meta.account_number ?? pendingTx.meta.recipient_account_number) as string | null;

    const senderAccount = await this.accountModel.findOne({
      user_id: senderId,
    });

    if (!senderAccount?.account_number || !recipientAccountNumber) {
      throw new CustomException(
        'Both sender and recipient must have virtual accounts for this transfer',
        400,
        ErrorCodes.TRANSFER_FAILED,
      );
    }

    // Step A: Debit sender atomically — amount + BridgePay fee (in kobo)
    const feeKobo = nairaToKobo(fees.total_bridgepay);
    const debitResult = await this.walletService.atomicDebit(
      senderId,
      amount + feeKobo,
    );
    if (!debitResult) {
      throw new CustomException(
        'Insufficient funds',
        400,
        ErrorCodes.INSUFFICIENT_FUNDS,
      );
    }

    try {
      // Step B: Intra-bank SafeHaven NIP — sender subaccount → recipient subaccount.
      // SAFEHAVEN_BANK_CODE is 999240 (sandbox) or 090286 (production).
      const bankCode =
        this.configService.get<string>('SAFEHAVEN_BANK_CODE') ?? '999240';

      const enquiry = await this.safeHavenService.transfers().nameEnquiry({
        bankCode,
        accountNumber: recipientAccountNumber,
      });
      this.safeHavenAuditLog.log({
        user_id: senderId,
        operation_type: SafeHavenOperationType.NAME_ENQUIRY,
        request_payload: { bankCode, accountNumber: recipientAccountNumber },
        raw_response: enquiry as unknown as Record<string, unknown>,
        outcome: 'success',
        reference: enquiry.sessionId ?? null,
      });

      const bookTransferPayload = {
        nameEnquiryReference: enquiry.sessionId,
        debitAccountNumber: senderAccount.account_number,
        beneficiaryAccountNumber: recipientAccountNumber,
        beneficiaryAccountName: enquiry.accountName,
        beneficiaryBankCode: bankCode,
        amount: pendingTx.meta.amount_naira as number,
        narration: pendingTx.description || 'BridgePay Transfer',
        paymentReference: pendingTx.reference,
        saveBeneficiary: false,
      };
      const safeHavenResponse = await this.safeHavenService
        .transfers()
        .transfer(bookTransferPayload);
      this.safeHavenAuditLog.log({
        user_id: senderId,
        operation_type: SafeHavenOperationType.TRANSFER,
        request_payload: bookTransferPayload as unknown as Record<
          string,
          unknown
        >,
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

      // Step C: Credit recipient immediately — gives instant UX on both sides.
      // The credit webhook will arrive shortly and hit the 11000 idempotency
      // guard (BPT-CR-<ulid> already exists), so no double-credit.
      const creditResult = await this.walletService.atomicCredit(
        recipientId,
        amount,
      );

      if (!creditResult) {
        // Recipient wallet is missing — extremely unusual. SafeHaven transfer
        // already went through, so we cannot rollback. Mark as needing review.
        this.logger.error(
          `Book transfer CRITICAL: SafeHaven transfer sent but recipient wallet missing — ref=${pendingTx.reference}, recipient=${recipientId}`,
        );
        pendingTx.status = TransactionStatus.COMPLETED;
        pendingTx.balance = debitResult.balance;
        pendingTx.fee = { ...fees };
        pendingTx.meta = { ...pendingTx.meta, reconciliation_needed: true };
        pendingTx.safehaven_request = bookTransferPayload as unknown as Record<
          string,
          unknown
        >;
        pendingTx.safehaven_response = safeHavenResponse as unknown as Record<
          string,
          unknown
        >;
        await pendingTx.save();
        return this.formatTxResponse(pendingTx);
      }

      // Step D: Finalise sender's transaction
      pendingTx.status = TransactionStatus.COMPLETED;
      pendingTx.balance = debitResult.balance;
      pendingTx.fee = { ...fees };
      pendingTx.safehaven_request = bookTransferPayload as unknown as Record<
        string,
        unknown
      >;
      pendingTx.safehaven_response = safeHavenResponse as unknown as Record<
        string,
        unknown
      >;
      await pendingTx.save();

      this.eventEmitter.emit(ReferralEvents.TRANSACTION_COMPLETED, {
        user_id: senderId,
        transaction_id: pendingTx._id.toString(),
        bridgepay_fee_naira: fees.total_bridgepay,
        amount_kobo: amount,
      } satisfies ReferralTransactionCompletedPayload);

      // Step E: Pre-create recipient's CREDIT transaction.
      // Reference BPT-CR-<ulid> aligns with what the credit webhook's
      // toCreditRef() derives, making the webhook arrival a no-op.
      await this.transactionModel.create({
        user_id: recipientId,
        amount,
        fee: {
          bridgepay_fee: 0,
          vat: 0,
          safehaven_fee: 0,
          safehaven_vat: 0,
          safehaven_stamp_duty: 0,
          total_bridgepay: 0,
        },
        balance: creditResult.balance,
        currency_code: 'NGN',
        description: pendingTx.description,
        reference: pendingTx.reference.replace('BPT-DR-', 'BPT-CR-'),
        type: TransactionType.BOOK_TRANSFER,
        mode: TransactionMode.CREDIT,
        status: TransactionStatus.COMPLETED,
        recipient_id: senderId,
        meta: {
          sender_id: senderId,
          sender_name:
            `${sender.firstname ?? ''} ${sender.lastname ?? ''}`.trim() ||
            'BridgePay User',
          sender_account_number: senderAccount.account_number,
          sender_bank_name: 'BridgePay',
          amount_naira: (pendingTx.meta as Record<string, unknown>)
            ?.amount_naira as number,
          original_reference: pendingTx.reference,
        },
      });

      this.logger.log(
        `Book transfer completed: ref=${pendingTx.reference}, sender=${senderId}, amount=${amount} kobo`,
      );

      // Step F: Sweep the BridgePay fee to the master revenue account
      if (fees.total_bridgepay > 0) {
        this.executeFeeSweep(
          senderId,
          senderAccount.account_number,
          fees.total_bridgepay,
          pendingTx.reference,
        ).catch((err) =>
          this.logger.error(
            `Critical: Fee sweep failed for ref=${pendingTx.reference}: ${err instanceof Error ? err.message : String(err)}`,
          ),
        );
      }

      await this.notificationService.enqueueNotification({
        receiver_id: senderId,
        activity_type: NotificationActivityType.TRANSFER,
        title: 'Transfer Successful',
        message: `Your transfer of ₦${pendingTx.meta.amount_naira} to ${pendingTx.meta.recipient_name} was successful.`,
        reference_id: pendingTx._id.toString(),
        reference_type: 'transaction',
        metadata: {
          balance: `₦${formatKobo(pendingTx.balance)}`,
        },
      });

      await this.notificationService.enqueueNotification({
        receiver_id: recipientId,
        activity_type: NotificationActivityType.CREDIT,
        title: 'Funds Received',
        message: `You have received ₦${pendingTx.meta.amount_naira} from ${sender.firstname} ${sender.lastname}.`,
        reference_id: pendingTx._id.toString(),
        reference_type: 'transaction',
        metadata: {
          balance: `₦${formatKobo(creditResult.balance)}`,
        },
      });

      // Immediate balance updates for both parties
      this.notificationService.emitBalanceUpdate(senderId, pendingTx.balance);
      this.notificationService.emitBalanceUpdate(
        recipientId,
        creditResult.balance,
      );

      return this.formatTxResponse(pendingTx);
    } catch (error) {
      // Re-credit the full debited amount (transfer + fee)
      const feeKobo = nairaToKobo(fees.total_bridgepay);
      await this.walletService.atomicCredit(senderId, amount + feeKobo);
      this.logger.error(
        `Book transfer failed, sender re-credited: ref=${pendingTx.reference}, error=${error instanceof Error ? error.message : String(error)}`,
      );

      pendingTx.status = TransactionStatus.FAILED;
      pendingTx.meta = {
        ...pendingTx.meta,
        error: error instanceof Error ? error.message : String(error),
      };
      await pendingTx.save();

      await this.notificationService.enqueueNotification({
        receiver_id: senderId,
        activity_type: NotificationActivityType.TRANSFER,
        title: 'Transfer Failed',
        message: `Your transfer of ₦${pendingTx.meta.amount_naira} to ${pendingTx.meta.recipient_name} failed. Your wallet has been re-credited.`,
        reference_id: pendingTx._id.toString(),
        reference_type: 'transaction',
      });

      throw error;
    }
  }
}
