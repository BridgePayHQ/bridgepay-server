import { Test, TestingModule } from '@nestjs/testing';
import { MongooseModule, getModelToken } from '@nestjs/mongoose';
import { ConfigService } from '@nestjs/config';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { Model, Types } from 'mongoose';
import { SafeHavenService } from '@common/http/safehaven/safehaven.service';
import { AdminMerchantsService } from './services/admin-merchants.service';
import { MerchantNotificationsService } from './services/merchant-notifications.service';
import { MerchantActivityService } from './services/merchant-activity.service';
import { Merchant, MerchantSchema } from './schemas/merchant.schema';
import { MerchantUser, MerchantUserSchema } from './schemas/merchant-user.schema';
import { Donation, DonationSchema, DonationSource } from './schemas/donation.schema';
import { Withdrawal, WithdrawalSchema, WithdrawalStatus } from './schemas/withdrawal.schema';
import { MerchantFeeSweep, MerchantFeeSweepSchema } from './schemas/merchant-fee-sweep.schema';
import {
  PayLinkPayment,
  PayLinkPaymentSchema,
  PayLinkPaymentStatus,
} from './schemas/pay-link-payment.schema';

/** Admin Transaction History, Business App tab: every organisation's money in and out. */
describe('AdminMerchantsService.platformTransactions (integration)', () => {
  let mongod: MongoMemoryServer;
  let moduleRef: TestingModule;
  let service: AdminMerchantsService;
  let merchants: Model<unknown>;
  let donations: Model<unknown>;
  let withdrawals: Model<unknown>;
  let payLinks: Model<unknown>;

  const orgA = new Types.ObjectId();
  const orgB = new Types.ObjectId();
  const at = (day: number) => new Date(Date.UTC(2026, 11, day, 10));

  beforeAll(async () => {
    mongod = await MongoMemoryServer.create();
    moduleRef = await Test.createTestingModule({
      imports: [
        MongooseModule.forRoot(mongod.getUri('bridgepay_test')),
        MongooseModule.forFeature([
          { name: Merchant.name, schema: MerchantSchema },
          { name: MerchantUser.name, schema: MerchantUserSchema },
          { name: Donation.name, schema: DonationSchema },
          { name: Withdrawal.name, schema: WithdrawalSchema },
          { name: MerchantFeeSweep.name, schema: MerchantFeeSweepSchema },
          { name: PayLinkPayment.name, schema: PayLinkPaymentSchema },
        ]),
      ],
      providers: [
        AdminMerchantsService,
        { provide: ConfigService, useValue: { get: () => undefined } },
        { provide: SafeHavenService, useValue: {} },
        { provide: MerchantNotificationsService, useValue: {} },
        { provide: MerchantActivityService, useValue: {} },
      ],
    }).compile();
    service = moduleRef.get(AdminMerchantsService);
    merchants = moduleRef.get(getModelToken(Merchant.name));
    donations = moduleRef.get(getModelToken(Donation.name));
    withdrawals = moduleRef.get(getModelToken(Withdrawal.name));
    payLinks = moduleRef.get(getModelToken(PayLinkPayment.name));

    // Raw inserts: only the fields the history reads.
    await merchants.collection.insertMany([
      { _id: orgA, name: 'Grace Chapel' },
      { _id: orgB, name: 'Hope Foundation' },
    ]);
    await donations.collection.insertMany([
      // A gift in the app, credited, BridgePay's part of the fee 1_000.
      {
        merchant_id: String(orgA), purpose_id: 'p1', donor_name: 'Ada O.', is_anonymous: false,
        amount_kobo: 100_000, fee_kobo: 1_000, net_kobo: 99_000, reference: 'BPD-1',
        source: DonationSource.APP, credited_at: at(2), created_at: at(2),
      },
      // A bank transfer in whose fee the bank took (BridgePay's part 0), anonymous.
      {
        merchant_id: String(orgB), purpose_id: 'p2', donor_name: 'Musa B.', is_anonymous: true,
        amount_kobo: 50_000, fee_kobo: 2_500, net_kobo: 47_500, reference: 'BPD-2',
        source: DonationSource.TRANSFER, payer_bank_code: '058',
        fee_breakdown: { charged_by_bank: true, bridgepay_fee_kobo: 0 },
        credited_at: at(5), created_at: at(5),
      },
      // Not credited yet: counted, but not in volume or revenue.
      {
        merchant_id: String(orgA), purpose_id: 'p1', donor_name: null, is_anonymous: false,
        amount_kobo: 30_000, fee_kobo: 0, net_kobo: 30_000, reference: 'BPD-3',
        source: DonationSource.TRANSFER, credited_at: null, created_at: at(9),
      },
    ]);
    await withdrawals.collection.insertMany([
      {
        merchant_id: String(orgA), purpose_id: 'p1', amount_kobo: 200_000, fee_kobo: 3_000,
        fee_breakdown: { bridgepay_fee_kobo: 2_000 }, total_debit_kobo: 203_000,
        status: WithdrawalStatus.COMPLETED, kind: 'transfer', reference: 'BPW-1',
        beneficiary: { bank_name: 'GTBank', account_name: 'ADA OKAFOR', account_number: '0123456789' },
        created_at: at(7),
      },
      {
        merchant_id: String(orgB), purpose_id: 'p2', amount_kobo: 10_000, fee_kobo: 2_000,
        total_debit_kobo: 12_000, status: WithdrawalStatus.FAILED, kind: 'settlement',
        reference: 'BPW-2', beneficiary: { bank_name: 'Access', account_name: 'HOPE FDN', account_number: '9876543210' },
        created_at: at(8),
      },
    ]);
    // A completed link payment: BridgePay's 500 is on the payment, not the gift.
    await payLinks.collection.insertOne({
      reference: 'BPL-1', status: PayLinkPaymentStatus.COMPLETED, bridgepay_kobo: 500, created_at: at(3),
    });
  });

  afterAll(async () => {
    await moduleRef?.close();
    await mongod?.stop();
  });

  it('lists money in and out across organisations, newest first, with totals', async () => {
    const res = await service.platformTransactions({ page: 1, limit: 10 });

    expect(res.transactions.map((t) => t.reference)).toEqual(['BPD-3', 'BPW-2', 'BPW-1', 'BPD-2', 'BPD-1']);
    expect(res.metrics).toEqual({
      totalVolumeProcessed: 3_500, // 1_000 + 500 + 2_000 naira that finished
      totalTransactions: 5,
      successfulTransactions: 3,
      balance: 0,
      revenueGenerated: 35, // 10 (gift) + 0 (bank took it) + 20 (transfer) + 5 (link)
    });
    expect(res.meta).toMatchObject({ totalDocs: 5, totalPages: 1, page: 1, hasNextPage: false });

    const out = res.transactions.find((t) => t.reference === 'BPW-1')!;
    expect(out).toMatchObject({
      direction: 'out',
      kind: 'transfer',
      counterparty: 'ADA OKAFOR',
      bank: 'GTBank',
      account_last4: '6789',
      status: 'completed',
      organisation: { id: String(orgA), name: 'Grace Chapel' },
    });
    expect(res.transactions.find((t) => t.reference === 'BPD-2')).toMatchObject({
      direction: 'in',
      kind: 'transfer_in',
      counterparty: 'Anonymous',
      bank: '058',
      status: 'credited',
      organisation: { name: 'Hope Foundation' },
    });
    expect(res.transactions.find((t) => t.reference === 'BPD-1')).toMatchObject({ kind: 'gift', bank: 'BridgePay' });
  });

  it('filters by direction and date, and pages', async () => {
    const out = await service.platformTransactions({ direction: 'out', page: 1, limit: 10 });
    expect(out.transactions.map((t) => t.reference)).toEqual(['BPW-2', 'BPW-1']);
    // Link revenue belongs to money in.
    expect(out.metrics.revenueGenerated).toBe(20);

    const early = await service.platformTransactions({ to: '2026-12-05', page: 1, limit: 10 });
    expect(early.transactions.map((t) => t.reference)).toEqual(['BPD-2', 'BPD-1']);

    const second = await service.platformTransactions({ page: 2, limit: 2 });
    expect(second.transactions.map((t) => t.reference)).toEqual(['BPW-1', 'BPD-2']);
    expect(second.meta).toMatchObject({ totalDocs: 5, totalPages: 3, hasPrevPage: true, hasNextPage: true });
  });
});
