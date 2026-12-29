import {
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { ulid } from 'ulid';
import { AuthException } from '@common/exceptions/auth.exception';
import { CustomException } from '@common/exceptions/custom.exception';
import { ProviderException } from '@common/exceptions/provider.exception';
import { ValidationException } from '@common/exceptions/validation.exception';
import { ErrorCodes } from '@common/exceptions/error-codes.enum';
import { SafeHavenService } from '@common/http/safehaven/safehaven.service';
import {
  SafeHavenAuditLogService,
  SafeHavenOperationType,
} from '../../audit/safehaven-audit-log.service';
import {
  Merchant,
  MerchantDocument,
  MerchantStatus,
} from '../schemas/merchant.schema';
import {
  Purpose,
  PurposeDocument,
  PurposeStatus,
} from '../schemas/purpose.schema';
import {
  Withdrawal,
  WithdrawalBeneficiary,
  WithdrawalDocument,
  type WithdrawalSafeHavenCharges,
  WithdrawalKind,
  WithdrawalQuote,
  WithdrawalQuoteDocument,
  WithdrawalStatus,
} from '../schemas/withdrawal.schema';
import { CreateWithdrawalDto, QuoteWithdrawalDto } from '../dtos/ledger.dto';
import { MerchantsService } from './merchants.service';
import { MerchantNotificationsService } from './merchant-notifications.service';
import { MerchantTransferLimitsService } from './merchant-transfer-limits.service';
import { MerchantNotificationType } from '../schemas/merchant-notification.schema';
import { assertRole, CAN_MOVE_MONEY } from '../merchant-roles';
import {
  classifyProviderFailure,
  safeHavenChargesKobo,
  statusFromQuery,
} from '../provider-outcome';
import {
  priceTransfer,
  pricingTierForLevel,
  stampDutyEstimateKobo,
  type TransferFeeBreakdown,
} from '../transfer-pricing';
import { PricingService } from '../../pricing/pricing.service';
import { MerchantFeeSweepService } from './merchant-fee-sweep.service';
import { isSafeHavenMocked } from '../safehaven-mock';
import { creditPurpose } from '../purpose-credit';
import { statusQueryKey } from '../status-query-key';
import { EventEmitter2 } from '@nestjs/event-emitter';
import {
  ReferralEvents,
  type ReferralTransactionCompletedPayload,
} from '../../referral/events/referral.events';
import { bridgepayShareOfFee } from '../fee-sweep';
import { PayLinkHoldService, type PocketHold } from './pay-link-hold.service';

/** How long one payout may hold its organisation's payout lock. */
const PAYOUT_LOCK_MS = 10 * 1_000;

export const QUOTE_TTL_MS = 10 * 60 * 1_000;
/**
 * ₦50: the least a withdrawal or a transfer can be. Kept above zero so the
 * fee (₦15.75 at Tier 1 for another bank) never outweighs the payout by far.
 * Mirrored in bridgepay-business utils/payout.ts MIN_PAYOUT_KOBO.
 */
export const MIN_WITHDRAWAL_KOBO = 5_000;
const RECENT_LIMIT = 10;

/**
 * Payouts from a purpose. A withdrawal goes to the organisation's verified
 * settlement account (MER-17..23, NFR-27). A transfer goes to any other
 * account (see MerchantTransfersService for its quote) and is open to every
 * organisation type. Both are two steps: a quote (pricing + name enquiry) that
 * the staff member reviews, then creation confirmed with their passcode,
 * which debits the purpose and sends the SafeHaven transfer.
 */
@Injectable()
export class WithdrawalsService {
  private readonly logger = new Logger(WithdrawalsService.name);

  constructor(
    private readonly eventEmitter: EventEmitter2,
    private readonly feeSweep: MerchantFeeSweepService,
    private readonly pricing: PricingService,
    @InjectModel(Withdrawal.name)
    private readonly withdrawalModel: Model<WithdrawalDocument>,
    @InjectModel(WithdrawalQuote.name)
    private readonly quoteModel: Model<WithdrawalQuoteDocument>,
    @InjectModel(Purpose.name)
    private readonly purposeModel: Model<PurposeDocument>,
    @InjectModel(Merchant.name)
    private readonly merchantModel: Model<MerchantDocument>,
    private readonly configService: ConfigService,
    private readonly merchantsService: MerchantsService,
    private readonly safeHavenService: SafeHavenService,
    private readonly safeHavenAuditLog: SafeHavenAuditLogService,
    private readonly notifications: MerchantNotificationsService,
    private readonly transferLimits: MerchantTransferLimitsService,
    /** Payment link money waits 24 hours before it can leave (optional in unit tests). */
    @Optional()
    private readonly payLinkHold?: PayLinkHoldService,
  ) {}

  // ─── Reads ────────────────────────────────────────────────────────────────

  async getOverview(staffId: string) {
    const { merchant } = await this.merchantsService.getContext(staffId);
    const merchantId = merchant._id.toString();
    const [purposes, recent, transfers] = await Promise.all([
      this.purposeModel
        .find({ merchant_id: merchantId, status: PurposeStatus.ACTIVE })
        .sort({ is_default: -1, created_at: 1 })
        .lean(),
      this.withdrawalModel
        .find({ merchant_id: merchantId })
        .sort({ created_at: -1 })
        .limit(RECENT_LIMIT)
        .lean(),
      this.transferView(merchant),
    ]);
    const names = new Map(purposes.map((p) => [String(p._id), p]));
    const blocker = this.blockerFor(merchant, WithdrawalKind.SETTLEMENT);
    const holds = (await this.payLinkHold?.byPocket(merchantId)) ?? new Map<string, PocketHold>();

    return {
      settlement_account: this.toSettlementView(merchant),
      can_withdraw: blocker === null,
      blocked_reason: blocker,
      transfers,
      purposes: purposes.map((p) => ({
        id: String(p._id),
        name: p.name,
        icon: p.icon,
        color: p.color,
        // What can leave now; payment link money waits 24 hours.
        available_kobo: PayLinkHoldService.available(
          p.balance_kobo,
          holds.get(String(p._id)) ?? { held_kobo: 0 },
        ),
        balance_kobo: p.balance_kobo,
        held_kobo: holds.get(String(p._id))?.held_kobo ?? 0,
        held_until: holds.get(String(p._id))?.next_release_at ?? null,
      })),
      recent: recent.map((w) => this.toListItem(w, names.get(w.purpose_id))),
    };
  }

  /** One of this organisation's payouts or transfers. */
  async get(staffId: string, id: string) {
    const { merchant } = await this.merchantsService.getContext(staffId);
    const withdrawal = Types.ObjectId.isValid(id)
      ? await this.withdrawalModel
          .findOne({ _id: id, merchant_id: merchant._id.toString() })
          .lean()
      : null;
    if (!withdrawal) throw new NotFoundException('Transfer not found');
    const purpose = await this.purposeModel
      .findById(withdrawal.purpose_id)
      .lean();
    return this.toListItem(withdrawal, purpose);
  }

  // ─── Quote ────────────────────────────────────────────────────────────────

  /** Prices a payout and confirms the beneficiary by name enquiry (MER-18/19). */
  async quote(staffId: string, dto: QuoteWithdrawalDto) {
    const { merchant, staff } = await this.merchantsService.getContext(staffId);
    assertRole(staff, CAN_MOVE_MONEY, 'request a withdrawal');
    const merchantId = merchant._id.toString();

    const blocker = this.blockerFor(merchant, WithdrawalKind.SETTLEMENT);
    if (blocker)
      throw new AuthException(blocker, ErrorCodes.INSUFFICIENT_PERMISSIONS);
    const settlement = merchant.settlement_account!;

    const purpose = await this.purposeModel.findOne({
      _id: dto.purpose_id,
      merchant_id: merchantId,
      status: PurposeStatus.ACTIVE,
    });
    if (!purpose) throw new NotFoundException('Purpose not found');

    if (dto.amount_kobo < MIN_WITHDRAWAL_KOBO) {
      throw new ValidationException(
        `The minimum withdrawal is ₦${MIN_WITHDRAWAL_KOBO / 100}.`,
        { amount_kobo: [`Enter at least ${MIN_WITHDRAWAL_KOBO} kobo.`] },
        ErrorCodes.VALIDATION_ERROR,
      );
    }
    const feeBreakdown = await this.payoutPrice(
      merchantId,
      settlement.bank_code,
      dto.amount_kobo,
    );
    const feeKobo = feeBreakdown.total_kobo;
    const totalKobo = dto.amount_kobo + feeKobo;
    if (totalKobo > purpose.balance_kobo) {
      throw new CustomException(
        `${purpose.name} has ${(purpose.balance_kobo / 100).toLocaleString('en-NG')} naira available; this payout needs ${(totalKobo / 100).toLocaleString('en-NG')} including the fee.`,
        400,
        ErrorCodes.INSUFFICIENT_FUNDS,
      );
    }
    await this.payLinkHold?.assertAvailable(
      merchantId,
      purpose,
      totalKobo,
      'payout',
    );

    // Name enquiry re-confirms the settlement account each time (MER-19).
    let enquiryRef: string | null = null;
    let accountName = settlement.account_name;
    if (!this.isSafeHavenMocked()) {
      const enquiry = await this.safeHavenService.transfers().nameEnquiry({
        bankCode: settlement.bank_code,
        accountNumber: settlement.account_number,
      });
      enquiryRef = enquiry.sessionId;
      accountName = enquiry.accountName || accountName;
    }

    const beneficiary: WithdrawalBeneficiary = {
      bank_name: settlement.bank_name,
      bank_code: settlement.bank_code,
      account_number: settlement.account_number,
      account_name: accountName,
    };
    const expiresAt = new Date(Date.now() + QUOTE_TTL_MS);
    const quote = await this.quoteModel.create({
      merchant_id: merchantId,
      purpose_id: purpose._id.toString(),
      staff_id: staffId,
      amount_kobo: dto.amount_kobo,
      fee_kobo: feeKobo,
      fee_breakdown: feeBreakdown,
      total_debit_kobo: totalKobo,
      beneficiary,
      name_enquiry_reference: enquiryRef,
      expires_at: expiresAt,
    });

    return {
      quote_id: quote._id.toString(),
      purpose: {
        id: purpose._id.toString(),
        name: purpose.name,
        icon: purpose.icon,
        color: purpose.color,
      },
      amount_kobo: dto.amount_kobo,
      fee_kobo: feeKobo,
      total_debit_kobo: totalKobo,
      /**
       * Estimate of the stamp duty SafeHaven takes on top (interbank only):
       * for display, not part of fee_kobo or total_debit_kobo.
       */
      stamp_duty_kobo: stampDutyEstimateKobo(
        dto.amount_kobo,
        this.pricing.current().schedule,
        { internal: feeBreakdown.internal },
      ),
      beneficiary: {
        bank_name: beneficiary.bank_name,
        account_name: beneficiary.account_name,
        account_last4: beneficiary.account_number.slice(-4),
        verified: true,
      },
      expires_at: expiresAt.toISOString(),
    };
  }

  // ─── Create ───────────────────────────────────────────────────────────────

  /**
   * Confirms a quote with the staff member's passcode, debits the purpose
   * and sends the transfer. The same idempotency key always returns the
   * withdrawal it first created (BKD-03).
   *
   * `kind` is the endpoint's, not the client's: a quote priced for the
   * settlement account can only be confirmed as a withdrawal, and a transfer
   * quote only as a transfer.
   */
  async create(
    staffId: string,
    dto: CreateWithdrawalDto,
    idempotencyKey: string,
    kind: WithdrawalKind = WithdrawalKind.SETTLEMENT,
  ) {
    const isTransfer = kind === WithdrawalKind.TRANSFER;
    const { merchant, staff } = await this.merchantsService.getContext(staffId);
    assertRole(
      staff,
      CAN_MOVE_MONEY,
      isTransfer ? 'send a transfer' : 'withdraw',
    );
    const merchantId = merchant._id.toString();

    // Scoped to this organisation: a key is only "the same request" when it
    // comes from the same organisation, never across tenants.
    const existing = await this.withdrawalModel
      .findOne({ idempotency_key: idempotencyKey, merchant_id: merchantId })
      .lean();
    if (existing) {
      const purpose = await this.purposeModel
        .findById(existing.purpose_id)
        .lean();
      return this.toListItem(existing, purpose ?? undefined);
    }

    const blocker = this.blockerFor(merchant, kind);
    if (blocker) {
      // A transfer answers 403: the session is fine, the organisation may not
      // transfer yet. Withdrawals keep the 401 their clients already handle.
      throw isTransfer
        ? new CustomException(blocker, 403, ErrorCodes.INSUFFICIENT_PERMISSIONS)
        : new AuthException(blocker, ErrorCodes.INSUFFICIENT_PERMISSIONS);
    }
    if (!merchant.account_number) {
      throw new AuthException(
        'Your organisation’s collection account isn’t ready yet. Please contact support.',
        ErrorCodes.INSUFFICIENT_PERMISSIONS,
      );
    }

    // The passcode is the money-movement factor (MER-23); wrong ones count down.
    await this.merchantsService.verifyPasscode(staffId, dto.pin);

    if (!Types.ObjectId.isValid(dto.quote_id))
      throw new NotFoundException('Quote not found');
    const quote = await this.quoteModel.findOne({
      _id: dto.quote_id,
      merchant_id: merchantId,
    });
    // Records written before `kind` existed are settlement withdrawals.
    if (!quote || (quote.kind ?? WithdrawalKind.SETTLEMENT) !== kind)
      throw new NotFoundException('Quote not found');
    if (quote.used) {
      throw new CustomException(
        'This quote has already been used.',
        400,
        ErrorCodes.TRANSFER_ALREADY_CONFIRMED,
      );
    }
    if (quote.expires_at < new Date()) {
      throw new CustomException(
        `This quote has expired. Start the ${isTransfer ? 'transfer' : 'withdrawal'} again.`,
        400,
        ErrorCodes.TRANSFER_EXPIRED,
      );
    }

    const purpose = await this.purposeModel.findOne({
      _id: quote.purpose_id,
      merchant_id: merchantId,
      status: PurposeStatus.ACTIVE,
    });
    if (!purpose) throw new NotFoundException('Purpose not found');

    // Payment link money booked in the last 24 hours can't leave yet.
    await this.payLinkHold?.assertAvailable(
      merchantId,
      purpose,
      quote.total_debit_kobo,
      isTransfer ? 'transfer' : 'payout',
    );

    // The day's limit is checked and the payout recorded under a short
    // per-organisation lock: two payouts at the same moment can't both pass
    // a limit only one of them fits. Settlement withdrawals count too.
    const unlock = await this.lockPayouts(merchantId);
    let withdrawal: WithdrawalDocument;
    try {
      // The day's total may have moved since the quote was priced.
      await this.transferLimits.assertWithin(merchantId, quote.amount_kobo);

      // Record first, debit second: money never leaves a purpose without a
      // document that says where it went. A crash between the two leaves a
      // PENDING_DEBIT record the recovery job puts under review.
      // Claim the quote in one guarded write: of two confirmations racing
      // (two phones, a remounted screen), only one gets it and pays out.
      const claimed = await this.quoteModel.findOneAndUpdate(
        {
          _id: quote._id,
          merchant_id: merchantId,
          used: { $ne: true },
          expires_at: { $gt: new Date() },
        },
        { $set: { used: true } },
        { new: true },
      );
      if (!claimed) {
        // The same request repeated (same key) gets the payout it made.
        const same = await this.withdrawalModel
          .findOne({ idempotency_key: idempotencyKey, merchant_id: merchantId })
          .lean();
        if (same) return this.toListItem(same, purpose);
        throw new CustomException(
          'This quote has already been used.',
          400,
          ErrorCodes.TRANSFER_ALREADY_CONFIRMED,
        );
      }

      withdrawal = await this.withdrawalModel.create({
        merchant_id: merchantId,
        purpose_id: purpose._id.toString(),
        initiated_by: staffId,
        amount_kobo: quote.amount_kobo,
        fee_kobo: quote.fee_kobo,
        total_debit_kobo: quote.total_debit_kobo,
        status: WithdrawalStatus.PENDING_DEBIT,
        kind,
        reference: `BPW-${ulid()}`,
        beneficiary: quote.beneficiary,
        narration: quote.narration ?? null,
        fee_breakdown: quote.fee_breakdown ?? null,
        idempotency_key: idempotencyKey,
        quote_id: quote._id.toString(),
      });
    } finally {
      await unlock();
    }

    // Debit with a balance guard so two confirmations can't overdraw.
    const debit = await this.purposeModel.updateOne(
      { _id: purpose._id, balance_kobo: { $gte: quote.total_debit_kobo } },
      { $inc: { balance_kobo: -quote.total_debit_kobo } },
    );
    if (debit.modifiedCount === 0) {
      withdrawal.status = WithdrawalStatus.FAILED;
      withdrawal.failure_reason = 'Insufficient balance at confirmation';
      await withdrawal.save();
      throw new CustomException(
        `${purpose.name} no longer has enough to cover this ${isTransfer ? 'transfer' : 'payout'}.`,
        400,
        ErrorCodes.INSUFFICIENT_FUNDS,
      );
    }
    withdrawal.debited_at = new Date();
    withdrawal.status = WithdrawalStatus.PROCESSING;
    await withdrawal.save();

    await this.sendTransfer(
      withdrawal,
      merchant,
      purpose,
      quote.name_enquiry_reference,
    );
    return this.toListItem(withdrawal, purpose);
  }

  /**
   * Called by the SafeHaven webhook for outward transfers carrying one of
   * our BPW- references. Completes, or fails and refunds, once.
   */
  /**
   * A SafeHaven webhook about one of our transfers. SafeHaven doesn't sign
   * webhooks, so its status is not taken on trust: the webhook is only a
   * nudge to ask SafeHaven (the transaction status query) and act on that
   * answer. Only the session id SafeHaven gave us when the transfer was sent
   * is used: the query's answer doesn't name the transfer, so a session id
   * from the webhook could belong to someone else's. Without one, the
   * payout stays held for review.
   * With SafeHaven mocked (development) the webhook's status is used.
   */
  async applyTransferWebhook(reference: string, status: string): Promise<void> {
    const withdrawal = await this.withdrawalModel.findOne({ reference });
    if (!withdrawal) {
      this.logger.warn(`Transfer webhook for unknown withdrawal ${reference}`);
      return;
    }
    // A definitive answer also settles one that timed out into review.
    if (!this.isOpen(withdrawal)) return; // already final
    if (this.isSafeHavenMocked()) {
      await this.applyProviderStatus(withdrawal, status, 'webhook');
      return;
    }
    try {
      // By SafeHaven's session id, or by our reference when we have none.
      const confirmed = await this.safeHavenService
        .transfers()
        .getStatus(statusQueryKey(withdrawal));
      await this.applyProviderStatus(
        withdrawal,
        statusFromQuery(confirmed),
        'status query',
        confirmed,
      );
    } catch (err) {
      // The status job asks again; nothing changes on an unconfirmed claim.
      this.logger.warn(
        `Couldn't confirm transfer ${reference} with SafeHaven after its webhook: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  /**
   * Completes or fails-and-refunds from a SafeHaven status, once. `answer`
   * is SafeHaven's full answer (a status query's), whose charges are kept
   * for the receipt.
   */
  async applyProviderStatus(
    withdrawal: WithdrawalDocument,
    status: string,
    source: 'webhook' | 'status query' | 'operations',
    answer?: unknown,
  ): Promise<'completed' | 'failed' | 'pending'> {
    const s = status.toLowerCase();
    if (s === 'completed') {
      await this.recordCharges(withdrawal, answer);
      await this.complete(withdrawal);
      this.logger.log(
        `Withdrawal ${withdrawal.reference} completed via ${source}`,
      );
      return 'completed';
    }
    if (['failed', 'reversed', 'canceled', 'cancelled'].includes(s)) {
      await this.failAndRefund(
        withdrawal,
        `SafeHaven reported ${status} (${source})`,
      );
      return 'failed';
    }
    return 'pending';
  }

  /** PROCESSING or NEEDS_REVIEW: money has left the purpose and the outcome is not yet known. */
  /**
   * Takes the organisation's payout lock (waiting up to ~3s for another
   * payout to be recorded) and returns its release.
   */
  private async lockPayouts(merchantId: string): Promise<() => Promise<void>> {
    for (let attempt = 0; attempt < 30; attempt++) {
      const now = new Date();
      const taken = await this.merchantModel.findOneAndUpdate(
        {
          _id: merchantId,
          $or: [
            { payout_lock_until: null },
            { payout_lock_until: { $exists: false } },
            { payout_lock_until: { $lt: now } },
          ],
        },
        {
          $set: {
            payout_lock_until: new Date(now.getTime() + PAYOUT_LOCK_MS),
          },
        },
      );
      if (taken) {
        return async () => {
          await this.merchantModel.updateOne(
            { _id: merchantId },
            { $set: { payout_lock_until: null } },
          );
        };
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new CustomException(
      'Another payout is being sent right now. Try again in a moment.',
      409,
      ErrorCodes.RESOURCE_CONFLICT,
    );
  }

  isOpen(withdrawal: Pick<Withdrawal, 'status'>): boolean {
    return (
      withdrawal.status === WithdrawalStatus.PROCESSING ||
      withdrawal.status === WithdrawalStatus.NEEDS_REVIEW
    );
  }

  /** Statuses a settle may transition from. */
  private static readonly SETTLEABLE = [
    WithdrawalStatus.PENDING_DEBIT,
    WithdrawalStatus.PROCESSING,
    WithdrawalStatus.NEEDS_REVIEW,
  ];

  /**
   * Every settle (complete / fail / park) is an atomic claim on the status,
   * so when the webhook, the status-query job and operations race on the
   * same withdrawal exactly one of them wins and the others do nothing.
   * A refund can therefore never be paid twice.
   */
  private async claim(
    withdrawal: WithdrawalDocument,
    to: WithdrawalStatus,
    set: Record<string, unknown>,
  ): Promise<boolean> {
    const result = await this.withdrawalModel.updateOne(
      { _id: withdrawal._id, status: { $in: WithdrawalsService.SETTLEABLE } },
      { $set: { status: to, ...set } },
    );
    if (result.modifiedCount === 0) {
      this.logger.warn(
        `Withdrawal ${withdrawal.reference} was already settled; ignoring ${to}`,
      );
      return false;
    }
    Object.assign(withdrawal, { status: to, ...set });
    return true;
  }

  async complete(withdrawal: WithdrawalDocument): Promise<boolean> {
    const won = await this.claim(withdrawal, WithdrawalStatus.COMPLETED, {
      completed_at: new Date(),
      review_reason: null,
    });
    if (won) {
      this.notifyPayout(withdrawal, true);
      // BridgePay's part of the fee goes to the revenue account now.
      void this.feeSweep.sweepAfterTransfer(withdrawal);
      // If someone referred this organisation, its first transfer to another
      // bank starts the referral (commission is paid once the fee is swept).
      if (!withdrawal.fee_breakdown?.internal) {
        this.eventEmitter.emit(ReferralEvents.TRANSACTION_COMPLETED, {
          user_id: withdrawal.merchant_id,
          transaction_id: withdrawal._id.toString(),
          bridgepay_fee_naira: bridgepayShareOfFee(withdrawal) / 100,
          amount_kobo: withdrawal.amount_kobo,
        } satisfies ReferralTransactionCompletedPayload);
      }
    }
    return won;
  }

  /**
   * Parks a withdrawal for a person to resolve. The purpose stays debited:
   * per policy an unknown outcome is never refunded automatically, because a
   * late success would then have been paid twice.
   */
  async markNeedsReview(
    withdrawal: WithdrawalDocument,
    reason: string,
  ): Promise<void> {
    if (withdrawal.status === WithdrawalStatus.NEEDS_REVIEW) return;
    const won = await this.claim(withdrawal, WithdrawalStatus.NEEDS_REVIEW, {
      review_reason: reason.slice(0, 500),
    });
    if (!won) return;
    this.logger.error(
      `Withdrawal ${withdrawal.reference} needs review: ${reason}`,
    );
    const noun = this.noun(withdrawal);
    this.notifications.notify({
      merchantId: withdrawal.merchant_id,
      type: MerchantNotificationType.WITHDRAWAL,
      title: `${noun} being looked at`,
      message: `We haven’t had a final answer from the bank on your ₦${(withdrawal.amount_kobo / 100).toLocaleString('en-NG')} ${noun.toLowerCase()}. BridgePay is checking it; the money stays reserved until it’s resolved.`,
      referenceType: 'withdrawal',
      referenceId: withdrawal._id.toString(),
    });
  }

  // ─── Helpers ──────────────────────────────────────────────────────────────

  private async sendTransfer(
    withdrawal: WithdrawalDocument,
    merchant: MerchantDocument,
    purpose: PurposeDocument,
    enquiryRef: string | null,
  ): Promise<void> {
    if (this.isSafeHavenMocked()) {
      withdrawal.provider_reference = `MOCK-${withdrawal.reference}`;
      await withdrawal.save();
      await this.complete(withdrawal);
      this.logger.log(
        `[MOCK] Withdrawal ${withdrawal.reference} marked completed`,
      );
      return;
    }

    const payload = {
      nameEnquiryReference: enquiryRef ?? '',
      debitAccountNumber: merchant.account_number!,
      beneficiaryBankCode: withdrawal.beneficiary.bank_code,
      beneficiaryAccountNumber: withdrawal.beneficiary.account_number,
      beneficiaryAccountName: withdrawal.beneficiary.account_name,
      amount: withdrawal.amount_kobo / 100,
      narration: this.providerNarration(withdrawal, merchant, purpose),
      paymentReference: withdrawal.reference,
      saveBeneficiary: false,
    };

    let outcome: 'success' | 'failed' = 'failed';
    let raw: Record<string, unknown> | undefined;
    let error: unknown = null;
    // True from the moment the transfer request itself goes out. Before
    // that, any failure means nothing was asked of the bank.
    let transferRequested = false;
    // True once SafeHaven has answered the transfer request. After that, an
    // error is ours (saving, notifying), never the bank's "no".
    let providerAnswered = false;
    try {
      // A quote's enquiry may have expired; SafeHaven needs a live session.
      if (!payload.nameEnquiryReference) {
        const enquiry = await this.safeHavenService.transfers().nameEnquiry({
          bankCode: payload.beneficiaryBankCode,
          accountNumber: payload.beneficiaryAccountNumber,
        });
        payload.nameEnquiryReference = enquiry.sessionId;
      }
      transferRequested = true;
      const response = await this.safeHavenService
        .transfers()
        .transfer(payload);
      providerAnswered = true;
      raw = response as unknown as Record<string, unknown>;
      outcome = response.status === 'Failed' ? 'failed' : 'success';

      // Saved whatever the status: the session id is what a status query and
      // an operations review are keyed by.
      withdrawal.provider_reference = response.reference ?? null;
      withdrawal.provider_session_id = response.sessionId ?? null;
      // SafeHaven's own fee, VAT and stamp duty, for the receipt.
      withdrawal.safehaven_charges =
        safeHavenChargesKobo(response) ?? withdrawal.safehaven_charges ?? null;
      await withdrawal.save();
      if (response.status === 'Completed') {
        await this.complete(withdrawal);
      } else if (response.status === 'Failed') {
        await this.failAndRefund(
          withdrawal,
          response.message || 'Transfer failed',
        );
        throw new ProviderException(
          `The bank transfer was rejected. Nothing has left ${purpose.name}.`,
          ErrorCodes.PROVIDER_ERROR,
          'safehaven',
          'transfers.transfer',
        );
      }
      // Pending: the webhook or the status query will finish it.
    } catch (err) {
      error = err;
      if (
        withdrawal.status === WithdrawalStatus.PROCESSING &&
        providerAnswered &&
        !(err instanceof ProviderException)
      ) {
        // SafeHaven took the request; what failed was our own bookkeeping.
        // The bank may well have paid, so nothing is refunded: keep what it
        // told us (best effort) and put it in front of a person.
        const reason = err instanceof Error ? err.message : String(err);
        this.logger.error(
          `Withdrawal ${withdrawal.reference}: SafeHaven answered but saving failed (${reason}); held for review`,
        );
        await this.withdrawalModel
          .updateOne(
            { _id: withdrawal._id },
            {
              $set: {
                provider_reference:
                  (raw?.reference as string | undefined) ?? null,
                provider_session_id:
                  (raw?.sessionId as string | undefined) ?? null,
              },
            },
          )
          .catch(() => undefined);
        await this.markNeedsReview(
          withdrawal,
          `SafeHaven answered the transfer request but recording the answer failed (${reason}). Check ${withdrawal.reference} with SafeHaven before resolving.`,
        ).catch(() => undefined);
        throw new ProviderException(
          `We couldn’t confirm this transfer. The money is held from ${purpose.name} while BridgePay checks, and it will not be sent twice.`,
          ErrorCodes.PROVIDER_ERROR,
          'safehaven',
          'transfers.transfer',
        );
      }
      if (withdrawal.status === WithdrawalStatus.PROCESSING) {
        const reason = err instanceof Error ? err.message : 'Transfer failed';
        if (transferRequested && classifyProviderFailure(err) === 'unknown') {
          // No definite answer is not a "no": the bank may have paid it.
          // Refunding here could pay the money out twice, so the purpose
          // stays debited and a person settles it (or a late webhook does).
          await this.markNeedsReview(
            withdrawal,
            `The bank gave no definite answer to the transfer request (${reason}). Confirm with SafeHaven whether ${withdrawal.reference} was paid before resolving.`,
          );
          throw new ProviderException(
            `We couldn’t confirm with the bank whether this went through. The money is held from ${purpose.name} while BridgePay checks, and it will not be sent twice. Please don’t send it again until this one is settled.`,
            ErrorCodes.PROVIDER_ERROR,
            'safehaven',
            'transfers.transfer',
          );
        }
        await this.failAndRefund(withdrawal, reason);
      }
      if (err instanceof ProviderException) throw err;
      this.logger.error(
        `SafeHaven transfer failed for withdrawal ${withdrawal.reference}`,
        err,
      );
      throw new ProviderException(
        classifyProviderFailure(err) === 'rejected' && err instanceof Error
          ? `The bank did not accept this payout (${err.message}). Nothing has left ${purpose.name}.`
          : `We couldn’t reach the bank to send this payout. Nothing has left ${purpose.name} — please try again.`,
        ErrorCodes.PROVIDER_ERROR,
        'safehaven',
        'transfers.transfer',
      );
    } finally {
      this.safeHavenAuditLog.log({
        user_id: withdrawal.initiated_by,
        operation_type: SafeHavenOperationType.TRANSFER,
        request_payload: { ...payload, merchant_id: merchant._id.toString() },
        raw_response: raw,
        outcome,
        error_message: error instanceof Error ? error.message : null,
        reference: withdrawal.reference,
      });
    }
  }

  /**
   * Fails the withdrawal and returns amount + fee to the purpose. Only when
   * the purpose was actually debited: a record that never got past
   * PENDING_DEBIT has nothing to give back.
   */
  /**
   * The bank sent back a transfer it had completed: mark it REVERSED and
   * return amount + fee to its purpose, once (the status claim decides).
   */
  async reverseCompleted(
    withdrawal: WithdrawalDocument,
    reason: string,
  ): Promise<boolean> {
    const result = await this.withdrawalModel.updateOne(
      { _id: withdrawal._id, status: WithdrawalStatus.COMPLETED },
      {
        $set: {
          status: WithdrawalStatus.REVERSED,
          failure_reason: reason.slice(0, 500),
        },
      },
    );
    if (result.modifiedCount === 0) return false;
    withdrawal.status = WithdrawalStatus.REVERSED;
    await creditPurpose(
      this.purposeModel,
      withdrawal.purpose_id,
      withdrawal.total_debit_kobo,
      this.logger,
    );
    this.logger.warn(
      `Withdrawal ${withdrawal.reference} reversed by the bank and refunded: ${reason}`,
    );
    this.notifyPayout(withdrawal, false);
    return true;
  }

  async failAndRefund(
    withdrawal: WithdrawalDocument,
    reason: string,
  ): Promise<void> {
    const wasDebited =
      withdrawal.debited_at !== null ||
      withdrawal.status === WithdrawalStatus.PROCESSING;
    const won = await this.claim(withdrawal, WithdrawalStatus.FAILED, {
      failure_reason: reason.slice(0, 500),
      review_reason: null,
    });
    if (!won) return; // settled by another caller: nothing to refund here
    if (!wasDebited) {
      this.logger.warn(
        `Withdrawal ${withdrawal.reference} failed before any debit: ${reason}`,
      );
      return;
    }
    await creditPurpose(
      this.purposeModel,
      withdrawal.purpose_id,
      withdrawal.total_debit_kobo,
      this.logger,
    );
    this.logger.warn(
      `Withdrawal ${withdrawal.reference} failed and refunded: ${reason}`,
    );
    this.notifyPayout(withdrawal, false);
  }

  private notifyPayout(
    withdrawal: WithdrawalDocument,
    completed: boolean,
  ): void {
    const amount = `₦${(withdrawal.amount_kobo / 100).toLocaleString('en-NG')}`;
    const noun = this.noun(withdrawal);
    const { beneficiary } = withdrawal;
    const destination = `${beneficiary.bank_name} ••••${beneficiary.account_number.slice(-4)}`;
    this.notifications.notify({
      merchantId: withdrawal.merchant_id,
      type: MerchantNotificationType.WITHDRAWAL,
      title: completed ? `${noun} completed` : `${noun} failed`,
      message: completed
        ? `${amount} was sent to ${
            withdrawal.kind === WithdrawalKind.TRANSFER
              ? `${beneficiary.account_name}, ${destination}`
              : destination
          }.`
        : `${amount} could not be sent and has been returned to your balance.`,
      referenceType: 'withdrawal',
      referenceId: withdrawal._id.toString(),
    });
  }

  /** "Transfer" or "Withdrawal", for the words staff read. */
  private noun(withdrawal: Pick<Withdrawal, 'kind'>): string {
    return withdrawal.kind === WithdrawalKind.TRANSFER
      ? 'Transfer'
      : 'Withdrawal';
  }

  /**
   * What the recipient's bank statement shows. A transfer always leads with
   * the organisation's name, so a typed note can never begin with one of the
   * reference prefixes our own webhook treats as internal.
   */
  private providerNarration(
    withdrawal: Pick<Withdrawal, 'kind' | 'narration'>,
    merchant: Pick<Merchant, 'name'>,
    purpose: Pick<Purpose, 'name'>,
  ): string {
    if (withdrawal.kind !== WithdrawalKind.TRANSFER) {
      return `BridgePay payout: ${purpose.name}`.slice(0, 100);
    }
    return (
      withdrawal.narration
        ? `${merchant.name}: ${withdrawal.narration}`
        : `Transfer from ${merchant.name}`
    ).slice(0, 100);
  }

  /**
   * Why this organisation can't withdraw (or, for `TRANSFER`, send to another
   * account) right now; null when it can.
   */
  blockerFor(merchant: MerchantDocument, kind: WithdrawalKind): string | null {
    const isTransfer = kind === WithdrawalKind.TRANSFER;
    if (merchant.status === MerchantStatus.PENDING_APPROVAL) {
      return `${isTransfer ? 'Transfers' : 'Withdrawals'} unlock once BridgePay has approved your organisation.`;
    }
    if (merchant.status === MerchantStatus.UNDER_REVIEW) {
      return 'Transfers and withdrawals are paused while BridgePay reviews your organisation. Check Settings → Documents for anything we need from you, or contact support.';
    }
    if (merchant.status !== MerchantStatus.ACTIVE) {
      return 'This organisation’s account is not active. Please contact support.';
    }
    if (isTransfer) {
      return merchant.account_number
        ? null
        : 'Your organisation’s BridgePay account isn’t ready yet. Please contact support.';
    }
    if (!merchant.settlement_account?.verified) {
      return 'Add a settlement account in Settings → Settlement account before you withdraw. BridgePay approves it first.';
    }
    return null;
  }

  /** What the Withdraw tab needs to offer transfers, or say why they are locked. */
  private async transferView(merchant: MerchantDocument) {
    const blocker = this.blockerFor(merchant, WithdrawalKind.TRANSFER);
    return {
      can_transfer: blocker === null,
      blocked_reason: blocker,
      // A missing tier must not take the whole Withdraw tab down with it.
      limits: await this.transferLimits
        .get(merchant._id.toString())
        .catch(() => null),
    };
  }

  /**
   * A payout to the settlement account is priced like any transfer the
   * organisation sends (transfer-pricing.ts): interbank by its account tier,
   * or BridgePay to BridgePay when the settlement account is with BridgePay.
   * The breakdown is kept so the fee sweep takes only BridgePay's part.
   */
  async payoutPrice(
    merchantId: string,
    bankCode: string,
    amountKobo: number,
  ): Promise<TransferFeeBreakdown> {
    const internal =
      bankCode ===
      (this.configService.get<string>('SAFEHAVEN_BANK_CODE') ?? '');
    const tier = pricingTierForLevel(
      internal ? 1 : await this.transferLimits.kycLevel(merchantId),
    );
    const { version, schedule } = this.pricing.current();
    return {
      ...priceTransfer(amountKobo, { internal, tier }, schedule),
      pricing_version: version,
    };
  }

  private isSafeHavenMocked(): boolean {
    return isSafeHavenMocked(this.configService);
  }

  /**
   * Keeps what SafeHaven says it charged (fee, VAT, stamp duty) for the
   * receipt. An answer without them leaves what was saved. Never throws:
   * a receipt detail must not stop a transfer from settling.
   */
  private async recordCharges(
    withdrawal: WithdrawalDocument,
    answer: unknown,
  ): Promise<void> {
    const charges = safeHavenChargesKobo(answer);
    if (!charges) return;
    try {
      await this.withdrawalModel.updateOne(
        { _id: withdrawal._id },
        { $set: { safehaven_charges: charges } },
      );
      withdrawal.safehaven_charges = charges;
    } catch (err) {
      this.logger.warn(
        `Could not save SafeHaven's charges on ${withdrawal.reference}`,
        err,
      );
    }
  }

  private toSettlementView(merchant: MerchantDocument) {
    const account = merchant.settlement_account;
    if (!account)
      return {
        bank_name: '',
        account_name: '',
        account_last4: '',
        verified: false,
      };
    return {
      bank_name: account.bank_name,
      account_name: account.account_name,
      account_last4: account.account_number.slice(-4),
      verified: account.verified,
    };
  }

  private toListItem(
    w: Pick<
      Withdrawal,
      | 'purpose_id'
      | 'amount_kobo'
      | 'fee_kobo'
      | 'status'
      | 'reference'
      | 'created_at'
      | 'beneficiary'
    > & {
      _id: unknown;
      kind?: WithdrawalKind;
      fee_breakdown?: TransferFeeBreakdown | null;
      safehaven_charges?: WithdrawalSafeHavenCharges | null;
    },
    purpose?: Pick<Purpose, 'name' | 'icon' | 'color'> | null,
  ) {
    return {
      id: String(w._id),
      kind: w.kind ?? WithdrawalKind.SETTLEMENT,
      beneficiary: {
        bank_name: w.beneficiary.bank_name,
        account_name: w.beneficiary.account_name,
        account_last4: w.beneficiary.account_number.slice(-4),
      },
      purpose: {
        id: w.purpose_id,
        name: purpose?.name ?? 'Purpose',
        icon: purpose?.icon ?? null,
        color: purpose?.color ?? null,
      },
      amount_kobo: w.amount_kobo,
      fee_kobo: w.fee_kobo,
      fee_breakdown: w.fee_breakdown ?? null,
      /**
       * What SafeHaven actually charged (fee, VAT, stamp duty, kobo), for
       * the receipt; null until SafeHaven's answer carried them.
       */
      safehaven_charges: w.safehaven_charges ?? null,
      status: w.status.toLowerCase(),
      reference: w.reference,
      created_at: w.created_at.toISOString(),
    };
  }
}
