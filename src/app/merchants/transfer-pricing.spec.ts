import {
  TransferPricingTier,
  bridgepayInterbankFeeKobo,
  giftFeeKobo,
  priceTransfer,
  pricingTierForLevel,
} from './transfer-pricing';

const NAIRA = 100;
const { TIER_1, TIER_2, TIER_3 } = TransferPricingTier;

const interbank = (naira: number, tier: TransferPricingTier) =>
  priceTransfer(Math.round(naira * NAIRA), { internal: false, tier });
const total = (naira: number, tier: TransferPricingTier) =>
  interbank(naira, tier).total_kobo;

/**
 * Every ACTIVE row of the pricing sheet's "OUTFLOW - Interbank Transfer"
 * and "Transfer BridgePay-to-BridgePay" tables, at both ends of its band.
 */
describe('transfer pricing (the pricing sheet)', () => {
  describe('tier of an account', () => {
    it('is its KYC level, Tier 1 when unknown', () => {
      expect(pricingTierForLevel(null)).toBe(TIER_1);
      expect(pricingTierForLevel(1)).toBe(TIER_1);
      expect(pricingTierForLevel(2)).toBe(TIER_2);
      expect(pricingTierForLevel(3)).toBe(TIER_3);
    });
  });

  describe('interbank, Tier 1', () => {
    it('₦1 – ₦50,000: ₦10 + ₦0.75 VAT + ₦5 = ₦15.75', () => {
      expect(interbank(1, TIER_1)).toEqual({
        tier: TIER_1,
        internal: false,
        bank_fee_kobo: 1_000,
        vat_kobo: 75,
        bridgepay_fee_kobo: 500,
        total_kobo: 1_575,
      });
      expect(total(10_000, TIER_1)).toBe(1_575);
      expect(total(10_001, TIER_1)).toBe(1_575);
      expect(total(50_000, TIER_1)).toBe(1_575);
    });

    it('₦50,001 – ₦200,000: ₦20.75', () => {
      expect(total(50_001, TIER_1)).toBe(2_075);
      expect(total(200_000, TIER_1)).toBe(2_075);
    });
  });

  describe('interbank, Tier 2', () => {
    it('₦1 – ₦10,000: ₦15.75', () => {
      expect(total(1, TIER_2)).toBe(1_575);
      expect(total(10_000, TIER_2)).toBe(1_575);
    });

    it('₦10,001 – ₦50,000: ₦20.75', () => {
      expect(total(10_001, TIER_2)).toBe(2_075);
      expect(total(50_000, TIER_2)).toBe(2_075);
    });

    it('₦50,001 – ₦1M: ₦25.75', () => {
      expect(total(50_001, TIER_2)).toBe(2_575);
      expect(total(1_000_000, TIER_2)).toBe(2_575);
    });
  });

  describe('interbank, Tier 3', () => {
    it('₦15.75, ₦20.75 and ₦25.75 up to ₦1M', () => {
      expect(total(10_000, TIER_3)).toBe(1_575);
      expect(total(10_001, TIER_3)).toBe(2_075);
      expect(total(50_000, TIER_3)).toBe(2_075);
      expect(total(50_001, TIER_3)).toBe(2_575);
      // The sheet's "₦50,001 – ₦100,000" row, confirmed as up to ₦1M.
      expect(total(500_000, TIER_3)).toBe(2_575);
      expect(total(1_000_000, TIER_3)).toBe(2_575);
    });

    it('₦1M – ₦2.5M: ₦25 + ₦1.88 VAT + ₦25 = ₦51.88', () => {
      expect(interbank(1_000_001, TIER_3)).toMatchObject({
        bank_fee_kobo: 2_500,
        vat_kobo: 188,
        bridgepay_fee_kobo: 2_500,
        total_kobo: 5_188,
      });
      expect(total(2_500_000, TIER_3)).toBe(5_188);
    });

    it('₦2.5M – ₦25M: ₦50 + ₦3.75 VAT + ₦30 = ₦83.75', () => {
      expect(interbank(2_500_001, TIER_3)).toMatchObject({
        bank_fee_kobo: 5_000,
        vat_kobo: 375,
        bridgepay_fee_kobo: 3_000,
        total_kobo: 8_375,
      });
      expect(total(25_000_000, TIER_3)).toBe(8_375);
    });
  });

  describe('above a tier’s own rows', () => {
    it('falls through to Tier 3’s row for the amount', () => {
      expect(bridgepayInterbankFeeKobo(TIER_1, 300_000 * NAIRA)).toBe(1_500);
      expect(bridgepayInterbankFeeKobo(TIER_2, 2_000_000 * NAIRA)).toBe(2_500);
    });
  });

  describe('BridgePay to BridgePay', () => {
    it('is free up to ₦1,000', () => {
      expect(
        priceTransfer(1_000 * NAIRA, { internal: true, tier: TIER_3 }).total_kobo,
      ).toBe(0);
    });

    it('is ₦5 above ₦1,000, with no bank fee or VAT', () => {
      expect(
        priceTransfer(1_000 * NAIRA + 1, { internal: true, tier: TIER_1 }),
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

  describe('gifts from the BridgePay app (the donor pays)', () => {
    it('is 1% of the gift', () => {
      expect(giftFeeKobo(1_000 * NAIRA)).toBe(1_000);
      expect(giftFeeKobo(15_000 * NAIRA)).toBe(15_000);
    });

    it('is capped at ₦200', () => {
      expect(giftFeeKobo(20_000 * NAIRA)).toBe(20_000);
      expect(giftFeeKobo(1_000_000 * NAIRA)).toBe(20_000);
    });

    it('rounds to the kobo', () => {
      expect(giftFeeKobo(155)).toBe(2);
    });
  });
});
