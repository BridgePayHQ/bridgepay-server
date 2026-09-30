import { Test } from '@nestjs/testing';
import { getModelToken } from '@nestjs/mongoose';
import { TierService } from '../../master/kyc/services/tier.service';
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
  let service: MerchantTransferLimitsService;

  beforeEach(async () => {
    jest.clearAllMocks();
    withdrawalModel.aggregate.mockResolvedValue([]);
    const moduleRef = await Test.createTestingModule({
      providers: [
        MerchantTransferLimitsService,
        { provide: getModelToken(Withdrawal.name), useValue: withdrawalModel },
        { provide: TierService, useValue: tierService },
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

  it('treats a zero limit as no cap', async () => {
    tierService.getTier.mockResolvedValue({
      limits: { single_limit: 0, daily_limit: 0 },
    });
    withdrawalModel.aggregate.mockResolvedValue([{ total: 900_000_000 }]);

    await expect(
      service.assertWithin('m1', 900_000_000),
    ).resolves.toBeUndefined();
    expect(await service.get('m1')).toEqual({
      single_limit_kobo: null,
      daily_limit_kobo: null,
      used_today_kobo: 900_000_000,
      daily_remaining_kobo: null,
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
});
