import { Test } from '@nestjs/testing';
import { getModelToken } from '@nestjs/mongoose';
import { TierService } from '../../master/kyc/services/tier.service';
import { ConfigService } from '@nestjs/config';
import { SafeHavenService } from '@common/http/safehaven/safehaven.service';
import { TierLevel } from '../../master/kyc/schemas/tier.schema';
import { Merchant } from '../schemas/merchant.schema';
import { Withdrawal } from '../schemas/withdrawal.schema';
import {
  MerchantTransferLimitsService,
  startOfLagosDay,
} from './merchant-transfer-limits.service';

describe('startOfLagosDay', () => {
  it('is midnight in Lagos, which is 23:00 UTC the day before', () => {
    expect(
      startOfLagosDay(new Date('2026-09-30T22:30:00Z')).toISOString(),
    ).toBe('2026-09-29T23:00:00.000Z');
  });

  it('rolls over at 23:00 UTC, not at UTC midnight', () => {
    expect(
      startOfLagosDay(new Date('2026-09-30T23:30:00Z')).toISOString(),
    ).toBe('2026-09-30T23:00:00.000Z');
  });
});

describe('MerchantTransferLimitsService', () => {
  const withdrawalModel = { aggregate: jest.fn() };
  const tierService = { getTier: jest.fn() };
  /** The organisation as stored: KYC level cached or not. */
  let stored: Record<string, unknown> = {};
  const merchantModel = {
    findById: jest.fn(() => ({
      select: () => ({ lean: () => Promise.resolve(stored) }),
    })),
    updateOne: jest.fn(),
  };
  const nameEnquiry = jest.fn();
  const config: Record<string, string> = { SAFEHAVEN_BANK_CODE: '999240' };
  let service: MerchantTransferLimitsService;

  beforeEach(async () => {
    jest.clearAllMocks();
    withdrawalModel.aggregate.mockResolvedValue([]);
    stored = {};
    nameEnquiry.mockRejectedValue(new Error('not reached'));
    const moduleRef = await Test.createTestingModule({
      providers: [
        MerchantTransferLimitsService,
        { provide: getModelToken(Withdrawal.name), useValue: withdrawalModel },
        { provide: TierService, useValue: tierService },
        { provide: getModelToken(Merchant.name), useValue: merchantModel },
        {
          provide: SafeHavenService,
          useValue: { transfers: () => ({ nameEnquiry }) },
        },
        {
          provide: ConfigService,
          useValue: { get: (k: string) => config[k] },
        },
      ],
    }).compile();
    service = moduleRef.get(MerchantTransferLimitsService);
  });

  it('refuses every transfer when the tier is not configured', async () => {
    tierService.getTier.mockResolvedValue(null);

    await expect(service.assertWithin('m1', 10_000)).rejects.toThrow(
      /limits are not set up/,
    );
  });

  it('a tier with no cap still stops at what Safe Haven allows', async () => {
    tierService.getTier.mockResolvedValue({
      limits: { single_limit: 0, daily_limit: 0 },
    });
    stored = { safehaven_kyc_level: 3, kyc_level_checked_at: new Date() };
    withdrawalModel.aggregate.mockResolvedValue([{ total: 0 }]);

    // Safe Haven Level 3: ₦1M a transfer, ₦10M a day.
    expect(await service.get('m1')).toMatchObject({
      kyc_level: 3,
      single_limit_kobo: 100_000_000,
      daily_limit_kobo: 1_000_000_000,
    });
    await expect(
      service.assertWithin('m1', 100_000_000),
    ).resolves.toBeUndefined();
    await expect(service.assertWithin('m1', 100_000_100)).rejects.toThrow(
      'The most you can send in one transfer is ₦1,000,000',
    );
  });

  it('never goes above Safe Haven even when the tier allows more', async () => {
    // The seeded Business Level 3 tier: ₦5M a transfer, ₦100M a day.
    tierService.getTier.mockResolvedValue({
      name: 'Business — Level 3 (Enterprise)',
      limits: { single_limit: 500_000_000, daily_limit: 10_000_000_000 },
    });
    stored = { safehaven_kyc_level: 3, kyc_level_checked_at: new Date() };
    withdrawalModel.aggregate.mockResolvedValue([]);
    expect(await service.get('m1')).toMatchObject({
      single_limit_kobo: 100_000_000,
      daily_limit_kobo: 1_000_000_000,
      daily_remaining_kobo: 1_000_000_000,
    });
  });

  it('never reports a negative remainder when the day is already over the cap', async () => {
    tierService.getTier.mockResolvedValue({
      limits: { single_limit: 100_000, daily_limit: 100_000 },
    });
    withdrawalModel.aggregate.mockResolvedValue([{ total: 150_000 }]);

    expect((await service.get('m1')).daily_remaining_kobo).toBe(0);
    await expect(service.assertWithin('m1', 10_000)).rejects.toThrow(
      /reached today’s transfer limit/,
    );
  });

  describe('following the SafeHaven KYC level', () => {
    const tierNamed = (level: TierLevel) => ({
      name: `tier ${level}`,
      limits: { single_limit: 1, daily_limit: 1 },
    });
    beforeEach(() => {
      tierService.getTier.mockImplementation((level: TierLevel) =>
        Promise.resolve(tierNamed(level)),
      );
    });

    it('reads the level from name enquiry on the organisation’s own account', async () => {
      stored = { account_number: '5010966543' };
      nameEnquiry.mockResolvedValue({ kycLevel: '3', accountName: 'X' });

      const limits = await service.get('m1');

      expect(nameEnquiry).toHaveBeenCalledWith({
        bankCode: '999240',
        accountNumber: '5010966543',
      });
      expect(tierService.getTier).toHaveBeenCalledWith(TierLevel.BUSINESS_3);
      expect(limits).toMatchObject({ kyc_level: 3, tier_name: 'tier 6' });
      expect(merchantModel.updateOne).toHaveBeenCalledWith(
        { _id: 'm1' },
        {
          $set: expect.objectContaining({ safehaven_kyc_level: 3 }) as object,
        },
      );
    });

    it('uses a level read in the last day without asking again', async () => {
      stored = {
        account_number: '5010966543',
        safehaven_kyc_level: 2,
        kyc_level_checked_at: new Date(Date.now() - 60 * 60 * 1_000),
      };
      await service.get('m1');
      expect(nameEnquiry).not.toHaveBeenCalled();
      expect(tierService.getTier).toHaveBeenCalledWith(TierLevel.BUSINESS_2);
    });

    it('falls back to the strictest tier when the level can’t be known', async () => {
      stored = { account_number: '5010966543' };
      nameEnquiry.mockRejectedValue(new Error('timeout'));
      const limits = await service.get('m1');
      expect(tierService.getTier).toHaveBeenCalledWith(TierLevel.BUSINESS_1);
      expect(limits.kyc_level).toBeNull();
    });
  });

  describe('account tiers', () => {
    const seeded: Record<number, object> = {
      [TierLevel.BUSINESS_1]: {
        name: 'Business — Level 1 (Starter)',
        description: 'Entry-level business account',
        limits: {
          single_limit: 50_000_000,
          daily_limit: 50_000_000,
          max_balance: 99_999_999_999,
        },
        requirements: [{ label: 'BVN' }],
      },
      [TierLevel.BUSINESS_2]: {
        name: 'Business — Level 2 (Professional)',
        description: 'Professional business account',
        limits: {
          single_limit: 200_000_000,
          daily_limit: 1_000_000_000,
          max_balance: 5_000_000_000,
        },
        requirements: [{ label: 'TIN' }],
      },
      [TierLevel.BUSINESS_3]: {
        name: 'Business — Level 3 (Enterprise)',
        description: 'Enterprise',
        limits: {
          single_limit: 500_000_000,
          daily_limit: 10_000_000_000,
          max_balance: 99_999_999_999,
        },
        requirements: [{ label: 'CAC Certificate' }],
      },
    };
    beforeEach(() => {
      tierService.getTier.mockImplementation((level: TierLevel) =>
        Promise.resolve(seeded[level]),
      );
    });

    it('lists the three levels with their limits and marks the current one', async () => {
      stored = { safehaven_kyc_level: 2, kyc_level_checked_at: new Date() };
      const result = await service.tiers('m1');

      expect(result.current_level).toBe(2);
      expect(result.tiers.map((t) => [t.title, t.label, t.is_current])).toEqual(
        [
          ['Level 1', 'Starter', false],
          ['Level 2', 'Professional', true],
          ['Level 3', 'Enterprise', false],
        ],
      );
      // Safe Haven Level 2: ₦100k a transfer, ₦200k a day, and its requirements.
      expect(result.tiers[1]).toMatchObject({
        single_limit_kobo: 10_000_000,
        daily_limit_kobo: 20_000_000,
        max_balance_kobo: 5_000_000_000,
        requirements: ['Everything for Level 1', 'NIN slip', 'Utility bill'],
      });
      expect(result.tiers[2]).toMatchObject({
        single_limit_kobo: 100_000_000,
        daily_limit_kobo: 1_000_000_000,
      });
      // The seeded "999,999,999.99" balance means no cap.
      expect(result.tiers[0].max_balance_kobo).toBeNull();
    });

    it('puts an organisation whose level is unknown on Level 1', async () => {
      stored = {};
      const result = await service.tiers('m1');
      expect(result.current_level).toBeNull();
      expect(result.tiers.find((t) => t.is_current)?.level).toBe(1);
    });
  });
});
