import * as moment from 'moment';
import { koboToNaira, nairaToKobo } from '@common/utils/money.util';
import { HttpException, Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { ConfigService } from '@nestjs/config';
import { SafeHavenService } from '@common/http/safehaven/safehaven.service';
import {
  Transaction,
  TransactionDocument,
  TransactionType,
  TransactionMode,
} from '../../transactions/schemas/transaction.schema';
import { TransactionStatus } from '@common/schemas/status.schema';
import { Account, AccountDocument } from '../../auth/schemas/account.schema';
import { WalletService } from '../../wallets/services/wallet.service';
import { WalletLedgerService } from '../../wallets/services/wallet-ledger.service';
import { User, UserDocument } from '../../users/schemas/user.schema';
import {
  Referral,
  ReferralDocument,
  ReferralPartyType,
  ReferralStatus,
} from '../schemas/referral.schema';
import {
  ReferralEarning,
  ReferralEarningDocument,
  CommissionPayoutStatus,
  CommissionPeriod,
} from '../schemas/referral-earning.schema';
import { NotificationService } from '@app/notifications/notification.service';
import {
  Merchant,
  MerchantDocument,
} from '../../merchants/schemas/merchant.schema';
import {
  Withdrawal,
  WithdrawalDocument,
  WithdrawalStatus,
} from '../../merchants/schemas/withdrawal.schema';
import { bridgepayShareOfFee } from '../../merchants/fee-sweep';
import {
  PaymentRequest,
  PaymentRequestDocument,
  PaymentRequestStatus,
} from '../../payment-requests/schemas/payment-request.schema';
import type { CommissionSource } from '../events/referral.events';
import {
  HOT_RATE,
  LOYALTY_RATE,
  levelEarnsCommission,
  tierEarnsCommission,
} from '../referral-terms';

@Injectable()
export class CommissionService {
  private readonly logger = new Logger(CommissionService.name);

  constructor(
    @InjectModel(Referral.name)
    private readonly referralModel: Model<ReferralDocument>,
    @InjectModel(ReferralEarning.name)
    private readonly earningModel: Model<ReferralEarningDocument>,
    @InjectModel(Account.name)
    private readonly accountModel: Model<AccountDocument>,
    @InjectModel(Transaction.name)
    private readonly transactionModel: Model<TransactionDocument>,
    @InjectModel(User.name)
    private readonly userModel: Model<UserDocument>,
    private readonly walletService: WalletService,
    private readonly walletLedger: WalletLedgerService,
    private readonly safeHavenService: SafeHavenService,
    private readonly configService: ConfigService,
    private readonly notificationService: NotificationService,
    @InjectModel(Merchant.name)
    private readonly merchantModel: Model<MerchantDocument>,
    @InjectModel(Withdrawal.name)
    private readonly withdrawalModel: Model<WithdrawalDocument>,
    @InjectModel(PaymentRequest.name)
    private readonly paymentRequestModel: Model<PaymentRequestDocument>,
  ) {}

  /**
   * Calculate the applicable commission rate for a referral at a given time.
   * Returns null when the referral is not yet active or has expired.
   */
  getRate(
    referral: ReferralDocument,
    now: Date,
  ): { rate: number; period: CommissionPeriod } | null {
    if (!referral.activated_at) return null;
    if (referral.status === ReferralStatus.EXPIRED) return null;

    if (referral.expires_at && now >= referral.expires_at) return null;

    const isSteppedDown =
      referral.step_down_at != null && now >= referral.step_down_at;

    // One rate for every referrer (the sheet has no institution rate).
    // The rates fixed when it started; 10% / 5% for referrals before them.
    return isSteppedDown
      ? {
          rate: referral.second_rate ?? LOYALTY_RATE,
          period: CommissionPeriod.LOYALTY,
        }
      : { rate: referral.first_rate ?? HOT_RATE, period: CommissionPeriod.HOT };
  }

  /**
   * An interbank transfer by a referred account that is Tier 2 or 3: a
   * person's BANK_TRANSFER, or a business's completed transfer or payout
   * to another bank (its account level at SafeHaven). Or a completed
   * payment request (payment assistance) by a referred Tier 2 or 3 person.
   */
  private async earnsCommission(
    referral: ReferralDocument,
    transactionId: string,
    source: CommissionSource,
  ): Promise<boolean> {
    if (source === 'payment_request') {
      if (referral.referee_type === ReferralPartyType.MERCHANT) return false;
      if (!Types.ObjectId.isValid(transactionId)) return false;
      const [pr, referee] = await Promise.all([
        this.paymentRequestModel
          .findById(transactionId)
          .select('user_id status')
          .lean(),
        this.userModel.findById(referral.referee_id).select('tier').lean(),
      ]);
      if (!pr || String(pr.user_id) !== referral.referee_id) return false;
      if (pr.status !== PaymentRequestStatus.COMPLETED) return false;
      return tierEarnsCommission(referee?.tier);
    }
    if (referral.referee_type === ReferralPartyType.MERCHANT) {
      if (!Types.ObjectId.isValid(transactionId)) return false;
      const [w, merchant] = await Promise.all([
        this.withdrawalModel
          .findById(transactionId)
          .select('merchant_id status fee_breakdown')
          .lean(),
        this.merchantModel
          .findById(referral.referee_id)
          .select('safehaven_kyc_level')
          .lean(),
      ]);
      if (!w || w.merchant_id !== referral.referee_id) return false;
      if (w.status !== WithdrawalStatus.COMPLETED) return false;
      if (w.fee_breakdown?.internal) return false;
      return levelEarnsCommission(merchant?.safehaven_kyc_level ?? null);
    }
    const [tx, referee] = await Promise.all([
      this.transactionModel.findById(transactionId).select('type').lean(),
      this.userModel.findById(referral.referee_id).select('tier').lean(),
    ]);
    if (tx?.type !== TransactionType.BANK_TRANSFER) return false;
    return tierEarnsCommission(referee?.tier);
  }

  /**
   * A referred business's fees reached the revenue account (a fee sweep
   * completed and covered every fee earned before `coveredUntil`): pay the
   * referrer's commission on each of its completed interbank transfers up to
   * then. Each transfer is paid at most once (the earning's unique key).
   */
  async payForMerchantTransfers(
    merchantId: string,
    coveredUntil: Date,
  ): Promise<number> {
    const referral = await this.referralModel.findOne({
      referee_id: merchantId,
      referee_type: ReferralPartyType.MERCHANT,
    });
    if (!referral?.activated_at) return 0;
    const transfers = await this.withdrawalModel
      .find({
        merchant_id: merchantId,
        status: WithdrawalStatus.COMPLETED,
        completed_at: { $gte: referral.activated_at, $lte: coveredUntil },
        'fee_breakdown.internal': { $ne: true },
      })
      .select('_id amount_kobo fee_kobo fee_breakdown')
      .sort({ completed_at: 1 })
      .limit(500)
      .lean();
    if (transfers.length === 0) return 0;
    const paid = new Set(
      (
        await this.earningModel
          .find({
            transaction_id: { $in: transfers.map((t) => String(t._id)) },
          })
          .select('transaction_id')
          .lean()
      ).map((e) => e.transaction_id),
    );
    let count = 0;
    for (const t of transfers) {
      const id = String(t._id);
      if (paid.has(id)) continue;
      const feeKobo = bridgepayShareOfFee(t);
      if (feeKobo <= 0) continue;
      await this.processTransactionCommission(
        referral,
        id,
        koboToNaira(feeKobo),
        t.amount_kobo,
      );
      count++;
    }
    return count;
  }

  /**
   * Calculate and credit a commission for a single completed transaction.
   * Idempotent — duplicate calls for the same transaction_id are silently ignored.
   */
  async processTransactionCommission(
    referral: ReferralDocument,
    transactionId: string,
    bridgepayFeeNaira: number,
    transactionAmountKobo: number,
    source: CommissionSource = 'transfer',
  ): Promise<void> {
    const now = moment.utc().toDate();
    const rateInfo = this.getRate(referral, now);
    if (!rateInfo) return;

    const bridgepayFeeKobo = nairaToKobo(bridgepayFeeNaira);
    if (bridgepayFeeKobo <= 0) return;

    // The sheet pays on interbank transfers and payment assistance by Tier 2
    // and 3 users only (not book transfers, gifts or bills, whose fees are
    // swept the same way).
    if (!(await this.earnsCommission(referral, transactionId, source))) return;
    const isPaymentRequest = source === 'payment_request';

    const commissionKobo = Math.round(bridgepayFeeKobo * rateInfo.rate);
    if (commissionKobo <= 0) return;

    // 2. Where the commission goes (a person's wallet, or a business's
    // account, booked into its General pocket) and who was referred.
    const referrerIsMerchant =
      referral.referrer_type === ReferralPartyType.MERCHANT;
    const refereeIsMerchant =
      referral.referee_type === ReferralPartyType.MERCHANT;
    const [referrerAccount, refereeUser, refereeMerchant] = await Promise.all([
      referrerIsMerchant
        ? this.merchantModel
            .findById(referral.referrer_id)
            .select('account_number')
            .lean()
        : this.accountModel.findOne({ user_id: referral.referrer_id }).lean(),
      refereeIsMerchant
        ? Promise.resolve(null)
        : this.userModel
            .findById(referral.referee_id)
            .select('firstname lastname')
            .lean(),
      refereeIsMerchant
        ? this.merchantModel.findById(referral.referee_id).select('name').lean()
        : Promise.resolve(null),
    ]);

    if (!referrerAccount?.account_number) {
      this.logger.error(
        `Referrer ${referral.referrer_id} has no virtual account — payout failed`,
      );
      return;
    }

    const refereeName = refereeMerchant?.name
      ? refereeMerchant.name
      : refereeUser
        ? `${refereeUser.firstname} ${refereeUser.lastname}`.trim()
        : 'BridgePay User';
    const narration = (
      isPaymentRequest
        ? `Commission: Ref ${refereeName} - payment assistance ${transactionId}`
        : `Commission: Ref ${refereeName} - ${transactionId}`
    ).substring(0, 100);

    // The account commissions are paid from: where the fee went. A payment
    // request's service fee goes to the payment-request revenue account.
    const debitAccount =
      (isPaymentRequest
        ? this.configService.get<string>('SAFEHAVEN_PR_REVENUE_ACCOUNT')
        : undefined) ||
      this.configService.get<string>('SAFEHAVEN_REVENUE_ACCOUNT') ||
      this.configService.get<string>('SAFEHAVEN_DEBIT_ACCOUNT');
    if (!debitAccount) {
      this.logger.error(
        'SAFEHAVEN_REVENUE_ACCOUNT (or fallback SAFEHAVEN_DEBIT_ACCOUNT) not configured — commission payout failed',
      );
      return;
    }

    // 3. Record first: the earning is the claim on this transaction. Its
    // unique transaction_id lets only one caller through, so the same
    // transfer can never be paid for twice, however the calls overlap.
    let claim: ReferralEarningDocument;
    try {
      claim = await this.earningModel.create({
        referral_id: referral._id.toString(),
        referrer_id: referral.referrer_id,
        referee_id: referral.referee_id,
        referrer_type: referral.referrer_type ?? ReferralPartyType.USER,
        referee_type: referral.referee_type ?? ReferralPartyType.USER,
        // Shown to the referrer: a person's first name and initial, or the business.
        referee_name: refereeMerchant?.name
          ? refereeMerchant.name
          : refereeUser
            ? `${refereeUser.firstname} ${(refereeUser.lastname ?? '').charAt(0)}.`.trim()
            : null,
        transaction_id: transactionId,
        source,
        transaction_amount_kobo: transactionAmountKobo,
        bridgepay_fee_kobo: bridgepayFeeKobo,
        rate: rateInfo.rate,
        commission_kobo: commissionKobo,
        period: rateInfo.period,
        payout_status: CommissionPayoutStatus.PENDING,
      });
    } catch (err) {
      if ((err as { code?: number })?.code === 11000) {
        this.logger.warn(
          `Commission already processed for transaction ${transactionId} — skipping`,
        );
        return;
      }
      throw err;
    }

    // 4. Pay. A definite refusal moved no money, so the claim is dropped; no
    // definite answer keeps it (as unconfirmed) so nothing can pay it twice.
    const payoutReference = `BPT-COM-${transactionId}`;
    try {
      const bankCode =
        this.configService.get<string>('SAFEHAVEN_BANK_CODE') || '999240';
      const enquiry = await this.safeHavenService.transfers().nameEnquiry({
        bankCode,
        accountNumber: referrerAccount.account_number,
      });

      const safeHavenResponse = await this.safeHavenService
        .transfers()
        .transfer({
          nameEnquiryReference: enquiry.sessionId,
          debitAccountNumber: debitAccount,
          beneficiaryAccountNumber: referrerAccount.account_number,
          beneficiaryAccountName: enquiry.accountName,
          beneficiaryBankCode: bankCode,
          amount: koboToNaira(commissionKobo),
          narration,
          paymentReference: payoutReference,
          saveBeneficiary: false,
        });

      if (safeHavenResponse.status === 'Failed') {
        await this.earningModel.deleteOne({ _id: claim._id });
        this.logger.error(
          `Commission payout refused for transaction ${transactionId}: ${safeHavenResponse.message || 'SafeHaven transfer rejected'}`,
        );
        return;
      }
    } catch (err) {
      // The SafeHaven client throws a 4xx for a refusal; anything else
      // (a timeout, a 5xx) may still have moved the money.
      const status = err instanceof HttpException ? err.getStatus() : null;
      const refused = status !== null && status >= 400 && status < 500;
      if (refused) {
        await this.earningModel.deleteOne({ _id: claim._id });
      } else {
        await this.earningModel.updateOne(
          { _id: claim._id },
          { $set: { payout_status: CommissionPayoutStatus.UNCONFIRMED } },
        );
      }
      this.logger.error(
        `Commission payout ${refused ? 'refused' : 'unconfirmed (check SafeHaven for ' + payoutReference + ' before paying by hand)'} for transaction ${transactionId}: ${err instanceof Error ? err.message : String(err)}`,
      );
      return;
    }

    // 5. The money moved: the rest is bookkeeping, and never undoes the claim.
    try {
      await this.earningModel.updateOne(
        { _id: claim._id },
        { $set: { payout_status: CommissionPayoutStatus.PAID } },
      );

      // The commission is a real SafeHaven transfer into the referrer's
      // sub-account, so their balance follows SafeHaven (a sync; mocked:
      // the amount is added to master once). commission_balance is not
      // involved: commissions are paid straight to the main balance.
      const creditResult = referrerIsMerchant
        ? null
        : await this.walletLedger.creditReceived(
            referral.referrer_id,
            payoutReference,
            commissionKobo,
            `referral commission ${payoutReference}`,
          );

      if (creditResult) {
        await this.transactionModel.create({
          user_id: referral.referrer_id,
          amount: commissionKobo,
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
          description: narration,
          reference: payoutReference,
          type: TransactionType.REFERRAL_COMMISSION,
          mode: TransactionMode.CREDIT,
          status: TransactionStatus.COMPLETED,
          meta: isPaymentRequest
            ? { payment_request_id: transactionId, source }
            : { original_transaction_id: transactionId },
        });

        // Immediate balance update for the referrer
        this.notificationService.emitBalanceUpdate(
          referral.referrer_id,
          Math.max(0, creditResult.balance),
        );
      }

      await Promise.all([
        this.referralModel.findByIdAndUpdate(referral._id, {
          $inc: { total_earnings_kobo: commissionKobo },
        }),
        referrerIsMerchant
          ? Promise.resolve()
          : this.walletService.incrementTotalCommissionEarned(
              referral.referrer_id,
              commissionKobo,
            ),
      ]);

      this.logger.log(
        `Instant commission payout successful: referrer=${referral.referrer_id}, ` +
          `commission=₦${(commissionKobo / 100).toFixed(2)}, ref=${payoutReference}`,
      );
    } catch (err) {
      this.logger.error(
        `Commission ${payoutReference} was paid but not fully recorded for transaction ${transactionId}: ${err instanceof Error ? err.message : String(err)}`,
      );
      // Not thrown, so the event listener carries on; logged for reconciliation.
    }
  }
}
