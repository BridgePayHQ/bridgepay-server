import {
  TransferPricingTier,
  bridgepayInterbankFeeKobo,
  giftFeeKobo,
  priceTransfer,
  pricingTierForLevel,
  stampDutyEstimateKobo,
} from './transfer-pricing';
import { DEFAULT_SCHEDULE } from '../pricing/pricing-schedule';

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

  describe('interbank: the same price for every tier, by amount', () => {
    it('₦1 – ₦5,000: ₦10 + ₦0.75 VAT + ₦5 = ₦15.75', () => {
      expect(interbank(1, TIER_1)).toEqual({
        tier: TIER_1,
        internal: false,
        bank_fee_kobo: 1_000,
        vat_kobo: 75,
        bridgepay_fee_kobo: 500,
        total_kobo: 1_575,
      });
      expect(total(5_000, TIER_1)).toBe(1_575);
    });

    const rows: [number, number, number][] = [
      // [from, to, total in kobo]
      [5_001, 10_000, 2_075],
      [10_001, 50_000, 2_575],
      [50_001, 200_000, 3_075],
      [200_001, 1_000_000, 3_575],
      [1_000_001, 2_500_000, 2_500 + 188 + 3_900],
      [2_500_001, 25_000_000, 5_000 + 375 + 4_700],
    ];
    it.each(rows)('₦%s – ₦%s: %s kobo', (from, to, kobo) => {
      for (const tier of [TIER_1, TIER_2, TIER_3]) {
        expect(total(from, tier)).toBe(kobo);
        expect(total(to, tier)).toBe(kobo);
      }
    });

    it('BridgePay’s own part: ₦5, ₦10, ₦15, ₦20, ₦25, ₦39, ₦47', () => {
      const fees = [1, 5_001, 10_001, 50_001, 200_001, 1_000_001, 30_000_000].map(
        (n) => bridgepayInterbankFeeKobo(TIER_2, n * NAIRA) / NAIRA,
      );
      expect(fees).toEqual([5, 10, 15, 20, 25, 39, 47]);
    });
  });

  describe('BridgePay to BridgePay', () => {
    it('is free up to ₦5,000', () => {
      expect(
        priceTransfer(5_000 * NAIRA, { internal: true, tier: TIER_3 }).total_kobo,
      ).toBe(0);
    });

    it('is ₦10 above ₦5,000, with no bank fee or VAT', () => {
      expect(
        priceTransfer(5_000 * NAIRA + 1, { internal: true, tier: TIER_1 }),
      ).toEqual({
        tier: null,
        internal: true,
        bank_fee_kobo: 0,
        vat_kobo: 0,
        bridgepay_fee_kobo: 1_000,
        total_kobo: 1_000,
      });
    });
  });

  describe('gifts from the BridgePay app (the donor pays)', () => {
    it('is 1% of the gift', () => {
      expect(giftFeeKobo(1_000 * NAIRA)).toBe(1_000);
      expect(giftFeeKobo(15_000 * NAIRA)).toBe(15_000);
    });

    it('is capped at ₦500', () => {
      expect(giftFeeKobo(50_000 * NAIRA)).toBe(50_000);
      expect(giftFeeKobo(1_000_000 * NAIRA)).toBe(50_000);
    });

    it('rounds to the kobo', () => {
      expect(giftFeeKobo(155)).toBe(2);
    });
  });

  describe('stamp duty estimate (display only)', () => {
    it('is ₦50 from ₦10,000 upward, none below, to another bank', () => {
      expect(stampDutyEstimateKobo(9_999 * NAIRA)).toBe(0);
      expect(stampDutyEstimateKobo(10_000 * NAIRA)).toBe(50 * NAIRA);
      expect(stampDutyEstimateKobo(500_000 * NAIRA)).toBe(50 * NAIRA);
    });

    it('is never charged BridgePay to BridgePay', () => {
      expect(
        stampDutyEstimateKobo(500_000 * NAIRA, DEFAULT_SCHEDULE, {
          internal: true,
        }),
      ).toBe(0);
    });

    it('follows the schedule', () => {
      const schedule = {
        ...DEFAULT_SCHEDULE,
        stamp_duty: { from_kobo: 5_000 * NAIRA, fee_kobo: 75 * NAIRA },
      };
      expect(stampDutyEstimateKobo(4_999 * NAIRA, schedule)).toBe(0);
      expect(stampDutyEstimateKobo(5_000 * NAIRA, schedule)).toBe(75 * NAIRA);
    });
  });
});
