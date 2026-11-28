/**
 * BridgePay to BridgePay is free from ₦1 to ₦1,000 and a flat ₦5 above it,
 * for every tier. A bank transfer keeps its tier price unless it is
 * addressed to a BridgePay account.
 */
import { TierLevel } from '../../master/kyc/schemas/tier.schema';
import { TransactionType } from '../../transactions/schemas/transaction.schema';
import { FeeService } from './fee.service';

describe('FeeService', () => {
  const service = new FeeService();
  const fee = (...args: Parameters<FeeService['calculate']>) =>
    service.calculate(...args).total_bridgepay;

  it.each([1, 500, 1_000])('book transfer of ₦%d is free', (amount) => {
    expect(fee(TierLevel.TIER_2, TransactionType.BOOK_TRANSFER, amount)).toBe(0);
  });

  it.each([1_000.01, 1_001, 50_000, 5_000_000])(
    'book transfer of ₦%d costs a flat ₦5',
    (amount) => {
      expect(fee(TierLevel.TIER_1, TransactionType.BOOK_TRANSFER, amount)).toBe(5);
      expect(fee(TierLevel.TIER_2, TransactionType.BOOK_TRANSFER, amount)).toBe(5);
      expect(fee(TierLevel.TIER_3, TransactionType.BOOK_TRANSFER, amount)).toBe(5);
    },
  );

  it('a bank transfer to a BridgePay account is priced as a book transfer', () => {
    expect(fee(TierLevel.TIER_2, TransactionType.BANK_TRANSFER, 800, true)).toBe(0);
    expect(fee(TierLevel.TIER_2, TransactionType.BANK_TRANSFER, 20_000, true)).toBe(5);
    expect(fee(TierLevel.TIER_3, TransactionType.BANK_TRANSFER, 20_000, true)).toBe(5);
  });

  // BridgePay's part of the pricing sheet's interbank rows (the bank partner's
  // fee and VAT are SafeHaven's, read from its answer).
  it('a bank transfer to another bank keeps its tier price', () => {
    expect(fee(TierLevel.TIER_1, TransactionType.BANK_TRANSFER, 20_000)).toBe(5);
    expect(fee(TierLevel.TIER_1, TransactionType.BANK_TRANSFER, 50_001)).toBe(10);
    expect(fee(TierLevel.TIER_2, TransactionType.BANK_TRANSFER, 10_000)).toBe(5);
    expect(fee(TierLevel.TIER_2, TransactionType.BANK_TRANSFER, 20_000)).toBe(10);
    expect(fee(TierLevel.TIER_2, TransactionType.BANK_TRANSFER, 50_001)).toBe(15);
    expect(fee(TierLevel.TIER_3, TransactionType.BANK_TRANSFER, 20_000)).toBe(10);
    expect(fee(TierLevel.TIER_3, TransactionType.BANK_TRANSFER, 1_000_001)).toBe(25);
    expect(fee(TierLevel.TIER_3, TransactionType.BANK_TRANSFER, 2_500_001)).toBe(30);
  });

  it('a business tier prices as its level', () => {
    expect(fee(TierLevel.BUSINESS_1, TransactionType.BANK_TRANSFER, 20_000)).toBe(5);
    expect(fee(TierLevel.BUSINESS_2, TransactionType.BANK_TRANSFER, 20_000)).toBe(10);
    expect(fee(TierLevel.BUSINESS_3, TransactionType.BANK_TRANSFER, 2_500_001)).toBe(30);
  });
});
