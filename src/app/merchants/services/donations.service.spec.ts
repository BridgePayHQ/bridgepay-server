import { Test } from '@nestjs/testing';
import { getModelToken } from '@nestjs/mongoose';
import { ConfigService } from '@nestjs/config';
import { Types } from 'mongoose';
import { DonationsService } from './donations.service';
import { MerchantsService } from './merchants.service';
import { MerchantActivityService } from './merchant-activity.service';
import { MerchantNotificationsService } from './merchant-notifications.service';
import { Donation, DonationSource } from '../schemas/donation.schema';
import { Purpose } from '../schemas/purpose.schema';
import { Merchant } from '../schemas/merchant.schema';

const merchantId = new Types.ObjectId();
const generalId = new Types.ObjectId();
const buildingId = new Types.ObjectId();

const general = {
  _id: generalId,
  name: 'General',
  icon: 'chart',
  color: 'purple',
};
const building = {
  _id: buildingId,
  name: 'Building Fund',
  icon: 'building',
  color: 'gold',
};

/** Chainable stub for `model.find().sort().limit().lean()`. */
function findChain(result: unknown[]) {
  const chain = {
    sort: jest.fn().mockReturnThis(),
    limit: jest.fn().mockReturnThis(),
    lean: jest.fn().mockResolvedValue(result),
  };
  return jest.fn().mockReturnValue(chain);
}

describe('DonationsService', () => {
  const donationModel = {
    findOne: jest.fn(),
    create: jest.fn(),
    updateOne: jest.fn().mockResolvedValue({ modifiedCount: 1 }),
    find: findChain([]),
    aggregate: jest.fn(),
  };
  const purposeModel = {
    findOne: jest.fn(),
    find: jest.fn(),
    updateOne: jest.fn(),
    create: jest.fn(),
  };
  const merchantModel = { findOne: jest.fn() };
  const config: Record<string, string | undefined> = {};
  const configService = { get: jest.fn((key: string) => config[key]) };
  const merchantsService = { getContext: jest.fn() };
  const activity = {
    monthRange: jest.fn(() => ({
      month: '2026-09',
      start: new Date('2026-08-31T23:00:00Z'),
      end: new Date('2026-09-30T23:00:00Z'),
    })),
  };
  let service: DonationsService;

  beforeEach(async () => {
    jest.clearAllMocks();
    for (const key of Object.keys(config)) delete config[key];
    donationModel.findOne.mockResolvedValue(null);
    donationModel.create.mockImplementation((doc: Record<string, unknown>) =>
      Promise.resolve({ ...doc, _id: new Types.ObjectId() }),
    );
    purposeModel.updateOne.mockResolvedValue({ modifiedCount: 1 });
    // resolvePurpose: first lookup by id, then the General fallback.
    purposeModel.findOne.mockImplementation(
      (filter: { _id?: unknown; is_default?: boolean }) =>
        Promise.resolve(
          filter.is_default
            ? general
            : String(filter._id) === buildingId.toString()
              ? building
              : null,
        ),
    );
    purposeModel.find.mockResolvedValue([general, building]);
    merchantsService.getContext.mockResolvedValue({
      merchant: { _id: merchantId, account_number: '9978777577' },
    });

    const notifications = { notify: jest.fn() };
    const moduleRef = await Test.createTestingModule({
      providers: [
        DonationsService,
        { provide: getModelToken(Donation.name), useValue: donationModel },
        { provide: getModelToken(Purpose.name), useValue: purposeModel },
        { provide: getModelToken(Merchant.name), useValue: merchantModel },
        { provide: ConfigService, useValue: configService },
        { provide: MerchantsService, useValue: merchantsService },
        { provide: MerchantActivityService, useValue: activity },
        { provide: MerchantNotificationsService, useValue: notifications },
      ],
    }).compile();
    service = moduleRef.get(DonationsService);
  });

  describe('record', () => {
    const base = {
      merchantId: merchantId.toString(),
      amountKobo: 250000,
      source: DonationSource.TRANSFER,
    };

    it('takes the organisation-paid fee (1.5% by default) and credits the purpose the net amount', async () => {
      const donation = await service.record({
        ...base,
        purposeId: buildingId.toString(),
        donorName: 'Ada Okoro',
      });
      expect(donation.fee_kobo).toBe(3750);
      expect(donation.net_kobo).toBe(246250);
      expect(donation.donor_name).toBe('Ada O.');
      expect(donation.reference).toMatch(/^BPD-/);
      expect(purposeModel.updateOne).toHaveBeenCalledWith(
        { _id: buildingId },
        { $inc: { balance_kobo: 246250 } },
      );
    });

    it('caps the fee', async () => {
      config.MERCHANT_DONATION_FEE_BPS = '150';
      config.MERCHANT_DONATION_FEE_CAP_KOBO = '200000';
      const donation = await service.record({
        ...base,
        amountKobo: 100_000_000,
      });
      expect(donation.fee_kobo).toBe(200000);
      expect(donation.net_kobo).toBe(99_800_000);
    });

    it('falls back to General when the purpose is missing or unknown', async () => {
      const donation = await service.record({
        ...base,
        purposeId: new Types.ObjectId().toString(),
      });
      expect(donation.purpose_id).toBe(generalId.toString());
    });

    it('keeps anonymous gifts nameless and drops the email', async () => {
      const donation = await service.record({
        ...base,
        donorName: 'Ada Okoro',
        donorEmail: 'ada@example.com',
        isAnonymous: true,
      });
      expect(donation.donor_name).toBeNull();
      expect(donation.donor_email).toBeNull();
      expect(donation.is_anonymous).toBe(true);
    });

    it('does not credit twice for the same provider reference', async () => {
      donationModel.findOne.mockResolvedValue({ reference: 'BPD-EXISTING' });
      const donation = await service.record({
        ...base,
        providerReference: 'TEST-DON-0001',
      });
      expect(donation.reference).toBe('BPD-EXISTING');
      expect(donationModel.create).not.toHaveBeenCalled();
      expect(purposeModel.updateOne).not.toHaveBeenCalled();
    });
  });

  describe('handleCreditWebhook', () => {
    it('returns false when the credited account is not an organisation', async () => {
      merchantModel.findOne.mockResolvedValue(null);
      expect(
        await service.handleCreditWebhook({
          creditAccountNumber: '0000000000',
          amountNaira: 10,
        }),
      ).toBe(false);
    });

    it('converts naira to kobo and honours a BPP purpose tag in the narration', async () => {
      merchantModel.findOne.mockResolvedValue({ _id: merchantId });
      const record = jest
        .spyOn(service, 'record')
        .mockResolvedValue({} as never);
      const handled = await service.handleCreditWebhook({
        creditAccountNumber: '9978777577',
        amountNaira: 2500,
        reference: 'TEST-DON-0001',
        payerName: 'Ada Okoro',
        narration: `Tithe BPP:${buildingId.toString()}`,
      });
      expect(handled).toBe(true);
      expect(record).toHaveBeenCalledWith(
        expect.objectContaining({
          amountKobo: 250000,
          purposeId: buildingId.toString(),
          providerReference: 'TEST-DON-0001',
          source: DonationSource.TRANSFER,
        }),
      );
    });
  });

  describe('list', () => {
    const doc = (minutesAgo: number) => ({
      _id: new Types.ObjectId(),
      purpose_id: generalId.toString(),
      donor_name: 'Ada O.',
      is_anonymous: false,
      amount_kobo: 1000,
      created_at: new Date(Date.UTC(2026, 8, 15, 12, minutesAgo)),
    });

    it('pages 20 at a time and hands back a cursor when more remain', async () => {
      const docs = Array.from({ length: 21 }, (_, i) => doc(i));
      donationModel.find = findChain(docs);
      donationModel.aggregate.mockResolvedValue([
        { total_kobo: 21000, count: 21 },
      ]);

      const page = await service.list('staff', { month: '2026-09' });
      expect(page.donations).toHaveLength(20);
      expect(page.count).toBe(21);
      expect(page.next_cursor).toEqual(expect.any(String));

      // The cursor round-trips into a "before this row" filter.
      donationModel.find = findChain([]);
      await service.list('staff', {
        month: '2026-09',
        cursor: page.next_cursor!,
      });
      const [filter] = donationModel.find.mock.calls[0] as [
        Record<string, unknown>,
      ];
      expect(filter.$or).toBeDefined();
    });

    it('ignores a malformed cursor', async () => {
      donationModel.find = findChain([]);
      donationModel.aggregate.mockResolvedValue([]);
      const page = await service.list('staff', {
        month: '2026-09',
        cursor: 'not-a-cursor',
      });
      const [filter] = donationModel.find.mock.calls[0] as [
        Record<string, unknown>,
      ];
      expect(filter.$or).toBeUndefined();
      expect(page.total_kobo).toBe(0);
      expect(page.next_cursor).toBeNull();
    });
  });
});
