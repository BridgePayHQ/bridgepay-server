import { verifyTransactionPin } from '@common/utils/transaction-pin-attempts';
import { EventEmitter2 } from '@nestjs/event-emitter';
import {
  FEE_COLLECTED_EVENT,
  type FeeCollectedPayload,
} from '../../transfers/fee-sweep.events';
import { feeToKobo, formatKobo, koboToNaira } from '@common/utils/money.util';
import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import type { PaginateModel } from 'mongoose';
import { ulid } from 'ulid';
import { CustomException } from '@common/exceptions/custom.exception';
import { ErrorCodes } from '@common/exceptions/error-codes.enum';
import { SafeHavenService } from '@common/http/safehaven/safehaven.service';
import type { TransferResponse } from '@common/http/safehaven/resources/transfers/transfers.resource';
import {
  SafeHavenAuditLogService,
  SafeHavenOperationType,
} from '../../audit/safehaven-audit-log.service';
import { Account, AccountDocument } from '../../auth/schemas/account.schema';
import { User, UserDocument } from '../../users/schemas/user.schema';
import {
  HoldResult,
  WalletLedgerService,
} from '../../wallets/services/wallet-ledger.service';
import { HoldKind } from '../../wallets/schemas/balance-hold.schema';
import { chargesFromAnswer } from '../../transfers/safehaven-charges';
import { TierService } from '../../master/kyc/services/tier.service';
import { NotificationService } from '../../notifications/notification.service';
import { NotificationActivityType } from '../../notifications/schemas/notification.schema';
import {
  Transaction,
  TransactionDocument,
  TransactionMode,
  TransactionType,
} from '../../transactions/schemas/transaction.schema';
import { TransactionStatus } from '@common/schemas/status.schema';
import {
  Merchant,
  MerchantDocument,
  MerchantStatus,
  ORGANISATION_TYPE_LABELS,
  OrganisationType,
} from '../../merchants/schemas/merchant.schema';
import {
  Purpose,
  PurposeDocument,
  PurposeStatus,
} from '../../merchants/schemas/purpose.schema';
import { DonationSource } from '../../merchants/schemas/donation.schema';
import { DonationsService } from '../../merchants/services/donations.service';
import {
  UnconfirmedTransferError,
  classifyProviderFailure,
} from '../../merchants/provider-outcome';
import { isSafeHavenMocked } from '../../merchants/safehaven-mock';
import { SavingsLedgerService } from '../../savings/services/savings-ledger.service';
import { GiveDto, OrganisationsQueryDto } from '../dtos/giving.dto';
import { givingCategoryFilter } from '../giving-category';
import { giftFeeKobo } from '../../merchants/transfer-pricing';
import { PricingService } from '../../pricing/pricing.service';
import { escapeRegExp } from '../../../common/utils/text.util';

/**
 * Giving from the consumer app: find an organisation, pick a purpose, give.
 * A gift is a SafeHaven book transfer from the donor's sub-account to the
 * organisation's, recorded on both sides — a DEBIT transaction for the donor
 * and a donation for the organisation. The donor pays BridgePay's fee on top
 * of the gift (1%, capped at ₦200: transfer-pricing.ts giftFeeKobo); the
 * organisation gets the whole gift. The fee stays in the donor's sub-account
 * as owed to BridgePay until the consumer fee sweep moves it to revenue.
 */
@Injectable()
export class GivingService {
  private readonly logger = new Logger(GivingService.name);

  constructor(
    private readonly pricing: PricingService,
    @InjectModel(User.name) private readonly userModel: Model<UserDocument>,
    @InjectModel(Account.name)
    private readonly accountModel: Model<AccountDocument>,
    @InjectModel(Transaction.name)
    private readonly transactionModel: Model<TransactionDocument>,
    @InjectModel(Merchant.name)
    private readonly merchantModel: PaginateModel<MerchantDocument>,
    @InjectModel(Purpose.name)
    private readonly purposeModel: Model<PurposeDocument>,
    private readonly configService: ConfigService,
    private readonly ledger: WalletLedgerService,
    private readonly tierService: TierService,
    private readonly safeHavenService: SafeHavenService,
    private readonly safeHavenAuditLog: SafeHavenAuditLogService,
    private readonly notificationService: NotificationService,
    private readonly donationsService: DonationsService,
    private readonly savingsLedger: SavingsLedgerService,
    private readonly eventEmitter: EventEmitter2,
  ) {}

  // ─── Discovery ────────────────────────────────────────────────────────────

  /**
   * Approved non-profits that can receive gifts, searchable by name. A
   * business collects payments, not gifts, so it is never listed here.
   */
  async searchOrganisations(query: OrganisationsQueryDto) {
    const filter: Record<string, unknown> = {
      status: MerchantStatus.ACTIVE,
      type: OrganisationType.NON_PROFIT,
      account_number: { $ne: null },
    };
    if (query.search?.trim()) {
      filter.name = new RegExp(escapeRegExp(query.search.trim()), 'i');
    }
    if (query.category) {
      Object.assign(filter, givingCategoryFilter(query.category));
    }
    const page = await this.merchantModel.paginate(filter, {
      page: query.page,
      limit: query.limit,
      sort: { name: 1 },
      select: 'name type type_detail logo_url address',
    });
    return {
      ...page,
      docs: page.docs.map((m) => this.toOrganisationView(m)),
    };
  }

  /** One organisation with the purposes a donor can give to. */
  async getOrganisation(organisationId: string) {
    const merchant = await this.findActiveMerchant(organisationId);
    const purposes = await this.purposeModel
      .find({
        merchant_id: merchant._id.toString(),
        status: PurposeStatus.ACTIVE,
      })
      .sort({ is_default: -1, created_at: 1 })
      .lean();
    return {
      ...this.toOrganisationView(merchant),
      purposes: purposes.map((p) => ({
        id: String(p._id),
        name: p.name,
        icon: p.icon,
        color: p.color,
        is_default: p.is_default,
      })),
    };
  }

  // ─── Give ─────────────────────────────────────────────────────────────────

  /**
   * Moves the gift and records it. Same idempotency key → the original
   * result; nothing is debited twice (BKD-03).
   */
  async give(userId: string, dto: GiveDto, idempotencyKey: string) {
    const existing = await this.transactionModel
      .findOne({ idempotency_key: idempotencyKey, user_id: userId })
      .lean();
    if (existing) return this.toGiftView(existing);

    const [user, merchant] = await Promise.all([
      this.userModel.findById(userId).select('+transaction_pin'),
      this.findActiveMerchant(dto.organisation_id),
    ]);
    if (!user) throw new NotFoundException('User not found');
    if (!user.transaction_pin) {
      throw new CustomException(
        'Set a transaction PIN before giving.',
        400,
        ErrorCodes.VALIDATION_ERROR,
      );
    }
    await verifyTransactionPin(this.userModel, userId, user.transaction_pin, dto.pin);

    const purpose = await this.purposeModel.findOne({
      _id: dto.purpose_id,
      merchant_id: merchant._id.toString(),
      status: PurposeStatus.ACTIVE,
    });
    if (!purpose) throw new NotFoundException('Purpose not found');

    // Gifts count against the donor's KYC-tier limits like any transfer.
    const limit = await this.tierService.checkTransactionLimit(
      user.tier,
      dto.amount_kobo,
    );
    if (!limit.allowed) {
      throw await this.tierService.limitExceeded(
        user.tier,
        limit.reason ?? 'This amount is above your account limit.',
        'single',
        400,
      );
    }
    const daily = await this.tierService.checkDailyVolume(
      userId,
      dto.amount_kobo,
      user.tier,
    );
    if (!daily.allowed) {
      throw await this.tierService.limitExceeded(
        user.tier,
        daily.reason ?? 'This gift would exceed your daily limit.',
        'daily',
        400,
      );
    }

    const senderAccount = await this.accountModel.findOne({ user_id: userId });
    if (!senderAccount?.account_number) {
      throw new CustomException(
        'Your BridgePay account isn’t ready to send money yet.',
        400,
        ErrorCodes.VALIDATION_ERROR,
      );
    }

    const { version: pricingVersion, schedule } = this.pricing.current();
    const feeKobo = giftFeeKobo(dto.amount_kobo, schedule);
    // Never charge a fee the donor didn't see: a price change in between
    // sends them back to the confirm step with the new one.
    if (
      dto.expected_fee_kobo !== undefined &&
      dto.expected_fee_kobo !== feeKobo
    ) {
      throw new CustomException(
        `The fee for this gift is now ₦${formatKobo(feeKobo)}. Please check it and confirm again.`,
        409,
        ErrorCodes.PRICE_CHANGED,
        { fee_kobo: feeKobo, total_kobo: dto.amount_kobo + feeKobo },
      );
    }
    const fee = giftFeeView(feeKobo);
    const reference = `BPD-${ulid()}`;
    const description = `Gift to ${merchant.name} — ${purpose.name}`;
    const tx = await this.transactionModel.create({
      user_id: userId,
      amount: dto.amount_kobo,
      currency_code: 'NGN',
      description,
      reference,
      type: TransactionType.BOOK_TRANSFER,
      mode: TransactionMode.DEBIT,
      status: TransactionStatus.PROCESSING,
      idempotency_key: idempotencyKey,
      recipient_id: merchant._id.toString(),
      fee,
      fee_kobo: feeToKobo(fee),
      meta: {
        // The consumer fee sweep moves the donor's fee to revenue once the
        // gift is completed (it looks for tracked, completed debits).
        fee_sweep_tracked: true,
        pricing_version: pricingVersion,
        donation: true,
        organisation_id: merchant._id.toString(),
        organisation_name: merchant.name,
        purpose_id: purpose._id.toString(),
        purpose_name: purpose.name,
        amount_naira: koboToNaira(dto.amount_kobo),
        anonymous: Boolean(dto.anonymous),
        recipient_account_number: merchant.account_number,
        recipient_name: merchant.name,
      },
    });

    // Live SafeHaven sync, then a guarded hold of the gift and the donor's
    // fee: the gift leaves the sub-account, the fee stays there owed to
    // BridgePay until it is swept.
    let held: HoldResult;
    try {
      held = await this.ledger.reserve(
        userId,
        reference,
        dto.amount_kobo + feeKobo,
        HoldKind.GIFT,
        { takenKobo: dto.amount_kobo, owedKobo: feeKobo },
      );
    } catch (err) {
      await this.transactionModel.updateOne(
        { _id: tx._id },
        { $set: { status: TransactionStatus.FAILED, transaction_status: 'balance_unavailable' } },
      );
      throw err;
    }
    if (!held.held) {
      await this.transactionModel.updateOne(
        { _id: tx._id },
        {
          $set: {
            status: TransactionStatus.FAILED,
            transaction_status: 'insufficient_funds',
          },
        },
      );
      // The wallet is the available balance: savings are never spent.
      throw await this.savingsLedger.insufficientFunds(
        userId,
        dto.amount_kobo + feeKobo,
        'Insufficient balance for this gift and its fee.',
      );
    }

    let transfer: TransferResponse | null;
    try {
      transfer = await this.bookTransfer(
        userId,
        senderAccount.account_number,
        merchant,
        dto.amount_kobo,
        description,
        reference,
      );
    } catch (err) {
      if (err instanceof UnconfirmedTransferError) {
        // The bank may have moved the money. The donor stays debited and the
        // gift stays PROCESSING: the recovery job completes it if the
        // organisation's credit arrives, and parks it for a person otherwise.
        this.logger.error(
          `Gift ${reference}: no definite answer from the bank; holding the debit`,
          err,
        );
        throw new CustomException(
          'We couldn’t confirm with the bank whether your gift went through. The money is held while BridgePay checks, and it will not be sent twice. Please don’t give again until this one is settled.',
          502,
          ErrorCodes.PROVIDER_ERROR,
        );
      }
      // Definitely not sent: the hold goes, the money never left master.
      await this.ledger.release(reference, 'gift transfer refused');
      await this.transactionModel.updateOne(
        { _id: tx._id },
        {
          $set: {
            status: TransactionStatus.FAILED,
            transaction_status:
              err instanceof Error
                ? err.message.slice(0, 200)
                : 'transfer_failed',
          },
        },
      );
      if (err instanceof CustomException) throw err;
      this.logger.error(`Gift transfer failed for ${reference}`, err);
      throw new CustomException(
        'We couldn’t send this gift. Your balance is unchanged — please try again.',
        502,
        ErrorCodes.PROVIDER_ERROR,
      );
    }

    // From here the bank has the money: nothing below may refund the donor.
    // A failure leaves the gift PROCESSING for the recovery job, which asks
    // SafeHaven by session id or, failing that, by our reference.
    const awaitingBank = transfer !== null && transfer.status !== 'Completed';
    if (transfer) {
      try {
        await this.transactionModel.updateOne(
          { _id: tx._id },
          {
            $set: {
              'meta.provider_reference': transfer.reference ?? null,
              'meta.provider_session_id': transfer.sessionId ?? null,
              'meta.provider_status': transfer.status ?? null,
              'meta.share_email': Boolean(dto.share_email),
              'meta.message': dto.message ?? null,
              ...(awaitingBank && { 'meta.awaiting_bank': true }),
            },
          },
        );
      } catch (err) {
        this.logger.error(
          `Gift ${reference}: sent, but its SafeHaven details weren’t saved`,
          err,
        );
      }
    }

    // SafeHaven accepted it but hasn't completed it ("Pending"): the gift is
    // booked for the organisation only once a status query says Completed
    // (GivingRecoveryService), never on a Pending answer (P0.10, F1). The
    // donor's money stays held meanwhile; a confirmed failure releases it.
    if (awaitingBank) {
      this.logger.log(
        `Gift ${reference}: SafeHaven answered ${transfer?.status ?? 'Pending'}; waiting for the status query`,
      );
      void this.notificationService.enqueueNotification({
        receiver_id: userId,
        activity_type: NotificationActivityType.TRANSFER,
        title: 'Gift on its way',
        message: `Your gift of ₦${formatKobo(dto.amount_kobo)} to ${merchant.name} (${purpose.name}) is being processed by the bank. We’ll let you know when it arrives.`,
        reference_id: tx._id.toString(),
        reference_type: 'transaction',
      });
      return this.toGiftView({
        ...tx.toObject(),
        status: TransactionStatus.PROCESSING,
      });
    }

    // SafeHaven completed it (or mocked): the hold is captured, master down
    // by the gift plus any SafeHaven charge.
    const captured = await this.ledger.capture(reference, {
      takenKobo:
        dto.amount_kobo +
        (chargesFromAnswer(transfer as unknown as Record<string, unknown>)?.total_kobo ?? 0),
      owedKobo: feeKobo,
    });
    const balanceAfter = captured.wallet?.balance ?? null;

    // The organisation's side. provider_reference = our reference, so the
    // credit webhook that follows is recognised and not recorded twice.
    const donation = await this.donationsService.record({
      merchantId: merchant._id.toString(),
      purposeId: purpose._id.toString(),
      amountKobo: dto.amount_kobo,
      source: DonationSource.APP,
      donorUserId: userId,
      donorName: `${user.firstname} ${user.lastname}`.trim(),
      donorEmail: dto.share_email ? user.email : null,
      isAnonymous: Boolean(dto.anonymous),
      providerReference: reference,
      narration: dto.message ?? null,
    });

    tx.status = TransactionStatus.COMPLETED;
    if (balanceAfter !== null) {
      tx.balance = balanceAfter;
      tx.previous_balance = balanceAfter + dto.amount_kobo + feeKobo;
    }
    tx.meta = { ...tx.meta, donation_reference: donation.reference };
    await tx.save();
    // The donor's fee goes to the revenue account now.
    if (feeKobo > 0) {
      this.eventEmitter.emit(FEE_COLLECTED_EVENT, {
        transaction_id: tx._id.toString(),
      } satisfies FeeCollectedPayload);
    }

    void this.notificationService.enqueueNotification({
      receiver_id: userId,
      activity_type: NotificationActivityType.TRANSFER,
      title: 'Gift sent',
      message: `Your gift of ₦${formatKobo(dto.amount_kobo)} to ${merchant.name} (${purpose.name}) was successful.`,
      reference_id: tx._id.toString(),
      reference_type: 'transaction',
      metadata: { donation_reference: donation.reference },
    });

    this.logger.log(
      `Gift ${reference}: user ${userId} → ${merchant.name}/${purpose.name} ${dto.amount_kobo} kobo`,
    );
    return this.toGiftView(tx.toObject());
  }

  /** What a gift of `amountKobo` costs the donor: the gift plus BridgePay's fee. */
  giftFee(amountKobo: number) {
    const { version, schedule } = this.pricing.current();
    const feeKobo = giftFeeKobo(amountKobo, schedule);
    return {
      amount_kobo: amountKobo,
      fee_kobo: feeKobo,
      total_kobo: amountKobo + feeKobo,
      pricing_version: version,
    };
  }

  // ─── Helpers ──────────────────────────────────────────────────────────────

  /** SafeHaven intra-bank transfer donor sub-account → organisation sub-account. */
  private async bookTransfer(
    userId: string,
    senderAccountNumber: string,
    merchant: MerchantDocument,
    amountKobo: number,
    narration: string,
    reference: string,
  ): Promise<TransferResponse | null> {
    // Never mocked in production, whatever the flag says (P0.10, F2).
    if (isSafeHavenMocked(this.configService)) {
      this.logger.log(`[MOCK] Gift transfer ${reference} treated as completed`);
      return null;
    }
    const bankCode =
      this.configService.get<string>('SAFEHAVEN_BANK_CODE') ?? '999240';
    const enquiry = await this.safeHavenService.transfers().nameEnquiry({
      bankCode,
      accountNumber: merchant.account_number!,
    });
    const payload = {
      nameEnquiryReference: enquiry.sessionId,
      debitAccountNumber: senderAccountNumber,
      beneficiaryAccountNumber: merchant.account_number!,
      beneficiaryAccountName: enquiry.accountName,
      beneficiaryBankCode: bankCode,
      amount: koboToNaira(amountKobo),
      narration: narration.slice(0, 100),
      paymentReference: reference,
      saveBeneficiary: false,
    };
    let response: TransferResponse;
    try {
      response = await this.safeHavenService.transfers().transfer(payload);
    } catch (err) {
      this.safeHavenAuditLog.log({
        user_id: userId,
        operation_type: SafeHavenOperationType.TRANSFER,
        request_payload: payload,
        outcome: 'failed',
        error_message: err instanceof Error ? err.message : null,
        reference,
      });
      // Only this call can hide a payment that went through; the name
      // enquiry above moves nothing.
      if (classifyProviderFailure(err) === 'unknown') {
        throw new UnconfirmedTransferError(err);
      }
      throw err;
    }
    this.safeHavenAuditLog.log({
      user_id: userId,
      operation_type: SafeHavenOperationType.TRANSFER,
      request_payload: payload,
      raw_response: response as unknown as Record<string, unknown>,
      outcome: response.status === 'Failed' ? 'failed' : 'success',
      reference,
    });
    if (response.status === 'Failed') {
      throw new CustomException(
        response.message || 'The bank rejected this transfer.',
        400,
        ErrorCodes.PROVIDER_ERROR,
      );
    }
    return response;
  }

  private async findActiveMerchant(id: string): Promise<MerchantDocument> {
    if (!Types.ObjectId.isValid(id))
      throw new NotFoundException('Organisation not found');
    const merchant = await this.merchantModel.findById(id);
    // A business is not a giving organisation: same answer as one that does
    // not exist, so its id cannot be probed or given to directly.
    if (
      !merchant ||
      merchant.status !== MerchantStatus.ACTIVE ||
      merchant.type !== OrganisationType.NON_PROFIT ||
      !merchant.account_number
    ) {
      throw new NotFoundException('Organisation not found');
    }
    return merchant;
  }

  private toOrganisationView(
    m: Pick<
      Merchant,
      'name' | 'type' | 'type_detail' | 'logo_url' | 'address'
    > & {
      _id: unknown;
    },
  ) {
    return {
      id: String(m._id),
      name: m.name,
      type: m.type,
      // Donors see the organisation's own wording ("Church"), not the category.
      type_label: m.type_detail || ORGANISATION_TYPE_LABELS[m.type] || m.type,
      logo_url: m.logo_url,
      location: [m.address?.city, m.address?.state].filter(Boolean).join(', '),
    };
  }

  private toGiftView(
    tx: Pick<
      Transaction,
      'reference' | 'amount' | 'status' | 'meta' | 'created_at'
    > & { _id: unknown; fee_kobo?: { total_bridgepay?: number } | null },
  ) {
    const feeKobo = tx.fee_kobo?.total_bridgepay ?? 0;
    return {
      id: String(tx._id),
      reference: tx.reference,
      donation_reference:
        (tx.meta?.donation_reference as string | undefined) ?? null,
      organisation: {
        id: tx.meta?.organisation_id as string,
        name: tx.meta?.organisation_name as string,
      },
      purpose: {
        id: tx.meta?.purpose_id as string,
        name: tx.meta?.purpose_name as string,
      },
      amount_kobo: tx.amount,
      /** BridgePay's fee, paid by the donor on top of the gift. */
      fee_kobo: feeKobo,
      total_kobo: tx.amount + feeKobo,
      anonymous: Boolean(tx.meta?.anonymous),
      status: String(tx.status).toLowerCase(),
      created_at: tx.created_at,
    };
  }
}

/** The donor's gift fee as a transaction fee record (naira, all BridgePay's). */
function giftFeeView(feeKobo: number) {
  const naira = koboToNaira(feeKobo);
  return {
    bridgepay_fee: naira,
    vat: 0,
    total_bridgepay: naira,
    safehaven_fee: 0,
    safehaven_vat: 0,
    safehaven_stamp_duty: 0,
  };
}
