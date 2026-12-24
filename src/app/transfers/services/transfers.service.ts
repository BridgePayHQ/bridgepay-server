import { createHash } from 'crypto';
import { SavingsLedgerService } from '../../savings/services/savings-ledger.service';
import { feeToKobo, koboToNaira, nairaToKobo } from '@common/utils/money.util';
import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { ConfigService } from '@nestjs/config';
import { Model } from 'mongoose';
import { verifyTransactionPin } from '@common/utils/transaction-pin-attempts';
import { ulid } from 'ulid';

import { User, UserDocument } from '../../users/schemas/user.schema';
import { WalletLedgerService } from '../../wallets/services/wallet-ledger.service';
import { HoldKind } from '../../wallets/schemas/balance-hold.schema';
import { Account, AccountDocument } from '../../auth/schemas/account.schema';
import {
  Transaction,
  TransactionDocument,
  TransactionType,
  TransactionMode,
} from '../../transactions/schemas/transaction.schema';
import { TransactionStatus } from '@common/schemas/status.schema';
import { UsersService } from '../../users/services/users.service';
import { CustomException } from '@common/exceptions/custom.exception';
import { ErrorCodes } from '@common/exceptions/error-codes.enum';
import { SafeHavenService } from '@common/http/safehaven/safehaven.service';
import type {
  TransferRequest,
  TransferResponse,
} from '@common/http/safehaven/resources/transfers/transfers.resource';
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
import { classifyProviderFailure } from '../../merchants/provider-outcome';
import { TransferSettlementService } from './transfer-settlement.service';
import { StorageService } from '@common/storage/storage.service';
import { BeneficiariesService } from '../../beneficiaries/services/beneficiaries.service';

/**
 * How long the BridgePay fee quoted when a transfer is started (and shown by
 * the app) is honoured at confirmation, even if prices change in between.
 */
const QUOTED_FEE_TTL_MS = 15 * 60 * 1_000;

@Injectable()
export class TransfersService {
  private readonly logger = new Logger(TransfersService.name);

  constructor(
    @InjectModel(User.name) private readonly userModel: Model<UserDocument>,
    @InjectModel(Account.name)
    private readonly accountModel: Model<AccountDocument>,
    @InjectModel(Transaction.name)
    private readonly transactionModel: Model<TransactionDocument>,
    private readonly ledger: WalletLedgerService,
    private readonly usersService: UsersService,
    private readonly safeHavenService: SafeHavenService,
    private readonly notificationService: NotificationService,
    private readonly configService: ConfigService,
    private readonly safeHavenAuditLog: SafeHavenAuditLogService,
    private readonly tierService: TierService,
    private readonly feeService: FeeService,
    private readonly savingsLedger: SavingsLedgerService,
    private readonly settlement: TransferSettlementService,
    private readonly beneficiaries: BeneficiariesService,
    private readonly storageService: StorageService,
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
        avatar_url: null,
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

    // Stored picture URLs are pre-signed and expire, so sign a fresh one
    // from the key. No picture (or a failure) is fine: the apps show the
    // BridgePay logo instead.
    const pictureKey = (user.profilePicture as { key?: string } | undefined)
      ?.key;
    const avatarUrl = pictureKey
      ? await this.storageService.getFileUrl(pictureKey).catch(() => null)
      : null;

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
      avatar_url: avatarUrl,
    };
  }

  /**
   * A book transfer, or a bank transfer to BridgePay's own bank code: both
   * are priced as BridgePay to BridgePay.
   */
  private staysInBridgePay(
    type: TransactionType,
    bankCode?: string | null,
  ): boolean {
    if (type === TransactionType.BOOK_TRANSFER) return true;
    const own = this.configService.get<string>('SAFEHAVEN_BANK_CODE');
    return Boolean(own && bankCode && bankCode === own);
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
      throw await this.tierService.limitExceeded(
        sender.tier,
        limitCheck.reason ??
          'Transaction limit exceeded. Upgrade your KYC tier to continue.',
        'single',
      );
    }

    if (!dailyCheck.allowed) {
      throw await this.tierService.limitExceeded(
        sender.tier,
        dailyCheck.reason ??
          'Daily transfer limit exceeded. Upgrade your KYC tier to continue.',
        'daily',
      );
    }

    const fees = this.feeService.calculate(
      sender.tier as TierLevel,
      type,
      dto.amount,
      this.staysInBridgePay(type, dto.bank_code),
    );
    const feeKobo = nairaToKobo(fees.total_bridgepay);
    // The same total confirmTransfer will hold: amount + BridgePay fee +
    // estimated SafeHaven charge (P0.3). Savings are never counted: the
    // error tells the apps how much is short and how much is in Flexible.
    const neededKobo =
      amountInKobo +
      feeKobo +
      this.feeService.estimateBankChargeKobo(type, amountInKobo);

    // A recent SafeHaven read (throttled): confirm does a live one.
    const senderWallet = (
      await this.ledger.syncMaster(senderId, {
        minIntervalMs: 15_000,
        reason: 'transfer initiate',
      })
    ).wallet;
    if (!senderWallet || senderWallet.balance < neededKobo) {
      throw await this.savingsLedger.insufficientFunds(
        senderId,
        neededKobo,
        'Insufficient balance to complete this transfer.',
      );
    }

    const reference = `BPT-DR-${ulid()}`;
    const hashedIdempotencyKey = idempotencyKey
      ? createHash('sha256').update(idempotencyKey).digest('hex')
      : undefined;

    const senderAccount = await this.accountModel.findOne({
      user_id: senderId,
    });

    meta = {
      ...meta,
      sender_name:
        `${sender.firstname ?? ''} ${sender.lastname ?? ''}`.trim() ||
        'BridgePay User',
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
          return {
            ...this.formatTxResponse(existing),
            safehaven_estimate: this.safehavenEstimateNaira(
              type,
              amountInKobo,
              this.staysInBridgePay(type, dto.bank_code),
            ),
          };
        }
      }
      throw err;
    }

    this.logger.log(
      `Pending ${type} created: ref=${reference}, sender=${senderId}, recipient=${dto.identifier}, amount=₦${dto.amount}`,
    );

    return {
      ...this.formatTxResponse(pendingTx),
      safehaven_estimate: this.safehavenEstimateNaira(
        type,
        amountInKobo,
        this.staysInBridgePay(type, dto.bank_code),
      ),
    };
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

      await verifyTransactionPin(
        this.userModel,
        senderId,
        sender.transaction_pin,
        dto.pin,
      );
    } catch (err) {
      await this.transactionModel.findByIdAndUpdate(pendingTx._id, {
        $set: { status: TransactionStatus.PENDING },
      });
      throw err;
    }

    const amount = pendingTx.amount;

    // 4. BridgePay's fee: the one quoted when the transfer was started (what
    // the app showed), if that was recently; otherwise priced again now.
    const quoted = pendingTx.fee as FeeBreakdown | undefined;
    // Only a fee FeeService priced (it carries the pricing version): the
    // schema's default fee is all zeros and must never pass as a quote.
    const quoteIsFresh =
      typeof quoted?.pricing_version === 'number' &&
      typeof quoted?.total_bridgepay === 'number' &&
      pendingTx.created_at instanceof Date &&
      Date.now() - pendingTx.created_at.getTime() <= QUOTED_FEE_TTL_MS;
    const fees: FeeBreakdown = quoteIsFresh && quoted
      ? quoted
      : this.feeService.calculate(
          sender.tier as TierLevel,
          pendingTx.type,
          koboToNaira(amount),
          this.staysInBridgePay(
            pendingTx.type,
            (pendingTx.meta as { bank_code?: string } | undefined)?.bank_code,
          ),
        );
    const feeKobo = nairaToKobo(fees.total_bridgepay);
    // SafeHaven's own charge is held up front from an estimate (P0.3), so
    // the real charge read afterwards can never take the wallet below zero.
    const holdKobo = this.feeService.estimateBankChargeKobo(
      pendingTx.type,
      amount,
    );
    const totalDebit = amount + feeKobo + holdKobo;

    // 5. Balance sufficiency check — fail fast before any external calls.
    // The live check: master is read from SafeHaven now, so the available
    // balance (master − savings − holds − owed) is real money. Savings are
    // never spent automatically; the error carries what the apps need to
    // offer "Move ₦X from Flexible and send" (SAVINGS_IMPLEMENTATION_PLAN.md §0).
    let wallet: { balance: number } | null;
    try {
      wallet = await this.ledger.syncForSpend(senderId);
    } catch (err) {
      await this.releaseClaim(pendingTx);
      throw err;
    }
    if (!wallet || wallet.balance < totalDebit) {
      await this.releaseClaim(pendingTx);
      throw await this.savingsLedger.insufficientFunds(
        senderId,
        totalDebit,
        'Insufficient balance to complete this transfer.',
      );
    }

    // 6. Resolve both ends, then send
    const senderAccount = await this.accountModel.findOne({
      user_id: senderId,
    });
    const isBook = pendingTx.type !== TransactionType.BANK_TRANSFER;
    const recipientAccountNumber = (pendingTx.meta.account_number ??
      pendingTx.meta.recipient_account_number) as string | null;

    if (isBook && !pendingTx.recipient_id) {
      await this.failUnsent(pendingTx, 'Transfer recipient is missing');
      throw new CustomException(
        'Transfer recipient is missing — cannot process book transfer',
        400,
        ErrorCodes.INVALID_TRANSACTION,
      );
    }
    if (!senderAccount?.account_number || !recipientAccountNumber) {
      await this.failUnsent(pendingTx, 'Missing virtual account');
      throw new CustomException(
        isBook
          ? 'Both sender and recipient must have virtual accounts for this transfer'
          : 'No virtual account found for sender',
        400,
        ErrorCodes.TRANSFER_FAILED,
      );
    }

    const result = await this.executeTransfer(senderId, pendingTx, {
      amount,
      fees,
      holdKobo,
      debitAccountNumber: senderAccount.account_number,
      beneficiaryAccountNumber: recipientAccountNumber,
      // Book transfers: SafeHaven intra-bank NIP, sender subaccount →
      // recipient subaccount. SAFEHAVEN_BANK_CODE is 999240 (sandbox) or
      // 090286 (production).
      beneficiaryBankCode: isBook
        ? (this.configService.get<string>('SAFEHAVEN_BANK_CODE') ?? '999240')
        : (pendingTx.meta.bank_code as string),
    });

    // Sent (completed or held as processing): save the recipient for
    // Recents. Best effort, never awaited by the user's transfer.
    void this.beneficiaries.remember(pendingTx._id.toString());

    return result;
  }

  /** Back to PENDING (nothing debited), so the user can retry. */
  private async releaseClaim(tx: TransactionDocument): Promise<void> {
    await this.transactionModel.updateOne(
      { _id: tx._id, status: TransactionStatus.PROCESSING },
      {
        $set: {
          status: TransactionStatus.PENDING,
          transaction_status: TransactionStatus.PENDING,
        },
        $unset: {
          'meta.settlement': 1,
          'meta.debit_started_at': 1,
          'meta.fee_sweep_tracked': 1,
          'meta.safehaven_charge_hold_kobo': 1,
        },
      },
    );
  }

  /** FAILED before anything was debited or sent. */
  private async failUnsent(tx: TransactionDocument, reason: string) {
    await this.transactionModel.updateOne(
      { _id: tx._id, status: TransactionStatus.PROCESSING },
      {
        $set: {
          status: TransactionStatus.FAILED,
          transaction_status: TransactionStatus.FAILED,
          'meta.error': reason,
        },
      },
    );
  }

  // ─── Sending (bank and book) ──────────────────────────────────────────────

  /**
   * Holds the money, sends the transfer, and settles what can be settled
   * now (P0.3, P0.4). The rules:
   *  - The hold is one guarded update (available ≥ amount + fee + charge
   *    estimate), so two transfers racing can't both pass when one fits.
   *  - Before the request goes out, any failure is definite: release.
   *  - The request got no definite answer (timeout, dropped connection,
   *    5xx, "duplicate"): keep the hold (PROCESSING) and let the status
   *    query settle it. Never release an unknown outcome.
   *  - "Failed": release. "Completed": capture. "Pending" (or anything
   *    else): stays PROCESSING (held) until the status query.
   *  - After SafeHaven answered, an error is our own bookkeeping: nothing is
   *    released; the recovery job finishes it.
   *  - Notifications never sit on the money path.
   */
  private async executeTransfer(
    senderId: string,
    pendingTx: TransactionDocument,
    t: {
      amount: number;
      fees: FeeBreakdown;
      holdKobo: number;
      debitAccountNumber: string;
      beneficiaryAccountNumber: string;
      beneficiaryBankCode: string;
    },
  ): Promise<Record<string, unknown>> {
    const txId = pendingTx._id;
    const feeKobo = nairaToKobo(t.fees.total_bridgepay);
    const heldKobo = t.amount + feeKobo + t.holdKobo;

    // Step A: Hold amount + BridgePay fee + SafeHaven charge estimate.
    await this.transactionModel.updateOne(
      { _id: txId },
      {
        $set: {
          fee: t.fees,
          fee_kobo: feeToKobo(t.fees),
          'meta.settlement': 'open',
          'meta.debit_started_at': new Date().toISOString(),
          'meta.fee_sweep_tracked': true,
          'meta.safehaven_charge_hold_kobo': t.holdKobo,
        },
      },
    );
    const held = await this.ledger.hold(
      senderId,
      pendingTx.reference,
      heldKobo,
      HoldKind.TRANSFER,
      // If the recovery job has to capture it: amount + the charge estimate
      // leave SafeHaven; the BridgePay fee stays in the sub-account (owed).
      { takenKobo: t.amount + t.holdKobo, owedKobo: feeKobo },
    );
    if (!held.held) {
      await this.releaseClaim(pendingTx);
      throw await this.savingsLedger.insufficientFunds(
        senderId,
        heldKobo,
        'Insufficient balance to complete this transfer.',
      );
    }
    await this.transactionModel.updateOne(
      { _id: txId },
      {
        $set: {
          balance: held.wallet?.balance ?? null,
          // "debited" = held (kept for the recovery job and old rows).
          'meta.debited_at': new Date().toISOString(),
          'meta.held_kobo': heldKobo,
        },
      },
    );
    this.notificationService.emitBalanceUpdate(
      senderId,
      held.wallet?.balance ?? 0,
    );

    // Step B: Name enquiry. Nothing has been sent yet, so any failure here
    // is definite and the hold is released. (The SafeHaven pre-check is
    // the live sync in confirmTransfer: master is SafeHaven's balance.)
    let payload: TransferRequest;
    try {
      // Always do a fresh name enquiry here — the session_id stored during
      // initiateTransfer can expire at SafeHaven before confirmTransfer.
      const enquiry = await this.safeHavenService.transfers().nameEnquiry({
        bankCode: t.beneficiaryBankCode,
        accountNumber: t.beneficiaryAccountNumber,
      });
      this.safeHavenAuditLog.log({
        user_id: senderId,
        operation_type: SafeHavenOperationType.NAME_ENQUIRY,
        request_payload: {
          bankCode: t.beneficiaryBankCode,
          accountNumber: t.beneficiaryAccountNumber,
        },
        raw_response: enquiry as unknown as Record<string, unknown>,
        outcome: 'success',
        reference: enquiry.sessionId ?? null,
      });
      payload = {
        nameEnquiryReference: enquiry.sessionId,
        debitAccountNumber: t.debitAccountNumber,
        beneficiaryAccountNumber: t.beneficiaryAccountNumber,
        beneficiaryAccountName: enquiry.accountName,
        beneficiaryBankCode: t.beneficiaryBankCode,
        amount: pendingTx.meta.amount_naira as number,
        narration: pendingTx.description || 'BridgePay Transfer',
        paymentReference: pendingTx.reference,
        saveBeneficiary: false,
      };
      await this.transactionModel.updateOne(
        { _id: txId },
        {
          $set: {
            'meta.sent_at': new Date().toISOString(),
            safehaven_request: payload as unknown as Record<string, unknown>,
          },
        },
      );
    } catch (error) {
      await this.settlement.failAndRelease(txId, this.errorText(error), {
        recordRefund: false,
      });
      throw error;
    }

    // Step C: The transfer request.
    let response: TransferResponse;
    try {
      response = await this.safeHavenService.transfers().transfer(payload);
    } catch (error) {
      this.safeHavenAuditLog.log({
        user_id: senderId,
        operation_type: SafeHavenOperationType.TRANSFER,
        request_payload: payload as unknown as Record<string, unknown>,
        outcome: 'failed',
        error_message: this.errorText(error),
        reference: pendingTx.reference,
      });
      if (classifyProviderFailure(error) !== 'unknown') {
        await this.settlement.failAndRelease(txId, this.errorText(error), {
        recordRefund: false,
      });
        throw error;
      }
      // No definite answer: SafeHaven may have paid. Keep the hold.
      await this.transactionModel.updateOne(
        { _id: txId },
        {
          $set: {
            'meta.outcome_unknown': true,
            'meta.error': this.errorText(error),
          },
        },
      );
      this.logger.error(
        `Transfer ${pendingTx.reference} got no definite answer (${this.errorText(error)}); money held until SafeHaven confirms`,
      );
      await this.notifyProcessing(senderId, pendingTx);
      return this.currentResponse(pendingTx);
    }
    this.safeHavenAuditLog.log({
      user_id: senderId,
      operation_type: SafeHavenOperationType.TRANSFER,
      request_payload: payload as unknown as Record<string, unknown>,
      raw_response: response as unknown as Record<string, unknown>,
      outcome: response.status === 'Failed' ? 'failed' : 'success',
      reference: pendingTx.reference,
    });

    if (response.status === 'Failed') {
      await this.settlement.failAndRelease(
        txId,
        response.message || 'Transfer rejected by provider',
        { recordRefund: false },
      );
      throw new CustomException(
        response.message || 'Transfer rejected by provider',
        400,
        ErrorCodes.PROVIDER_ERROR,
      );
    }

    // Step D: SafeHaven answered. From here an error is our own
    // bookkeeping: nothing is released, the recovery job finishes it.
    try {
      await this.transactionModel.updateOne(
        { _id: txId },
        {
          $set: {
            safehaven_response: response as unknown as Record<string, unknown>,
            'meta.safehaven_session_id': response.sessionId ?? null,
            'meta.provider_status': response.status ?? null,
          },
        },
      );
      if (response.status === 'Completed') {
        await this.settlement.complete(
          txId,
          response as unknown as Record<string, unknown>,
          'transfer response',
        );
      } else {
        this.logger.log(
          `Transfer ${pendingTx.reference} accepted by SafeHaven as ${response.status}; held until confirmed`,
        );
        await this.notifyProcessing(senderId, pendingTx);
      }
    } catch (error) {
      this.logger.error(
        `Transfer ${pendingTx.reference}: SafeHaven answered ${response.status} but recording it failed (${this.errorText(error)}); held for the recovery job`,
      );
    }
    return this.currentResponse(pendingTx);
  }

  private async currentResponse(
    tx: TransactionDocument,
  ): Promise<Record<string, unknown>> {
    const fresh = await this.transactionModel.findById(tx._id);
    return this.formatTxResponse(fresh ?? tx);
  }

  private async notifyProcessing(
    senderId: string,
    tx: TransactionDocument,
  ): Promise<void> {
    try {
      await this.notificationService.enqueueNotification({
        receiver_id: senderId,
        activity_type: NotificationActivityType.TRANSFER,
        title: 'Transfer Processing',
        message: `Your transfer of ₦${tx.meta.amount_naira} to ${tx.meta.recipient_name} is being confirmed with the bank. The money is held and will not be sent twice.`,
        reference_id: tx._id.toString(),
        reference_type: 'transaction',
      });
    } catch (err) {
      this.logger.warn(
        `Processing notification for ${tx.reference} failed: ${this.errorText(err)}`,
      );
    }
  }

  private errorText(err: unknown): string {
    return err instanceof Error ? err.message : String(err);
  }

  // ─── Response formatter ───────────────────────────────────────────────────

  /**
   * SafeHaven's fee, VAT and stamp duty shown on the confirm screen, in naira.
   * Read-only: SafeHaven deducts these itself when the transfer succeeds and
   * the receipt shows what its answer reports. A transfer that stays inside
   * BridgePay (book) carries none of them, only BridgePay's own fee.
   */
  private safehavenEstimateNaira(
    type: TransactionType,
    amountKobo: number,
    staysInBridgePay: boolean,
  ) {
    if (staysInBridgePay) return { fee: 0, vat: 0, stamp_duty: 0 };
    const est = this.feeService.estimateSafeHavenKobo(type, amountKobo);
    return {
      fee: koboToNaira(est.fee_kobo),
      vat: koboToNaira(est.vat_kobo),
      stamp_duty: koboToNaira(est.stamp_duty_kobo),
    };
  }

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
}
