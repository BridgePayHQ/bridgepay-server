import { Test } from '@nestjs/testing';
import { getModelToken } from '@nestjs/mongoose';
import { Types } from 'mongoose';
import { MerchantActivityService } from './merchant-activity.service';
import { Donation } from '../schemas/donation.schema';
import { Withdrawal } from '../schemas/withdrawal.schema';
import { Purpose } from '../schemas/purpose.schema';
import { PurposeMove } from '../schemas/purpose-move.schema';

/** Chainable stub for `model.find().sort().limit().select().lean()`. */
function findChain(result: unknown[]) {
  const chain = {
    sort: jest.fn().mockReturnThis(),
    limit: jest.fn().mockReturnThis(),
    select: jest.fn().mockReturnThis(),
    lean: jest.fn().mockResolvedValue(result),
  };
  return jest.fn().mockReturnValue(chain);
}

/** Chainable stub for `model.find().sort().limit().lean().exec()`. */
function execChain(result: unknown[]) {
  const chain = {
    sort: jest.fn().mockReturnThis(),
    limit: jest.fn().mockReturnThis(),
    lean: jest.fn().mockReturnThis(),
    exec: jest.fn().mockResolvedValue(result),
  };
  return jest.fn().mockReturnValue(chain);
}

describe('MerchantActivityService', () => {
  const donationModel = { find: findChain([]), aggregate: jest.fn() };
  const withdrawalModel = { find: findChain([]) };
  const purposeModel = { find: findChain([]) };
  const moveModel = { find: execChain([]) };
  let service: MerchantActivityService;

  beforeEach(async () => {
    jest.clearAllMocks();
    const moduleRef = await Test.createTestingModule({
      providers: [
        MerchantActivityService,
        { provide: getModelToken(Donation.name), useValue: donationModel },
        { provide: getModelToken(Withdrawal.name), useValue: withdrawalModel },
        { provide: getModelToken(Purpose.name), useValue: purposeModel },
        { provide: getModelToken(PurposeMove.name), useValue: moveModel },
      ],
    }).compile();
    service = moduleRef.get(MerchantActivityService);
  });

  describe('monthRange', () => {
    it('bounds a month in Africa/Lagos (UTC+1)', () => {
      const range = service.monthRange('2026-09');
      expect(range.month).toBe('2026-09');
      expect(range.start.toISOString()).toBe('2026-08-31T23:00:00.000Z');
      expect(range.end.toISOString()).toBe('2026-09-30T23:00:00.000Z');
    });

    it('defaults to the current Lagos month, not the UTC one', () => {
      // 23:30 UTC on 30 Sep is already 00:30 on 1 Oct in Lagos.
      jest.spyOn(Date, 'now').mockReturnValue(Date.UTC(2026, 8, 30, 23, 30));
      expect(service.monthRange().month).toBe('2026-10');
    });
  });

  describe('raisedByPurpose', () => {
    it('maps the aggregate rows by purpose id', async () => {
      donationModel.aggregate.mockResolvedValue([
        { _id: 'p1', raised_kobo: 492500, donation_count: 2 },
      ]);
      const raised = await service.raisedByPurpose(
        'm1',
        service.monthRange('2026-09'),
      );
      expect(raised.get('p1')).toEqual({
        raised_kobo: 492500,
        donation_count: 2,
      });
      expect(raised.has('p2')).toBe(false);
      expect(
        await service.givingSummary('m1', service.monthRange('2026-09')),
      ).toEqual({ raised_kobo: 492500, donation_count: 2 });
    });
  });

  describe('recentActivity', () => {
    it('merges donations and withdrawals newest first and masks anonymous donors', async () => {
      const purposeId = new Types.ObjectId();
      donationModel.find = findChain([
        {
          _id: new Types.ObjectId(),
          purpose_id: purposeId.toString(),
          donor_name: 'Ada O.',
          is_anonymous: true,
          amount_kobo: 250000,
          created_at: new Date('2026-09-28T10:00:00Z'),
        },
      ]);
      withdrawalModel.find = findChain([
        {
          _id: new Types.ObjectId(),
          purpose_id: purposeId.toString(),
          beneficiary: {
            account_name: 'GRACE CHAPEL',
            bank_name: 'ZENITH BANK',
            bank_code: '000015',
          },
          amount_kobo: 100000,
          created_at: new Date('2026-09-28T11:00:00Z'),
        },
      ]);
      purposeModel.find = findChain([{ _id: purposeId, name: 'General' }]);

      const items = await service.recentActivity('m1', { limit: 5 });
      expect(items.map((i) => i.type)).toEqual(['withdrawal', 'donation']);
      expect(items[0].counterparty_name).toBe('GRACE CHAPEL');
      // The bank paid, with BridgePay's hosted logo, for the row's avatar.
      expect(items[0].bank).toEqual({
        name: 'ZENITH BANK',
        code: '000015',
        logo_url: '/public/bank-logos/zenith-bank.png',
      });
      expect(items[1].bank).toBeNull();
      expect(items[1].counterparty_name).toBeNull();
      expect(items[1].purpose_name).toBe('General');
      // The organisation-wide feed never asks for moves between purposes.
      expect(moveModel.find).not.toHaveBeenCalled();
    });

    it('lists money moved in and out when asked for one purpose', async () => {
      const general = new Types.ObjectId();
      const tax = new Types.ObjectId();
      donationModel.find = findChain([]);
      withdrawalModel.find = findChain([]);
      moveModel.find = execChain([
        {
          _id: new Types.ObjectId(),
          from_purpose_id: general.toString(),
          to_purpose_id: tax.toString(),
          amount_kobo: 50_000,
          created_at: new Date('2026-09-28T12:00:00Z'),
        },
        {
          _id: new Types.ObjectId(),
          from_purpose_id: tax.toString(),
          to_purpose_id: general.toString(),
          amount_kobo: 20_000,
          created_at: new Date('2026-09-28T09:00:00Z'),
        },
      ]);
      purposeModel.find = findChain([
        { _id: general, name: 'General' },
        { _id: tax, name: 'Tax' },
      ]);

      const items = await service.recentActivity('m1', {
        limit: 5,
        purposeId: general.toString(),
      });

      expect(
        items.map((i) => [i.type, i.counterparty_name, i.amount_kobo]),
      ).toEqual([
        ['move_out', 'Tax', 50_000],
        ['move_in', 'Tax', 20_000],
      ]);
      expect(items.every((i) => i.purpose_name === 'General')).toBe(true);
    });
  });
});
