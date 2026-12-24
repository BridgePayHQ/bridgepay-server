import { ErrorCodes } from '@common/exceptions/error-codes.enum';
import { TierService } from './tier.service';
import { TierAccountType } from '../schemas/tier.schema';

/** The limit error tells the apps which tier to upgrade to. */
describe('TierService.limitExceeded', () => {
  const tiers = [
    { level: 0, account_type: TierAccountType.INDIVIDUAL, is_active: true },
    { level: 1, account_type: TierAccountType.INDIVIDUAL, is_active: true },
    { level: 2, account_type: TierAccountType.INDIVIDUAL, is_active: false },
    { level: 3, account_type: TierAccountType.INDIVIDUAL, is_active: true },
    { level: 4, account_type: TierAccountType.BUSINESS, is_active: true },
    { level: 5, account_type: TierAccountType.BUSINESS, is_active: true },
  ];

  // Just enough of a Mongoose query for findOne(...).sort().select().lean().
  const tierModel = {
    findOne: (filter: { level: number | { $gt: number }; is_active?: boolean; account_type?: TierAccountType }) => {
      let sortAsc = false;
      const query = {
        sort: () => ((sortAsc = true), query),
        select: () => query,
        lean: () => {
          const matches = tiers.filter(
            (t) =>
              (typeof filter.level === 'number' ? t.level === filter.level : t.level > filter.level.$gt) &&
              (filter.is_active === undefined || t.is_active === filter.is_active) &&
              (filter.account_type === undefined || t.account_type === filter.account_type),
          );
          if (sortAsc) matches.sort((a, b) => a.level - b.level);
          return Promise.resolve(matches[0] ?? null);
        },
      };
      return query;
    },
  };
  const service = new TierService(tierModel as never, {} as never, {} as never, {} as never);

  const detailsOf = (e: { getResponse: () => unknown }) =>
    (e.getResponse() as { code: number; details: Record<string, unknown> });

  it('points a Tier 1 customer at the next active personal tier (skips inactive Tier 2)', async () => {
    const err = await service.limitExceeded(1, 'Amount exceeds single transaction limit', 'single');
    const body = detailsOf(err);
    expect(err.getStatus()).toBe(403);
    expect(body.code).toBe(ErrorCodes.TIER_LIMIT_EXCEEDED);
    expect(body.details).toEqual({ limit: 'single', current_tier: 1, next_tier: 3 });
  });

  it('stays within business tiers for a business account', async () => {
    const err = await service.limitExceeded(4, 'Daily limit', 'daily', 400);
    expect(err.getStatus()).toBe(400);
    expect(detailsOf(err).details).toMatchObject({ limit: 'daily', next_tier: 5 });
  });

  it('has no next tier at the top', async () => {
    const err = await service.limitExceeded(3, 'Daily limit', 'daily');
    expect(detailsOf(err).details.next_tier).toBeNull();
  });
});
