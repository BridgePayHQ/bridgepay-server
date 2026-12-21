import { TierLadderRecheckMigration } from './tier-ladder-recheck.migration';

function setup(claim: 'OK' | null = 'OK') {
  const tiers: Record<string, number> = { u1: 1, u2: 2 };
  const documentModel = { distinct: jest.fn().mockResolvedValue(['u1', 'u2', 'biz']) };
  const userModel = {
    find: jest.fn(() => ({
      select: () => ({
        lean: () => Promise.resolve([
          { _id: 'u1', tier: 1 },
          { _id: 'u2', tier: 2 },
        ]),
      }),
    })),
    findById: jest.fn((id: string) => ({
      select: () => ({ lean: () => Promise.resolve({ tier: tiers[id] }) }),
    })),
  };
  // u1 qualifies for Tier 2 under the new rules; u2 stays.
  const kycService = {
    evaluateUserTier: jest.fn((id: string) => {
      if (id === 'u1') tiers.u1 = 2;
      return Promise.resolve();
    }),
  };
  const cache = { set: jest.fn().mockResolvedValue(claim), del: jest.fn().mockResolvedValue(undefined) };
  const migration = new TierLadderRecheckMigration(
    documentModel as never,
    userModel as never,
    kycService as never,
    cache as never,
  );
  return { migration, kycService, userModel };
}

describe('TierLadderRecheckMigration', () => {
  it('re-checks personal customers below Tier 3, upgrade only, and counts who moved', async () => {
    const { migration, kycService, userModel } = setup();
    await expect(migration.runOnce()).resolves.toBe(1);
    expect(userModel.find).toHaveBeenCalledWith({
      _id: { $in: ['u1', 'u2', 'biz'] },
      account_type: { $ne: 'BUSINESS' },
      tier: { $lt: 3 },
    });
    expect(kycService.evaluateUserTier).toHaveBeenCalledWith('u1', { onlyUpgrade: true });
    expect(kycService.evaluateUserTier).toHaveBeenCalledWith('u2', { onlyUpgrade: true });
  });

  it('does nothing when it has already run (or another instance is running it)', async () => {
    const { migration, kycService } = setup(null);
    await expect(migration.runOnce()).resolves.toBe(0);
    expect(kycService.evaluateUserTier).not.toHaveBeenCalled();
  });
});
