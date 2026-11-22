import { NotFoundException } from '@nestjs/common';
import { Types } from 'mongoose';
import { ReferralStatus, ReferrerTier } from '../../referral/schemas/referral.schema';
import { AdminReferralsService } from './admin-referrals.service';

type Args = ConstructorParameters<typeof AdminReferralsService>;
const lean = (value: unknown) => ({ lean: () => Promise.resolve(value) });

describe('AdminReferralsService', () => {
  const userId = new Types.ObjectId().toString();
  const referrerId = new Types.ObjectId().toString();
  const refereeId = new Types.ObjectId().toString();
  const userModel = { findById: jest.fn(), find: jest.fn() };
  const referralModel = { findOne: jest.fn(), find: jest.fn(), aggregate: jest.fn() };
  const service = new AdminReferralsService(
    userModel as unknown as Args[0],
    referralModel as unknown as Args[1],
  );

  beforeEach(() => {
    jest.clearAllMocks();
    userModel.findById.mockReturnValue({ select: () => lean({ referral_code: 'bp3x9k' }) });
    userModel.find.mockReturnValue({
      select: () =>
        lean([
          { _id: new Types.ObjectId(referrerId), firstname: 'Grace', lastname: 'Chapel', username: 'gracechapel', account_type: 'BUSINESS' },
          { _id: new Types.ObjectId(refereeId), firstname: 'Ada', lastname: 'Obi', username: 'ada', account_type: 'PERSONAL' },
        ]),
    });
    referralModel.findOne.mockReturnValue(
      lean({ referrer_id: referrerId, referral_code: 'gc1234', referrer_tier: ReferrerTier.INSTITUTION, status: ReferralStatus.ACTIVE, created_at: new Date('2026-01-01') }),
    );
    referralModel.find.mockReturnValue({
      sort: () => ({ limit: () => lean([{ referee_id: refereeId, status: ReferralStatus.PENDING, created_at: new Date(), activated_at: null, total_earnings_kobo: 0 }]) }),
    });
    referralModel.aggregate.mockResolvedValue([{ _id: null, total: 3, active: 2, earnings: 15_000 }]);
  });

  it('shows who referred the customer, person or company', async () => {
    const result = await service.forUser(userId);

    expect(result.referred_by).toMatchObject({
      id: referrerId,
      name: 'Grace Chapel',
      username: 'gracechapel',
      account_type: 'BUSINESS',
      code_used: 'gc1234',
      referrer_tier: ReferrerTier.INSTITUTION,
    });
  });

  it('summarises and lists the people they referred, without contact details', async () => {
    const result = await service.forUser(userId);

    expect(result.referrals).toMatchObject({ total: 3, active: 2, total_earnings_kobo: 15_000 });
    expect(result.referrals.recent[0]).toMatchObject({ name: 'Ada Obi', username: 'ada' });
    expect(JSON.stringify(result)).not.toMatch(/email|phone/);
  });

  it('falls back to the id stored on older sign-ups', async () => {
    referralModel.findOne.mockReturnValue(lean(null));
    userModel.findById.mockReturnValue({
      select: () => lean({ referred_by_id: referrerId, referred_by_code: 'old123' }),
    });

    const result = await service.forUser(userId);

    expect(result.referred_by).toMatchObject({ id: referrerId, code_used: 'old123' });
  });

  it('says nobody referred them when there is no record', async () => {
    referralModel.findOne.mockReturnValue(lean(null));
    referralModel.aggregate.mockResolvedValue([]);

    const result = await service.forUser(userId);

    expect(result.referred_by).toBeNull();
    expect(result.referrals.total).toBe(0);
  });

  it('reports an unknown customer', async () => {
    await expect(service.forUser('nope')).rejects.toBeInstanceOf(NotFoundException);
  });
});
