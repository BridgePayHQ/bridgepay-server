import * as moment from 'moment';
import { koboToNaira, nairaToKobo } from '@common/utils/money.util';
import { WalletLedgerService } from '../wallets/services/wallet-ledger.service';
import { createHash } from 'crypto';
import { IsObject, IsOptional, IsString } from 'class-validator';
import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { ulid } from 'ulid';
import { CacheService } from '@common/redis/cache.service';
import { Account, AccountDocument } from '../auth/schemas/account.schema';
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
import { DonationsService } from '../merchants/services/donations.service';
import { PayLinkPaymentsService } from '../merchants/services/pay-link-payments.service';
import { WithdrawalsService } from '../merchants/services/withdrawals.service';
import { ConsumerCreditsService } from './services/consumer-credits.service';
import { TransferSettlementService } from '../transfers/services/transfer-settlement.service';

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

/** How long after a bill its SafeHaven debit webhook is expected. */
const BILL_DEBIT_MATCH_MS = 30 * 60 * 1_000;
/** SafeHaven debits a bill less its commission; none is anywhere near this. */
const BILL_DEBIT_MAX_COMMISSION = 0.2;

function debitReferenceOf(data: { paymentReference?: string; sessionId?: string }): string | null {
  return data.paymentReference ?? data.sessionId ?? null;
}

@Injectable()
export class SafeHavenWebhookService {
  private readonly logger = new Logger(SafeHavenWebhookService.name);

  constructor(
    @InjectModel(Account.name)
    private readonly accountModel: Model<AccountDocument>,
    @InjectModel(Transaction.name)
    private readonly transactionModel: Model<TransactionDocument>,
    private readonly notificationService: NotificationService,
    private readonly safeHavenAuditLog: SafeHavenAuditLogService,
    private readonly cacheService: CacheService,
    private readonly merchantDonations: DonationsService,
    private readonly merchantWithdrawals: WithdrawalsService,
    private readonly consumerCredits: ConsumerCreditsService,
    private readonly transferSettlement: TransferSettlementService,
    private readonly walletLedger: WalletLedgerService,
    private readonly payLinkPayments: PayLinkPaymentsService,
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
        // Savings early-break penalty sweeps (no longer run; kept so any old one is ignored).
        data.paymentReference?.startsWith('BPT-SVP-') ||
        data.narration?.startsWith('BridgePay Fee Sweep:') ||
        data.paymentReference?.startsWith('BPT-COM-') ||
        // Payment request transfers: handled entirely in PaymentRequestsService.
        // Bypassed here to prevent double-debit from the user's subaccount.
        data.paymentReference?.startsWith('BPT-PR-') ||
        // Payment request refunds (PR account → user): their row is written
        // by PaymentRequestsService; the balance follows by the sync below.
        data.paymentReference?.startsWith('BPT-REF-') ||
        // BridgePay fee refunds (revenue account → user): their row is
        // written by FeeRefundService once SafeHaven confirms it.
        data.paymentReference?.startsWith('BPT-FRF-');

      if (isInternalTransfer) {
        this.logger.log(
          `SafeHaven webhook ignored (Internal Transfer bypass): ref=${data.paymentReference ?? 'N/A'}, narration=${data.narration ?? 'N/A'}`,
        );
        // No history row, but the money did move: every consumer account it
        // touched is synced from SafeHaven (a forged one changes nothing).
        await this.syncConsumers(data, 'internal transfer webhook');
        return;
      }
    }

    // A payment into one of a share link's temporary accounts: only a
    // prompt to ask SafeHaven what arrived (PayLinkPaymentsService).
    if (
      type === 'virtualAccount.transfer' &&
      data &&
      (await this.payLinkPayments.handleWebhook({
        virtualAccountId:
          typeof data.virtualAccount === 'string' ? data.virtualAccount : null,
        accountNumber: data.creditAccountNumber ?? null,
      }))
    ) {
      return;
    }

    // SafeHaven uses two different outer shapes depending on how the webhook
    // was triggered:
    //   account.credit / account.debit  →  eventType = "account.credit"|"account.debit", type = "transfer"
    //   virtualAccount.transfer         →  no eventType, type = "virtualAccount.transfer"
    //   production inward NIP           →  no eventType, type = "transfer", data.type = "Inwards"
    //   production outward NIP          →  no eventType, type = "transfer", data.type = "Outwards"
    //   outward.transfer                →  eventType = "outward.transfer", type = "transfer.outward":
    //                                      the FINAL result (Completed / Reversed) of a transfer whose
    //                                      account.debit ("Created") came earlier; paymentReference is ours.
    const innerType = data?.type?.toLowerCase();
    const isOutwardResult =
      eventType === 'outward.transfer' || type === 'transfer.outward';
    const isCreditEvent =
      eventType === 'account.credit' ||
      type === 'virtualAccount.transfer' ||
      (type === 'transfer' && innerType === 'inwards');
    const isDebitEvent =
      eventType === 'account.debit' ||
      isOutwardResult ||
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
    // An outward result has its own key: its status may equal the earlier
    // account.debit's, and it must not be taken for a replay of it.
    const direction = isCreditEvent
      ? 'credit'
      : isOutwardResult
        ? 'outward'
        : 'debit';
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

      await this.releaseOnFailure(eventId ? dedupKey : null, () =>
        this.handleCreditEvent(eventType, payloadData),
      );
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
      // Consumer transfers (BPT-DR-…): the claimed status is checked with a
      // SafeHaven status query before the held transfer is completed or
      // refunded (TransferSettlementService), failures included. SafeHaven's
      // statement puts its session id in paymentReference and ours in the
      // narration, so our reference is looked for in both; the session id
      // is kept, because on live it is the only key the status query finds.
      const consumerRef = payloadData.paymentReference?.startsWith('BPT-DR-')
        ? payloadData.paymentReference
        : (payloadData.narration ?? '').split('|').map((p) => p.trim()).find((p) => /^BPT-DR-[0-9A-Z]{26}$/.test(p));
      if (consumerRef) {
        const sessionId =
          payloadData.sessionId ??
          (payloadData.paymentReference !== consumerRef ? payloadData.paymentReference : undefined);
        await this.transferSettlement.rememberSessionId(consumerRef, sessionId);
      }
      if (
        consumerRef &&
        (await this.transferSettlement.applyTransferWebhook(
          consumerRef,
          statusLower ?? 'unknown',
        ))
      ) {
        // Settled (or not) on SafeHaven's status query first, so a capture
        // lands before the sync; then master follows SafeHaven.
        await this.syncConsumers(payloadData, 'transfer debit webhook');
        return;
      }
      if (statusLower && debitFailureStatuses.has(statusLower)) {
        this.logger.warn(
          `SafeHaven debit webhook skipped — terminal failure status=${payloadData.status} (paymentReference=${payloadData.paymentReference})`,
        );
        await this.syncConsumers(payloadData, 'failed debit webhook');
        return;
      }

      // The result of a transfer that isn't a consumer transfer or payout
      // above: it may settle one of our own held debits (bill, gift, payment
      // request, older transfer) by its reference, but it never books an
      // outside debit. The account.debit that came earlier already did, under
      // SafeHaven's reference, so a second row would show the money twice.
      const bookOutsideDebit = !isOutwardResult;

      let debitDedupKey: string | null = null;
      if (eventId) {
        // For debits, we include the status in the key so we can process both "Created" and "Completed" if needed,
        // although handleDebitEvent is already idempotent.
        debitDedupKey = `${dedupKey}:${statusLower}`;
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

      await this.releaseOnFailure(debitDedupKey, () =>
        this.handleDebitEvent(payloadData, bookOutsideDebit),
      );
    }
  }

  /**
   * Runs a handler under the replay lock just taken. If it fails, the lock
   * is released, so the retry of this event (the webhook queue's, or
   * SafeHaven's re-delivery) is processed instead of skipped as a replay:
   * a lock held over a failure would lose the event for 24 hours.
   * The bookings themselves are idempotent (unique references), so a
   * retry after a partial run cannot book twice.
   */
  private async releaseOnFailure(
    key: string | null,
    run: () => Promise<void>,
  ): Promise<void> {
    try {
      await run();
    } catch (err) {
      if (key) {
        await this.cacheService.del(key).catch((delErr: unknown) =>
          this.logger.error(
            `Could not release webhook lock ${key} after a failure; a retry within 24h will be skipped`,
            delErr,
          ),
        );
      }
      throw err;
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
    // Never random: a re-delivered webhook must map to the same reference.
    const txReference = data.paymentReference
      ? toCreditRef(data.paymentReference)
      : (data.sessionId ?? `SH-${data._id}`);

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
          // The bank partner's charge on it, taken before the purpose is credited.
          feesNaira: data.fees,
        },
      );
      if (isMerchantCredit) return;

      this.logger.warn(
        `SafeHaven credit webhook: no account found — safehaven_id=${data.account ?? 'N/A'}, creditAccountNumber=${data.creditAccountNumber ?? 'N/A'}`,
      );
      return;
    }

    // ── The balance: from SafeHaven, never from the webhook's amount ─────────
    // The webhook is public and unsigned: its amount is only a claim. It
    // only prompts a sync of master from SafeHaven, so a forged one changes
    // nothing. The history row and notification wait for the statement
    // (ConsumerCreditsService, P0.6).
    await this.syncUser(String(account.user_id), 'credit webhook');

    if (!data.paymentReference && !data.sessionId && !data._id) {
      this.logger.warn(
        `SafeHaven credit webhook for user ${account.user_id} has no reference, session id or id; ignored`,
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

    const status = await this.consumerCredits.receive({
      userId: String(account.user_id),
      accountNumber: account.account_number ?? null,
      safehavenAccountId: account.safehaven_id ?? null,
      reference: txReference,
      idempotencyKey: hashedIdempotencyKey ?? null,
      paymentReference: data.paymentReference ?? null,
      sessionId: data.sessionId ?? null,
      safehavenTxId: data._id ?? null,
      amountNaira: Number(data.amount ?? 0),
      feesNaira: Number(data.fees ?? 0),
      vatNaira: Number(data.vat ?? 0),
      stampDutyNaira: Number(data.stampDuty ?? 0),
      narration: data.narration ?? null,
      senderName,
      senderAccountNumber,
      recipientName: account.name || data.creditAccountName || null,
      creditAccountNumber: data.creditAccountNumber ?? null,
      eventType: eventType ?? data.type ?? null,
      isReversal: Boolean(data.isReversed || data.reversalReference),
      // Money back from one of our own transfers is settled by the transfer,
      // never credited twice (ConsumerCreditsService.reversalGate).
      reversalReference: data.reversalReference ?? null,
    });

    this.logger.log(
      `SafeHaven credit webhook ${txReference} for user ${account.user_id} (account ${account.account_number}): ${status}`,
    );
  }

  // ─── Debit handler ─────────────────────────────────────────────────────────

  private async handleDebitEvent(
    data: SafeHavenWebhookData,
    bookOutsideDebit = true,
  ): Promise<void> {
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
    // If we find a matching DEBIT transaction by paymentReference, its money
    // is held in the wallet ledger; the payment's own flow settles it.
    // SafeHaven may put its own session id in paymentReference and ours in
    // the narration ("<kind>|<note>|<our reference>|<name>"): try both, so
    // our own debits are never mistaken for outside ones.
    const candidates = [
      data.paymentReference,
      ...(data.narration ?? '').split('|').map((p) => p.trim()).filter((p) => /^[A-Z]{2,5}(-[A-Z]{2,4})*-[0-9A-Za-z]{16,}$/.test(p)),
    ].filter((r): r is string => !!r);
    if (candidates.length) {
      const existingTx = await this.transactionModel.findOne({
        reference: { $in: candidates },
        mode: TransactionMode.DEBIT,
      });
      if (existingTx && existingTx.reference !== data.paymentReference) {
        data = { ...data, paymentReference: existingTx.reference };
      }

      // A payment-request funding is settled by the payment-request flow
      // (status query, then the request is marked FUNDED). Completing the
      // row here would leave the request waiting for ever. Keep the session
      // id for its status check and leave it.
      if (existingTx && existingTx.type === TransactionType.PAYMENT_REQUEST) {
        if (data.sessionId && !existingTx.meta?.provider_session_id) {
          await this.transactionModel.updateOne(
            { _id: existingTx._id },
            { $set: { 'meta.provider_session_id': data.sessionId } },
          );
        }
        this.logger.log(
          `SafeHaven debit webhook for payment request ${existingTx.reference} (${existingTx.status}): left to the payment-request flow`,
        );
        await this.syncUser(String(account.user_id), 'payment request debit webhook');
        return;
      }

      if (existingTx) {
        // A bill is settled from SafeHaven's bill status, not a debit webhook.
        if ((existingTx.meta as Record<string, unknown> | undefined)?.bill) {
          await this.syncUser(String(account.user_id), 'bill debit webhook');
          return;
        }
        // An in-app gift is settled by GivingService / GivingRecoveryService
        // (status query), which also books the organisation's side. Marking
        // it COMPLETED here would strand a Pending gift unbooked (P0.10, F1).
        if (
          (existingTx.meta as Record<string, unknown> | undefined)?.donation
        ) {
          this.logger.log(
            `SafeHaven debit webhook for gift ${data.paymentReference} (${existingTx.status}): left to giving recovery`,
          );
          await this.syncUser(String(account.user_id), 'gift debit webhook');
          return;
        }
        // A held consumer transfer is never completed on the webhook's
        // word (handled above by TransferSettlementService).
        if ((existingTx.meta as Record<string, unknown> | undefined)?.settlement) {
          this.logger.log(
            `SafeHaven debit webhook for transfer ${data.paymentReference} (${existingTx.status}): left to transfer settlement`,
          );
          await this.syncUser(String(account.user_id), 'transfer debit webhook');
          return;
        }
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

          // An older payment held under the ledger: capture its hold (once),
          // then master follows SafeHaven.
          await this.walletLedger.capture(existingTx.reference, {}, { sync: false });
          const wallet = await this.syncUser(String(account.user_id), 'debit webhook');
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
          await this.syncUser(String(account.user_id), 'debit webhook');
        }
        return;
      }
    }

    if (!bookOutsideDebit) {
      this.logger.log(
        `SafeHaven outward.transfer result for ${data.paymentReference ?? data.sessionId ?? 'N/A'} (${data.status ?? 'N/A'}) matches none of our debits; no row (its account.debit booked it)`,
      );
      await this.syncUser(String(account.user_id), 'outward transfer result');
      return;
    }

    // ── External / unrecognised debit (e.g. a charge applied by SafeHaven) ───
    // The money has left the sub-account: master follows SafeHaven by a
    // sync (P0.8). The webhook's amount is used only for the history row.
    const amountInKobo = nairaToKobo(data.amount!);

    // SafeHaven's debit for a bill may carry its own reference, not ours. The
    // bill is already in the history, so don't list the same money twice.
    const matchingBill = await this.claimBillForDebit(
      account.user_id,
      amountInKobo,
      data.narration,
      debitReferenceOf(data),
    );
    if (matchingBill) {
      await this.syncUser(String(account.user_id), 'bill debit webhook');
      return;
    }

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
        await this.syncUser(String(account.user_id), 'outside debit webhook (replay)');
        return;
      }
      throw err;
    }

    const grossAmountInKobo =
      nairaToKobo(data.amount) +
      nairaToKobo(data.fees) +
      nairaToKobo(data.vat) +
      nairaToKobo(data.stampDuty);

    const updatedWallet = await this.walletLedger
      .debitObserved(
        String(account.user_id),
        txReference,
        grossAmountInKobo,
        'outside debit webhook',
      )
      .catch((err: unknown) => {
        this.logger.warn(
          `Balance sync after outside debit ${txReference} failed: ${err instanceof Error ? err.message : String(err)}`,
        );
        return null;
      });
    if (!updatedWallet) {
      this.logger.error(
        `SafeHaven external debit webhook: no NGN wallet for user_id=${account.user_id} (ref=${txReference})`,
      );
      await this.transactionModel.findByIdAndUpdate(tx._id, {
        status: TransactionStatus.FAILED,
        transaction_status: TransactionStatus.FAILED,
      });
      return;
    }

    // Below zero: SafeHaven now holds less than the user's savings, holds
    // and fees owed. Recorded, alerted (MerchantOpsAlertsService), shown as 0.
    const overdrawn = updatedWallet.balance < 0;
    await this.transactionModel.findByIdAndUpdate(tx._id, {
      status: TransactionStatus.COMPLETED,
      transaction_status: TransactionStatus.COMPLETED,
      balance: updatedWallet.balance,
      ...(overdrawn && {
        'meta.overdrawn': true,
        'meta.shortfall_kobo': Math.min(
          grossAmountInKobo,
          -updatedWallet.balance,
        ),
      }),
    });

    if (overdrawn) {
      this.logger.error(
        `SafeHaven external debit of ${grossAmountInKobo} kobo (ref=${txReference}) took user ${account.user_id}'s available balance below zero: ${updatedWallet.balance} kobo. Recorded as completed; check the charge with SafeHaven.`,
      );
    }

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
      Math.max(0, updatedWallet.balance),
    );

    this.logger.log(
      `SafeHaven external debit webhook: ₦${data.amount} debited from user ${account.user_id} (account ${account.account_number}) — new balance ${updatedWallet.balance} kobo`,
    );
  }

  // ─── Balance sync ──────────────────────────────────────────────────────────

  /**
   * Master follows SafeHaven on every webhook for a consumer account (credit
   * or debit). Never throws: a failed read keeps the stored master, and the
   * next webhook, spend or background sync tries again.
   */
  /**
   * The bill a SafeHaven debit paid for, claimed so no other debit matches
   * it. SafeHaven debits a bill less its commission (₦48.50 for ₦50 of MTN
   * airtime), so the debit may be up to BILL_DEBIT_MAX_COMMISSION below the
   * bill. A bill whose number is in the narration ("Airtime-0803…") wins,
   * then the one closest in amount.
   */
  private async claimBillForDebit(
    userId: unknown,
    debitKobo: number,
    narration: string | undefined,
    debitReference: string | null,
  ): Promise<TransactionDocument | null> {
    const candidates = await this.transactionModel
      .find({
        user_id: userId,
        type: TransactionType.BILL_PAYMENT,
        mode: TransactionMode.DEBIT,
        amount: { $gte: debitKobo, $lte: Math.ceil(debitKobo / (1 - BILL_DEBIT_MAX_COMMISSION)) },
        status: { $in: [TransactionStatus.PROCESSING, TransactionStatus.COMPLETED] },
        created_at: { $gte: new Date(Date.now() - BILL_DEBIT_MATCH_MS) },
        'meta.safehaven_debit_matched': { $ne: true },
      })
      .sort({ created_at: -1 })
      .limit(10);
    const inNarration = (bill: TransactionDocument) => {
      const number = (bill.meta as Record<string, unknown> | undefined)?.customer_number;
      return typeof number === 'string' && number.length > 0 && (narration ?? '').includes(number);
    };
    candidates.sort(
      (a, b) =>
        Number(inNarration(b)) - Number(inNarration(a)) ||
        a.amount - debitKobo - (b.amount - debitKobo),
    );
    for (const bill of candidates) {
      const claimed = await this.transactionModel.findOneAndUpdate(
        { _id: bill._id, 'meta.safehaven_debit_matched': { $ne: true } },
        {
          $set: {
            'meta.safehaven_debit_matched': true,
            'meta.safehaven_debit_reference': debitReference,
            'meta.safehaven_debit_kobo': debitKobo,
          },
        },
        { new: true },
      );
      if (claimed) return claimed;
    }
    return null;
  }

  private async syncUser(userId: string, reason: string) {
    try {
      const result = await this.walletLedger.syncMaster(userId, { reason });
      if (result.wallet && result.fetched) {
        this.notificationService.emitBalanceUpdate(
          userId,
          Math.max(0, result.wallet.balance),
        );
      }
      return result.wallet;
    } catch (err) {
      this.logger.warn(
        `Balance sync for user ${userId} after ${reason} failed: ${err instanceof Error ? err.message : String(err)}`,
      );
      return null;
    }
  }

  /** Syncs every consumer sub-account a webhook names (either side). */
  private async syncConsumers(
    data: SafeHavenWebhookData,
    reason: string,
  ): Promise<void> {
    const or: Record<string, unknown>[] = [];
    if (data.account) or.push({ safehaven_id: data.account });
    if (data.creditAccountNumber) or.push({ account_number: data.creditAccountNumber });
    if (data.debitAccountNumber) or.push({ account_number: data.debitAccountNumber });
    if (!or.length) return;
    const accounts = await this.accountModel
      .find({ $or: or })
      .select('user_id')
      .lean();
    const users = [...new Set(accounts.map((a) => String(a.user_id)))];
    for (const userId of users) await this.syncUser(userId, reason);
  }
}
