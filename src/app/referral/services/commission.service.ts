import * as moment from 'moment';
import { koboToNaira, nairaToKobo } from '@common/utils/money.util';
import { HttpException, Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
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
  ReferralStatus,
  ReferrerTier,
} from '../schemas/referral.schema';
import {
  ReferralEarning,
  ReferralEarningDocument,
  CommissionPayoutStatus,
  CommissionPeriod,
} from '../schemas/referral-earning.schema';
import { NotificationService } from '@app/notifications/notification.service';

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

    if (isSteppedDown) {
      const rate =
        referral.referrer_tier === ReferrerTier.INSTITUTION ? 0.07 : 0.05;
      return { rate, period: CommissionPeriod.LOYALTY };
    }

    const rate =
      referral.referrer_tier === ReferrerTier.INSTITUTION ? 0.15 : 0.1;
    return { rate, period: CommissionPeriod.HOT };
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
  ): Promise<void> {
    const now = moment.utc().toDate();
    const rateInfo = this.getRate(referral, now);
    if (!rateInfo) return;

    const bridgepayFeeKobo = nairaToKobo(bridgepayFeeNaira);
    if (bridgepayFeeKobo <= 0) return;

    const commissionKobo = Math.round(bridgepayFeeKobo * rateInfo.rate);
    if (commissionKobo <= 0) return;


    // 2. Fetch referrer's SafeHaven account and name for the transfer
    const [referrerAccount, refereeUser] = await Promise.all([
      this.accountModel.findOne({ user_id: referral.referrer_id }).lean(),
      this.userModel
        .findById(referral.referee_id)
        .select('firstname lastname')
        .lean(),
    ]);

    if (!referrerAccount?.account_number) {
      this.logger.error(
        `Referrer ${referral.referrer_id} has no virtual account — payout failed`,
      );
      return;
    }

    const refereeName = refereeUser
      ? `${refereeUser.firstname} ${refereeUser.lastname}`.trim()
      : 'BridgePay User';
    const narration =
      `Commission: Ref ${refereeName} - ${transactionId}`.substring(0, 100);

    // The account commissions are paid from.
    const debitAccount =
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
        transaction_id: transactionId,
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
      const creditResult = await this.walletLedger.creditReceived(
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
          meta: { original_transaction_id: transactionId },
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
        this.walletService.incrementTotalCommissionEarned(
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
