import * as bcrypt from 'bcrypt';
import { Test } from '@nestjs/testing';
import { getModelToken } from '@nestjs/mongoose';
import { Types } from 'mongoose';
import { MerchantsService } from './merchants.service';
import { MerchantActivityService } from './merchant-activity.service';
import { MerchantNotificationsService } from './merchant-notifications.service';
import { Merchant, MerchantStatus } from '../schemas/merchant.schema';
import { MerchantUser } from '../schemas/merchant-user.schema';
import { Purpose } from '../schemas/purpose.schema';

const staffId = new Types.ObjectId();
const merchantId = new Types.ObjectId();

function merchantDoc(overrides: Record<string, unknown> = {}) {
  return {
    _id: merchantId,
    name: 'Grace Chapel Lagos',
    logo_url: null,
    status: MerchantStatus.ACTIVE,
    type: 'non_profit',
    bank: 'Safe Haven MFB',
    account_number: '0123456789',
    account_name: 'BridgePay / Grace Chapel Lagos',
    ...overrides,
  };
}

describe('MerchantsService', () => {
  const merchantModel = { findById: jest.fn() };
  const merchantUserModel = { findById: jest.fn(), updateOne: jest.fn() };
  const purposeModel = { find: jest.fn() };
  const activity = {
    monthRange: jest.fn(),
    givingSummary: jest.fn(),
    recentActivity: jest.fn(),
  };
  const notifications = { unreadCount: jest.fn(), notify: jest.fn() };
  let service: MerchantsService;

  beforeEach(async () => {
    jest.clearAllMocks();
    merchantUserModel.findById.mockResolvedValue({
      _id: staffId,
      merchant_id: merchantId.toString(),
      firstname: 'Adewole',
    });
    purposeModel.find.mockReturnValue({
      select: () => ({
        lean: () =>
          Promise.resolve([{ balance_kobo: 250_000 }, { balance_kobo: 50 }]),
      }),
    });
    activity.monthRange.mockReturnValue({});
    activity.givingSummary.mockResolvedValue({
      raised_kobo: 250_050,
      donation_count: 2,
    });
    activity.recentActivity.mockResolvedValue([]);
    notifications.unreadCount.mockResolvedValue(0);

    const moduleRef = await Test.createTestingModule({
      providers: [
        MerchantsService,
        { provide: getModelToken(Merchant.name), useValue: merchantModel },
        {
          provide: getModelToken(MerchantUser.name),
          useValue: merchantUserModel,
        },
        { provide: getModelToken(Purpose.name), useValue: purposeModel },
        { provide: MerchantActivityService, useValue: activity },
        { provide: MerchantNotificationsService, useValue: notifications },
      ],
    }).compile();
    service = moduleRef.get(MerchantsService);
  });

  describe('getDashboard', () => {
    it('returns the collection account in full so staff can share it', async () => {
      merchantModel.findById.mockResolvedValue(merchantDoc());

      const dashboard = await service.getDashboard(staffId.toString());

      expect(dashboard.collection_account).toEqual({
        bank_name: 'Safe Haven MFB',
        account_number: '0123456789',
        account_name: 'BridgePay / Grace Chapel Lagos',
      });
      expect(dashboard.total_balance_kobo).toBe(250_050);
      // The app picks its wording (donations or collections) from this.
      expect(dashboard.organisation.type).toBe('non_profit');
    });

    it('falls back to the organisation name when SafeHaven gave no account name', async () => {
      merchantModel.findById.mockResolvedValue(
        merchantDoc({ account_name: null }),
      );

      const dashboard = await service.getDashboard(staffId.toString());

      expect(dashboard.collection_account?.account_name).toBe(
        'Grace Chapel Lagos',
      );
    });

    it('returns null until the sub-account has been provisioned', async () => {
      merchantModel.findById.mockResolvedValue(
        merchantDoc({ account_number: null, account_name: null }),
      );

      const dashboard = await service.getDashboard(staffId.toString());

      expect(dashboard.collection_account).toBeNull();
    });
  });

  describe('resetPasscode', () => {
    let hash: string;
    beforeAll(async () => {
      hash = await bcrypt.hash('Secret123', 4);
    });
    const staffWith = (overrides: Record<string, unknown> = {}) => ({
      _id: staffId,
      merchant_id: merchantId.toString(),
      password: hash,
      failed_login_attempts: 0,
      login_locked_until: null,
      ...overrides,
    });
    const found = (doc: unknown) =>
      merchantUserModel.findById.mockReturnValue({
        select: () => Promise.resolve(doc),
      });

    it('sets the new passcode with the right password and tells the staff member', async () => {
      found(staffWith());
      await service.resetPasscode(staffId.toString(), 'Secret123', '4321');

      const [, update] = merchantUserModel.updateOne.mock.calls[0] as [
        unknown,
        { $set: { transaction_pin: string; transaction_pin_attempts: number } },
      ];
      expect(await bcrypt.compare('4321', update.$set.transaction_pin)).toBe(
        true,
      );
      expect(update.$set.transaction_pin_attempts).toBe(0);
      expect(notifications.notify).toHaveBeenCalledWith(
        expect.objectContaining({
          staffId: staffId.toString(),
          title: 'Passcode reset',
        }),
      );
    });

    it('counts a wrong password like a failed sign-in, and locks on the fifth', async () => {
      found(staffWith({ failed_login_attempts: 1 }));
      await expect(
        service.resetPasscode(staffId.toString(), 'wrong', '4321'),
      ).rejects.toThrow('That password is incorrect.');
      expect(merchantUserModel.updateOne).toHaveBeenLastCalledWith(
        { _id: staffId },
        { $set: { failed_login_attempts: 2 } },
      );

      found(staffWith({ failed_login_attempts: 4 }));
      await expect(
        service.resetPasscode(staffId.toString(), 'wrong', '4321'),
      ).rejects.toThrow(/Try again in 15 minutes/);
      const [, lock] = merchantUserModel.updateOne.mock.calls.at(-1) as [
        unknown,
        { $set: { login_locked_until: Date } },
      ];
      expect(lock.$set.login_locked_until.getTime()).toBeGreaterThan(
        Date.now(),
      );
      expect(notifications.notify).not.toHaveBeenCalled();
    });

    it('refuses while the account is locked, even with the right password', async () => {
      found(
        staffWith({ login_locked_until: new Date(Date.now() + 5 * 60_000) }),
      );
      await expect(
        service.resetPasscode(staffId.toString(), 'Secret123', '4321'),
      ).rejects.toThrow(/Try again in 5 minutes/);
      expect(merchantUserModel.updateOne).not.toHaveBeenCalled();
    });
  });
});
