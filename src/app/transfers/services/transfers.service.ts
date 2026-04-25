import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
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
import { InitiateTransferDto, ConfirmTransferDto } from '../dtos/transfers.dto';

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
  ) {}

  // ── Step 1: Resolve Recipient ─────────────────────────────────────────────

  async resolveRecipient(identifier: string) {
    const user = await this.usersService.findByIdentifier(identifier);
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
    };
  }

  // ── Step 2: Initiate Transfer (PENDING) ───────────────────────────────────

  async initiateTransfer(
    senderId: string,
    dto: InitiateTransferDto,
    idempotencyKey?: string,
  ) {
    // 1. Resolve recipient
    const recipient = await this.usersService.findByIdentifier(dto.identifier);
    if (!recipient) {
      throw new NotFoundException('Recipient not found');
    }

    // 2. Self-transfer guard
    if (senderId === recipient.id) {
      throw new CustomException(
        'You cannot transfer to yourself',
        400,
        ErrorCodes.SELF_TRANSFER,
      );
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

    // 4. Fetch recipient info for meta
    const recipientAccount = await this.accountModel.findOne({
      user_id: recipient.id,
    });

    const reference = `BPT-${ulid()}`;

    // 5. Create pending transaction
    const pendingTx = await this.transactionModel.create({
      user_id: senderId,
      amount: amountInKobo,
      fee: 0,
      currency_code: 'NGN',
      description: dto.remark || 'BridgePay Transfer',
      reference,
      type: TransactionType.BOOK_TRANSFER,
      mode: TransactionMode.DEBIT,
      status: TransactionStatus.PENDING,
      idempotency_key: idempotencyKey,
      recipient_id: String(recipient.id),
      meta: {
        recipient_name:
          `${recipient.firstname ?? ''} ${recipient.lastname ?? ''}`.trim() ||
          'BridgePay User',
        recipient_username: recipient.username
          ? `@${recipient.username}`
          : null,
        recipient_account_number: recipientAccount?.account_number ?? null,
        amount_naira: dto.amount,
      },
    });

    this.logger.log(
      `Pending transfer created: ref=${reference}, sender=${senderId}, recipient=${recipient.id}, amount=₦${dto.amount}`,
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
      type: TransactionType.BOOK_TRANSFER,
    });

    if (!pendingTx) {
      throw new NotFoundException('Transfer not found');
    }

    // Idempotent: already completed
    if (pendingTx.status === 'Completed') {
      this.logger.log(`Transfer already completed: ref=${pendingTx.reference}`);
      return pendingTx.toObject();
    }

    if (pendingTx.status !== 'Pending') {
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

    // 3. Sequential atomic operations (no replica set required)
    //    Each findOneAndUpdate is individually atomic.
    //    If a later step fails, we manually reverse the earlier ones.
    const amount = pendingTx.amount;
    const recipientId = pendingTx.recipient_id!;

    // Step A: Debit sender (atomic with balance guard)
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
      // Rollback: re-credit the sender since recipient wallet doesn't exist
      await this.walletModel.findOneAndUpdate(
        { user_id: senderId, currency_code: 'NGN' },
        { $inc: { balance: amount } },
      );
      this.logger.error(
        `Transfer rollback: re-credited sender=${senderId}, recipient wallet not found`,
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
      `Transfer completed: ref=${pendingTx.reference}, sender=${senderId}, amount=${pendingTx.amount} kobo`,
    );

    return pendingTx.toObject();
  }
}
