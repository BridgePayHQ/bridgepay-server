import { createHash } from 'crypto';
import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { ConfigService } from '@nestjs/config';
import { Model } from 'mongoose';
import * as bcrypt from 'bcrypt';
import { ulid } from 'ulid';

import { User, UserDocument } from '../../users/schemas/user.schema';
import { Wallet, WalletDocument } from '../../wallets/schemas/wallet.schema';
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
import { InitiateTransferDto, ConfirmTransferDto, ResolveRecipientDto } from '../dtos/transfers.dto';
import { NotificationService } from '../../notifications/notification.service';
import { NotificationActivityType } from '../../notifications/schemas/notification.schema';

@Injectable()
export class TransfersService {
  private readonly logger = new Logger(TransfersService.name);

  constructor(
    @InjectModel(User.name) private readonly userModel: Model<UserDocument>,
    @InjectModel(Wallet.name)
    private readonly walletModel: Model<WalletDocument>,
    @InjectModel(Account.name)
    private readonly accountModel: Model<AccountDocument>,
    @InjectModel(Transaction.name)
    private readonly transactionModel: Model<TransactionDocument>,
    private readonly usersService: UsersService,
    private readonly safeHavenService: SafeHavenService,
    private readonly notificationService: NotificationService,
    private readonly configService: ConfigService,
  ) {}

  // ── Step 0: Bank List ────────────────────────────────────────────────────

  async getBanks() {
    return this.safeHavenService.transfers().getBanks();
  }

  // ── Step 1: Resolve Recipient ─────────────────────────────────────────────

  async resolveRecipient(dto: ResolveRecipientDto) {
    if (dto.bank_code) {
      // Dev-only: route NIP to internal BridgePay accounts as book transfers
      // (sandbox SafeHaven cannot fire webhooks to localhost, so credits never arrive)
      const isDev = this.configService.get<string>('NODE_ENV') === 'development';
      if (isDev) {
        const internalAccount = await this.accountModel.findOne({
          account_number: dto.identifier,
        });

        if (internalAccount) {
          const internalUser = await this.userModel.findOne({
            id: internalAccount.user_id,
          });

          if (internalUser) {
            return {
              user_id: String(internalAccount.user_id),
              name:
                `${internalUser.firstname ?? ''} ${internalUser.lastname ?? ''}`.trim() ||
                'BridgePay User',
              username: internalUser.username
                ? `@${internalUser.username}`
                : null,
              account_number: internalAccount.account_number,
              bank_name: 'BridgePay',
              bank_code: null,
              session_id: null,
            };
          }
        }
      }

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

    const user = await this.usersService.findByIdentifier(dto.identifier);
    if (!user) {
      throw new NotFoundException('Recipient not found');
    }

    // Fetch account for display details
    const account = await this.accountModel.findOne({ user_id: user.id });

    return {
      user_id: String(user.id),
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
      // Dev-only: route NIP to internal BridgePay accounts as book transfers
      const isDev = this.configService.get<string>('NODE_ENV') === 'development';
      const internalAccount = isDev
        ? await this.accountModel.findOne({ account_number: dto.identifier })
        : null;

      if (internalAccount) {
        recipient = await this.userModel.findOne({ id: internalAccount.user_id });
        if (!recipient) {
          throw new NotFoundException('Recipient not found');
        }

        const recipientUlid = recipient.get('id');
        if (senderId === recipientUlid) {
          throw new CustomException(
            'You cannot transfer to yourself',
            400,
            ErrorCodes.SELF_TRANSFER,
          );
        }

        const recipientAccount = await this.accountModel.findOne({
          user_id: recipientUlid,
        });

        meta = {
          ...meta,
          recipient_name:
            `${recipient.firstname ?? ''} ${recipient.lastname ?? ''}`.trim() ||
            'BridgePay User',
          recipient_username: recipient.username
            ? `@${recipient.username}`
            : null,
          recipient_account_number: recipientAccount?.account_number ?? null,
        };
        // type stays BOOK_TRANSFER — falls through to the else branch's pending tx creation
      } else {
        // 1. External Transfer Initiation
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
          const matched = banks.find(b => b.bankCode === dto.bank_code || b.code === dto.bank_code);
          bankName = matched?.name ?? null;
        } else if (!recipientName) {
          const enquiry = await this.safeHavenService.transfers().nameEnquiry({
            bankCode: dto.bank_code,
            accountNumber: dto.identifier,
          });
          recipientName = enquiry.accountName;
        } else if (!bankName) {
          const banks = await this.safeHavenService.transfers().getBanks();
          const matched = banks.find(b => b.bankCode === dto.bank_code || b.code === dto.bank_code);
          bankName = matched?.name ?? null;
        }

        meta = {
          ...meta,
          recipient_account_number: dto.identifier,
          recipient_name: recipientName,
          bank_code: dto.bank_code,
          bank_name: bankName,
          session_id: dto.session_id,
        };
      }
    } else {
      // 2. Book Transfer Initiation
      recipient = await this.usersService.findByIdentifier(dto.identifier);
      if (!recipient) {
        throw new NotFoundException('Recipient not found');
      }

      // Use .get('id') to read the ULID schema path directly, bypassing
      // Mongoose's virtual id getter which returns _id.toString() instead.
      const recipientUlid = recipient.get('id');

      if (senderId === recipientUlid) {
        throw new CustomException(
          'You cannot transfer to yourself',
          400,
          ErrorCodes.SELF_TRANSFER,
        );
      }

      const recipientAccount = await this.accountModel.findOne({
        user_id: recipientUlid,
      });

      meta = {
        ...meta,
        recipient_name:
          `${recipient.firstname ?? ''} ${recipient.lastname ?? ''}`.trim() ||
          'BridgePay User',
        recipient_username: recipient.username
          ? `@${recipient.username}`
          : null,
        recipient_account_number: recipientAccount?.account_number ?? null,
      };
    }

    // 3. Balance check (amount comes in Naira, wallet stores kobo)
    const amountInKobo = Math.round(dto.amount * 100);

    const senderWallet = await this.walletModel.findOne({
      user_id: senderId,
      currency_code: 'NGN',
    });

    if (!senderWallet || senderWallet.balance < amountInKobo) {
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

    // 4. Create pending transaction
    const pendingTx = await this.transactionModel.create({
      user_id: senderId,
      amount: amountInKobo,
      fee: 0,
      currency_code: 'NGN',
      description: dto.remark || 'BridgePay Transfer',
      reference,
      type,
      mode: TransactionMode.DEBIT,
      status: TransactionStatus.PENDING,
      idempotency_key: hashedIdempotencyKey,
      recipient_id: recipient ? (recipient.get('id')) : null,
      meta,
    });

    this.logger.log(
      `Pending ${type} created: ref=${reference}, sender=${senderId}, recipient=${dto.identifier}, amount=₦${dto.amount}`,
    );

    return pendingTx.toObject();
  }

  // ── Step 3: Confirm Transfer (PIN → Atomic Swap) ──────────────────────────

  async confirmTransfer(
    senderId: string,
    transactionId: string,
    dto: ConfirmTransferDto,
  ) {
    // 1. Load pending transaction
    const pendingTx = await this.transactionModel.findOne({
      _id: transactionId,
      user_id: senderId,
    });

    if (!pendingTx) {
      throw new NotFoundException('Transfer not found');
    }

    // Idempotent: already completed
    if (pendingTx.status === TransactionStatus.COMPLETED) {
      this.logger.log(`Transfer already completed: ref=${pendingTx.reference}`);
      return pendingTx.toObject();
    }

    if (pendingTx.status !== TransactionStatus.PENDING) {
      throw new CustomException(
        `Transfer cannot be confirmed — current status: ${pendingTx.status}`,
        400,
        ErrorCodes.INVALID_TRANSACTION,
      );
    }

    // 2. Verify PIN
    const sender = await this.userModel
      .findOne({ id: senderId })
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

    const amount = pendingTx.amount;

    // 3. Handle by Transfer Type
    if (pendingTx.type === TransactionType.BANK_TRANSFER) {
      // ─── External (NIP) Transfer ───

      // Step A: Debit sender (atomic)
      const debitResult = await this.walletModel.findOneAndUpdate(
        {
          user_id: senderId,
          currency_code: 'NGN',
          balance: { $gte: amount },
        },
        { $inc: { balance: -amount } },
        { new: true },
      );

      if (!debitResult) {
        throw new CustomException(
          'Insufficient funds',
          400,
          ErrorCodes.INSUFFICIENT_FUNDS,
        );
      }

      try {
        // Step B: Call SafeHaven API
        const debitAccountNumber = this.configService.get<string>('SAFEHAVEN_DEBIT_ACCOUNT');
        if (!debitAccountNumber) {
          throw new CustomException(
            'Pooled debit account not configured',
            500,
            ErrorCodes.PROVIDER_ERROR,
          );
        }

        const safeHavenResponse = await this.safeHavenService
          .transfers()
          .transfer({
            nameEnquiryReference: pendingTx.meta.session_id as string,
            debitAccountNumber,
            beneficiaryAccountNumber: pendingTx.meta.recipient_account_number as string,
            beneficiaryAccountName: pendingTx.meta.recipient_name as string,
            beneficiaryBankCode: pendingTx.meta.bank_code as string,
            amount: pendingTx.meta.amount_naira as number,
            narration: pendingTx.description || 'BridgePay Transfer',
            paymentReference: pendingTx.reference,
            saveBeneficiary: false,
          });

        // Step C: Update Transaction
        if (safeHavenResponse.status === 'Failed') {
          throw new CustomException(
            safeHavenResponse.message || 'Transfer rejected by provider',
            400,
            ErrorCodes.PROVIDER_ERROR,
          );
        }

        pendingTx.status =
          safeHavenResponse.status === 'Completed'
            ? TransactionStatus.COMPLETED
            : TransactionStatus.PENDING;
        pendingTx.balance = debitResult.balance;
        pendingTx.meta = {
          ...pendingTx.meta,
          provider_reference: safeHavenResponse.reference,
          provider_status: safeHavenResponse.status,
          provider_message: safeHavenResponse.message,
        };
        await pendingTx.save();

        this.logger.log(
          `External transfer ${safeHavenResponse.status}: ref=${pendingTx.reference}, provider_ref=${safeHavenResponse.reference}`,
        );

        if (pendingTx.status === TransactionStatus.COMPLETED) {
          await this.notificationService.enqueueNotification({
            receiver_id: senderId,
            activity_type: NotificationActivityType.TRANSFER,
            title: 'Transfer Successful',
            message: `Your transfer of ₦${pendingTx.meta.amount_naira} to ${pendingTx.meta.recipient_name} was successful.`,
            reference_id: pendingTx._id.toString(),
            reference_type: 'transaction',
          });
        }

        return pendingTx.toObject();
      } catch (error) {
        // Rollback: re-credit sender
        await this.walletModel.findOneAndUpdate(
          { user_id: senderId, currency_code: 'NGN' },
          { $inc: { balance: amount } },
        );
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
    } else {
      // ─── Book (Internal) Transfer ───
      const recipientId = pendingTx.recipient_id;

      if (!recipientId) {
        this.logger.error(
          `Book transfer has no recipient_id: ref=${pendingTx.reference}`,
        );
        throw new CustomException(
          'Transfer recipient is missing — cannot process book transfer',
          400,
          ErrorCodes.INVALID_TRANSACTION,
        );
      }

      // Step A: Debit sender (atomic)
      const debitResult = await this.walletModel.findOneAndUpdate(
        {
          user_id: senderId,
          currency_code: 'NGN',
          balance: { $gte: amount },
        },
        { $inc: { balance: -amount } },
        { new: true },
      );

      if (!debitResult) {
        throw new CustomException(
          'Insufficient funds',
          400,
          ErrorCodes.INSUFFICIENT_FUNDS,
        );
      }

      // Step B: Credit recipient
      const creditResult = await this.walletModel.findOneAndUpdate(
        { user_id: recipientId, currency_code: 'NGN' },
        { $inc: { balance: amount } },
        { new: true },
      );

      if (!creditResult) {
        // Rollback: re-credit the sender
        await this.walletModel.findOneAndUpdate(
          { user_id: senderId, currency_code: 'NGN' },
          { $inc: { balance: amount } },
        );
        this.logger.error(
          `Book transfer rollback: re-credited sender=${senderId}, no NGN wallet found for recipient_id=${recipientId}`,
        );
        throw new CustomException(
          'Recipient wallet not found',
          400,
          ErrorCodes.TRANSFER_FAILED,
        );
      }

      // Step C: Update sender's transaction to COMPLETED
      pendingTx.status = TransactionStatus.COMPLETED;
      pendingTx.balance = debitResult.balance;
      await pendingTx.save();

      // Step D: Create recipient's CREDIT transaction
      await this.transactionModel.create({
        user_id: recipientId,
        amount,
        fee: 0,
        balance: creditResult.balance,
        currency_code: 'NGN',
        description: pendingTx.description,
        reference: `${pendingTx.reference}-CR`,
        type: TransactionType.BOOK_TRANSFER,
        mode: TransactionMode.CREDIT,
        status: TransactionStatus.COMPLETED,
        recipient_id: senderId,
        meta: {
          sender_id: senderId,
          sender_name:
            `${sender.firstname ?? ''} ${sender.lastname ?? ''}`.trim() ||
            'BridgePay User',
          amount_naira: (pendingTx.meta as Record<string, unknown>)
            ?.amount_naira as number,
          original_reference: pendingTx.reference,
        },
      });

      this.logger.log(
        `Book transfer completed: ref=${pendingTx.reference}, sender=${senderId}, amount=${pendingTx.amount} kobo`,
      );

      // Notify Sender
      await this.notificationService.enqueueNotification({
        receiver_id: senderId,
        activity_type: NotificationActivityType.TRANSFER,
        title: 'Transfer Successful',
        message: `Your transfer of ₦${pendingTx.meta.amount_naira} to ${pendingTx.meta.recipient_name} was successful.`,
        reference_id: pendingTx._id.toString(),
        reference_type: 'transaction',
      });

      // Notify Recipient
      await this.notificationService.enqueueNotification({
        receiver_id: recipientId,
        activity_type: NotificationActivityType.CREDIT,
        title: 'Funds Received',
        message: `You have received ₦${pendingTx.meta.amount_naira} from ${sender.firstname} ${sender.lastname}.`,
        reference_id: pendingTx._id.toString(),
        reference_type: 'transaction',
      });

      return pendingTx.toObject();
    }
  }
}
