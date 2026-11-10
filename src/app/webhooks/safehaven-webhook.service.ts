import * as moment from 'moment';
import { koboToNaira, nairaToKobo } from '@common/utils/money.util';
import { createHash } from 'crypto';
import { IsObject, IsOptional, IsString } from 'class-validator';
import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { ulid } from 'ulid';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { CacheService } from '@common/redis/cache.service';
import { Account, AccountDocument } from '../auth/schemas/account.schema';
import { Wallet, WalletDocument } from '../wallets/schemas/wallet.schema';
import {
  Transaction,
  TransactionDocument,
  TransactionType,
  TransactionMode,
} from '../transactions/schemas/transaction.schema';
import { TransactionStatus } from '@common/schemas/status.schema';
import { NotificationService } from '../notifications/notification.service';
import { NotificationActivityType } from '../notifications/schemas/notification.schema';
import {
  SafeHavenAuditLogService,
  SafeHavenOperationType,
} from '../audit/safehaven-audit-log.service';
import type { WalletCreditedEvent } from '../payment-requests/services/payment-requests.service';
import { DonationsService } from '../merchants/services/donations.service';
import { WithdrawalsService } from '../merchants/services/withdrawals.service';

// ─── Payload types (mirrors the actual SafeHaven webhook schema) ──────────────

export class SafeHavenWebhookData {
  _id?: string;
  /** SafeHaven internal `_id` of the affected account (present on account.credit / account.debit). */
  account?: string;
  /** SafeHaven internal `_id` of the virtual sub-account (present on virtualAccount.transfer). */
  virtualAccount?: string;
  client?: string;
  /** Transfer direction: "Inwards" for credits, "Outwards" for debits. */
  type?: string;
  sessionId?: string;
  nameEnquiryReference?: string;
  paymentReference?: string;
  mandateReference?: string | null;
  reversalReference?: string | null;
  /** The account number that received the credit. */
  creditAccountNumber?: string;
  creditAccountName?: string;
  creditBankVerificationNumber?: string | null;
  creditKYCLevel?: string;
  /** The account number that was debited. */
  debitAccountNumber?: string;
  debitAccountName?: string;
  debitBankVerificationNumber?: string | null;
  debitKYCLevel?: string;
  narration?: string;
  transactionLocation?: string;
  provider?: string;
  providerChannel?: string;
  providerChannelCode?: string;
  destinationInstitutionCode?: string;
  /** Amount in Naira (decimal). */
  amount?: number;
  fees?: number;
  vat?: number;
  stampDuty?: number;
  /** "00" means success; anything else is a failure. */
  responseCode?: string | null;
  responseMessage?: string | null;
  /** "Completed" | "Created" | "Initiated" | "Processing" | "Failed" | "Canceled" */
  status?: string;
  isReversed?: boolean;
  isDeleted?: boolean;
  queued?: boolean;
  limitExceeded?: boolean;
  createdAt?: string;
  updatedAt?: string;
  createdBy?: string;
  [key: string]: unknown;
}

export class SafeHavenWebhookPayload {
  /**
   * Present on account-level events: "account.credit" | "account.debit".
   * Absent on "virtualAccount.transfer" events.
   */
  @IsOptional()
  @IsString()
  eventType?: string;
  /**
   * "transfer" for account.credit/debit events.
   * "virtualAccount.transfer" for virtual sub-account credits.
   */
  @IsOptional()
  @IsString()
  type?: string;
  @IsOptional()
  @IsObject()
  data?: SafeHavenWebhookData;
}

// ─── Service ──────────────────────────────────────────────────────────────────

@Injectable()
export class SafeHavenWebhookService {
  private readonly logger = new Logger(SafeHavenWebhookService.name);

  constructor(
    @InjectModel(Account.name)
    private readonly accountModel: Model<AccountDocument>,
    @InjectModel(Wallet.name)
    private readonly walletModel: Model<WalletDocument>,
    @InjectModel(Transaction.name)
    private readonly transactionModel: Model<TransactionDocument>,
    private readonly notificationService: NotificationService,
    private readonly safeHavenAuditLog: SafeHavenAuditLogService,
    private readonly cacheService: CacheService,
    private readonly eventEmitter: EventEmitter2,
    private readonly merchantDonations: DonationsService,
    private readonly merchantWithdrawals: WithdrawalsService,
  ) {}

  async handleWebhook(payload: SafeHavenWebhookPayload): Promise<void> {
    const { eventType, type, data } = payload;

    this.logger.log(
      `SafeHaven webhook received: eventType=${eventType ?? 'none'}, type=${type ?? 'none'}`,
    );

    this.safeHavenAuditLog.log({
      operation_type: SafeHavenOperationType.WEBHOOK_RECEIVED,
      raw_response: payload as unknown as Record<string, unknown>,
      outcome: 'success',
      reference: data?.paymentReference ?? data?._id ?? null,
    });

    // ── Bypass internal fee sweeps from user transaction history & double-debiting ──
    if (data) {
      const isInternalTransfer =
        data.paymentReference?.startsWith('BPT-SWP-') ||
        data.narration?.startsWith('BridgePay Fee Sweep:') ||
        data.paymentReference?.startsWith('BPT-COM-') ||
        // Payment request transfers: handled entirely in PaymentRequestsService.
        // Bypassed here to prevent double-debit from the user's subaccount.
        data.paymentReference?.startsWith('BPT-PR-');

      if (isInternalTransfer) {
        this.logger.log(
          `SafeHaven webhook ignored (Internal Transfer bypass): ref=${data.paymentReference ?? 'N/A'}, narration=${data.narration ?? 'N/A'}`,
        );
        return;
      }
    }

    // SafeHaven uses two different outer shapes depending on how the webhook
    // was triggered:
    //   account.credit / account.debit  →  eventType = "account.credit"|"account.debit", type = "transfer"
    //   virtualAccount.transfer         →  no eventType, type = "virtualAccount.transfer"
    //   production inward NIP           →  no eventType, type = "transfer", data.type = "Inwards"
    //   production outward NIP          →  no eventType, type = "transfer", data.type = "Outwards"
    const innerType = data?.type?.toLowerCase();
    const isCreditEvent =
      eventType === 'account.credit' ||
      type === 'virtualAccount.transfer' ||
      (type === 'transfer' && innerType === 'inwards');
    const isDebitEvent =
      eventType === 'account.debit' ||
      (type === 'transfer' && innerType === 'outwards');

    if (!isCreditEvent && !isDebitEvent) {
      this.logger.debug(
        `SafeHaven webhook ignored (eventType=${eventType}, type=${type}, data.type=${data?.type ?? 'N/A'})`,
      );
      return;
    }

    if (!data) {
      this.logger.warn('SafeHaven webhook received with no data payload');
      return;
    }

    const payloadData = data;

    // ── Idempotency / Replay Prevention ──────────────────────────────────────
    const eventId =
      payloadData.paymentReference ?? payloadData.sessionId ?? payloadData._id;
    const direction = isCreditEvent ? 'credit' : 'debit';
    const dedupKey = `webhook:sh:${direction}:${eventId}`;

    if (isCreditEvent) {
      // Credits: only act on fully-completed credits to avoid partial-state bugs.
      if (payloadData.status?.toLowerCase() !== 'completed') {
        this.logger.debug(
          `SafeHaven credit webhook skipped — status=${payloadData.status} (not completed)`,
        );
        return;
      }

      // null/undefined responseCode is acceptable (virtualAccount.transfer omits it on success).
      if (
        payloadData.responseCode !== null &&
        payloadData.responseCode !== undefined &&
        payloadData.responseCode !== '00'
      ) {
        this.logger.warn(
          `SafeHaven credit webhook skipped — responseCode=${payloadData.responseCode} (not 00)`,
        );
        return;
      }

      // Deduplicate only after we are sure it's a "Completed" event.
      if (eventId) {
        const acquired = await this.cacheService.set(
          dedupKey,
          '1',
          'EX',
          86_400,
          'NX',
        );
        if (acquired === null) {
          this.logger.warn(
            `Webhook replay detected and skipped: key=${dedupKey}`,
          );
          return;
        }
      }

      await this.handleCreditEvent(eventType, payloadData);
    } else {
      // Debits: SafeHaven sends status "Created" on initiation and "Completed"
      // on settlement. We deduplicate these differently or handle the state transition.
      // For debits, we can allow both but handle them idempotently in the handler.
      const debitFailureStatuses = new Set([
        'failed',
        'canceled',
        'cancelled',
        'reversed',
      ]);
      const statusLower = payloadData.status?.toLowerCase();

      if (payloadData.paymentReference?.startsWith('BPW-')) {
        await this.merchantWithdrawals.applyTransferWebhook(
          payloadData.paymentReference,
          statusLower ?? 'unknown',
        );
        return;
      }
      if (statusLower && debitFailureStatuses.has(statusLower)) {
        this.logger.warn(
          `SafeHaven debit webhook skipped — terminal failure status=${payloadData.status} (paymentReference=${payloadData.paymentReference})`,
        );
        return;
      }

      if (eventId) {
        // For debits, we include the status in the key so we can process both "Created" and "Completed" if needed,
        // although handleDebitEvent is already idempotent.
        const debitDedupKey = `${dedupKey}:${statusLower}`;
        const acquired = await this.cacheService.set(
          debitDedupKey,
          '1',
          'EX',
          86_400,
          'NX',
        );
        if (acquired === null) {
          this.logger.debug(
            `Debit webhook status replay skipped: key=${debitDedupKey}`,
          );
          return;
        }
      }

      await this.handleDebitEvent(payloadData);
    }
  }

  // ─── Credit handler ────────────────────────────────────────────────────────

  private async handleCreditEvent(
    eventType: string | undefined,
    data: SafeHavenWebhookData,
  ): Promise<void> {
    // Derive a credit-side reference that never collides with the outbound debit
    // (reference has a unique constraint on the Transaction schema).
    // Format:  BPT-DR-<ulid>  →  BPT-CR-<ulid>
    // Legacy fallback for any BPT-<ulid> references already in the wild.
    const toCreditRef = (ref: string) =>
      ref.startsWith('BPT-DR-')
        ? ref.replace('BPT-DR-', 'BPT-CR-')
        : `${ref}-CREDIT`;

    const rawIdempotencyKey = data.paymentReference
      ? toCreditRef(data.paymentReference)
      : (data.sessionId ?? data._id);
    const hashedIdempotencyKey = rawIdempotencyKey
      ? createHash('sha256').update(rawIdempotencyKey).digest('hex')
      : undefined;
    const txReference = data.paymentReference
      ? toCreditRef(data.paymentReference)
      : (data.sessionId ?? `SH-${ulid()}`);

    // ── Find the BridgePay account ────────────────────────────────────────────
    // account.credit        → data.account = SafeHaven account _id → match safehaven_id
    // virtualAccount.transfer → creditAccountNumber = virtual account number
    let account: AccountDocument | null = null;

    if (eventType === 'account.credit' && data.account) {
      account = await this.accountModel.findOne({ safehaven_id: data.account });
    }

    if (!account && data.creditAccountNumber) {
      account = await this.accountModel.findOne({
        account_number: data.creditAccountNumber,
      });
    }

    if (!account) {
      const isMerchantCredit = await this.merchantDonations.handleCreditWebhook(
        {
          safehavenAccountId:
            eventType === 'account.credit' ? data.account : undefined,
          creditAccountNumber: data.creditAccountNumber,
          amountNaira: data.amount,
          reference: data.paymentReference ?? data.sessionId ?? data._id,
          // So the credit can be found on the SafeHaven statement before booking.
          sessionId: data.sessionId,
          transactionId: data._id,
          payerName: data.debitAccountName,
          narration: data.narration,
          // SafeHaven marks money coming back from a transfer.
          isReversal: Boolean(data.isReversed || data.reversalReference),
        },
      );
      if (isMerchantCredit) return;

      this.logger.warn(
        `SafeHaven credit webhook: no account found — safehaven_id=${data.account ?? 'N/A'}, creditAccountNumber=${data.creditAccountNumber ?? 'N/A'}`,
      );
      return;
    }

    // ── Find the user's NGN wallet ────────────────────────────────────────────
    const wallet = await this.walletModel.findOne({
      user_id: account.user_id,
      currency_code: 'NGN',
    });

    if (!wallet) {
      this.logger.error(
        `SafeHaven credit webhook: no NGN wallet for user_id=${account.user_id}`,
      );
      return;
    }

    // ── Resolve actual BridgePay sender (replaces SafeHaven intermediary details) ─
    let senderName: string | null = data.debitAccountName ?? null;
    let senderAccountNumber: string | null = data.debitAccountNumber ?? null;

    if (data.paymentReference) {
      const senderTx = await this.transactionModel.findOne({
        reference: data.paymentReference,
        mode: TransactionMode.DEBIT,
      });
      if (senderTx) {
        const senderAccount = await this.accountModel.findOne({
          user_id: senderTx.user_id,
        });
        if (senderAccount) {
          senderName = senderAccount.name ?? senderName;
          senderAccountNumber =
            senderAccount.account_number ?? senderAccountNumber;
        }
      }
    }

    const amountInKobo = nairaToKobo(data.amount!);

    // ── Claim idempotency slot before touching the wallet ─────────────────────
    let tx: TransactionDocument;
    try {
      tx = await this.transactionModel.create({
        user_id: account.user_id,
        amount: amountInKobo,
        fee: {
          bridgepay_fee: 0,
          vat: 0,
          total_bridgepay: 0,
          safehaven_fee: data.fees ?? 0,
          safehaven_vat: data.vat ?? 0,
          safehaven_stamp_duty: data.stampDuty ?? 0,
        },
        balance: null,
        currency_code: 'NGN',
        description: data.narration?.trim() || 'Inbound bank transfer',
        reference: txReference,
        type: TransactionType.BANK_TRANSFER,
        mode: TransactionMode.CREDIT,
        status: TransactionStatus.PENDING,
        idempotency_key: hashedIdempotencyKey,
        meta: {
          provider: 'safehaven',
          safehaven_tx_id: data._id ?? null,
          credit_account_number: data.creditAccountNumber ?? null,
          sender_name: senderName,
          sender_account_number: senderAccountNumber,
          recipient_name:
            account.name || data.creditAccountName || 'BridgePay User',
          recipient_account_number: account.account_number,
          recipient_bank_name: 'BridgePay',
          session_id: data.sessionId ?? null,
          amount_naira: data.amount,
          fees_naira: data.fees ?? 0,
          event_type: eventType ?? data.type ?? null,
        },
      });
    } catch (err) {
      if (
        err &&
        typeof err === 'object' &&
        'code' in err &&
        (err as { code: number }).code === 11000
      ) {
        this.logger.log(
          `SafeHaven credit webhook already processed (reference=${txReference}) — skipping`,
        );
        return;
      }
      throw err;
    }

    // ── Credit the wallet ─────────────────────────────────────────────────────
    const netAmountNaira = data.amount! - (data.fees ?? 0);
    // Convert components to kobo before subtracting to avoid float drift.
    const netAmountInKobo = nairaToKobo(data.amount) - nairaToKobo(data.fees);

    const updatedWallet = await this.walletModel.findOneAndUpdate(
      { _id: wallet._id },
      { $inc: { balance: netAmountInKobo } },
      { new: true },
    );

    if (!updatedWallet) {
      this.logger.error(
        `SafeHaven credit webhook: wallet credit failed for user_id=${account.user_id} — marking transaction FAILED`,
      );
      await this.transactionModel.findByIdAndUpdate(tx._id, {
        status: TransactionStatus.FAILED,
        transaction_status: TransactionStatus.FAILED,
      });
      return;
    }

    // ── Finalise the transaction record ───────────────────────────────────────
    await this.transactionModel.findByIdAndUpdate(tx._id, {
      status: TransactionStatus.COMPLETED,
      transaction_status: TransactionStatus.COMPLETED,
      balance: updatedWallet.balance,
    });

    const fmtNgn = (n: number) =>
      n.toLocaleString('en-NG', {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      });
    const netLabel = fmtNgn(netAmountNaira);
    const feeNote =
      (data.fees ?? 0) > 0
        ? ` (₦${fmtNgn(data.amount!)} received minus ₦${fmtNgn(data.fees!)} transfer fee)`
        : '';

    await this.notificationService.enqueueNotification({
      receiver_id: String(account.user_id),
      activity_type: NotificationActivityType.CREDIT,
      title: 'Wallet Credited',
      message: `Your wallet has been credited with ₦${netLabel}${feeNote}.`,
      reference_id: tx._id.toString(),
      reference_type: 'transaction',
      metadata: {
        balance: updatedWallet.balance,
      },
    });

    // Immediate balance update for UI refresh
    this.notificationService.emitBalanceUpdate(
      String(account.user_id),
      updatedWallet.balance,
    );

    // Notify PaymentRequestsService so it can auto-fund any FUNDING_INITIATED request
    this.eventEmitter.emit('wallet.credited', {
      user_id: String(account.user_id),
      balance_kobo: updatedWallet.balance,
    } satisfies WalletCreditedEvent);

    this.logger.log(
      `SafeHaven credit webhook: credited ₦${data.amount} to user ${account.user_id} (account ${account.account_number}) — new balance ${updatedWallet.balance} kobo`,
    );
  }

  // ─── Debit handler ─────────────────────────────────────────────────────────

  private async handleDebitEvent(data: SafeHavenWebhookData): Promise<void> {
    // Look up the BridgePay account by safehaven_id, fallback to debitAccountNumber.
    let account: AccountDocument | null = null;

    if (data.account) {
      account = await this.accountModel.findOne({ safehaven_id: data.account });
    }
    if (!account && data.debitAccountNumber) {
      account = await this.accountModel.findOne({
        account_number: data.debitAccountNumber,
      });
    }

    if (!account) {
      this.logger.warn(
        `SafeHaven debit webhook: no account found — safehaven_id=${data.account ?? 'N/A'}, debitAccountNumber=${data.debitAccountNumber ?? 'N/A'}`,
      );
      return;
    }

    // ── Check if this is a BridgePay-initiated debit ──────────────────────────
    // If we find a matching DEBIT transaction by paymentReference, the internal
    // wallet has already been debited atomically. We just need to confirm it.
    if (data.paymentReference) {
      const existingTx = await this.transactionModel.findOne({
        reference: data.paymentReference,
        mode: TransactionMode.DEBIT,
      });

      if (existingTx) {
        if (
          existingTx.status === TransactionStatus.PENDING ||
          existingTx.status === TransactionStatus.PROCESSING
        ) {
          await this.transactionModel.findByIdAndUpdate(existingTx._id, {
            status: TransactionStatus.COMPLETED,
            transaction_status: TransactionStatus.COMPLETED,
            'meta.provider_confirmed_at': moment.utc().toDate().toISOString(),
            'meta.provider_safehaven_tx_id': data._id ?? null,
            'meta.provider_session_id': data.sessionId ?? null,
          });
          this.logger.log(
            `SafeHaven debit confirmed via webhook: ref=${data.paymentReference}, account=${account.account_number}`,
          );

          const meta = existingTx.meta as Record<string, unknown> | undefined;
          const recipientName =
            typeof meta?.recipient_name === 'string'
              ? meta.recipient_name
              : 'beneficiary';
          const amountNaira =
            typeof meta?.amount_naira === 'number'
              ? meta.amount_naira
              : koboToNaira(existingTx.amount);

          // Get updated wallet for balance emission and metadata
          const wallet = await this.walletModel.findOne({
            user_id: account.user_id,
            currency_code: 'NGN',
          });
          if (wallet) {
            this.notificationService.emitBalanceUpdate(
              String(account.user_id),
              wallet.balance,
            );
          }

          await this.notificationService.enqueueNotification({
            receiver_id: String(account.user_id),
            activity_type: NotificationActivityType.TRANSFER,
            title: 'Transfer Successful',
            message: `Your transfer of ₦${amountNaira.toLocaleString()} to ${recipientName} was successful.`,
            reference_id: existingTx._id.toString(),
            reference_type: 'transaction',
            metadata: {
              balance: wallet?.balance ?? null,
            },
          });
        } else {
          this.logger.log(
            `SafeHaven debit webhook: tx already ${existingTx.status} (ref=${data.paymentReference}) — skipping`,
          );
        }
        return;
      }
    }

    // ── External / unrecognised debit — debit internal wallet ─────────────────
    // This handles any debit on a user's subaccount that BridgePay did not initiate
    // (e.g. a direct charge applied by SafeHaven).
    const wallet = await this.walletModel.findOne({
      user_id: account.user_id,
      currency_code: 'NGN',
    });

    if (!wallet) {
      this.logger.error(
        `SafeHaven debit webhook: no NGN wallet for user_id=${account.user_id}`,
      );
      return;
    }

    const amountInKobo = nairaToKobo(data.amount!);
    const txReference =
      data.paymentReference ?? data.sessionId ?? `SH-DR-${ulid()}`;
    const hashedIdempotencyKey = createHash('sha256')
      .update(`debit-${txReference}`)
      .digest('hex');

    let tx: TransactionDocument;
    try {
      tx = await this.transactionModel.create({
        user_id: account.user_id,
        amount: amountInKobo,
        fee: {
          bridgepay_fee: 0,
          vat: 0,
          total_bridgepay: 0,
          safehaven_fee: data.fees ?? 0,
          safehaven_vat: data.vat ?? 0,
          safehaven_stamp_duty: data.stampDuty ?? 0,
        },
        balance: null,
        currency_code: 'NGN',
        description: data.narration?.trim() || 'Outbound bank transfer',
        reference: txReference,
        type: TransactionType.BANK_TRANSFER,
        mode: TransactionMode.DEBIT,
        status: TransactionStatus.PENDING,
        idempotency_key: hashedIdempotencyKey,
        meta: {
          provider: 'safehaven',
          safehaven_tx_id: data._id ?? null,
          debit_account_number: data.debitAccountNumber ?? null,
          recipient_name: data.creditAccountName ?? null,
          recipient_account_number: data.creditAccountNumber ?? null,
          session_id: data.sessionId ?? null,
          amount_naira: data.amount,
          fees_naira: data.fees ?? 0,
          event_type: 'account.debit',
          external_debit: true,
        },
      });
    } catch (err) {
      if (
        err &&
        typeof err === 'object' &&
        'code' in err &&
        (err as { code: number }).code === 11000
      ) {
        this.logger.log(
          `SafeHaven external debit webhook already processed (reference=${txReference}) — skipping`,
        );
        return;
      }
      throw err;
    }

    // Debit the wallet with a balance guard to prevent going negative.
    // Convert each component to kobo before summing to avoid float drift.
    const grossAmountInKobo =
      nairaToKobo(data.amount) +
      nairaToKobo(data.fees) +
      nairaToKobo(data.vat) +
      nairaToKobo(data.stampDuty);

    const updatedWallet = await this.walletModel.findOneAndUpdate(
      { _id: wallet._id, balance: { $gte: grossAmountInKobo } },
      { $inc: { balance: -grossAmountInKobo } },
      { new: true },
    );

    if (!updatedWallet) {
      this.logger.error(
        `SafeHaven external debit webhook: insufficient funds for user_id=${account.user_id} — marking FAILED`,
      );
      await this.transactionModel.findByIdAndUpdate(tx._id, {
        status: TransactionStatus.FAILED,
        transaction_status: TransactionStatus.FAILED,
      });
      return;
    }

    await this.transactionModel.findByIdAndUpdate(tx._id, {
      status: TransactionStatus.COMPLETED,
      transaction_status: TransactionStatus.COMPLETED,
      balance: updatedWallet.balance,
    });

    await this.notificationService.enqueueNotification({
      receiver_id: String(account.user_id),
      activity_type: NotificationActivityType.TRANSFER,
      title: 'Wallet Debited',
      message: `Your wallet has been debited with ₦${data.amount!.toLocaleString()}.`,
      reference_id: tx._id.toString(),
      reference_type: 'transaction',
      metadata: {
        balance: updatedWallet.balance,
      },
    });

    // Immediate balance update for UI refresh
    this.notificationService.emitBalanceUpdate(
      String(account.user_id),
      updatedWallet.balance,
    );

    this.logger.log(
      `SafeHaven external debit webhook: ₦${data.amount} debited from user ${account.user_id} (account ${account.account_number}) — new balance ${updatedWallet.balance} kobo`,
    );
  }
}
