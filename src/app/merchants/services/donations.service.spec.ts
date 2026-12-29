import { Test } from '@nestjs/testing';
import { getModelToken } from '@nestjs/mongoose';
import { ConfigService } from '@nestjs/config';
import { Types } from 'mongoose';
import { PayLinkPayment } from '../schemas/pay-link-payment.schema';
import { DonationsService } from './donations.service';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { MerchantsService } from './merchants.service';
import { MerchantActivityService } from './merchant-activity.service';
import { MerchantNotificationsService } from './merchant-notifications.service';
import { SafeHavenService } from '@common/http/safehaven/safehaven.service';
import {
  MerchantPendingCredit,
  PendingCreditStatus,
} from '../schemas/merchant-pending-credit.schema';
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
    // No booking under an older reference unless a test says so.
    exists: jest.fn().mockResolvedValue(null),
    countDocuments: jest.fn().mockResolvedValue(0),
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
    findOneAndUpdate: jest.fn(() => ({
      select: () => ({
        lean: () => Promise.resolve({ status: 'active' }),
      }),
    })),
    create: jest.fn(),
  };
  const merchantModel = { findOne: jest.fn(), findById: jest.fn() };
  const pendingCreditModel = {
    findOneAndUpdate: jest.fn(),
    findOne: jest.fn(),
    updateOne: jest.fn(),
    find: jest.fn(),
  };
  const accounts = {
    getStatement: jest.fn<Promise<unknown[]>, [string, unknown]>(),
  };
  const config: Record<string, string | undefined> = {};
  const configService = { get: jest.fn((key: string) => config[key]) };
  const merchantsService = { getContext: jest.fn() };
  const september = () => ({
    month: '2026-09',
    start: new Date('2026-08-31T23:00:00Z'),
    end: new Date('2026-09-30T23:00:00Z'),
  });
  const activity = {
    monthRange: jest.fn(september),
    periodRange: jest.fn(september),
  };
  const events = { emit: jest.fn() };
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
        {
          provide: getModelToken(MerchantPendingCredit.name),
          useValue: pendingCreditModel,
        },
        { provide: SafeHavenService, useValue: { accounts: () => accounts } },
        {
          provide: getModelToken(PayLinkPayment.name),
          useValue: { findOne: () => ({ lean: () => Promise.resolve(null) }) },
        },
        { provide: EventEmitter2, useValue: events },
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

    it('takes only the bank’s own charge from a bank-transfer payment, none for BridgePay', async () => {
      const donation = await service.record({
        ...base,
        purposeId: buildingId.toString(),
        donorName: 'Ada Okoro',
        bankChargeKobo: 1_000,
      });
      expect(donation.fee_kobo).toBe(1_000);
      expect(donation.net_kobo).toBe(249_000);
      expect(donation.fee_breakdown).toMatchObject({
        bank_fee_kobo: 1_000,
        bridgepay_fee_kobo: 0,
        charged_by_bank: true,
      });
      expect(donation.donor_name).toBe('Ada O.');
      expect(donation.reference).toMatch(/^BPD-/);
      expect(purposeModel.findOneAndUpdate).toHaveBeenCalledWith(
        { _id: buildingId.toString() },
        { $inc: { balance_kobo: 249_000 } },
        { new: true },
      );
    });

    it('credits an app gift whole: its fee was the donor’s, on top', async () => {
      const large = await service.record({
        ...base,
        source: DonationSource.APP,
        amountKobo: 100_000_000,
      });
      expect(large.fee_kobo).toBe(0);
      expect(large.net_kobo).toBe(100_000_000);
    });

    it('asks for no instant fee sweep when a credit earns BridgePay nothing', async () => {
      await service.record({ ...base, bankChargeKobo: 1_000 });
      expect(events.emit).not.toHaveBeenCalled();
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
      donationModel.findOne.mockResolvedValue({
        reference: 'BPD-EXISTING',
        merchant_id: merchantId.toString(),
      });
      const donation = await service.record({
        ...base,
        providerReference: 'TEST-DON-0001',
      });
      expect(donation.reference).toBe('BPD-EXISTING');
      expect(donationModel.create).not.toHaveBeenCalled();
      expect(purposeModel.findOneAndUpdate).not.toHaveBeenCalled();
    });

    it('refuses a payment already booked to another organisation', async () => {
      donationModel.findOne.mockResolvedValue({
        reference: 'BPD-OTHER',
        merchant_id: new Types.ObjectId().toString(),
      });
      await expect(
        service.record({ ...base, providerReference: 'SH:tx-1' }),
      ).rejects.toThrow('already booked to another organisation');
      expect(purposeModel.findOneAndUpdate).not.toHaveBeenCalled();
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

    it('with SafeHaven mocked, books the claim as it is: naira to kobo, BPP tag honoured', async () => {
      config.SAFEHAVEN_MOCK_ENABLED = 'true';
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

  describe('confirming a webhook credit with SafeHaven', () => {
    const pending = (overrides: Record<string, unknown> = {}) => ({
      _id: new Types.ObjectId(),
      merchant_id: merchantId.toString(),
      reference: 'QA-FUND-1',
      session_id: '999240260930145123712329967197',
      transaction_id: null,
      claimed_amount_kobo: 500_000,
      payer_name: 'Ada Okoro',
      narration: 'Customer payment',
      status: PendingCreditStatus.PENDING,
      attempts: 0,
      created_at: new Date(),
      ...overrides,
    });
    const statementCredit = {
      _id: '6abd21eb872464002439d7cf',
      type: 'Credit',
      amount: 2000,
      paymentReference: '999240260930145123712329967197',
      narration: 'Internal Fund Transfer|Customer payment|QA-FUND-1|PROVAREX',
    };

    beforeEach(() => {
      merchantModel.findById.mockReturnValue({
        select: () => ({
          lean: () => Promise.resolve({ safehaven_id: 'sh-1' }),
        }),
      });
      pendingCreditModel.updateOne.mockResolvedValue({ modifiedCount: 1 });
    });

    it('books what the statement shows, not what the webhook claimed', async () => {
      accounts.getStatement.mockResolvedValue([statementCredit]);
      const record = jest
        .spyOn(service, 'record')
        .mockResolvedValue({} as never);

      const status = await service.confirmPendingCredit(pending() as never);

      expect(status).toBe(PendingCreditStatus.CONFIRMED);
      // ₦2,000 on the statement, not the ₦5,000 the webhook claimed.
      expect(record).toHaveBeenCalledWith(
        expect.objectContaining({
          amountKobo: 200_000,
          // Keyed on SafeHaven's statement line, not the webhook's reference.
          providerReference: 'SH:6abd21eb872464002439d7cf',
        }),
      );
      const [, query] = accounts.getStatement.mock.calls[0] as [
        string,
        { type: string; fromDate: string; toDate: string },
      ];
      expect(query.type).toBe('Credit');
      expect(query.fromDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    });

    it('credits nothing for a credit SafeHaven does not show, and looks again later', async () => {
      accounts.getStatement.mockResolvedValue([]);
      const record = jest.spyOn(service, 'record');

      const status = await service.confirmPendingCredit(pending() as never);

      expect(status).toBe(PendingCreditStatus.PENDING);
      expect(record).not.toHaveBeenCalled();
      const [, update] = pendingCreditModel.updateOne.mock.calls[0] as [
        unknown,
        { $set: { attempts: number; last_error: string; next_check_at: Date } },
      ];
      expect(update.$set.attempts).toBe(1);
      expect(update.$set.last_error).toMatch(/not on the SafeHaven statement/);
      expect(update.$set.next_check_at.getTime()).toBeGreaterThan(Date.now());
    });

    it('gives up after 24 hours without crediting', async () => {
      accounts.getStatement.mockRejectedValue(new Error('timeout'));
      const record = jest.spyOn(service, 'record');

      const status = await service.confirmPendingCredit(
        pending({
          created_at: new Date(Date.now() - 25 * 60 * 60 * 1_000),
        }) as never,
      );

      expect(status).toBe(PendingCreditStatus.UNCONFIRMED);
      expect(record).not.toHaveBeenCalled();
      const [, update] = pendingCreditModel.updateOne.mock.calls[0] as [
        unknown,
        { $set: { status: string; last_error: string } },
      ];
      expect(update.$set.status).toBe(PendingCreditStatus.UNCONFIRMED);
      expect(update.$set.last_error).toMatch(/statement unavailable: timeout/);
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
