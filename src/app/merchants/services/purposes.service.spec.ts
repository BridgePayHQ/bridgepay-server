import { Test } from '@nestjs/testing';
import { getModelToken } from '@nestjs/mongoose';
import { Types } from 'mongoose';
import { ValidationException } from '@common/exceptions/validation.exception';
import { ErrorCodes } from '@common/exceptions/error-codes.enum';
import { PurposesService } from './purposes.service';
import { MerchantsService } from './merchants.service';
import { MerchantActivityService } from './merchant-activity.service';
import { Purpose, PurposeStatus } from '../schemas/purpose.schema';
import { MerchantRole } from '../schemas/merchant-user.schema';
import { Withdrawal } from '../schemas/withdrawal.schema';

const merchantId = new Types.ObjectId();
const generalId = new Types.ObjectId();
const buildingId = new Types.ObjectId();

/** A document stub whose save() resolves to itself. */
function doc<T extends Record<string, unknown>>(fields: T) {
  const d = { ...fields, save: jest.fn() };
  d.save.mockImplementation(() => Promise.resolve(d));
  return d;
}

function purposeDoc(overrides: Record<string, unknown> = {}) {
  return doc({
    _id: buildingId,
    merchant_id: merchantId.toString(),
    name: 'Building Fund',
    icon: 'building',
    color: 'gold',
    is_default: false,
    balance_kobo: 0,
    status: PurposeStatus.ACTIVE,
    deleted_at: null,
    ...overrides,
  });
}

describe('PurposesService', () => {
  // Payouts still open from a purpose (none, unless a test says so).
  const withdrawalModel = { countDocuments: jest.fn().mockResolvedValue(0) };
  const purposeModel = {
    find: jest.fn(),
    findOne: jest.fn(),
    countDocuments: jest.fn(),
    exists: jest.fn(),
    create: jest.fn(),
    updateOne: jest.fn(),
  };
  const merchantsService = { getContext: jest.fn() };
  const range = {
    month: '2026-09',
    start: new Date('2026-08-31T23:00:00Z'),
    end: new Date('2026-09-30T23:00:00Z'),
  };
  const activity = {
    monthRange: jest.fn(() => range),
    raisedByPurpose: jest.fn(),
    recentActivity: jest.fn(),
  };
  let service: PurposesService;

  beforeEach(async () => {
    jest.clearAllMocks();
    merchantsService.getContext.mockResolvedValue({
      merchant: { _id: merchantId },
      staff: { _id: new Types.ObjectId(), role: MerchantRole.OWNER },
    });
    purposeModel.find.mockReturnValue({
      sort: jest
        .fn()
        .mockResolvedValue([
          purposeDoc({ _id: generalId, name: 'General', is_default: true }),
          purposeDoc({ balance_kobo: 12_500 }),
        ]),
    });
    purposeModel.updateOne.mockResolvedValue({ modifiedCount: 1 });
    purposeModel.countDocuments.mockResolvedValue(2);
    purposeModel.exists.mockResolvedValue(null);
    purposeModel.create.mockImplementation((fields: Record<string, unknown>) =>
      Promise.resolve(
        purposeDoc({ ...fields, _id: new Types.ObjectId(), balance_kobo: 0 }),
      ),
    );

    const moduleRef = await Test.createTestingModule({
      providers: [
        PurposesService,
        { provide: getModelToken(Purpose.name), useValue: purposeModel },
        {
          provide: getModelToken(Withdrawal.name),
          useValue: withdrawalModel,
        },
        { provide: MerchantsService, useValue: merchantsService },
        { provide: MerchantActivityService, useValue: activity },
      ],
    }).compile();
    service = moduleRef.get(PurposesService);
  });

  describe('list', () => {
    it('returns the active purposes with their balances, General first', async () => {
      const purposes = await service.list('staff');
      expect(purposes.map((p) => p.name)).toEqual(['General', 'Building Fund']);
      expect(purposes[1].balance_kobo).toBe(12_500);
      expect(purposes[0]).not.toHaveProperty('target_kobo');
    });
  });

  describe('create', () => {
    it('is refused for a staff member who is only an approver', async () => {
      merchantsService.getContext.mockResolvedValue({
        merchant: { _id: merchantId },
        staff: { _id: new Types.ObjectId(), role: MerchantRole.APPROVER },
      });
      await expect(
        service.create('staff', {
          name: 'Youth',
          icon: 'users',
          color: 'green',
        }),
      ).rejects.toMatchObject({
        errorCode: ErrorCodes.INSUFFICIENT_PERMISSIONS,
      });
      expect(purposeModel.create).not.toHaveBeenCalled();
    });

    it('refuses a duplicate name (case-insensitively)', async () => {
      purposeModel.exists.mockResolvedValue({ _id: buildingId });
      await expect(
        service.create('staff', {
          name: 'building fund',
          icon: 'building',
          color: 'gold',
        }),
      ).rejects.toBeInstanceOf(ValidationException);
      expect(purposeModel.create).not.toHaveBeenCalled();
    });

    it('refuses more than the purpose cap', async () => {
      purposeModel.countDocuments.mockResolvedValue(50);
      await expect(
        service.create('staff', {
          name: 'Youth',
          icon: 'users',
          color: 'green',
        }),
      ).rejects.toBeInstanceOf(ValidationException);
    });

    it('creates a purpose for the organisation', async () => {
      const item = await service.create('staff', {
        name: '  Youth  ',
        icon: 'users',
        color: 'green',
      });
      expect(purposeModel.create).toHaveBeenCalledWith({
        merchant_id: merchantId.toString(),
        name: 'Youth',
        icon: 'users',
        color: 'green',
      });
      expect(item.name).toBe('Youth');
      expect(item.is_default).toBe(false);
    });
  });

  describe('remove', () => {
    it('refuses to delete General', async () => {
      purposeModel.findOne.mockResolvedValue(
        purposeDoc({ _id: generalId, is_default: true }),
      );
      await expect(
        service.remove('staff', generalId.toString()),
      ).rejects.toBeInstanceOf(ValidationException);
    });

    it('refuses to delete a purpose that still holds money', async () => {
      purposeModel.findOne.mockResolvedValue(purposeDoc({ balance_kobo: 1 }));
      await expect(
        service.remove('staff', buildingId.toString()),
      ).rejects.toBeInstanceOf(ValidationException);
    });

    it('soft-deletes an empty, non-default purpose in one guarded write', async () => {
      purposeModel.findOne.mockResolvedValue(purposeDoc());

      await service.remove('staff', buildingId.toString());

      const [filter, update] = purposeModel.updateOne.mock.calls[0] as [
        Record<string, unknown>,
        { $set: { status: string; deleted_at: Date } },
      ];
      // The write itself re-checks everything the delete depends on.
      expect(filter).toMatchObject({
        _id: buildingId,
        status: PurposeStatus.ACTIVE,
        balance_kobo: 0,
      });
      expect(filter.$or).toEqual([
        { pending_moves: { $exists: false } },
        { pending_moves: { $size: 0 } },
      ]);
      expect(update.$set.status).toBe(PurposeStatus.DELETED);
      expect(update.$set.deleted_at).toBeInstanceOf(Date);
    });

    it('refuses when money landed or a move started after the checks', async () => {
      purposeModel.findOne.mockResolvedValue(purposeDoc());
      purposeModel.updateOne.mockResolvedValue({ modifiedCount: 0 });

      await expect(
        service.remove('staff', buildingId.toString()),
      ).rejects.toThrow(/Money is moving into or out of this purpose/);
    });

    it('speaks of pockets to a business', async () => {
      merchantsService.getContext.mockResolvedValue({
        merchant: { _id: merchantId, type: 'business' },
        staff: { _id: new Types.ObjectId(), role: MerchantRole.OWNER },
      });
      purposeModel.findOne.mockResolvedValue(
        purposeDoc({ _id: generalId, is_default: true }),
      );

      await expect(
        service.remove('staff', generalId.toString()),
      ).rejects.toThrow('The General pocket can’t be deleted.');
    });
  });

  describe('getInsight', () => {
    it('totals the month across purposes and reports zero for the quiet ones', async () => {
      activity.raisedByPurpose.mockResolvedValue(
        new Map([
          [generalId.toString(), { raised_kobo: 400_000, donation_count: 3 }],
        ]),
      );
      const insight = await service.getInsight('staff', '2026-09');
      expect(insight.month).toBe('2026-09');
      expect(insight.raised_kobo).toBe(400_000);
      expect(insight.donation_count).toBe(3);
      const building = insight.purposes.find(
        (p) => p.id === buildingId.toString(),
      );
      expect(building?.raised_kobo).toBe(0);
      expect(building?.donation_count).toBe(0);
    });
  });

  describe('getDetail', () => {
    it("returns the purpose's month with its activity", async () => {
      purposeModel.findOne.mockResolvedValue(
        purposeDoc({ balance_kobo: 5_000 }),
      );
      activity.raisedByPurpose.mockResolvedValue(
        new Map([
          [buildingId.toString(), { raised_kobo: 250_000, donation_count: 2 }],
        ]),
      );
      activity.recentActivity.mockResolvedValue([{ id: 'a1' }]);
      const detail = await service.getDetail(
        'staff',
        buildingId.toString(),
        '2026-09',
      );
      expect(detail.purpose.raised_kobo).toBe(250_000);
      expect(detail.purpose.balance_kobo).toBe(5_000);
      expect(detail.activity).toHaveLength(1);
      expect(activity.recentActivity).toHaveBeenCalledWith(
        merchantId.toString(),
        { limit: 50, purposeId: buildingId.toString(), range },
      );
    });
  });
});
