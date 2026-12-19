import { Test, TestingModule } from '@nestjs/testing';
import { BadRequestException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { MongooseModule, getModelToken } from '@nestjs/mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { Model, Types } from 'mongoose';
import type { StatementEntry } from '@common/http/safehaven/resources/accounts/accounts.resource';
import { SafeHavenService } from '@common/http/safehaven/safehaven.service';
import {
  Merchant,
  MerchantDocument,
  MerchantSchema,
  MerchantStatus,
  OrganisationType,
} from './schemas/merchant.schema';
import { Purpose, PurposeDocument, PurposeSchema } from './schemas/purpose.schema';
import { Donation, DonationDocument, DonationSchema } from './schemas/donation.schema';
import {
  MerchantPendingCredit,
  MerchantPendingCreditSchema,
} from './schemas/merchant-pending-credit.schema';
import {
  PayLinkPayment,
  PayLinkPaymentDocument,
  PayLinkPaymentSchema,
  PayLinkPaymentStatus,
  PayLinkRevenueStatus,
} from './schemas/pay-link-payment.schema';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { PricingService } from '../pricing/pricing.service';
import { DEFAULT_SCHEDULE, LEGACY_SECTIONS } from '../pricing/pricing-schedule';
import { DonationsService } from './services/donations.service';
import { MerchantsService } from './services/merchants.service';
import { MerchantActivityService } from './services/merchant-activity.service';
import { MerchantNotificationsService } from './services/merchant-notifications.service';
import { PurposeShareService } from './services/purpose-share.service';
import {
  PAY_LINK_REVENUE_FROM_KEY,
  PayLinkPaymentsService,
} from './services/pay-link-payments.service';
import {
  Setting,
  SettingDocument,
  SettingSchema,
} from '../master/settings/schemas/setting.schema';
import {
  nextForwardAt,
  payLinkAmountProblem,
  payLinkFeeBreakdown,
  payLinkFeeKobo,
  payLinkServiceFeeKobo,
  readReceivedPayment,
  sharePayLinkPayment,
} from './pay-link-payment';

// Starting MongoDB in memory can take longer than Jest's default 5 seconds.
jest.setTimeout(60_000);

const STAFF_ID = new Types.ObjectId().toString();
const REVENUE_ACCOUNT = '0119999999';
/** The fee these tests were written for: 1.7%, at least ₦10, at most ₦200. */
const LINK_SCHEDULE = {
  ...DEFAULT_SCHEDULE,
  payment_links: {
    ...DEFAULT_SCHEDULE.payment_links,
    ngn_transfer: {
      ...DEFAULT_SCHEDULE.payment_links.ngn_transfer,
      rate_bps: 170,
      min_minor: 1_000,
      cap_minor: 20_000,
      flat_minor: 0,
    },
  },
};
const BUSINESS_ACCOUNT = '5013269986';
const COLLECTION_ACCOUNT = '0117305401';
/** SafeHaven's charge on a payment into a temporary account, in kobo. */
const CHARGE = 500;
/**
 * The payer's fee on ₦5,000 (LINK_SCHEDULE): the bank partner's estimate,
 * 0.5% = ₦25 + 7.5% VAT = ₦26.88, rounded up to ₦27, and BridgePay's 1.7% = ₦85.
 */
const BANK_FEE = 2_700;
const FEE = 8_500 + BANK_FEE;

describe('pay link payment rules', () => {
  it('accepts whole naira from ₦1 to ₦5,000,000', () => {
    expect(payLinkAmountProblem(100)).toBeNull();
    expect(payLinkAmountProblem(10_000)).toBeNull();
    expect(payLinkAmountProblem(500_000_000)).toBeNull();
    expect(payLinkAmountProblem(0)).toMatch(/least/);
    expect(payLinkAmountProblem(-100)).toMatch(/least/);
    expect(payLinkAmountProblem(500_000_100)).toMatch(/most/);
    expect(payLinkAmountProblem(10_050)).toMatch(/whole number of naira/);
    expect(payLinkAmountProblem('10000')).toMatch(/Enter an amount/);
    expect(payLinkAmountProblem(100.5)).toMatch(/Enter an amount/);
  });

  it('reads a payment only when it is completed, unreversed, on our account and for our reference', () => {
    const transfer = {
      virtualAccount: { _id: 'va-1', externalReference: 'BPL-1' },
      externalReference: 'BPL-1',
      sessionId: 'sess-in',
      debitAccountName: ' ADA OKORO ',
      narration: '',
      amount: 500,
      fees: 5,
      vat: 0.38,
      stampDuty: 0,
      responseCode: '00',
      status: 'Completed',
    };
    const expected = { vaId: 'va-1', reference: 'BPL-1' };

    expect(readReceivedPayment(transfer, expected)).toEqual({
      sessionId: 'sess-in',
      receivedKobo: 50_000,
      chargeKobo: 538,
      payerName: 'ADA OKORO',
      narration: null,
    });
    // The webhook's shape: the account as a bare id.
    expect(
      readReceivedPayment({ ...transfer, virtualAccount: 'va-1' }, expected),
    ).not.toBeNull();
    expect(readReceivedPayment({ ...transfer, status: 'Pending' }, expected)).toBeNull();
    expect(readReceivedPayment({ ...transfer, responseCode: '91' }, expected)).toBeNull();
    expect(readReceivedPayment({ ...transfer, isReversed: true }, expected)).toBeNull();
    expect(readReceivedPayment(transfer, { vaId: 'va-2', reference: 'BPL-1' })).toBeNull();
    expect(readReceivedPayment(transfer, { vaId: 'va-1', reference: 'BPL-2' })).toBeNull();
    expect(readReceivedPayment({ ...transfer, amount: 0 }, expected)).toBeNull();
    expect(readReceivedPayment(null, expected)).toBeNull();
  });

  it('charges the payer the bank partner’s estimate (VAT in) plus the sheet’s 1.2% (at most ₦1,000), in whole naira', () => {
    // ₦1: ₦5 + VAT = ₦5.38 → ₦6, and 1.2 kobo → ₦1
    expect(payLinkFeeBreakdown(100)).toEqual({ bank_fee_kobo: 600, service_fee_kobo: 100, fee_kobo: 700 });
    expect(payLinkFeeKobo(10_000)).toBe(800); // ₦100: ₦6 + ₦2
    expect(payLinkFeeKobo(100_000)).toBe(1_800); // ₦1,000: ₦6 + ₦12
    // ₦1,234: 0.5% = ₦6.17 + VAT = ₦6.63 → ₦7, and ₦14.81 → ₦15
    expect(payLinkFeeBreakdown(123_400)).toEqual({ bank_fee_kobo: 700, service_fee_kobo: 1_500, fee_kobo: 2_200 });
    // ₦10,000: 0.5% = ₦50 + VAT = ₦53.75 → ₦54, and ₦120
    expect(payLinkFeeKobo(1_000_000)).toBe(5_400 + 12_000);
    // ₦83,333 and up: ₦50 + VAT → ₦54, and BridgePay's cap of ₦1,000
    expect(payLinkFeeKobo(8_333_300)).toBe(105_400);
    expect(payLinkFeeKobo(10_000_000)).toBe(105_400);
    expect(payLinkFeeKobo(500_000_000)).toBe(105_400);
    for (const amount of [100, 10_000, 123_400, 999_900, 500_000_000]) {
      expect(payLinkFeeKobo(amount) % 100).toBe(0);
    }
  });

  it('follows the Pricing page: BridgePay’s fee and the bank partner’s bands as approved', () => {
    const edited = {
      ...DEFAULT_SCHEDULE,
      inflow: {
        ...DEFAULT_SCHEDULE.inflow,
        bank_partner_notice: [{ up_to_kobo: null, fee_kobo: 1_000, rate_bps: 0 }],
      },
      payment_links: {
        ...DEFAULT_SCHEDULE.payment_links,
        ngn_transfer: { ...DEFAULT_SCHEDULE.payment_links.ngn_transfer, rate_bps: 150 },
      },
    };
    // ₦10 + VAT = ₦10.75 → ₦11, and 1.5% of ₦1,000 = ₦15
    expect(payLinkFeeBreakdown(100_000, edited)).toEqual({
      bank_fee_kobo: 1_100,
      service_fee_kobo: 1_500,
      fee_kobo: 2_600,
    });
    const before = { ...DEFAULT_SCHEDULE, payment_links: LEGACY_SECTIONS.payment_links };
    expect(payLinkServiceFeeKobo(100, before)).toBe(1_000); // the old floor is ₦10
    expect(payLinkServiceFeeKobo(1_200_000, before)).toBe(20_000); // the old cap
  });

  it('gives the organisation its amount in full and BridgePay the rest of the fee', () => {
    // ₦5,085 arrived, SafeHaven kept ₦5.
    expect(sharePayLinkPayment(500_000, 8_500, 508_000)).toEqual({
      forwardKobo: 500_000,
      bridgepayKobo: 8_000,
    });
    // A charge bigger than the fee: the organisation gets all there is, BridgePay nothing.
    expect(sharePayLinkPayment(10_000, 1_000, 9_500)).toEqual({
      forwardKobo: 9_500,
      bridgepayKobo: 0,
    });
    // Before the fee: everything that arrived, less the charge, is the organisation's.
    expect(sharePayLinkPayment(500_000, 0, 499_500)).toEqual({
      forwardKobo: 499_500,
      bridgepayKobo: 0,
    });
    expect(sharePayLinkPayment(500_000, 8_500, -5)).toEqual({
      forwardKobo: 0,
      bridgepayKobo: 0,
    });
  });

  it('spaces out retries of a refused forward, up to an hour', () => {
    const now = new Date('2026-12-03T10:00:00.000Z');
    const minutes = (attempts: number) =>
      (nextForwardAt(attempts, now).getTime() - now.getTime()) / 60_000;
    expect([1, 2, 3, 6, 9].map(minutes)).toEqual([2, 4, 8, 60, 60]);
  });
});

describe('Pay link payments (integration)', () => {
  let mongod: MongoMemoryServer;
  let moduleRef: TestingModule;
  let service: PayLinkPaymentsService;
  let share: PurposeShareService;
  let merchantModel: Model<MerchantDocument>;
  let purposeModel: Model<PurposeDocument>;
  let donationModel: Model<DonationDocument>;
  let paymentModel: Model<PayLinkPaymentDocument>;
  let settingModel: Model<SettingDocument>;

  let merchant: MerchantDocument;
  let general: PurposeDocument;
  let operations: PurposeDocument;
  let token: string;

  /** The business's SafeHaven statement: a forward appears here when it completes. */
  const statement: StatementEntry[] = [];
  /** What SafeHaven holds for each temporary account. */
  const received = new Map<string, Record<string, unknown>>();
  let nextAccount = 0;

  const virtualAccounts = {
    create: jest.fn(),
    transaction: jest.fn(),
    remove: jest.fn(),
  };
  const transfers = {
    nameEnquiry: jest.fn(),
    transfer: jest.fn(),
    getStatus: jest.fn(),
  };
  const accounts = {
    getStatement: jest.fn(() => Promise.resolve([...statement])),
  };
  const config: Record<string, string> = {
    SAFEHAVEN_BANK_CODE: '090286',
    SAFEHAVEN_MOCK_ENABLED: 'false',
    SAFEHAVEN_COLLECTION_ACCOUNT: COLLECTION_ACCOUNT,
    PAY_LINK_VIRTUAL_ACCOUNTS_ENABLED: 'true',
  };

  /** SafeHaven completes a forward and posts it to the business's statement. */
  const completeForward = (payload: {
    amount: number;
    paymentReference: string;
    narration: string;
  }) => {
    const sessionId = `sess-fwd-${statement.length + 1}`;
    statement.push({
      _id: `line-${statement.length + 1}`,
      type: 'Credit',
      amount: payload.amount,
      paymentReference: sessionId,
      narration: `Internal Fund Transfer|${payload.narration}|${payload.paymentReference}|BRIDGEPAY`,
    });
    return Promise.resolve({ status: 'Completed', sessionId });
  };

  /** The payer makes their transfer: SafeHaven now has it on the account. */
  const pay = (
    payment: { reference: string },
    vaId: string,
    over: Record<string, unknown> = {},
  ) => {
    // The amount plus the payer's fee: what the account accepts.
    const amountNaira = (over.amount as number | undefined) ?? (500_000 + FEE) / 100;
    received.set(vaId, {
      virtualAccount: { _id: vaId, externalReference: payment.reference },
      externalReference: payment.reference,
      sessionId: `sess-in-${vaId}`,
      debitAccountName: 'ADA OKORO',
      narration: 'school fees',
      amount: amountNaira,
      fees: CHARGE / 100,
      vat: 0,
      stampDuty: 0,
      responseCode: '00',
      status: 'Completed',
      ...over,
    });
  };

  const balanceOf = async (id: Types.ObjectId) =>
    (await purposeModel.findById(id).lean())!.balance_kobo;
  const record = (reference: string) =>
    paymentModel.findOne({ reference }).lean() as Promise<PayLinkPayment>;
  const vaOf = async (reference: string) => (await record(reference)).va_id!;

  beforeAll(async () => {
    mongod = await MongoMemoryServer.create();
    moduleRef = await Test.createTestingModule({
      imports: [
        MongooseModule.forRoot(mongod.getUri('bridgepay_test')),
        MongooseModule.forFeature([
          { name: Merchant.name, schema: MerchantSchema },
          { name: Purpose.name, schema: PurposeSchema },
          { name: Donation.name, schema: DonationSchema },
          {
            name: MerchantPendingCredit.name,
            schema: MerchantPendingCreditSchema,
          },
          { name: PayLinkPayment.name, schema: PayLinkPaymentSchema },
          { name: Setting.name, schema: SettingSchema },
        ]),
      ],
      providers: [
        DonationsService,
        PurposeShareService,
        PayLinkPaymentsService,
        { provide: ConfigService, useValue: { get: (k: string) => config[k] } },
        {
          provide: MerchantsService,
          useValue: {
            getContext: async () => ({
              merchant: await merchantModel.findById(merchant._id),
              staff: { _id: new Types.ObjectId(STAFF_ID), role: 'owner' },
            }),
          },
        },
        { provide: MerchantActivityService, useValue: {} },
        { provide: EventEmitter2, useValue: { emit: jest.fn() } },
        {
          provide: PricingService,
          useValue: { current: () => ({ version: 1, schedule: LINK_SCHEDULE }) },
        },
        { provide: MerchantNotificationsService, useValue: { notify: jest.fn() } },
        {
          provide: SafeHavenService,
          useValue: {
            transfers: () => transfers,
            accounts: () => accounts,
            virtualAccounts: () => virtualAccounts,
          },
        },
      ],
    }).compile();

    service = moduleRef.get(PayLinkPaymentsService);
    share = moduleRef.get(PurposeShareService);
    merchantModel = moduleRef.get(getModelToken(Merchant.name));
    purposeModel = moduleRef.get(getModelToken(Purpose.name));
    donationModel = moduleRef.get(getModelToken(Donation.name));
    paymentModel = moduleRef.get(getModelToken(PayLinkPayment.name));
    settingModel = moduleRef.get(getModelToken(Setting.name));
    // Records the revenue cutoff, as start-up does.
    await moduleRef.init();
    await Promise.all(
      [merchantModel, purposeModel, donationModel, paymentModel].map((m) =>
        (m as Model<unknown>).init(),
      ),
    );
  });

  afterAll(async () => {
    await moduleRef?.close();
    await mongod?.stop();
  });

  beforeEach(async () => {
    jest.clearAllMocks();
    statement.length = 0;
    received.clear();
    nextAccount = 0;
    config.PAY_LINK_VIRTUAL_ACCOUNTS_ENABLED = 'true';
    config.SAFEHAVEN_COLLECTION_ACCOUNT = COLLECTION_ACCOUNT;
    // Set only by the revenue tests: without it BridgePay's part stays put.
    config.SAFEHAVEN_REVENUE_ACCOUNT = '';
    virtualAccounts.create.mockImplementation(
      (input: { externalReference: string; amount: number }) => {
        nextAccount += 1;
        return Promise.resolve({
          _id: `va-${nextAccount}`,
          accountNumber: `601234000${nextAccount}`,
          accountName: 'BridgePay Checkout',
          amount: input.amount,
          expiryDate: new Date(Date.now() + 30 * 60_000).toISOString(),
          status: 'Active',
        });
      },
    );
    virtualAccounts.transaction.mockImplementation((id: string) =>
      received.has(id)
        ? Promise.resolve(received.get(id))
        : Promise.reject(new BadRequestException('No transaction found.')),
    );
    virtualAccounts.remove.mockResolvedValue(undefined);
    transfers.nameEnquiry.mockResolvedValue({
      sessionId: 'sess-ne',
      accountName: 'BridgePay / PROVAREX INNOVATIONS',
    });
    transfers.transfer.mockImplementation(completeForward);
    transfers.getStatus.mockReset();
    await Promise.all(
      [merchantModel, purposeModel, donationModel, paymentModel].map((m) =>
        (m as Model<unknown>).deleteMany({}),
      ),
    );
    await moduleRef
      .get<Model<unknown>>(getModelToken(MerchantPendingCredit.name))
      .deleteMany({});

    merchant = await merchantModel.create({
      name: 'Provarex Innovation',
      type: OrganisationType.BUSINESS,
      type_detail: 'Technology',
      registration_number: 'RC123456',
      address: { state: 'Lagos', lga: 'Ikeja', city: 'Ikeja', street: '1 Allen' },
      email: 'hi@example.test',
      phone: { phone_country_code: '+234', phone_number: '8100000000' },
      status: MerchantStatus.ACTIVE,
      owner_id: STAFF_ID,
      safehaven_id: 'sh-acct-1',
      account_number: BUSINESS_ACCOUNT,
    });
    const merchantId = merchant._id.toString();
    general = await purposeModel.create({
      merchant_id: merchantId,
      name: 'General',
      icon: 'chart',
      color: 'purple',
      is_default: true,
    });
    operations = await purposeModel.create({
      merchant_id: merchantId,
      name: 'Operations',
      icon: 'building',
      color: 'gold',
    });
    const link = await share.link(STAFF_ID, operations._id.toString());
    token = link.url.split('/').pop() as string;
  });

  it('tells the page whether an account number can be made for a payment', async () => {
    expect((await share.publicLink(token)).instant_account).toBe(true);
    config.PAY_LINK_VIRTUAL_ACCOUNTS_ENABLED = 'false';
    expect((await share.publicLink(token)).instant_account).toBe(false);
    config.PAY_LINK_VIRTUAL_ACCOUNTS_ENABLED = 'true';
    config.SAFEHAVEN_COLLECTION_ACCOUNT = '';
    expect((await share.publicLink(token)).instant_account).toBe(false);
  });

  it('makes an account number for the amount, settling into the collection account', async () => {
    const payment = await service.create(token, 500_000);

    expect(payment).toMatchObject({
      reference: expect.stringMatching(/^BPL-/),
      status: 'awaiting',
      amount_kobo: 500_000,
      fee_kobo: FEE,
      bank_fee_kobo: BANK_FEE,
      service_fee_kobo: 8_500,
      total_kobo: 500_000 + FEE,
      account: {
        number: '6012340001',
        name: 'BridgePay Checkout',
        bank: 'Safe Haven MFB',
      },
    });
    expect(virtualAccounts.create).toHaveBeenCalledWith(
      expect.objectContaining({
        amountControl: 'Fixed',
        // What the payer transfers: ₦5,000 and the ₦112 fee (₦27 bank estimate + ₦85).
        amount: (500_000 + FEE) / 100,
        validFor: 1_800,
        settlementAccount: { bankCode: '090286', accountNumber: COLLECTION_ACCOUNT },
        externalReference: payment.reference,
      }),
    );
    expect(await record(payment.reference)).toMatchObject({
      merchant_id: merchant._id.toString(),
      purpose_id: operations._id.toString(),
      status: PayLinkPaymentStatus.AWAITING,
      amount_kobo: 500_000,
      payer_fee_kobo: FEE,
    });
  });

  it('refuses an amount a link can’t take, and when the feature is off', async () => {
    await expect(service.create(token, 0)).rejects.toThrow(/least/);
    await expect(service.create(token, 10_050)).rejects.toThrow(/whole number/);
    await expect(service.create('A'.repeat(22), 500_000)).rejects.toThrow(
      'This payment link is not available',
    );
    config.PAY_LINK_VIRTUAL_ACCOUNTS_ENABLED = 'false';
    await expect(service.create(token, 500_000)).rejects.toThrow(/isn’t available/);
    expect(virtualAccounts.create).not.toHaveBeenCalled();
  });

  it('records a failure and sends the payer to the plain details when SafeHaven gives no account', async () => {
    virtualAccounts.create.mockRejectedValueOnce(new Error('socket hang up'));

    await expect(service.create(token, 500_000)).rejects.toThrow(
      /couldn’t get an account number/,
    );
    expect(await paymentModel.find({}).lean()).toEqual([
      expect.objectContaining({ status: PayLinkPaymentStatus.FAILED }),
    ]);
  });

  it('keeps showing "awaiting" until SafeHaven has the money, whatever a webhook says', async () => {
    const payment = await service.create(token, 500_000);
    const vaId = await vaOf(payment.reference);

    // A forged or early webhook: SafeHaven shows nothing, so nothing moves.
    expect(await service.handleWebhook({ virtualAccountId: vaId })).toBe(true);

    expect((await service.status(token, payment.reference)).status).toBe('awaiting');
    expect(transfers.transfer).not.toHaveBeenCalled();
    expect(await balanceOf(operations._id)).toBe(0);
  });

  it('is not ours when the webhook names an account we never made', async () => {
    expect(await service.handleWebhook({ virtualAccountId: 'va-unknown' })).toBe(false);
    expect(await service.handleWebhook({})).toBe(false);
  });

  it('on payment: sends the amount on in full, books it to the link’s pocket, keeps BridgePay’s part, and closes the account', async () => {
    const payment = await service.create(token, 500_000);
    const vaId = await vaOf(payment.reference);
    pay(payment, vaId);

    await service.handleWebhook({ virtualAccountId: vaId });

    // ₦5,085 paid, SafeHaven kept ₦5: ₦5,000 goes on to the business and
    // ₦80 is BridgePay's.
    expect(transfers.transfer).toHaveBeenCalledTimes(1);
    expect(transfers.transfer).toHaveBeenCalledWith(
      expect.objectContaining({
        debitAccountNumber: COLLECTION_ACCOUNT,
        beneficiaryAccountNumber: BUSINESS_ACCOUNT,
        amount: 5_000,
        paymentReference: expect.stringMatching(/^BPL-FWD-/),
      }),
    );
    expect(await balanceOf(operations._id)).toBe(500_000);
    expect(await balanceOf(general._id)).toBe(0);
    const [donation] = await donationModel.find({}).lean();
    expect(donation).toMatchObject({
      purpose_id: operations._id.toString(),
      amount_kobo: 500_000,
      fee_kobo: 0,
      net_kobo: 500_000,
      donor_name: 'ADA O.',
      narration: 'school fees',
      provider_reference: 'SH:line-1',
    });
    expect(donation.fee_breakdown).toMatchObject({
      bank_fee_kobo: 0,
      bridgepay_fee_kobo: 0,
    });
    expect(await record(payment.reference)).toMatchObject({
      status: PayLinkPaymentStatus.COMPLETED,
      received_kobo: 500_000 + FEE,
      charge_kobo: CHARGE,
      forward_kobo: 500_000,
      bridgepay_kobo: FEE - CHARGE,
      session_id: 'sess-in-va-1',
    });
    expect(virtualAccounts.remove).toHaveBeenCalledWith(vaId);
    expect((await service.status(token, payment.reference)).status).toBe('received');
  });

  it('still settles a payment started before the fee: what arrived less the charge, booked as before', async () => {
    const payment = await service.create(token, 500_000);
    const vaId = await vaOf(payment.reference);
    await paymentModel.updateOne(
      { reference: payment.reference },
      { $set: { payer_fee_kobo: 0 } },
    );
    pay(payment, vaId, { amount: 5_000 });

    await service.handleWebhook({ virtualAccountId: vaId });

    expect(await record(payment.reference)).toMatchObject({
      status: PayLinkPaymentStatus.COMPLETED,
      forward_kobo: 500_000 - CHARGE,
      bridgepay_kobo: 0,
    });
    const [donation] = await donationModel.find({}).lean();
    expect(donation).toMatchObject({
      amount_kobo: 500_000,
      fee_kobo: CHARGE,
      net_kobo: 500_000 - CHARGE,
    });
    expect(await balanceOf(operations._id)).toBe(500_000 - CHARGE);
    expect(await service.adminList({})).toMatchObject({
      earned_kobo: 0,
      earned_count: 0,
    });
  });

  it('counts BridgePay’s fees from links for the admin', async () => {
    for (const _ of [1, 2]) {
      const payment = await service.create(token, 500_000);
      const vaId = await vaOf(payment.reference);
      pay(payment, vaId);
      await service.handleWebhook({ virtualAccountId: vaId });
    }

    const overview = await service.adminList({});

    expect(overview).toMatchObject({
      collected_kobo: 2 * 500_000,
      collected_count: 2,
      earned_kobo: 2 * (FEE - CHARGE),
      earned_count: 2,
      held_kobo: 0,
    });
    expect(overview.payments[0]).toMatchObject({
      payer_fee_kobo: FEE,
      bridgepay_kobo: FEE - CHARGE,
      forward_kobo: 500_000,
    });
  });

  describe('BridgePay’s part, to the revenue account', () => {
    beforeEach(() => {
      config.SAFEHAVEN_REVENUE_ACCOUNT = REVENUE_ACCOUNT;
      // The forward lands on the business's statement; the revenue move
      // just completes.
      transfers.transfer.mockImplementation(
        (payload: { beneficiaryAccountNumber: string; amount: number; paymentReference: string; narration: string }) =>
          payload.beneficiaryAccountNumber === REVENUE_ACCOUNT
            ? Promise.resolve({ status: 'Completed', sessionId: `sess-${payload.paymentReference}` })
            : completeForward(payload),
      );
    });
    const revenueCalls = () =>
      (transfers.transfer.mock.calls as [{ beneficiaryAccountNumber: string }][])
        .map(([c]) => c)
        .filter((c) => c.beneficiaryAccountNumber === REVENUE_ACCOUNT);
    const paid = async () => {
      const payment = await service.create(token, 500_000);
      const vaId = await vaOf(payment.reference);
      pay(payment, vaId);
      await service.handleWebhook({ virtualAccountId: vaId });
      return payment;
    };

    it('moves it from the collection account as soon as the organisation is paid, recorded first', async () => {
      const payment = await paid();

      expect(revenueCalls()).toEqual([
        expect.objectContaining({
          debitAccountNumber: COLLECTION_ACCOUNT,
          beneficiaryAccountNumber: REVENUE_ACCOUNT,
          amount: (FEE - CHARGE) / 100,
          narration: `BridgePay fee for ${payment.reference}`,
          paymentReference: expect.stringMatching(/^BPL-REV-/),
        }),
      ]);
      const after = await record(payment.reference);
      expect(after).toMatchObject({
        status: PayLinkPaymentStatus.COMPLETED,
        revenue_status: PayLinkRevenueStatus.COMPLETED,
        revenue_attempts: 1,
      });
      expect(after.revenue_reference).toMatch(/^BPL-REV-/);
      expect(after.revenue_swept_at).toBeInstanceOf(Date);

      // Once only, however often the run comes round.
      await service.runDue();
      await service.runDue();
      expect(revenueCalls()).toHaveLength(1);
    });

    it('moves nothing without a revenue account, then catches up once one is set', async () => {
      config.SAFEHAVEN_REVENUE_ACCOUNT = '';
      const payment = await paid();
      expect(revenueCalls()).toHaveLength(0);
      expect((await record(payment.reference)).revenue_status).toBeNull();

      config.SAFEHAVEN_REVENUE_ACCOUNT = REVENUE_ACCOUNT;
      await service.runDue();
      expect(revenueCalls()).toHaveLength(1);
      expect((await record(payment.reference)).revenue_status).toBe(
        PayLinkRevenueStatus.COMPLETED,
      );
    });

    /** As a payment from before revenue moves existed looks. */
    const fromBeforeRevenueMoves = async (reference: string) => {
      await paymentModel.updateOne(
        { reference },
        {
          $set: { forwarded_at: new Date('2020-01-01T00:00:00Z') },
          $unset: {
            revenue_status: '',
            revenue_reference: '',
            revenue_attempts: '',
            revenue_next_at: '',
            revenue_swept_at: '',
            previous_revenue_references: '',
          },
        },
      );
    };

    it('leaves payments forwarded before the cutoff alone (their fee may have been moved by hand)', async () => {
      const payment = await paid();
      await fromBeforeRevenueMoves(payment.reference);
      transfers.transfer.mockClear();

      await service.runDue();

      expect(revenueCalls()).toHaveLength(0);
      expect((await record(payment.reference)).revenue_status).toBeUndefined();
      // Recorded once, at start-up.
      const setting = await settingModel.findOne({ key: PAY_LINK_REVENUE_FROM_KEY });
      expect(new Date(String(setting!.value.from)).getTime()).toBeLessThanOrEqual(Date.now());
    });

    it('catches older payments up when the cutoff is set earlier on purpose', async () => {
      const payment = await paid();
      await fromBeforeRevenueMoves(payment.reference);
      transfers.transfer.mockClear();
      const setting = await settingModel.findOne({ key: PAY_LINK_REVENUE_FROM_KEY });
      const kept = setting!.value.from as string;
      await settingModel.updateOne(
        { key: PAY_LINK_REVENUE_FROM_KEY },
        { $set: { value: { from: '2019-01-01T00:00:00.000Z' } } },
      );
      try {
        await service.runDue();
      } finally {
        await settingModel.updateOne(
          { key: PAY_LINK_REVENUE_FROM_KEY },
          { $set: { value: { from: kept } } },
        );
      }

      expect(revenueCalls()).toHaveLength(1);
      expect((await record(payment.reference)).revenue_status).toBe(
        PayLinkRevenueStatus.COMPLETED,
      );
    });

    it('retries a refusal later under a new reference', async () => {
      transfers.transfer.mockImplementation(
        (payload: { beneficiaryAccountNumber: string; amount: number; paymentReference: string; narration: string }) =>
          payload.beneficiaryAccountNumber === REVENUE_ACCOUNT
            ? Promise.reject(new BadRequestException('Insufficient balance'))
            : completeForward(payload),
      );
      const payment = await paid();
      const refused = await record(payment.reference);
      expect(refused).toMatchObject({
        revenue_status: PayLinkRevenueStatus.FAILED,
        revenue_attempts: 1,
      });
      expect(refused.revenue_next_at!.getTime()).toBeGreaterThan(Date.now());

      // Not before it is due.
      await service.runDue();
      expect(revenueCalls()).toHaveLength(1);

      transfers.transfer.mockImplementation((payload: { paymentReference: string }) =>
        Promise.resolve({ status: 'Completed', sessionId: `sess-${payload.paymentReference}` }),
      );
      await service.runDue(new Date(Date.now() + 60 * 60_000));
      const after = await record(payment.reference);
      expect(after).toMatchObject({
        revenue_status: PayLinkRevenueStatus.COMPLETED,
        revenue_attempts: 2,
        previous_revenue_references: [refused.revenue_reference],
      });
      expect(after.revenue_reference).not.toBe(refused.revenue_reference);
    });

    it('never re-sends a move that got no answer: asks SafeHaven, then finishes', async () => {
      transfers.transfer.mockImplementation(
        (payload: { beneficiaryAccountNumber: string; amount: number; paymentReference: string; narration: string }) =>
          payload.beneficiaryAccountNumber === REVENUE_ACCOUNT
            ? Promise.reject(new Error('socket hang up'))
            : completeForward(payload),
      );
      const payment = await paid();
      expect((await record(payment.reference)).revenue_status).toBe(
        PayLinkRevenueStatus.SENDING,
      );

      transfers.getStatus.mockResolvedValue({ status: 'Completed' });
      await service.runDue(new Date(Date.now() + 5 * 60_000));

      expect(revenueCalls()).toHaveLength(1);
      expect((await record(payment.reference)).revenue_status).toBe(
        PayLinkRevenueStatus.COMPLETED,
      );
    });

    it('moves nothing for a payment that earned BridgePay nothing', async () => {
      const payment = await service.create(token, 500_000);
      const vaId = await vaOf(payment.reference);
      await paymentModel.updateOne(
        { reference: payment.reference },
        { $set: { payer_fee_kobo: 0 } },
      );
      pay(payment, vaId, { amount: 5_000 });
      await service.handleWebhook({ virtualAccountId: vaId });
      await service.runDue();

      expect(revenueCalls()).toHaveLength(0);
      expect((await record(payment.reference)).status).toBe(
        PayLinkPaymentStatus.COMPLETED,
      );
    });
  });

  it('notices a payment from the waiting page alone, with no webhook', async () => {
    const payment = await service.create(token, 500_000);
    pay(payment, await vaOf(payment.reference));

    const seen = await service.status(token, payment.reference);

    expect(seen.status).toBe('received');
    expect(await balanceOf(operations._id)).toBe(500_000);
  });

  it('notices a payment from the scheduled run alone', async () => {
    const payment = await service.create(token, 500_000);
    pay(payment, await vaOf(payment.reference));

    await service.runDue();

    expect(await balanceOf(operations._id)).toBe(500_000);
  });

  it('moves and books the money once, however many times it is told', async () => {
    const payment = await service.create(token, 500_000);
    const vaId = await vaOf(payment.reference);
    pay(payment, vaId);

    await Promise.all([
      service.handleWebhook({ virtualAccountId: vaId }),
      service.handleWebhook({ virtualAccountId: vaId }),
      service.status(token, payment.reference),
    ]);
    await service.handleWebhook({ accountNumber: '6012340001' });
    await service.runDue();
    await service.runDue();

    expect(transfers.transfer).toHaveBeenCalledTimes(1);
    expect(await donationModel.countDocuments({})).toBe(1);
    expect(await balanceOf(operations._id)).toBe(500_000);
  });

  it('books it once even when SafeHaven’s own credit webhook for the forward arrives too', async () => {
    const payment = await service.create(token, 500_000);
    const vaId = await vaOf(payment.reference);
    pay(payment, vaId);
    await service.handleWebhook({ virtualAccountId: vaId });
    const { forward_reference } = await record(payment.reference);

    // The business account's credit, announced by SafeHaven under its own ids.
    await moduleRef.get(DonationsService).handleCreditWebhook({
      safehavenAccountId: 'sh-acct-1',
      amountNaira: 4_995,
      reference: 'sess-fwd-1',
      sessionId: 'sess-fwd-1',
      payerName: 'BRIDGEPAY',
      narration: forward_reference,
    });

    expect(await donationModel.countDocuments({})).toBe(1);
    expect(await balanceOf(operations._id)).toBe(500_000);
  });

  it('does not pass on a payment made for another of our accounts', async () => {
    const payment = await service.create(token, 500_000);
    const vaId = await vaOf(payment.reference);
    // SafeHaven's record names a different reference: not this payment's money.
    pay({ reference: 'BPL-SOMEONE-ELSE' }, vaId);

    await service.handleWebhook({ virtualAccountId: vaId });

    expect(transfers.transfer).not.toHaveBeenCalled();
    expect((await record(payment.reference)).status).toBe(
      PayLinkPaymentStatus.AWAITING,
    );
  });

  it('retries a refused forward later under a new reference, without losing the payment', async () => {
    const payment = await service.create(token, 500_000);
    const vaId = await vaOf(payment.reference);
    pay(payment, vaId);
    transfers.transfer.mockRejectedValueOnce(
      new BadRequestException('Insufficient funds'),
    );

    await service.handleWebhook({ virtualAccountId: vaId });

    const held = await record(payment.reference);
    expect(held).toMatchObject({
      status: PayLinkPaymentStatus.RECEIVED,
      forward_attempts: 1,
      failure_reason: 'Insufficient funds',
    });
    expect(held.next_forward_at!.getTime()).toBeGreaterThan(Date.now());
    expect(await balanceOf(operations._id)).toBe(0);
    // The payer already sees their money as received.
    expect((await service.status(token, payment.reference)).status).toBe('received');

    // Not before its time.
    await service.runDue();
    expect(transfers.transfer).toHaveBeenCalledTimes(1);

    await service.runDue(new Date(Date.now() + 10 * 60_000));
    // runDue's clock only picks what is due; the claim itself uses real time.
    await paymentModel.updateOne(
      { reference: payment.reference },
      { $set: { next_forward_at: new Date(Date.now() - 1_000) } },
    );
    await service.runDue();

    expect(transfers.transfer).toHaveBeenCalledTimes(2);
    const done = await record(payment.reference);
    expect(done.status).toBe(PayLinkPaymentStatus.COMPLETED);
    expect(done.previous_forward_references).toEqual([held.forward_reference]);
    expect(done.forward_reference).not.toBe(held.forward_reference);
    expect(await balanceOf(operations._id)).toBe(500_000);
  });

  it('never re-sends a forward that got no answer: asks SafeHaven, then finishes', async () => {
    const payment = await service.create(token, 500_000);
    const vaId = await vaOf(payment.reference);
    pay(payment, vaId);
    // The request went out and the connection dropped: it may have been paid.
    transfers.transfer.mockImplementationOnce(
      async (payload: Parameters<typeof completeForward>[0]) => {
        await completeForward(payload);
        throw new Error('socket hang up');
      },
    );

    await service.handleWebhook({ virtualAccountId: vaId });

    expect((await record(payment.reference)).status).toBe(
      PayLinkPaymentStatus.FORWARDING,
    );
    // Too soon to ask.
    await service.runDue();
    expect(transfers.getStatus).not.toHaveBeenCalled();

    transfers.getStatus.mockResolvedValue({ status: 'Completed' });
    await service.runDue(new Date(Date.now() + 5 * 60_000));

    expect(transfers.transfer).toHaveBeenCalledTimes(1);
    expect(transfers.getStatus).toHaveBeenCalledWith({
      paymentReference: (await record(payment.reference)).forward_reference,
    });
    expect((await record(payment.reference)).status).toBe(
      PayLinkPaymentStatus.COMPLETED,
    );
    expect(await balanceOf(operations._id)).toBe(500_000);
  });

  it('hands a forward with no answer for 24 hours to a person, money still held', async () => {
    const payment = await service.create(token, 500_000);
    const vaId = await vaOf(payment.reference);
    pay(payment, vaId);
    transfers.transfer.mockRejectedValueOnce(new Error('socket hang up'));
    transfers.getStatus.mockRejectedValue(
      new BadRequestException('Unable to locate record'),
    );

    await service.handleWebhook({ virtualAccountId: vaId });
    await service.runDue(new Date(Date.now() + 25 * 60 * 60_000));

    expect(await record(payment.reference)).toMatchObject({
      status: PayLinkPaymentStatus.NEEDS_REVIEW,
      failure_reason: expect.stringMatching(/24 hours/),
    });
    expect(transfers.transfer).toHaveBeenCalledTimes(1);
    const overview = await service.adminList({ status: 'needs_review' });
    expect(overview).toMatchObject({
      held_kobo: 500_000,
      held_count: 1,
      // Not collected until it is in the business's account.
      collected_kobo: 0,
      collected_count: 0,
      // Earned, though the business hasn't been paid yet.
      earned_kobo: FEE - CHARGE,
      earned_count: 1,
      needs_review_count: 1,
    });
    expect(overview.payments[0]).toMatchObject({
      reference: payment.reference,
      merchant_name: 'Provarex Innovation',
      payer_name: 'ADA OKORO',
    });
  });

  describe('a person resolving a payment in review', () => {
    const ADMIN = 'admin-1';

    /** A payment whose forward got no answer for a day. */
    const stuckWithNoAnswer = async () => {
      const payment = await service.create(token, 500_000);
      const vaId = await vaOf(payment.reference);
      pay(payment, vaId);
      transfers.transfer.mockRejectedValueOnce(new Error('socket hang up'));
      transfers.getStatus.mockRejectedValue(
        new BadRequestException('Unable to locate record'),
      );
      await service.handleWebhook({ virtualAccountId: vaId });
      await service.runDue(new Date(Date.now() + 25 * 60 * 60_000));
      const held = await record(payment.reference);
      expect(held.status).toBe(PayLinkPaymentStatus.NEEDS_REVIEW);
      return { ...held, id: String((held as unknown as { _id: unknown })._id) };
    };

    /** A payment the bank refused outright, as many times as we try. */
    const stuckRefused = async () => {
      const payment = await service.create(token, 500_000);
      const vaId = await vaOf(payment.reference);
      pay(payment, vaId);
      transfers.transfer.mockRejectedValue(
        new BadRequestException('Insufficient funds'),
      );
      await service.handleWebhook({ virtualAccountId: vaId });
      for (let i = 0; i < 6; i += 1) {
        await paymentModel.updateOne(
          { reference: payment.reference },
          { $set: { next_forward_at: null } },
        );
        await service.runDue();
      }
      const held = await record(payment.reference);
      expect(held.status).toBe(PayLinkPaymentStatus.NEEDS_REVIEW);
      return { ...held, id: String((held as unknown as { _id: unknown })._id) };
    };

    it('finishes and books it, sending nothing, when SafeHaven shows the last attempt went through', async () => {
      const held = await stuckWithNoAnswer();
      // It had been paid all along: the money is on the business's statement.
      await completeForward({
        amount: 500_000 / 100,
        paymentReference: held.forward_reference!,
        narration: held.forward_reference!,
      });
      transfers.getStatus.mockResolvedValue({ status: 'Completed' });

      const result = await service.adminRetry(held.id, ADMIN);

      expect(result).toMatchObject({ outcome: 'already_sent' });
      expect(transfers.transfer).toHaveBeenCalledTimes(1);
      const done = await record(held.reference);
      expect(done.status).toBe(PayLinkPaymentStatus.COMPLETED);
      expect(done.review_actions).toMatchObject([
        { by: ADMIN, action: 'found_sent' },
      ]);
      expect(await balanceOf(operations._id)).toBe(500_000);
    });

    it('will not send again on a guess: no final answer needs the admin to confirm it is not on the statement', async () => {
      const held = await stuckWithNoAnswer();

      await expect(service.adminRetry(held.id, ADMIN)).rejects.toThrow(
        /could pay the business twice/,
      );
      expect(transfers.transfer).toHaveBeenCalledTimes(1);
      expect((await record(held.reference)).status).toBe(
        PayLinkPaymentStatus.NEEDS_REVIEW,
      );

      const result = await service.adminRetry(held.id, ADMIN, {
        confirmNotSent: true,
        note: 'Checked with Tolu',
      });

      expect(result).toMatchObject({ outcome: 'sent_again', status: 'completed' });
      expect(transfers.transfer).toHaveBeenCalledTimes(2);
      const done = await record(held.reference);
      expect(done.forward_reference).not.toBe(held.forward_reference);
      expect(done.previous_forward_references).toEqual([held.forward_reference]);
      expect(done.review_actions[0]).toMatchObject({
        by: ADMIN,
        action: 'sent_again',
        note: expect.stringMatching(/not on the collection account.*Checked with Tolu/),
      });
      expect(await balanceOf(operations._id)).toBe(500_000);
    });

    it('sends again without asking when the bank refused every attempt outright', async () => {
      const held = await stuckRefused();
      expect(held.forward_unsent).toBe(true);
      expect(
        (await service.adminList({ status: 'needs_review' })).payments[0],
      ).toMatchObject({ resend_safe: true });
      const before = transfers.transfer.mock.calls.length;
      // The collection account has been topped up.
      transfers.transfer.mockImplementation(completeForward);

      const result = await service.adminRetry(held.id, ADMIN);

      expect(result).toMatchObject({ outcome: 'sent_again', status: 'completed' });
      expect(transfers.getStatus).not.toHaveBeenCalled();
      expect(transfers.transfer).toHaveBeenCalledTimes(before + 1);
      expect(await balanceOf(operations._id)).toBe(500_000);
    });

    it('says so when sending again is refused too, and keeps trying by itself', async () => {
      const held = await stuckRefused();

      const result = await service.adminRetry(held.id, ADMIN);

      expect(result).toMatchObject({
        outcome: 'sent_again',
        status: PayLinkPaymentStatus.RECEIVED,
        failure_reason: 'Insufficient funds',
      });
      expect((await record(held.reference)).forward_attempts).toBe(1);
    });

    it('closes one paid by hand with how it was paid, moving and booking nothing', async () => {
      const held = await stuckWithNoAnswer();

      const result = await service.adminSettleByHand(
        held.id,
        ADMIN,
        'Sent from the dashboard, session 090286261203123456',
      );

      expect(result).toMatchObject({ outcome: 'settled_by_hand' });
      expect(transfers.transfer).toHaveBeenCalledTimes(1);
      const done = await record(held.reference);
      expect(done).toMatchObject({
        status: PayLinkPaymentStatus.COMPLETED,
        settled_by_hand: true,
      });
      expect(done.booked_at).not.toBeNull();
      expect(done.review_actions).toMatchObject([
        { by: ADMIN, action: 'settled_by_hand', note: expect.stringMatching(/090286261203123456/) },
      ]);
      // Later runs leave it alone.
      await service.runDue();
      expect(await balanceOf(operations._id)).toBe(0);
      const overview = await service.adminList({});
      expect(overview).toMatchObject({ held_kobo: 0, needs_review_count: 0 });
      expect(overview.payments[0]).toMatchObject({ settled_by_hand: true });
    });

    it('acts only on a payment that is in review, and only once', async () => {
      const payment = await service.create(token, 500_000);
      const fresh = await paymentModel.findOne({ reference: payment.reference });

      await expect(service.adminRetry(String(fresh!._id), ADMIN)).rejects.toThrow(
        /not waiting for a person/,
      );
      await expect(
        service.adminSettleByHand(String(fresh!._id), ADMIN, 'paid by hand 123'),
      ).rejects.toThrow(/not waiting for a person/);
      await expect(service.adminRetry('not-an-id', ADMIN)).rejects.toThrow(
        /not found/i,
      );

      const held = await stuckWithNoAnswer();
      await service.adminSettleByHand(held.id, ADMIN, 'paid by hand, session 1');
      await expect(
        service.adminRetry(held.id, ADMIN, { confirmNotSent: true }),
      ).rejects.toThrow(/not waiting for a person/);
      expect(transfers.transfer).toHaveBeenCalledTimes(1);
    });
  });

  it('expires an unpaid account, and still honours a payment that landed in its last seconds', async () => {
    const unpaid = await service.create(token, 500_000);
    const late = await service.create(token, 200_000);
    const lateVa = await vaOf(late.reference);
    await paymentModel.updateMany(
      {},
      { $set: { expires_at: new Date(Date.now() - 10 * 60_000) } },
    );

    await service.runDue();

    expect((await service.status(token, unpaid.reference)).status).toBe('expired');
    expect((await record(late.reference)).status).toBe(PayLinkPaymentStatus.EXPIRED);

    // ₦2,000 and its ₦34 fee.
    pay(late, lateVa, { amount: 2_034 });
    await service.handleWebhook({ virtualAccountId: lateVa });

    expect((await record(late.reference)).status).toBe(PayLinkPaymentStatus.COMPLETED);
    expect(await balanceOf(operations._id)).toBe(200_000);
  });

  it('only shows a payment through the link it was made on', async () => {
    const payment = await service.create(token, 500_000);
    const other = await share.link(STAFF_ID, general._id.toString());

    await expect(
      service.status(other.url.split('/').pop() as string, payment.reference),
    ).rejects.toThrow('Payment not found');
    await expect(service.status(token, 'BPL-nope')).rejects.toThrow(
      'Payment not found',
    );
  });
});
