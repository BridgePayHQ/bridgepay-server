import { TierLevel } from '../master/kyc/schemas/tier.schema';
import { CommissionPeriod } from './schemas/referral-earning.schema';
import {
  ReferralStatus,
  ReferrerTier,
  type ReferralDocument,
} from './schemas/referral.schema';
import { CommissionService } from './services/commission.service';
import { ReferralTermsMigration } from './services/referral-terms.migration';
import { referralDates, tierEarnsCommission } from './referral-terms';

type Args = ConstructorParameters<typeof CommissionService>;

/** The pricing sheet's referral terms: 10% for 6 months, 5% until 12. */
describe('referral terms', () => {
  const started = new Date('2026-01-15T10:00:00.000Z');

  it('steps down after 6 months and ends after 12', () => {
    expect(referralDates(started)).toEqual({
      step_down_at: new Date('2026-07-15T10:00:00.000Z'),
      expires_at: new Date('2027-01-15T10:00:00.000Z'),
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

  it('pays every referrer the same rate: 10%, then 5%', () => {
    const service = new CommissionService(
      ...(Array(10).fill({}) as unknown as Args),
    );
    const referral = (tier: ReferrerTier, now: Date) =>
      service.getRate(
        {
          activated_at: started,
          status: ReferralStatus.ACTIVE,
          referrer_tier: tier,
          ...referralDates(started),
        } as unknown as ReferralDocument,
        now,
      );
    const early = new Date('2026-03-01T00:00:00.000Z');
    const late = new Date('2026-09-01T00:00:00.000Z');
    for (const tier of [ReferrerTier.INDIVIDUAL, ReferrerTier.INSTITUTION]) {
      expect(referral(tier, early)).toEqual({
        rate: 0.1,
        period: CommissionPeriod.HOT,
      });
      expect(referral(tier, late)).toEqual({
        rate: 0.05,
        period: CommissionPeriod.LOYALTY,
      });
    }
    expect(
      referral(ReferrerTier.INDIVIDUAL, new Date('2027-02-01')),
    ).toBeNull();
  });

  it('moves running referrals onto the new dates, once', async () => {
    const rows = [
      // Started 8 months ago on the old terms (12 + 12): now stepped down.
      {
        _id: 'a',
        activated_at: new Date('2026-01-15T10:00:00.000Z'),
        step_down_at: new Date('2027-01-15T10:00:00.000Z'),
        expires_at: new Date('2028-01-15T10:00:00.000Z'),
        status: ReferralStatus.ACTIVE,
      },
      // Not started yet: nothing to move.
    ];
    const updateOne = jest.fn().mockResolvedValue({});
    const model = {
      find: jest.fn(() => ({
        select: () => ({ lean: () => Promise.resolve(rows) }),
      })),
      updateOne,
    };
    const migration = new ReferralTermsMigration(model as never);
    const now = new Date('2026-09-15T00:00:00.000Z');

    expect(await migration.run(now)).toBe(1);
    expect(updateOne).toHaveBeenCalledWith(
      { _id: 'a' },
      {
        $set: {
          step_down_at: new Date('2026-07-15T10:00:00.000Z'),
          expires_at: new Date('2027-01-15T10:00:00.000Z'),
          status: ReferralStatus.STEPPED_DOWN,
        },
      },
    );

    // Run again on the moved row: nothing changes.
    const [, update] = updateOne.mock.calls[0] as [
      unknown,
      { $set: Record<string, unknown> },
    ];
    Object.assign(rows[0], update.$set);
    updateOne.mockClear();
    expect(await migration.run(now)).toBe(0);
    expect(updateOne).not.toHaveBeenCalled();
  });
});
