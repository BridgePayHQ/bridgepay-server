import { Injectable } from '@nestjs/common';
import { TierLevel } from '../../master/kyc/schemas/tier.schema';
import { TransactionType } from '../../transactions/schemas/transaction.schema';

export interface FeeBreakdown {
  bridgepay_fee: number;       // naira — what we collect on top of transfer amount
  vat: number;                 // naira — VAT on bridgepay_fee (always 0; SafeHaven handles VAT on their side)
  total_bridgepay: number;     // naira — bridgepay_fee + vat; convert to kobo for atomicDebit
  safehaven_fee: number;       // naira — recorded from SafeHaven response, not collected by us
  safehaven_vat: number;       // naira — recorded from SafeHaven response
  safehaven_stamp_duty: number;// naira — recorded from SafeHaven response
}

const ZERO_FEE: FeeBreakdown = {
  bridgepay_fee: 0,
  vat: 0,
  total_bridgepay: 0,
  safehaven_fee: 0,
  safehaven_vat: 0,
  safehaven_stamp_duty: 0,
};

@Injectable()
export class FeeService {
  calculate(
    tier: TierLevel,
    type: TransactionType,
    amountNaira: number,
  ): FeeBreakdown {
    const bridgepay_fee = this.resolveBridgePayFee(tier, type, amountNaira);
    return {
      ...ZERO_FEE,
      bridgepay_fee,
      vat: 0,
      total_bridgepay: bridgepay_fee,
    };
  }

  private resolveBridgePayFee(
    tier: TierLevel,
    type: TransactionType,
    amountNaira: number,
  ): number {
    if (type === TransactionType.BOOK_TRANSFER) return 5;

    if (type === TransactionType.BANK_TRANSFER) {
      switch (tier) {
        case TierLevel.TIER_1:
          if (amountNaira <= 1_000_000) return 5;
          if (amountNaira <= 2_500_000) return 10;
          return 15;

        case TierLevel.TIER_2:
          if (amountNaira <= 1_000_000) return 10;
          return 10;

        case TierLevel.TIER_3:
        case TierLevel.BUSINESS_1:
        case TierLevel.BUSINESS_2:
        case TierLevel.BUSINESS_3:
          return 15;

        default:
          return 0;
      }
    }

    return 0;
  }
}
