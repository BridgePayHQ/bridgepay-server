/**
 * Settlement accounts against a real (in-memory) MongoDB: the automatic
 * CAC-name check, the manual review, who may ask, and the 24-hour hold on
 * payment link money.
 */
import { Test, TestingModule } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { MongooseModule, getModelToken } from '@nestjs/mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { Model, Types } from 'mongoose';
import {
  Merchant,
  MerchantSchema,
  OrganisationType,
} from './schemas/merchant.schema';
import { MerchantRole } from './schemas/merchant-user.schema';
import {
  SettlementRequest,
  SettlementRequestSchema,
  SettlementRequestStatus,
} from './schemas/settlement-request.schema';
import {
  PayLinkPayment,
  PayLinkPaymentSchema,
} from './schemas/pay-link-payment.schema';
import {
  MAX_DECLINES_PER_DAY,
  SettlementAccountService,
} from './services/settlement-account.service';
import {
  PAY_LINK_HOLD_MS,
  PayLinkHoldService,
} from './services/pay-link-hold.service';
import { MerchantsService } from './services/merchants.service';
import { MerchantNotificationsService } from './services/merchant-notifications.service';
import { MerchantTransfersService } from './services/merchant-transfers.service';

jest.setTimeout(60_000);

const CAC_NAME = 'LEKKI BAKES AND CONFECTIONERY LIMITED';

describe('Settlement accounts (integration)', () => {
  let mongod: MongoMemoryServer;
  let moduleRef: TestingModule;
  let service: SettlementAccountService;
  let hold: PayLinkHoldService;
  let merchants: Model<Merchant>;
  let requests: Model<SettlementRequest>;
  let payments: Model<PayLinkPayment>;
  let merchantId: string;
  let role = MerchantRole.OWNER;
  /** What the bank says each account is called. */
  const bankNames = new Map<string, string>();
  const notify = jest.fn();

  beforeAll(async () => {
    mongod = await MongoMemoryServer.create();
    moduleRef = await Test.createTestingModule({
      imports: [
        MongooseModule.forRoot(mongod.getUri('bridgepay_settlement_test')),
        MongooseModule.forFeature([
          { name: Merchant.name, schema: MerchantSchema },
          { name: SettlementRequest.name, schema: SettlementRequestSchema },
          { name: PayLinkPayment.name, schema: PayLinkPaymentSchema },
        ]),
      ],
      providers: [
        SettlementAccountService,
        PayLinkHoldService,
        { provide: ConfigService, useValue: { get: () => undefined } },
        { provide: MerchantNotificationsService, useValue: { notify } },
        {
          provide: MerchantTransfersService,
          useValue: {
            confirmBeneficiary: (
              _m: unknown,
              bankCode: string,
              accountNumber: string,
            ) =>
              Promise.resolve({
                beneficiary: {
                  bank_code: bankCode,
                  bank_name: 'Zenith Bank',
                  account_number: accountNumber,
                  account_name: bankNames.get(accountNumber) ?? 'NOBODY',
                },
                enquiryRef: 'NE-1',
              }),
          },
        },
        {
          provide: MerchantsService,
          useFactory: (model: Model<Merchant>) => ({
            getContext: async () => ({
              staff: { role },
              merchant: await model.findById(merchantId),
            }),
          }),
          inject: [getModelToken(Merchant.name)],
        },
      ],
    }).compile();
    service = moduleRef.get(SettlementAccountService);
    hold = moduleRef.get(PayLinkHoldService);
    merchants = moduleRef.get(getModelToken(Merchant.name));
    requests = moduleRef.get(getModelToken(SettlementRequest.name));
    payments = moduleRef.get(getModelToken(PayLinkPayment.name));
    await requests.syncIndexes();
  });

  afterAll(async () => {
    await moduleRef.close();
    await mongod.stop();
  });

  beforeEach(async () => {
    role = MerchantRole.OWNER;
    notify.mockClear();
    bankNames.clear();
    bankNames.set('0123456789', 'Lekki Bakes & Confectionery Ltd');
    bankNames.set('0987654321', 'OLUWASEUN ADEBAYO');
    bankNames.set('1111111111', 'LEKKI BAKES AND CONFECTIONERY NIG LTD');
    await Promise.all([
      merchants.deleteMany({}),
      requests.deleteMany({}),
      payments.deleteMany({}),
    ]);
    const { insertedId } = await merchants.collection.insertOne({
      name: 'Lekki Bakes',
      type: OrganisationType.BUSINESS,
      registration_number: `RC${Math.floor(Math.random() * 1e7)}`,
      address: { state: 'Lagos', lga: 'Ikeja', street: '9 Allen Avenue' },
      email: 'hi@lekkibakes.com',
      phone: { phone_country_code: '+234', phone_number: '8012345678' },
      status: 'ACTIVE',
      owner_id: new Types.ObjectId().toString(),
      account_number: '9000000001',
      account_name: CAC_NAME,
      settlement_account: null,
      created_at: new Date(),
    });
    merchantId = insertedId.toString();
  });

  const ask = (account_number: string) =>
    service.request('owner', { bank_code: '000015', account_number });

  it('sends an account in the CAC name to operations, without using it yet', async () => {
    const result = await ask('0123456789');
    expect(result.decision).toBe(SettlementRequestStatus.PENDING_REVIEW);
    expect(result.current).toBeNull();
    expect(result.pending).toMatchObject({
      account_name: 'Lekki Bakes & Confectionery Ltd',
      account_last4: '6789',
      name_check: { matched: true },
    });
    const stored = await merchants.findById(merchantId).lean();
    expect(stored?.settlement_account).toBeNull();
    expect(notify).toHaveBeenCalledWith(
      expect.objectContaining({ title: 'Settlement account sent for review' }),
    );
  });

  it('declines an account in another name at once, and keeps the record', async () => {
    const result = await ask('0987654321');
    expect(result.decision).toBe(SettlementRequestStatus.DECLINED);
    expect(result.message).toMatch(/not your organisation’s CAC name/);
    expect(result.pending).toBeNull();
    expect(result.history[0]).toMatchObject({
      status: SettlementRequestStatus.DECLINED,
      account_name: 'OLUWASEUN ADEBAYO',
    });
  });

  it('lets only the Super Admin ask', async () => {
    role = MerchantRole.ADMIN;
    await expect(ask('0123456789')).rejects.toThrow(/Only the Super Admin/);
    role = MerchantRole.TREASURER;
    await expect(ask('0123456789')).rejects.toThrow(/Only the Super Admin/);
  });

  it('stops guessing after too many declines in a day', async () => {
    for (let i = 0; i < MAX_DECLINES_PER_DAY; i++) await ask('0987654321');
    await expect(ask('0123456789')).rejects.toThrow(/Too many accounts/);
  });

  it('can’t check anything before the CAC name is known', async () => {
    await merchants.updateOne({ _id: merchantId }, { account_name: null });
    await expect(ask('0123456789')).rejects.toThrow(/account is ready/);
  });

  it('keeps one request waiting: a new one replaces it', async () => {
    const first = await ask('0123456789');
    const second = await ask('1111111111');
    expect(second.pending?.account_last4).toBe('1111');
    const old = await requests.findById(first.pending!.id).lean();
    expect(old?.status).toBe(SettlementRequestStatus.CANCELLED);
  });

  it('becomes the settlement account only when operations approve', async () => {
    const { pending } = await ask('0123456789');
    const decided = await service.approve(pending!.id, 'admin-1', 'Checked CAC');
    expect(decided.status).toBe(SettlementRequestStatus.APPROVED);
    expect(decided.reviewed_by).toBe('admin-1');

    const stored = await merchants.findById(merchantId).lean();
    expect(stored?.settlement_account).toMatchObject({
      account_number: '0123456789',
      verified: true,
      approved_by: 'admin-1',
      request_id: pending!.id,
    });
    expect(notify).toHaveBeenLastCalledWith(
      expect.objectContaining({ title: 'Settlement account approved' }),
    );
    await expect(service.approve(pending!.id, 'admin-2')).rejects.toThrow(
      /already approved/,
    );
  });

  it('refuses to approve if the bank no longer names it after the company', async () => {
    const { pending } = await ask('0123456789');
    bankNames.set('0123456789', 'SOMEONE ELSE');
    await expect(service.approve(pending!.id, 'admin-1')).rejects.toThrow(
      /not the CAC name/,
    );
    const stored = await merchants.findById(merchantId).lean();
    expect(stored?.settlement_account).toBeNull();
  });

  it('keeps the old account when operations reject, and says why', async () => {
    const first = await ask('0123456789');
    await service.approve(first.pending!.id, 'admin-1');
    const second = await ask('1111111111');
    const decided = await service.reject(
      second.pending!.id,
      'admin-1',
      'Board resolution needed',
    );
    expect(decided.status).toBe(SettlementRequestStatus.REJECTED);
    const view = await service.get('owner');
    expect(view.current?.account_last4).toBe('6789');
    expect(view.history[0].review_note).toBe('Board resolution needed');
  });

  it('lets the Super Admin withdraw the waiting request', async () => {
    await ask('0123456789');
    const view = await service.cancel('owner');
    expect(view.pending).toBeNull();
    await expect(service.cancel('owner')).rejects.toThrow(/No settlement/);
  });

  it('lists what waits for operations, with the organisation and its CAC name', async () => {
    await ask('0123456789');
    await ask('0987654321');
    const page = await service.adminList({
      status: SettlementRequestStatus.PENDING_REVIEW,
    });
    expect(page.totalDocs).toBe(1);
    expect(page.docs[0]).toMatchObject({
      account_number: '0123456789',
      organisation: { name: 'Lekki Bakes', cac_name: CAC_NAME },
    });
  });

  describe('24-hour hold on payment link money', () => {
    const pocket = new Types.ObjectId().toString();
    const book = (kobo: number, hoursAgo: number) =>
      payments.collection.insertOne({
        merchant_id: merchantId,
        purpose_id: pocket,
        reference: `BPL-${Math.random()}`,
        amount_kobo: kobo,
        forward_kobo: kobo,
        status: 'completed',
        booked_at: new Date(Date.now() - hoursAgo * 60 * 60 * 1000),
      });

    it('holds what came in through links in the last 24 hours', async () => {
      await book(500_000, 2);
      await book(200_000, 20);
      await book(900_000, 25); // free already
      const held = await hold.forPocket(merchantId, pocket);
      expect(held.held_kobo).toBe(700_000);
      expect(held.next_release_at!.getTime()).toBeCloseTo(
        Date.now() - 20 * 3_600_000 + PAY_LINK_HOLD_MS,
        -4,
      );
    });

    it('lets out only what is free of the hold', async () => {
      await book(500_000, 2);
      const p = { _id: pocket, name: 'Sales', balance_kobo: 800_000 };
      await expect(
        hold.assertAvailable(merchantId, p, 300_000, 'payout'),
      ).resolves.toBeUndefined();
      await expect(
        hold.assertAvailable(merchantId, p, 300_001, 'payout'),
      ).rejects.toThrow(/came in through payment links/);
      expect(PayLinkHoldService.available(800_000, { held_kobo: 500_000 })).toBe(
        300_000,
      );
    });

    it('holds nothing in other pockets or once a day has passed', async () => {
      await book(500_000, 24.1);
      expect((await hold.forPocket(merchantId, pocket)).held_kobo).toBe(0);
      expect(
        (await hold.forPocket(merchantId, new Types.ObjectId().toString()))
          .held_kobo,
      ).toBe(0);
    });
  });
});
