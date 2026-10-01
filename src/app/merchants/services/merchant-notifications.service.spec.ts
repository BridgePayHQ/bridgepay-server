import { Test } from '@nestjs/testing';
import { getModelToken } from '@nestjs/mongoose';
import { NotFoundException } from '@nestjs/common';
import { Types } from 'mongoose';
import { MerchantNotificationsService } from './merchant-notifications.service';
import {
  MerchantNotification,
  MerchantNotificationType,
} from '../schemas/merchant-notification.schema';
import { Withdrawal } from '../schemas/withdrawal.schema';

const merchantId = new Types.ObjectId().toString();
const staffId = new Types.ObjectId().toString();
const otherStaffId = new Types.ObjectId().toString();

function notificationDoc(overrides: Record<string, unknown> = {}) {
  return {
    _id: new Types.ObjectId(),
    merchant_id: merchantId,
    staff_id: null,
    type: MerchantNotificationType.DONATION,
    title: 'Gift received',
    message: 'Ada O. gave ₦5,000 to General.',
    reference_type: 'donation',
    reference_id: 'don_1',
    read_at: null,
    created_at: new Date('2026-09-28T10:00:00Z'),
    ...overrides,
  };
}

describe('MerchantNotificationsService', () => {
  const model = {
    create: jest.fn(),
    paginate: jest.fn(),
    countDocuments: jest.fn(),
    findOneAndUpdate: jest.fn(),
    findOne: jest.fn(),
    updateMany: jest.fn(),
  };
  /** find(...).select(...).lean().exec() resolving to `rows`. */
  const withdrawalRows: unknown[] = [];
  const withdrawalModel = {
    find: jest.fn(() => ({
      select: () => ({
        lean: () => ({ exec: () => Promise.resolve(withdrawalRows) }),
      }),
    })),
  };
  let service: MerchantNotificationsService;

  beforeEach(async () => {
    jest.clearAllMocks();
    const moduleRef = await Test.createTestingModule({
      providers: [
        MerchantNotificationsService,
        { provide: getModelToken(MerchantNotification.name), useValue: model },
        { provide: getModelToken(Withdrawal.name), useValue: withdrawalModel },
      ],
    }).compile();
    service = moduleRef.get(MerchantNotificationsService);
  });

  describe('notify', () => {
    it('writes an organisation-wide notice with null staff_id', async () => {
      model.create.mockResolvedValue(notificationDoc());
      service.notify({
        merchantId,
        type: MerchantNotificationType.DONATION,
        title: 'Gift received',
        message: 'Ada O. gave ₦5,000 to General.',
        referenceType: 'donation',
        referenceId: 'don_1',
      });
      await new Promise((r) => setImmediate(r));
      expect(model.create).toHaveBeenCalledWith(
        expect.objectContaining({
          merchant_id: merchantId,
          staff_id: null,
          reference_type: 'donation',
          reference_id: 'don_1',
        }),
      );
    });

    it('never throws when the write fails, so money movement is unaffected', async () => {
      model.create.mockRejectedValue(new Error('mongo down'));
      expect(() =>
        service.notify({
          merchantId,
          type: MerchantNotificationType.SYSTEM,
          title: 'x',
          message: 'y',
        }),
      ).not.toThrow();
      await new Promise((r) => setImmediate(r));
    });
  });

  describe('visibility', () => {
    it('lists organisation-wide notices plus the staff member’s own, newest first', async () => {
      model.paginate.mockResolvedValue({
        docs: [notificationDoc(), notificationDoc({ staff_id: staffId })],
        totalDocs: 2,
        page: 1,
      });
      const result = await service.list(merchantId, staffId, 1, 30);
      expect(model.paginate).toHaveBeenCalledWith(
        {
          merchant_id: merchantId,
          $or: [{ staff_id: null }, { staff_id: staffId }],
          cleared_by: { $ne: staffId },
        },
        { page: 1, limit: 30, sort: { created_at: -1 } },
      );
      expect(result.docs).toHaveLength(2);
      expect(result.docs[0]).toMatchObject({
        title: 'Gift received',
        read_at: null,
        created_at: '2026-09-28T10:00:00.000Z',
      });
    });

    it('counts only unread notices the staff member can see', async () => {
      model.countDocuments.mockResolvedValue(3);
      await expect(service.unreadCount(merchantId, otherStaffId)).resolves.toBe(
        3,
      );
      expect(model.countDocuments).toHaveBeenCalledWith({
        merchant_id: merchantId,
        $or: [{ staff_id: null }, { staff_id: otherStaffId }],
        cleared_by: { $ne: otherStaffId },
        read_at: null,
      });
    });
  });

  describe('markRead', () => {
    it('stamps read_at once and returns the already-read notice unchanged after that', async () => {
      const doc = notificationDoc();
      const id = doc._id.toString();
      model.findOneAndUpdate.mockResolvedValueOnce({
        ...doc,
        read_at: new Date('2026-09-28T11:00:00Z'),
      });
      const first = await service.markRead(merchantId, staffId, id);
      expect(first.read_at).toBe('2026-09-28T11:00:00.000Z');

      model.findOneAndUpdate.mockResolvedValueOnce(null);
      model.findOne.mockResolvedValueOnce({
        ...doc,
        read_at: new Date('2026-09-28T11:00:00Z'),
      });
      const second = await service.markRead(merchantId, staffId, id);
      expect(second.read_at).toBe('2026-09-28T11:00:00.000Z');
    });

    it('rejects a malformed or foreign notification id', async () => {
      await expect(
        service.markRead(merchantId, staffId, 'not-an-id'),
      ).rejects.toBeInstanceOf(NotFoundException);

      model.findOneAndUpdate.mockResolvedValueOnce(null);
      model.findOne.mockResolvedValueOnce(null);
      await expect(
        service.markRead(merchantId, staffId, new Types.ObjectId().toString()),
      ).rejects.toBeInstanceOf(NotFoundException);
    });

    it('markAllRead reports how many were unread', async () => {
      model.updateMany.mockResolvedValue({ modifiedCount: 4 });
      await expect(service.markAllRead(merchantId, staffId)).resolves.toEqual({
        marked: 4,
      });
    });
  });

  describe('clear', () => {
    it('hides the given notices for this staff member only', async () => {
      model.updateMany.mockResolvedValue({ modifiedCount: 2 });
      const ids = [
        new Types.ObjectId().toString(),
        new Types.ObjectId().toString(),
      ];

      await expect(service.clear(merchantId, staffId, ids)).resolves.toEqual({
        cleared: 2,
      });

      expect(model.updateMany).toHaveBeenCalledWith(
        {
          merchant_id: merchantId,
          $or: [{ staff_id: null }, { staff_id: staffId }],
          cleared_by: { $ne: staffId },
          _id: { $in: ids },
        },
        { $addToSet: { cleared_by: staffId } },
      );
    });

    it('clears everything this staff member can see when no ids are given', async () => {
      model.updateMany.mockResolvedValue({ modifiedCount: 5 });

      await expect(service.clear(merchantId, staffId)).resolves.toEqual({
        cleared: 5,
      });

      const [filter] = model.updateMany.mock.calls[0] as [
        Record<string, unknown>,
      ];
      expect(filter).not.toHaveProperty('_id');
      expect(filter.cleared_by).toEqual({ $ne: staffId });
    });

    it('ignores ids that are not object ids', async () => {
      await expect(
        service.clear(merchantId, staffId, ['nope']),
      ).resolves.toEqual({ cleared: 0 });
      expect(model.updateMany).not.toHaveBeenCalled();
    });
  });

  it('never lists a notice this staff member cleared', async () => {
    model.paginate.mockResolvedValue({ docs: [], totalDocs: 0 });
    await service.list(merchantId, otherStaffId);
    const [filter] = model.paginate.mock.calls[0] as [Record<string, unknown>];
    expect(filter.cleared_by).toEqual({ $ne: otherStaffId });
  });

  it('names the bank on a transfer notice, with its hosted logo', async () => {
    const withdrawalId = new Types.ObjectId();
    withdrawalRows.splice(0, withdrawalRows.length, {
      _id: withdrawalId,
      beneficiary: {
        bank_name: 'ZENITH BANK',
        bank_code: '000015',
        account_name: 'ADA OBI VENTURES',
        account_number: '2000000001',
      },
    });
    model.paginate.mockResolvedValue({
      docs: [
        notificationDoc({
          type: MerchantNotificationType.WITHDRAWAL,
          reference_type: 'withdrawal',
          reference_id: withdrawalId.toString(),
        }),
        notificationDoc(),
      ],
      totalDocs: 2,
    });

    const page = await service.list(merchantId, staffId);

    expect(page.docs[0].bank).toEqual({
      name: 'ZENITH BANK',
      code: '000015',
      logo_url: '/public/bank-logos/zenith-bank.png',
    });
    expect(page.docs[1].bank).toBeNull();
    expect(withdrawalModel.find).toHaveBeenCalledWith({
      _id: { $in: [withdrawalId.toString()] },
      merchant_id: merchantId,
    });
  });
});
