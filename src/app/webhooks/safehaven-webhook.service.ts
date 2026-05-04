import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { ulid } from 'ulid';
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

// ─── Payload types (mirrors the actual SafeHaven webhook schema) ──────────────

export class SafeHavenWebhookData {
  _id?: string;
  /** SafeHaven internal `_id` of the credited account (present on account.credit). */
  account?: string;
  /** SafeHaven internal `_id` of the virtual sub-account (present on virtualAccount.transfer). */
  virtualAccount?: string;
  sessionId?: string;
  paymentReference?: string;
  /** The account number that received the credit — the user's virtual account number. */
  creditAccountNumber?: string;
  creditAccountName?: string;
  debitAccountName?: string;
  debitAccountNumber?: string;
  narration?: string;
  /** Amount in Naira (decimal). */
  amount?: number;
  fees?: number;
  vat?: number;
  stampDuty?: number;
  /** "00" means success; anything else is a failure. */
  responseCode?: string | null;
  responseMessage?: string | null;
  /** "Completed" | "Created" | "Failed" etc. */
  status?: string;
  isReversed?: boolean;
  [key: string]: unknown;
}

export class SafeHavenWebhookPayload {
  /**
   * Present on account-level events: "account.credit" | "account.debit".
   * Absent on "virtualAccount.transfer" events.
   */
  eventType?: string;
  /**
   * Present on all events: "transfer" (for account.credit/debit)
   * or "virtualAccount.transfer".
   */
  type?: string;
  data?: SafeHavenWebhookData;
  [key: string]: unknown;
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
  ) {}

  async handleWebhook(payload: SafeHavenWebhookPayload): Promise<void> {
    const { eventType, type, data } = payload;

    this.logger.log(
      `SafeHaven webhook: eventType=${eventType ?? 'none'}, type=${type ?? 'none'}`,
    );

    const isCreditEvent =
      eventType === 'account.credit' || type === 'virtualAccount.transfer';

    if (!isCreditEvent) {
      this.logger.debug(
        `SafeHaven webhook ignored (eventType=${eventType}, type=${type})`,
      );
      return;
    }

    if (!data) {
      this.logger.warn('SafeHaven credit webhook received with no data payload');
      return;
    }

    // Only process fully settled credits.
    const normalizedStatus = data.status?.toLowerCase();
    if (normalizedStatus !== 'completed') {
      this.logger.debug(
        `SafeHaven webhook skipped — status=${data.status} (not completed)`,
      );
      return;
    }

    // Reversed transactions must never be credited.
    if (data.isReversed) {
      this.logger.warn(
        `SafeHaven webhook skipped — transaction is reversed (paymentReference=${data.paymentReference})`,
      );
      return;
    }

    // responseCode "00" = success. Some payloads omit it; treat null as ok for
    // virtualAccount.transfer which sets responseCode "00" on Completed status.
    if (data.responseCode !== null && data.responseCode !== undefined && data.responseCode !== '00') {
      this.logger.warn(
        `SafeHaven webhook skipped — responseCode=${data.responseCode} (not 00)`,
      );
      return;
    }

    if (!data.amount || data.amount <= 0) {
      this.logger.warn(`SafeHaven webhook has invalid amount=${data.amount}`);
      return;
    }

    // ── Idempotency ───────────────────────────────────────────────────────────
    const idempotencyKey = data.paymentReference ?? data.sessionId ?? data._id;
    if (idempotencyKey) {
      const existing = await this.transactionModel.findOne({
        idempotency_key: idempotencyKey,
      });
      if (existing) {
        this.logger.log(
          `SafeHaven webhook already processed (idempotency_key=${idempotencyKey}) — skipping`,
        );
        return;
      }
    }

    // ── Find the BridgePay account ────────────────────────────────────────────
    // account.credit  → data.account holds SafeHaven's _id (matches our safehaven_id)
    // virtualAccount.transfer → data.creditAccountNumber holds the account number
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
      this.logger.warn(
        `SafeHaven webhook: no account found — safehaven_id=${data.account ?? 'N/A'}, creditAccountNumber=${data.creditAccountNumber ?? 'N/A'}`,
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
        `SafeHaven webhook: no NGN wallet for user_id=${account.user_id}`,
      );
      return;
    }

    // ── Credit the wallet (SafeHaven amount is in Naira; wallet stores kobo) ─
    const amountInKobo = Math.round(data.amount * 100);

    const updatedWallet = await this.walletModel.findOneAndUpdate(
      { _id: wallet._id },
      { $inc: { balance: amountInKobo } },
      { new: true },
    );

    if (!updatedWallet) {
      this.logger.error(
        `SafeHaven webhook: wallet credit failed for user_id=${account.user_id}`,
      );
      return;
    }

    // ── Record the inbound transaction ────────────────────────────────────────
    const txReference = data.paymentReference ?? data.sessionId ?? `SH-${ulid()}`;

    const tx = await this.transactionModel.create({
      user_id: account.user_id,
      amount: amountInKobo,
      fee: Math.round((data.fees ?? 0) * 100),
      balance: updatedWallet.balance,
      currency_code: 'NGN',
      description: data.narration?.trim() || 'Inbound bank transfer',
      reference: txReference,
      type: TransactionType.BANK_TRANSFER,
      mode: TransactionMode.CREDIT,
      status: TransactionStatus.COMPLETED,
      idempotency_key: idempotencyKey,
      meta: {
        provider: 'safehaven',
        safehaven_tx_id: data._id ?? null,
        credit_account_number: data.creditAccountNumber ?? null,
        debit_account_name: data.debitAccountName ?? null,
        debit_account_number: data.debitAccountNumber ?? null,
        session_id: data.sessionId ?? null,
        amount_naira: data.amount,
        fees_naira: data.fees ?? 0,
        event_type: eventType ?? type ?? null,
      },
    });

    await this.notificationService.enqueueNotification({
      receiver_id: String(account.user_id),
      activity_type: NotificationActivityType.ACCOUNT,
      title: 'Wallet Credited',
      message: `Your wallet has been credited with ₦${data.amount} via inbound transfer.`,
      reference_id: tx._id.toString(),
      reference_type: 'transaction',
    });

    this.logger.log(
      `SafeHaven webhook: credited ₦${data.amount} to user ${account.user_id} (account ${account.account_number}) — wallet balance now ${updatedWallet.balance} kobo`,
    );
  }
}
