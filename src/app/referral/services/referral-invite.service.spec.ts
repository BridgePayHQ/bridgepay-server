import { ReferralInviteService } from './referral-invite.service';
import { ReferralPartyType } from '../schemas/referral.schema';

type Args = ConstructorParameters<typeof ReferralInviteService>;

/** Referral links opened on phones: noted, sent to the store, claimed once by an iPhone. */
describe('ReferralInviteService', () => {
  const clickModel = { create: jest.fn(), findOneAndUpdate: jest.fn() };
  const referrals = { resolveCode: jest.fn() };
  const service = new ReferralInviteService(
    clickModel as unknown as Args[0],
    referrals as unknown as Args[1],
  );

  beforeEach(() => {
    jest.clearAllMocks();
    referrals.resolveCode.mockResolvedValue({ id: 'u1', type: ReferralPartyType.USER });
  });

  it('notes an iPhone click and sends it to the App Store', async () => {
    const url = await service.follow('bpfo29', 'personal', 'ios', '1.2.3.4');
    expect(clickModel.create).toHaveBeenCalledWith({
      code: 'bpfo29',
      app: 'personal',
      platform: 'ios',
      ip: '1.2.3.4',
    });
    expect(url).toContain('apps.apple.com');
  });

  it('sends Android to the Play Store with the code attached', async () => {
    const url = await service.follow('bpfo29', 'business', 'android', '1.2.3.4');
    expect(url).toContain('id=com.bridgepayhq.bridgepaymerchant&referrer=ref%3Dbpfo29');
  });

  it('sends an unknown code to the store without a code, noting nothing', async () => {
    referrals.resolveCode.mockResolvedValue(null);
    const url = await service.follow('nope99', 'personal', 'android', '1.2.3.4');
    expect(clickModel.create).not.toHaveBeenCalled();
    expect(url).toBe('https://play.google.com/store/apps/details?id=com.bridgepayhq.bridgepay');
  });

  it('still redirects when the click cannot be saved', async () => {
    clickModel.create.mockRejectedValue(new Error('db down'));
    await expect(service.follow('bpfo29', 'personal', 'ios', '1.2.3.4')).resolves.toContain(
      'apps.apple.com',
    );
  });

  it("claims the newest unclaimed iPhone click from the same IP within two hours", async () => {
    clickModel.findOneAndUpdate.mockResolvedValue({ code: 'bpfo29' });
    await expect(service.claim('personal', '1.2.3.4')).resolves.toBe('bpfo29');
    const [filter, update, options] = clickModel.findOneAndUpdate.mock.calls[0] as [
      Record<string, unknown> & { created_at: { $gte: Date } },
      unknown,
      unknown,
    ];
    expect(filter).toMatchObject({ ip: '1.2.3.4', app: 'personal', platform: 'ios', claimed_at: null });
    expect(Date.now() - filter.created_at.$gte.getTime()).toBeGreaterThanOrEqual(2 * 3600_000 - 1000);
    expect(update).toEqual({ $set: { claimed_at: expect.any(Date) } });
    expect(options).toMatchObject({ sort: { created_at: -1 } });
  });

  it('finds nothing without a match', async () => {
    clickModel.findOneAndUpdate.mockResolvedValue(null);
    await expect(service.claim('business', '1.2.3.4')).resolves.toBeNull();
  });
});
