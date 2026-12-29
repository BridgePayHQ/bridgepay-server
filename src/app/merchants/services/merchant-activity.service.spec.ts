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
  const withdrawalModel = { find: findChain([]), aggregate: jest.fn() };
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

  describe('periodRange', () => {
    it('bounds chosen dates in Lagos, both days included', () => {
      const range = service.periodRange({
        from: '2026-09-05',
        to: '2026-09-07',
      });
      expect(range.month).toBe('2026-09-05..2026-09-07');
      expect(range.start.toISOString()).toBe('2026-09-04T23:00:00.000Z');
      expect(range.end.toISOString()).toBe('2026-09-07T23:00:00.000Z');
    });

    it('lets chosen dates override a month', () => {
      const range = service.periodRange({
        month: '2026-01',
        from: '2026-09-05',
        to: '2026-09-05',
      });
      expect(range.month).toBe('2026-09-05..2026-09-05');
    });

    it('uses the month when no dates are chosen', () => {
      expect(service.periodRange({ month: '2026-09' })).toEqual(
        service.monthRange('2026-09'),
      );
    });

    it('covers all time when nothing is chosen', () => {
      const range = service.periodRange({});
      expect(range.month).toBe('all');
      expect(range.start.getTime()).toBeLessThan(Date.UTC(2020, 0, 1));
      expect(range.end.getTime()).toBeGreaterThan(Date.now());
    });

    it('rejects half a range or one that ends before it starts', () => {
      expect(() => service.periodRange({ from: '2026-09-05' })).toThrow(
        'from and to go together',
      );
      expect(() =>
        service.periodRange({ from: '2026-09-07', to: '2026-09-05' }),
      ).toThrow('from must be on or before to');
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
          status: 'PROCESSING',
          created_at: new Date('2026-09-28T11:00:00Z'),
        },
      ]);
      purposeModel.find = findChain([{ _id: purposeId, name: 'General' }]);

      const items = await service.recentActivity('m1', { limit: 5 });
      expect(items.map((i) => i.type)).toEqual(['withdrawal', 'donation']);
      expect(items[0].counterparty_name).toBe('GRACE CHAPEL');
      expect(items[0].status).toBe('processing');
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

  describe('transactions', () => {
    const purposeId = new Types.ObjectId();
    const range = () => service.monthRange('2026-09');
    const donation = (iso: string, amount = 100_000) => ({
      _id: new Types.ObjectId(),
      purpose_id: purposeId.toString(),
      donor_name: 'Ada O.',
      is_anonymous: false,
      amount_kobo: amount,
      created_at: new Date(iso),
    });
    const transfer = (iso: string, status = 'COMPLETED') => ({
      _id: new Types.ObjectId(),
      purpose_id: purposeId.toString(),
      beneficiary: {
        account_name: 'TOLU A.',
        bank_name: 'ZENITH BANK',
        bank_code: '000015',
      },
      amount_kobo: 40_000,
      status,
      created_at: new Date(iso),
    });

    beforeEach(() => {
      purposeModel.find = findChain([{ _id: purposeId, name: 'General' }]);
      donationModel.aggregate.mockResolvedValue([{ total: 300_000 }]);
      withdrawalModel.aggregate.mockResolvedValue([{ total: 40_000 }]);
    });

    it('merges payments and transfers newest first, with the month totals', async () => {
      donationModel.find = findChain([donation('2026-09-10T10:00:00Z')]);
      withdrawalModel.find = findChain([
        transfer('2026-09-12T10:00:00Z', 'FAILED'),
      ]);

      const page = await service.transactions('m1', {
        range: range(),
        direction: 'all',
        limit: 20,
      });

      expect(page.month).toBe('2026-09');
      expect(page.money_in_kobo).toBe(300_000);
      expect(page.money_out_kobo).toBe(40_000);
      expect(page.transactions.map((t) => [t.type, t.status])).toEqual([
        ['withdrawal', 'failed'],
        ['donation', undefined],
      ]);
      expect(page.next_cursor).toBeNull();
      // Failed and reversed transfers took no money, so are not money out.
      const [pipeline] = withdrawalModel.aggregate.mock.calls[0] as [
        { $match: { status: unknown } }[],
      ];
      expect(pipeline[0].$match.status).toEqual({
        $nin: ['FAILED', 'REVERSED'],
      });
    });

    it('pages by time and gives a cursor that resumes after the last row', async () => {
      donationModel.find = findChain([
        donation('2026-09-20T10:00:00Z'),
        donation('2026-09-05T10:00:00Z'),
      ]);
      withdrawalModel.find = findChain([
        transfer('2026-09-15T10:00:00Z'),
        transfer('2026-09-01T10:00:00Z'),
      ]);

      const first = await service.transactions('m1', {
        range: range(),
        direction: 'all',
        limit: 2,
      });
      expect(first.transactions.map((t) => t.created_at)).toEqual([
        '2026-09-20T10:00:00.000Z',
        '2026-09-15T10:00:00.000Z',
      ]);
      expect(first.next_cursor).toEqual(expect.any(String));

      await service.transactions('m1', {
        range: range(),
        direction: 'all',
        cursor: first.next_cursor!,
        limit: 2,
      });
      const calls = donationModel.find.mock.calls as unknown as [
        { $or: { created_at: { $lt: Date } }[] },
      ][];
      const [filter] = calls[calls.length - 1];
      expect(filter.$or[0].created_at.$lt.toISOString()).toBe(
        '2026-09-15T10:00:00.000Z',
      );
    });

    it('reads only payments for money in, and only transfers for money out', async () => {
      donationModel.find = findChain([donation('2026-09-10T10:00:00Z')]);
      withdrawalModel.find = findChain([transfer('2026-09-12T10:00:00Z')]);

      const moneyIn = await service.transactions('m1', {
        range: range(),
        direction: 'in',
        limit: 20,
      });
      expect(moneyIn.transactions.map((t) => t.type)).toEqual(['donation']);
      expect(withdrawalModel.find).not.toHaveBeenCalled();

      const moneyOut = await service.transactions('m1', {
        range: range(),
        direction: 'out',
        limit: 20,
      });
      expect(moneyOut.transactions.map((t) => t.type)).toEqual(['withdrawal']);
      // Totals cover the whole month whichever way the list is filtered.
      expect(moneyOut.money_in_kobo).toBe(300_000);
    });
  });
});
