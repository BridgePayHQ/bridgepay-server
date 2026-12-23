import * as moment from 'moment';
import { Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import {
  Referral,
  ReferralDocument,
  ReferralStatus,
} from '../schemas/referral.schema';
import { CommissionService } from '../services/commission.service';
import type {
  MerchantFeesCollectedPayload,
  ReferralCodeAppliedPayload,
  ReferralTransactionCompletedPayload,
} from '../events/referral.events';
import { ReferralEvents } from '../events/referral.events';
import { ReferralService } from '../services/referral.service';
import { referralTerms } from '../referral-terms';
import { PricingService } from '../../pricing/pricing.service';

@Injectable()
export class ReferralListener {
  private readonly logger = new Logger(ReferralListener.name);

  constructor(
    @InjectModel(Referral.name)
    private readonly referralModel: Model<ReferralDocument>,
    private readonly referralService: ReferralService,
    private readonly commissionService: CommissionService,
    private readonly pricing: PricingService,
  ) {}

  @OnEvent(ReferralEvents.CODE_APPLIED, { async: true })
  async handleCodeApplied(payload: ReferralCodeAppliedPayload): Promise<void> {
    try {
      await this.referralService.setupReferral(
        payload.new_user_id,
        payload.referral_code,
      );
    } catch (err) {
      this.logger.error(
        `Failed to set up referral for user ${payload.new_user_id}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  /** A referee's transfer completed: the referral's clock starts. Nothing is paid. */
  @OnEvent(ReferralEvents.TRANSACTION_COMPLETED, { async: true })
  async handleTransactionCompleted(
    payload: ReferralTransactionCompletedPayload,
  ): Promise<void> {
    await this.advance(payload, false);
  }

  /**
   * That transfer's fee has reached the revenue account: now the commission
   * is paid, so it never goes out ahead of the fee it is a share of.
   */
  @OnEvent(ReferralEvents.FEE_COLLECTED, { async: true })
  async handleFeeCollected(
    payload: ReferralTransactionCompletedPayload,
  ): Promise<void> {
    await this.advance(payload, true);
  }

  /** A referred business's fees were swept to revenue: pay on its transfers. */
  @OnEvent(ReferralEvents.MERCHANT_FEES_COLLECTED, { async: true })
  async handleMerchantFeesCollected(
    payload: MerchantFeesCollectedPayload,
  ): Promise<void> {
    try {
      await this.commissionService.payForMerchantTransfers(
        payload.merchant_id,
        payload.covered_until,
      );
    } catch (err) {
      this.logger.error(
        `Error paying referral commission for merchant ${payload.merchant_id}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  /**
   * A referee's payment request was completed: payment assistance earns the
   * same commission as an interbank transfer, on the request's service fee.
   */
  @OnEvent(ReferralEvents.PAYMENT_REQUEST_COMPLETED, { async: true })
  async handlePaymentRequestCompleted(
    payload: ReferralTransactionCompletedPayload,
  ): Promise<void> {
    await this.advance({ ...payload, source: 'payment_request' }, true);
  }

  private async advance(
    payload: ReferralTransactionCompletedPayload,
    pay: boolean,
  ): Promise<void> {
    try {
      const referral = await this.referralModel.findOne({
        referee_id: payload.user_id,
      });

      if (!referral) return;
      if (referral.status === ReferralStatus.EXPIRED) return;

      const now = moment.utc().toDate();

      // Activate on first transaction
      if (referral.status === ReferralStatus.PENDING) {
        // The terms in force now, fixed for this referral (referral-terms.ts).
        const terms = referralTerms(
          now,
          this.pricing.current().schedule.referral,
        );
        referral.status = ReferralStatus.ACTIVE;
        referral.activated_at = now;
        referral.step_down_at = terms.step_down_at;
        referral.expires_at = terms.expires_at;
        referral.first_rate = terms.first_rate;
        referral.second_rate = terms.second_rate;
        await referral.save();

        this.logger.log(
          `Referral activated: referrer=${referral.referrer_id}, referee=${referral.referee_id}`,
        );
      }

      // Transition to stepped_down if past the 12-month mark
      if (
        referral.status === ReferralStatus.ACTIVE &&
        referral.step_down_at != null &&
        now >= referral.step_down_at
      ) {
        referral.status = ReferralStatus.STEPPED_DOWN;
        await referral.save();
      }

      // Check expiry
      if (referral.expires_at != null && now >= referral.expires_at) {
        referral.status = ReferralStatus.EXPIRED;
        await referral.save();
        return;
      }

      if (!pay) return;
      await this.commissionService.processTransactionCommission(
        referral,
        payload.transaction_id,
        payload.bridgepay_fee_naira,
        payload.amount_kobo,
        payload.source ?? 'transfer',
      );
    } catch (err) {
      this.logger.error(
        `Error processing referral commission for tx ${payload.transaction_id}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
}
