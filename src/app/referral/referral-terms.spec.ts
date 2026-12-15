import { TierLevel } from '../master/kyc/schemas/tier.schema';
import { CommissionPeriod } from './schemas/referral-earning.schema';
import {
  ReferralStatus,
  ReferrerTier,
  type ReferralDocument,
} from './schemas/referral.schema';
import { CommissionService } from './services/commission.service';
import { referralTerms, tierEarnsCommission } from './referral-terms';
import { DEFAULT_SCHEDULE } from '../pricing/pricing-schedule';

type Args = ConstructorParameters<typeof CommissionService>;

/** The pricing sheet's referral terms (15 Dec 2026): 10% for 12 months, 5% until 24. */
describe('referral terms', () => {
  const started = new Date('2026-01-15T10:00:00.000Z');
  const service = new CommissionService(
    ...(Array(10).fill({}) as unknown as Args),
  );

  it('fixes the schedule in force on a new referral', () => {
    expect(referralTerms(started, DEFAULT_SCHEDULE.referral)).toEqual({
      step_down_at: new Date('2027-01-15T10:00:00.000Z'),
      expires_at: new Date('2028-01-15T10:00:00.000Z'),
      first_rate: 0.1,
      second_rate: 0.05,
    });
  });

  it('earns only for Tier 2 and 3 users, personal or business', () => {
    expect(tierEarnsCommission(TierLevel.TIER_1)).toBe(false);
    expect(tierEarnsCommission(TierLevel.BUSINESS_1)).toBe(false);
    expect(tierEarnsCommission(TierLevel.TIER_2)).toBe(true);
    expect(tierEarnsCommission(TierLevel.TIER_3)).toBe(true);
    expect(tierEarnsCommission(TierLevel.BUSINESS_3)).toBe(true);
    expect(tierEarnsCommission(undefined)).toBe(false);
  });

  it('pays a new referral the rates it started on, whatever changes later', () => {
    const terms = referralTerms(started, {
      first_rate_bps: 1_200,
      first_months: 12,
      second_rate_bps: 400,
      ends_after_months: 24,
    });
    const rate = (now: Date) =>
      service.getRate(
        {
          activated_at: started,
          status: ReferralStatus.ACTIVE,
          referrer_tier: ReferrerTier.INDIVIDUAL,
          ...terms,
        } as unknown as ReferralDocument,
        now,
      );
    expect(rate(new Date('2026-11-01'))).toEqual({
      rate: 0.12,
      period: CommissionPeriod.HOT,
    });
    expect(rate(new Date('2027-06-01'))).toEqual({
      rate: 0.04,
      period: CommissionPeriod.LOYALTY,
    });
    expect(rate(new Date('2028-02-01'))).toBeNull();
  });

  it('keeps a referral started before then on its own dates, at 10% then 5%', () => {
    // Started on the earlier terms: 6 months, then 5% until 12. No rates stored.
    const referral = {
      activated_at: started,
      status: ReferralStatus.ACTIVE,
      referrer_tier: ReferrerTier.INSTITUTION,
      step_down_at: new Date('2026-07-15T10:00:00.000Z'),
      expires_at: new Date('2027-01-15T10:00:00.000Z'),
      first_rate: null,
      second_rate: null,
    } as unknown as ReferralDocument;
    expect(service.getRate(referral, new Date('2026-03-01'))).toEqual({
      rate: 0.1,
      period: CommissionPeriod.HOT,
    });
    expect(service.getRate(referral, new Date('2026-09-01'))).toEqual({
      rate: 0.05,
      period: CommissionPeriod.LOYALTY,
    });
    expect(service.getRate(referral, new Date('2027-02-01'))).toBeNull();
  });
});
