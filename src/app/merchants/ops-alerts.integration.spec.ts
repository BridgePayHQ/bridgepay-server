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
import { OpsAlertKind } from './ops-alerts';
import {
  MerchantKycDocument,
  MerchantKycDocumentSchema,
} from './schemas/merchant-document.schema';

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
});
