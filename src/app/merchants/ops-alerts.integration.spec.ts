/**
 * Operations alerts against a real (in-memory) MongoDB: which items are
 * open, that each is announced once, and that a failed email is retried.
 */
import { Test, TestingModule } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { MongooseModule, getModelToken } from '@nestjs/mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { Model, Types } from 'mongoose';
import { MailService } from '../modules/mail/mail.service';
import {
  Merchant,
  MerchantSchema,
  MerchantStatus,
} from './schemas/merchant.schema';
import {
  Withdrawal,
  WithdrawalSchema,
  WithdrawalStatus,
} from './schemas/withdrawal.schema';
import {
  MerchantPendingCredit,
  MerchantPendingCreditSchema,
  PendingCreditStatus,
} from './schemas/merchant-pending-credit.schema';
import {
  FeeSweepStatus,
  MerchantFeeSweep,
  MerchantFeeSweepSchema,
} from './schemas/merchant-fee-sweep.schema';
import { Donation, DonationSchema } from './schemas/donation.schema';
import {
  MerchantOpsAlert,
  MerchantOpsAlertSchema,
} from './schemas/merchant-ops-alert.schema';
import { MerchantOpsAlertsService } from './services/merchant-ops-alerts.service';
import {
  ConsumerFeeSweep,
  ConsumerFeeSweepSchema,
} from '../transfers/schemas/consumer-fee-sweep.schema';
import {
  SavingsPenaltySweep,
  SavingsPenaltySweepSchema,
} from '../savings/schemas/savings-penalty-sweep.schema';
import { OpsAlertKind } from './ops-alerts';
import {
  MerchantKycDocument,
  MerchantKycDocumentSchema,
} from './schemas/merchant-document.schema';
import { Wallet, WalletSchema } from '../wallets/schemas/wallet.schema';
import {
  Transaction,
  TransactionSchema,
} from '../transactions/schemas/transaction.schema';
import {
  ConsumerCreditStatus,
  ConsumerPendingCredit,
  ConsumerPendingCreditSchema,
} from '../webhooks/schemas/consumer-pending-credit.schema';

jest.setTimeout(60_000);

describe('MerchantOpsAlertsService (integration)', () => {
  let mongod: MongoMemoryServer;
  let moduleRef: TestingModule;
  let service: MerchantOpsAlertsService;
  const models: Record<string, Model<unknown>> = {};
  const sendMail = jest.fn<Promise<unknown>, [Record<string, unknown>]>();
  const config: Record<string, string> = {
    NODE_ENV: 'production',
    MERCHANT_OPS_ALERT_EMAILS: 'ops@bridgepay.ng',
    ADMIN_APP_URL: 'https://admin.bridgepay.ng',
  };

  const merchantId = new Types.ObjectId();
  const pendingOrgId = new Types.ObjectId();
  const insert = (name: string, doc: Record<string, unknown>) =>
    models[name].collection.insertOne({
      created_at: new Date(),
      // Unique on withdrawals; unused elsewhere.
      idempotency_key: new Types.ObjectId().toString(),
      ...doc,
    });

  beforeAll(async () => {
    mongod = await MongoMemoryServer.create();
    moduleRef = await Test.createTestingModule({
      imports: [
        MongooseModule.forRoot(mongod.getUri('bridgepay_alerts_test')),
        MongooseModule.forFeature([
          { name: Merchant.name, schema: MerchantSchema },
          { name: Withdrawal.name, schema: WithdrawalSchema },
          {
            name: MerchantPendingCredit.name,
            schema: MerchantPendingCreditSchema,
          },
          { name: MerchantFeeSweep.name, schema: MerchantFeeSweepSchema },
          { name: Donation.name, schema: DonationSchema },
          { name: MerchantOpsAlert.name, schema: MerchantOpsAlertSchema },
          {
            name: MerchantKycDocument.name,
            schema: MerchantKycDocumentSchema,
          },
          {
            name: ConsumerPendingCredit.name,
            schema: ConsumerPendingCreditSchema,
          },
          { name: Wallet.name, schema: WalletSchema },
          { name: Transaction.name, schema: TransactionSchema },
          { name: ConsumerFeeSweep.name, schema: ConsumerFeeSweepSchema },
          { name: SavingsPenaltySweep.name, schema: SavingsPenaltySweepSchema },
        ]),
      ],
      providers: [
        MerchantOpsAlertsService,
        { provide: MailService, useValue: { sendMail } },
        { provide: ConfigService, useValue: { get: (k: string) => config[k] } },
      ],
    }).compile();
    service = moduleRef.get(MerchantOpsAlertsService);
    for (const name of [
      Merchant.name,
      Withdrawal.name,
      MerchantPendingCredit.name,
      MerchantFeeSweep.name,
      Donation.name,
      MerchantOpsAlert.name,
      ConsumerPendingCredit.name,
      Wallet.name,
      Transaction.name,
      ConsumerFeeSweep.name,
    ]) {
      models[name] = moduleRef.get(getModelToken(name));
    }
    await models[MerchantOpsAlert.name].syncIndexes();
  });

  afterAll(async () => {
    await moduleRef.close();
    await mongod.stop();
  });

  beforeEach(async () => {
    sendMail.mockReset().mockResolvedValue({});
    await Promise.all(
      Object.values(models).map((m) => m.collection.deleteMany({})),
    );
    await insert(Merchant.name, {
      _id: merchantId,
      name: 'Grace Chapel',
      registration_number: 'RC1',
      status: MerchantStatus.ACTIVE,
    });
    await insert(Merchant.name, {
      _id: pendingOrgId,
      name: 'Ada Stores',
      registration_number: 'RC2',
      status: MerchantStatus.PENDING_APPROVAL,
    });
    await insert(Withdrawal.name, {
      merchant_id: merchantId.toString(),
      status: WithdrawalStatus.NEEDS_REVIEW,
      amount_kobo: 500_000,
      reference: 'BPW-1',
      review_reason: 'No answer from SafeHaven',
      beneficiary: { account_name: 'ADA OKORO' },
    });
    await insert(Withdrawal.name, {
      merchant_id: merchantId.toString(),
      status: WithdrawalStatus.COMPLETED,
      amount_kobo: 100,
      reference: 'BPW-2',
    });
    await insert(MerchantPendingCredit.name, {
      merchant_id: merchantId.toString(),
      status: PendingCreditStatus.UNCONFIRMED,
      claimed_amount_kobo: 100_000,
      reference: 'REF-1',
    });
    await insert(MerchantFeeSweep.name, {
      merchant_id: merchantId.toString(),
      status: FeeSweepStatus.NEEDS_REVIEW,
      amount_kobo: 15_075,
      reference: 'BPS-1',
    });
    await insert(Donation.name, {
      merchant_id: merchantId.toString(),
      amount_kobo: 20_000,
      reference: 'GIFT-1',
      review_reason: 'Credit not confirmed',
    });
    await insert(Donation.name, {
      merchant_id: merchantId.toString(),
      amount_kobo: 20_000,
      reference: 'GIFT-2',
      review_reason: null,
    });
  });

  it('finds every kind of open item, and nothing settled', async () => {
    const open = await service.openItems();
    expect(open.totals).toEqual({
      [OpsAlertKind.TRANSFER_REVIEW]: 1,
      [OpsAlertKind.CREDIT_UNCONFIRMED]: 1,
      [OpsAlertKind.FEE_SWEEP_REVIEW]: 1,
      [OpsAlertKind.GIFT_REVIEW]: 1,
      [OpsAlertKind.ORGANISATION_PENDING]: 1,
      [OpsAlertKind.DOCUMENT_REVIEW]: 0,
      [OpsAlertKind.CLOSURE_REQUESTED]: 0,
      [OpsAlertKind.CONSUMER_CREDIT_UNCONFIRMED]: 0,
      [OpsAlertKind.WALLET_OVERDRAWN]: 0,
      [OpsAlertKind.CONSUMER_MONEY_HELD]: 0,
      [OpsAlertKind.CONSUMER_SWEEP_STUCK]: 0,
    });
    expect(
      open.items.find((i) => i.kind === OpsAlertKind.ORGANISATION_PENDING),
    ).toMatchObject({ merchant_id: pendingOrgId.toString() });
  });

  it('emails each item once', async () => {
    expect(await service.announceNew()).toEqual({ sent: 5 });
    expect(sendMail).toHaveBeenCalledTimes(1);
    const [mail] = sendMail.mock.calls[0];
    expect(mail).toMatchObject({
      to: ['ops@bridgepay.ng'],
      subject: 'BridgePay merchants: 5 new items need attention',
    });
    expect(mail.text).toContain(
      `- Grace Chapel: ₦5,000.00 to ADA OKORO (BPW-1): No answer from SafeHaven https://admin.bridgepay.ng/organisations/${merchantId.toString()}`,
    );
    expect(mail.text).toContain(
      '- Ada Stores: registered and waiting for approval',
    );

    // Nothing new: no email.
    expect(await service.announceNew()).toEqual({ sent: 0 });
    expect(sendMail).toHaveBeenCalledTimes(1);

    // A new transfer in review: only that one.
    await insert(Withdrawal.name, {
      merchant_id: merchantId.toString(),
      status: WithdrawalStatus.NEEDS_REVIEW,
      amount_kobo: 700_000,
      reference: 'BPW-3',
      beneficiary: { account_name: 'OBI EZE' },
    });
    expect(await service.announceNew()).toEqual({ sent: 1 });
    const [second] = sendMail.mock.calls[1];
    expect(second.subject).toBe(
      'BridgePay merchants: 1 new item needs attention',
    );
    expect(second.text).toContain('BPW-3');
    expect(second.text).not.toContain('BPW-1');
  });

  it('tries again next run when the email fails', async () => {
    sendMail.mockRejectedValueOnce(new Error('Resend is down'));
    await expect(service.announceNew()).rejects.toThrow('Resend is down');
    expect(await models[MerchantOpsAlert.name].countDocuments()).toBe(0);

    expect(await service.announceNew()).toEqual({ sent: 5 });
  });

  it('the morning summary lists everything still open, announced or not', async () => {
    await service.announceNew();
    sendMail.mockClear();

    expect(await service.morningSummary()).toEqual({ open: 5 });
    const [mail] = sendMail.mock.calls[0];
    expect(mail.subject).toBe(
      'BridgePay merchants: 5 items still need attention',
    );
  });

  it('sends no morning summary when nothing is open', async () => {
    await Promise.all(
      Object.values(models).map((m) => m.collection.deleteMany({})),
    );
    expect(await service.morningSummary()).toEqual({ open: 0 });
    expect(sendMail).not.toHaveBeenCalled();
  });

  it('only logs in development', async () => {
    config.NODE_ENV = 'development';
    try {
      expect(await service.announceNew()).toEqual({ sent: 5 });
      expect(sendMail).not.toHaveBeenCalled();
    } finally {
      config.NODE_ENV = 'production';
    }
  });
  it('alerts on customer credits SafeHaven never confirmed and on wallets below zero', async () => {
    const userId = new Types.ObjectId().toString();
    await insert(ConsumerPendingCredit.name, {
      user_id: userId,
      account_number: '0101010101',
      reference: 'FORGED-1-CREDIT',
      claimed_amount_kobo: 5_000_000,
      status: ConsumerCreditStatus.UNCONFIRMED,
      sender_name: 'ADA OBI',
    });
    await insert(ConsumerPendingCredit.name, {
      user_id: userId,
      reference: 'OK-1-CREDIT',
      claimed_amount_kobo: 100,
      status: ConsumerCreditStatus.CONFIRMED,
    });
    const debit = await insert(Transaction.name, {
      user_id: userId,
      reference: 'CHG-1',
      mode: 'DEBIT',
      meta: { overdrawn: true },
    });
    await insert(Wallet.name, { user_id: userId, balance: -4_250 });
    await insert(Wallet.name, { user_id: 'someone-else', balance: 100 });

    const open = await service.openItems();
    expect(open.totals[OpsAlertKind.CONSUMER_CREDIT_UNCONFIRMED]).toBe(1);
    expect(open.totals[OpsAlertKind.WALLET_OVERDRAWN]).toBe(1);
    expect(
      open.items.find((i) => i.kind === OpsAlertKind.WALLET_OVERDRAWN),
    ).toMatchObject({ ref_id: String(debit.insertedId) });

    await service.announceNew();
    const [mail] = sendMail.mock.calls[0];
    expect(mail.text).toContain(
      `- Customer 0101010101: ₦50,000.00 announced from ADA OBI (FORGED-1-CREDIT), not on SafeHaven’s statement https://admin.bridgepay.ng/users/${userId}`,
    );
    expect(mail.text).toContain(
      'available balance at ₦-42.50 after SafeHaven charge CHG-1',
    );
  });
  it('alerts on customer money held for a person and on fee sweeps SafeHaven never settled', async () => {
    const userId = new Types.ObjectId().toString();
    await models[Transaction.name].create({
      user_id: userId,
      amount: 500_000,
      currency_code: 'NGN',
      reference: 'BPT-DR-HELD-1',
      type: 'bank-transfer',
      mode: 'DEBIT',
      status: 'processing',
      meta: { needs_review: true, review_reason: 'No final status from SafeHaven within 24 hours', recipient_name: 'Ada' },
    });
    await models[ConsumerFeeSweep.name].create({
      user_id: userId,
      source_reference: 'BPT-DR-PAID-1',
      transaction_id: new Types.ObjectId().toString(),
      reference: 'BPT-SWP-1',
      amount_kobo: 500,
      status: 'failed',
      attempts: 6,
      next_attempt_at: null,
      failure_reason: 'Insufficient balance',
    });
    const open = await service.openItems();
    expect(open.totals[OpsAlertKind.CONSUMER_MONEY_HELD]).toBe(1);
    expect(open.totals[OpsAlertKind.CONSUMER_SWEEP_STUCK]).toBe(1);
    expect(open.items.find((i) => i.kind === OpsAlertKind.CONSUMER_MONEY_HELD)?.summary).toContain('BPT-DR-HELD-1');
  });
});
