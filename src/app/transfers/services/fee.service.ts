import { Injectable, Optional } from '@nestjs/common';
import { TierLevel } from '../../master/kyc/schemas/tier.schema';
import { TransactionType } from '../../transactions/schemas/transaction.schema';
import {
  TransferPricingTier,
  bankChargeEstimate,
  bookTransferFeeKobo,
  bridgepayInterbankFeeKobo,
} from '../../merchants/transfer-pricing';
import { stampDutyEstimateKobo } from '../safehaven-charges';
import { PricingService } from '../../pricing/pricing.service';
import {
  DEFAULT_SCHEDULE,
  type PricingSchedule,
} from '../../pricing/pricing-schedule';

export interface FeeBreakdown {
  bridgepay_fee: number; // naira — what we collect on top of transfer amount
  vat: number; // naira — VAT on bridgepay_fee (always 0; SafeHaven handles VAT on their side)
  total_bridgepay: number; // naira — bridgepay_fee + vat; convert to kobo for atomicDebit
  safehaven_fee: number; // naira — recorded from SafeHaven response, not collected by us
  safehaven_vat: number; // naira — recorded from SafeHaven response
  safehaven_stamp_duty: number; // naira — recorded from SafeHaven response
  /** The pricing version the BridgePay fee came from (absent before versions). */
  pricing_version?: number;
}

const ZERO_FEE: FeeBreakdown = {
  bridgepay_fee: 0,
  vat: 0,
  total_bridgepay: 0,
  safehaven_fee: 0,
  safehaven_vat: 0,
  safehaven_stamp_duty: 0,
};

/**
 * The pricing sheet's "User Tier" for a personal-banking tier. Business
 * levels price as their level; Tier 0 (and anything unknown) as Tier 1.
 */
export function pricingTierForUser(tier: TierLevel): TransferPricingTier {
  switch (tier) {
    case TierLevel.TIER_3:
    case TierLevel.BUSINESS_3:
      return TransferPricingTier.TIER_3;
    case TierLevel.TIER_2:
    case TierLevel.BUSINESS_2:
      return TransferPricingTier.TIER_2;
    default:
      return TransferPricingTier.TIER_1;
  }
}

/**
 * BridgePay's own fee on a personal transfer, from the pricing sheet
 * (merchants/transfer-pricing.ts). Only BridgePay's part is collected here:
 * the bank partner's fee and its VAT are charged by SafeHaven and read from
 * its answer (transfers/safehaven-charges.ts), never computed.
 */
@Injectable()
export class FeeService {
  /** Optional so plain unit tests can build it: they get the code defaults. */
  constructor(@Optional() private readonly pricing?: PricingService) {}

  private live(): { version: number; schedule: PricingSchedule } {
    return (
      this.pricing?.current() ?? { version: 0, schedule: DEFAULT_SCHEDULE }
    );
  }

  /**
   * SafeHaven's charge on a personal transfer, estimated from the live
   * schedule: held up front so the real charge read afterwards can never
   * take the wallet below zero (transfers/safehaven-charges.ts).
   */
  estimateBankChargeKobo(type: TransactionType, amountKobo: number): number {
    if (type !== TransactionType.BANK_TRANSFER) return 0;
    const charge = bankChargeEstimate(amountKobo, this.live().schedule);
    return charge.fee_kobo + charge.vat_kobo;
  }

  /**
   * SafeHaven's charges on an interbank transfer, for the confirm screen only:
   * the bank fee and its VAT from the live schedule (the admin Pricing page),
   * plus stamp duty from ₦10,000. SafeHaven deducts the real ones itself; the
   * receipt shows its answer. The caller passes zero for book transfers.
   */
  estimateSafeHavenKobo(
    type: TransactionType,
    amountKobo: number,
  ): { fee_kobo: number; vat_kobo: number; stamp_duty_kobo: number } {
    if (type !== TransactionType.BANK_TRANSFER) {
      return { fee_kobo: 0, vat_kobo: 0, stamp_duty_kobo: 0 };
    }
    const { schedule } = this.live();
    const charge = bankChargeEstimate(amountKobo, schedule);
    return {
      fee_kobo: charge.fee_kobo,
      vat_kobo: charge.vat_kobo,
      stamp_duty_kobo: stampDutyEstimateKobo(type, amountKobo, schedule),
    };
  }

  /**
   * `toBridgePay`: the money stays inside BridgePay (a book transfer, or a
   * bank transfer addressed to a BridgePay account number), so the
   * BridgePay-to-BridgePay price applies whatever the sender's tier.
   */
  calculate(
    tier: TierLevel,
    type: TransactionType,
    amountNaira: number,
    toBridgePay = type === TransactionType.BOOK_TRANSFER,
  ): FeeBreakdown {
    const { version, schedule } = this.live();
    const bridgepay_fee = toBridgePay
      ? bookTransferFeeKobo(Math.round(amountNaira * 100), schedule) / 100
      : this.resolveBridgePayFee(tier, type, amountNaira, schedule);
    return {
      ...ZERO_FEE,
      bridgepay_fee,
      vat: 0,
      total_bridgepay: bridgepay_fee,
      pricing_version: version,
    };
  }

  private resolveBridgePayFee(
    tier: TierLevel,
    type: TransactionType,
    amountNaira: number,
    schedule: PricingSchedule,
  ): number {
    const amountKobo = Math.round(amountNaira * 100);
    if (type === TransactionType.BOOK_TRANSFER) {
      return bookTransferFeeKobo(amountKobo, schedule) / 100;
    }
    if (type === TransactionType.BANK_TRANSFER) {
      return (
        bridgepayInterbankFeeKobo(
          pricingTierForUser(tier),
          amountKobo,
          schedule,
        ) / 100
      );
    }
    return 0;
  }
}
