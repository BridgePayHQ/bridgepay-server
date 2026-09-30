import {
  priceTransfer,
  pricingTierFor,
  TransferPricingTier,
} from './transfer-pricing';

const NAIRA = 100;
const interbank = (naira: number, sentThisWeek = 0) =>
  priceTransfer(naira * NAIRA, { internal: false, sentThisWeek });
const internal = (naira: number) =>
  priceTransfer(naira * NAIRA, { internal: true, sentThisWeek: 0 });

describe('transfer pricing', () => {
  describe('tiers by weekly volume count', () => {
    it('is Tier 1 up to 100,000 transfers a week, counting this one', () => {
      expect(pricingTierFor(0)).toBe(TransferPricingTier.TIER_1);
      expect(pricingTierFor(99_999)).toBe(TransferPricingTier.TIER_1);
      expect(pricingTierFor(100_000)).toBe(TransferPricingTier.TIER_2);
    });

    it('is Tier 2 up to 500,000, then Tier 3', () => {
      expect(pricingTierFor(499_999)).toBe(TransferPricingTier.TIER_2);
      expect(pricingTierFor(500_000)).toBe(TransferPricingTier.TIER_3);
    });
  });

  describe('interbank', () => {
    it('Tier 1: ₦10 bank fee, ₦0.75 VAT and ₦5 BridgePay fee', () => {
      expect(interbank(100)).toEqual({
        tier: TransferPricingTier.TIER_1,
        internal: false,
        bank_fee_kobo: 1_000,
        vat_kobo: 75,
        bridgepay_fee_kobo: 500,
        total_kobo: 1_575,
      });
      expect(interbank(1_000_000).total_kobo).toBe(1_575);
    });

    it('Tier 2: ₦20.75 up to ₦1M, ₦26.13 above it', () => {
      expect(interbank(1_000_000, 200_000).total_kobo).toBe(2_075);
      expect(interbank(1_000_001, 200_000)).toMatchObject({
        bank_fee_kobo: 1_500,
        vat_kobo: 113,
        bridgepay_fee_kobo: 1_000,
        total_kobo: 2_613,
      });
    });

    it('Tier 3: the BridgePay fee rises at ₦5,000 and ₦10,000', () => {
      const busy = 600_000;
      expect(interbank(5_000, busy).bridgepay_fee_kobo).toBe(500);
      expect(interbank(5_001, busy).bridgepay_fee_kobo).toBe(1_000);
      expect(interbank(10_000, busy).bridgepay_fee_kobo).toBe(1_000);
      expect(interbank(10_001, busy).bridgepay_fee_kobo).toBe(1_500);
      expect(interbank(10_001, busy).total_kobo).toBe(2_575);
    });
  });

  describe('BridgePay to BridgePay', () => {
    it('is free up to ₦1,000', () => {
      expect(internal(100).total_kobo).toBe(0);
      expect(internal(1_000).total_kobo).toBe(0);
    });

    it('is ₦5 above ₦1,000, with no bank fee or VAT', () => {
      expect(
        priceTransfer(1_000 * NAIRA + 1, { internal: true, sentThisWeek: 0 }),
      ).toEqual({
        tier: null,
        internal: true,
        bank_fee_kobo: 0,
        vat_kobo: 0,
        bridgepay_fee_kobo: 500,
        total_kobo: 500,
      });
    });
  });
});
