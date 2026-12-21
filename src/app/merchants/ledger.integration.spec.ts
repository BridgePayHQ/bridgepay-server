/**
 * Money-movement integration tests against a real (in-memory) MongoDB.
 *
 * The unit specs mock the models, so they can't prove the queries that keep
 * balances honest: the balance-guarded atomic debit, the refund on failure,
 * webhook de-duplication and idempotent creation. These do.
 */
import { BadRequestException } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { MongooseModule, getModelToken } from '@nestjs/mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { Model, Types } from 'mongoose';
import { SafeHavenService } from '@common/http/safehaven/safehaven.service';
import { ProviderException } from '@common/exceptions/provider.exception';
import { BaseException } from '@common/exceptions/base.exception';
import { CustomException } from '@common/exceptions/custom.exception';
import { ValidationException } from '@common/exceptions/validation.exception';
import { TierService } from '../master/kyc/services/tier.service';
import { SafeHavenAuditLogService } from '../audit/safehaven-audit-log.service';
import { FeeService } from '../transfers/services/fee.service';
import {
  Merchant,
  MerchantSchema,
  MerchantStatus,
  OrganisationType,
  MerchantDocument,
} from './schemas/merchant.schema';
import { migrateLegacyOrganisationTypes } from './organisation-type.migration';
import {
  Purpose,
  PurposeSchema,
  PurposeDocument,
  PurposeStatus,
} from './schemas/purpose.schema';
import {
  Donation,
  DonationSchema,
  DonationDocument,
  DonationSource,
} from './schemas/donation.schema';
import {
  Withdrawal,
  WithdrawalDocument,
  WithdrawalKind,
  WithdrawalQuote,
  WithdrawalQuoteSchema,
  WithdrawalSchema,
  WithdrawalStatus,
} from './schemas/withdrawal.schema';
import {
  MerchantNotification,
  MerchantNotificationDocument,
  MerchantNotificationSchema,
} from './schemas/merchant-notification.schema';
import {
  MerchantUser,
  MerchantUserSchema,
} from './schemas/merchant-user.schema';
import { DonationsService } from './services/donations.service';
import { WithdrawalsService } from './services/withdrawals.service';
import { MerchantActivityService } from './services/merchant-activity.service';
import { MerchantNotificationsService } from './services/merchant-notifications.service';
import { MerchantsService } from './services/merchants.service';
import { AdminMerchantsService } from './services/admin-merchants.service';
import { MerchantLedgerRecoveryService } from './services/merchant-ledger-recovery.service';
import { MerchantTransfersService } from './services/merchant-transfers.service';
import { PurposeMovesService } from './services/purpose-moves.service';
import { PurposesService } from './services/purposes.service';
import { PurposeShareService } from './services/purpose-share.service';
import {
  PayLinkPayment,
  PayLinkPaymentSchema,
} from './schemas/pay-link-payment.schema';
import {
  PurposeMove,
  PurposeMoveDocument,
  PurposeMoveSchema,
  PurposeMoveStatus,
  moveMarkers,
} from './schemas/purpose-move.schema';
import { MerchantTransferLimitsService } from './services/merchant-transfer-limits.service';
import {
  MerchantPendingCredit,
  MerchantPendingCreditSchema,
  PendingCreditStatus,
} from './schemas/merchant-pending-credit.schema';
import type { StatementEntry } from '@common/http/safehaven/resources/accounts/accounts.resource';
import { MerchantFeeSweepService } from './services/merchant-fee-sweep.service';
import {
  FeeSweepStatus,
  MerchantFeeSweep,
  MerchantFeeSweepSchema,
} from './schemas/merchant-fee-sweep.schema';
import { pricingStubProvider } from '../pricing/pricing.testing';
import { DEFAULT_SCHEDULE } from '../pricing/pricing-schedule';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { ReferralService } from '../referral/services/referral.service';
import { IdentityDuplicatesService } from '../identity-duplicates/identity-duplicates.service';

jest.setTimeout(120_000);

const STAFF_ID = new Types.ObjectId().toString();
const ACCOUNT_NUMBER = '9978777577';
/**
 * The fee on a gift paid by bank transfer: BridgePay takes nothing from money
 * received (pricing sheet, INFLOW); only the bank partner's own charge, as
 * SafeHaven reports it on the statement line (₦10 in these tests), is taken.
 */
const GIFT_FEE = 1_000;
/** What the purpose receives from a bank-transfer gift of `naira`. */
const net = (naira: number) => naira * 100 - GIFT_FEE;
/** A payout to the settlement account: interbank, Tier 1 (₦10 + ₦0.75 + ₦5). */
const PAYOUT_FEE_KOBO = 1_575;
/** Interbank, Tier 1 on the pricing sheet: ₦10 bank fee + ₦0.75 VAT + ₦5. */
const TRANSFER_FEE_KOBO = 1_575;

describe('Merchant ledger (integration)', () => {
  let mongod: MongoMemoryServer;
  let moduleRef: TestingModule;
  let donations: DonationsService;
  let withdrawals: WithdrawalsService;
  let merchantTransfers: MerchantTransfersService;
  let moves: PurposeMovesService;
  let purposes: PurposesService;
  let share: PurposeShareService;
  let moveModel: Model<PurposeMoveDocument>;
  let activity: MerchantActivityService;
  let admin: AdminMerchantsService;
  let recovery: MerchantLedgerRecoveryService;
  let merchantModel: Model<MerchantDocument>;
  let purposeModel: Model<PurposeDocument>;
  let donationModel: Model<DonationDocument>;
  let pendingCreditModel: Model<MerchantPendingCredit>;
  let withdrawalModel: Model<WithdrawalDocument>;
  let notificationModel: Model<MerchantNotificationDocument>;

  let merchant: MerchantDocument;
  let general: PurposeDocument;
  let building: PurposeDocument;

  const transfers = {
    nameEnquiry: jest.fn(),
    transfer: jest.fn(),
    getStatus: jest.fn(),
    getBanks: jest.fn(),
  };
  /**
   * The organisation's SafeHaven statement. A credit webhook is booked only
   * once its credit is on here (credit-verification.ts), so the tests put a
   * credit on the statement before announcing it (creditViaWebhook).
   */
  const statement: StatementEntry[] = [];
  const accounts = {
    getStatement: jest.fn(() => Promise.resolve([...statement])),
    /** What SafeHaven says the sub-account holds, in naira. */
    getAccount: jest.fn(() => Promise.resolve({ accountBalance: 0 })),
  };
  type CreditPayload = Parameters<DonationsService['handleCreditWebhook']>[0];
  /** A real credit: on the statement, then announced by webhook. */
  const creditViaWebhook = (payload: CreditPayload) => {
    if (payload.reference && (payload.amountNaira ?? 0) > 0) {
      statement.push({
        _id: `tx-${payload.reference}`,
        type: 'Credit',
        amount: payload.amountNaira,
        // The bank partner's charge on the credit, as SafeHaven reports it.
        fees: GIFT_FEE / 100,
        paymentReference: payload.reference,
        narration: `Internal Fund Transfer|${payload.narration ?? ''}|${payload.reference}`,
      });
    }
    return donations.handleCreditWebhook(payload);
  };
  /** Business Level 1 caps, in kobo; tests shrink them to reach the edges. */
  const tierLimits = { single_limit: 50_000_000, daily_limit: 50_000_000 };
  const BRIDGEPAY_BANK_CODE = '999240';
  const config: Record<string, string> = {
    SAFEHAVEN_BANK_CODE: BRIDGEPAY_BANK_CODE,
    SAFEHAVEN_MOCK_ENABLED: 'false',
    // Set only inside the fee sweep tests: without it nothing is swept.
    SAFEHAVEN_REVENUE_ACCOUNT: '',
  };

  beforeAll(async () => {
    mongod = await MongoMemoryServer.create();
    moduleRef = await Test.createTestingModule({
      imports: [
        MongooseModule.forRoot(mongod.getUri('bridgepay_test')),
        MongooseModule.forFeature([
          { name: Merchant.name, schema: MerchantSchema },
          { name: Purpose.name, schema: PurposeSchema },
          { name: Donation.name, schema: DonationSchema },
          { name: Withdrawal.name, schema: WithdrawalSchema },
          { name: WithdrawalQuote.name, schema: WithdrawalQuoteSchema },
          { name: PurposeMove.name, schema: PurposeMoveSchema },
          {
            name: MerchantNotification.name,
            schema: MerchantNotificationSchema,
          },
          { name: MerchantUser.name, schema: MerchantUserSchema },
          {
            name: MerchantPendingCredit.name,
            schema: MerchantPendingCreditSchema,
          },
          { name: MerchantFeeSweep.name, schema: MerchantFeeSweepSchema },
          { name: PayLinkPayment.name, schema: PayLinkPaymentSchema },
        ]),
      ],
      providers: [
        { provide: IdentityDuplicatesService, useValue: { assertIdentityNumberFree: jest.fn(), assertPhoneFree: jest.fn(), remember: jest.fn(), forget: jest.fn() } },
        { provide: EventEmitter2, useValue: { emit: jest.fn() } },
        {
          provide: ReferralService,
          useValue: { setupMerchantReferral: jest.fn().mockResolvedValue(undefined) },
        },
        pricingStubProvider,
        DonationsService,
        WithdrawalsService,
        MerchantActivityService,
        MerchantNotificationsService,
        AdminMerchantsService,
        MerchantLedgerRecoveryService,
        MerchantTransfersService,
        MerchantFeeSweepService,
        MerchantTransferLimitsService,
        PurposeMovesService,
        PurposesService,
        PurposeShareService,
        {
          provide: TierService,
          useValue: { getTier: () => ({ limits: tierLimits }) },
        },
        { provide: ConfigService, useValue: { get: (k: string) => config[k] } },
        {
          provide: MerchantsService,
          useValue: {
            getContext: async () => ({
              merchant: await merchantModel.findById(merchant._id),
              staff: { _id: new Types.ObjectId(STAFF_ID), role: 'owner' },
            }),
            verifyPasscode: jest.fn().mockResolvedValue(undefined),
          },
        },
        {
          provide: FeeService,
          useValue: {
            calculate: () => ({ total_bridgepay: PAYOUT_FEE_KOBO / 100 }),
          },
        },
        {
          provide: SafeHavenService,
          useValue: { transfers: () => transfers, accounts: () => accounts },
        },
        { provide: SafeHavenAuditLogService, useValue: { log: jest.fn() } },
      ],
    }).compile();

    donations = moduleRef.get(DonationsService);
    withdrawals = moduleRef.get(WithdrawalsService);
    merchantTransfers = moduleRef.get(MerchantTransfersService);
    moves = moduleRef.get(PurposeMovesService);
    purposes = moduleRef.get(PurposesService);
    share = moduleRef.get(PurposeShareService);
    moveModel = moduleRef.get(getModelToken(PurposeMove.name));
    activity = moduleRef.get(MerchantActivityService);
    admin = moduleRef.get(AdminMerchantsService);
    recovery = moduleRef.get(MerchantLedgerRecoveryService);
    merchantModel = moduleRef.get(getModelToken(Merchant.name));
    purposeModel = moduleRef.get(getModelToken(Purpose.name));
    donationModel = moduleRef.get(getModelToken(Donation.name));
    pendingCreditModel = moduleRef.get(
      getModelToken(MerchantPendingCredit.name),
    );
    withdrawalModel = moduleRef.get(getModelToken(Withdrawal.name));
    notificationModel = moduleRef.get(getModelToken(MerchantNotification.name));

    // Several tests prove that a unique index is the last line of defence
    // (duplicate webhooks, repeated idempotency keys). Indexes are built in
    // the background, so wait for them rather than race them.
    await Promise.all(
      [
        merchantModel,
        purposeModel,
        donationModel,
        withdrawalModel,
        moveModel,
        notificationModel,
        pendingCreditModel,
      ].map((model) => (model as Model<unknown>).init()),
    );
  });

  afterAll(async () => {
    await moduleRef?.close();
    await mongod?.stop();
  });

  beforeEach(async () => {
    jest.clearAllMocks();
    // No queued status answers carried over from an earlier test.
    transfers.getStatus.mockReset();
    statement.length = 0;
    accounts.getStatement.mockImplementation(() =>
      Promise.resolve([...statement]),
    );
    transfers.nameEnquiry.mockResolvedValue({
      sessionId: 'sess-1',
      accountName: 'GRACE CHAPEL LAGOS',
    });
    transfers.transfer.mockResolvedValue({
      status: 'Completed',
      reference: 'SH-1',
    });
    transfers.getBanks.mockResolvedValue([
      { bankCode: '000015', name: 'Zenith Bank' },
      { bankCode: '000013', name: 'GTBank' },
      { bankCode: BRIDGEPAY_BANK_CODE, name: 'SAFE HAVEN SANDBOX BANK' },
    ]);
    Object.assign(tierLimits, {
      single_limit: 50_000_000,
      daily_limit: 50_000_000,
    });
    await Promise.all([
      merchantModel.deleteMany({}),
      purposeModel.deleteMany({}),
      donationModel.deleteMany({}),
      withdrawalModel.deleteMany({}),
      moveModel.deleteMany({}),
      moduleRef
        .get<Model<unknown>>(getModelToken(WithdrawalQuote.name))
        .deleteMany({}),
      notificationModel.deleteMany({}),
    ]);

    merchant = await merchantModel.create({
      name: 'Grace Chapel Lagos',
      type: OrganisationType.NON_PROFIT,
      type_detail: 'Church',
      registration_number: 'RC123456',
      address: {
        state: 'Lagos',
        lga: 'Ikeja',
        city: 'Ikeja',
        street: '12 Allen Avenue',
      },
      email: 'admin@gracechapel.org',
      phone: { phone_country_code: '+234', phone_number: '8106454127' },
      status: MerchantStatus.ACTIVE,
      owner_id: STAFF_ID,
      safehaven_id: 'sh-acct-1',
      account_number: ACCOUNT_NUMBER,
      settlement_account: {
        bank_name: 'GTBank',
        bank_code: '000013',
        account_number: '0123456789',
        account_name: 'GRACE CHAPEL LAGOS',
        verified: true,
      },
    });
    const merchantId = merchant._id.toString();
    general = await purposeModel.create({
      merchant_id: merchantId,
      name: 'General',
      icon: 'chart',
      color: 'purple',
      is_default: true,
    });
    building = await purposeModel.create({
      merchant_id: merchantId,
      name: 'Building Fund',
      icon: 'building',
      color: 'gold',
    });
  });

  const balanceOf = async (id: Types.ObjectId) =>
    (await purposeModel.findById(id).lean())!.balance_kobo;
  /**
   * Notifications are written fire-and-forget; wait until at least one lands.
   * Generous (3 s) because the first test also pays for the in-memory Mongo's
   * cold start, which once made a 1 s wait flake.
   */
  const settle = async () => {
    for (let i = 0; i < 120; i++) {
      if ((await notificationModel.countDocuments({})) > 0) return;
      await new Promise((r) => setTimeout(r, 25));
    }
  };

  // ─── Donations ────────────────────────────────────────────────────────────

  describe('webhook credits', () => {
    it('credits the purpose the payment less the bank’s own charge, and notifies once', async () => {
      const handled = await creditViaWebhook({
        creditAccountNumber: ACCOUNT_NUMBER,
        amountNaira: 100,
        reference: 'nip-1',
        payerName: 'Ada Okoro',
        narration: 'Sunday offering',
      });
      await settle();

      expect(handled).toBe(true);
      // ₦100 less SafeHaven's ₦10 charge; BridgePay takes nothing.
      expect(await balanceOf(general._id)).toBe(net(100));
      const [donation] = await donationModel.find({}).lean();
      expect(donation).toMatchObject({
        amount_kobo: 10_000,
        fee_kobo: GIFT_FEE,
        net_kobo: net(100),
        donor_name: 'Ada O.',
        source: DonationSource.TRANSFER,
        // Booked under SafeHaven's line, not the webhook's word.
        provider_reference: 'SH:tx-nip-1',
      });
      expect(await notificationModel.countDocuments({ type: 'donation' })).toBe(
        1,
      );
    });

    it('routes a BPP-tagged narration to that purpose and ignores an unknown tag', async () => {
      await creditViaWebhook({
        creditAccountNumber: ACCOUNT_NUMBER,
        amountNaira: 200,
        reference: 'nip-2',
        narration: `BPP:${building._id.toString()} roof`,
      });
      await creditViaWebhook({
        creditAccountNumber: ACCOUNT_NUMBER,
        amountNaira: 50,
        reference: 'nip-3',
        narration: `BPP:${new Types.ObjectId().toString()} stale tag`,
      });

      expect(await balanceOf(building._id)).toBe(net(200));
      expect(await balanceOf(general._id)).toBe(net(50));
    });

    it('does not credit twice when SafeHaven re-delivers the same reference', async () => {
      const payload = {
        creditAccountNumber: ACCOUNT_NUMBER,
        amountNaira: 100,
        reference: 'nip-dup',
      };
      await Promise.all([creditViaWebhook(payload), creditViaWebhook(payload)]);
      await creditViaWebhook(payload);

      // Two concurrent first deliveries can race past the pre-check; the
      // unique index on provider_reference is the backstop, so at most one
      // donation survives and the balance reflects only that one.
      const count = await donationModel.countDocuments({
        provider_reference: 'SH:tx-nip-dup',
      });
      expect(count).toBe(1);
      expect(await balanceOf(general._id)).toBe(net(100));
    });

    it('takes nothing for BridgePay from money received', async () => {
      // From the BridgePay app: the donor paid the fee on top, so the
      // organisation gets the whole gift, whatever its size.
      const app = await donations.record({
        merchantId: merchant._id.toString(),
        amountKobo: 100_000_000,
        source: DonationSource.APP,
        donorName: 'Big Giver',
      });
      expect(app.fee_kobo).toBe(0);
      expect(app.net_kobo).toBe(100_000_000);
      expect(app.fee_breakdown).toMatchObject({
        internal: true,
        bridgepay_fee_kobo: 0,
      });

      // By bank transfer: only the bank partner's charge, as SafeHaven
      // reported it, and none of it BridgePay's.
      const bank = await donations.record({
        merchantId: merchant._id.toString(),
        amountKobo: 500_000,
        source: DonationSource.TRANSFER,
        donorName: 'Chidi Okeke',
        bankChargeKobo: 5_000,
      });
      expect(bank.fee_kobo).toBe(5_000);
      expect(bank.fee_breakdown).toMatchObject({
        tier: null,
        bank_fee_kobo: 5_000,
        vat_kobo: 0,
        bridgepay_fee_kobo: 0,
        charged_by_bank: true,
      });

      // Never more than the payment.
      const tiny = await donations.record({
        merchantId: merchant._id.toString(),
        amountKobo: 1_000,
        source: DonationSource.TRANSFER,
        donorName: 'Tiny',
        bankChargeKobo: 5_000,
      });
      expect(tiny.fee_kobo).toBe(1_000);
      expect(tiny.net_kobo).toBe(0);

      expect(await balanceOf(general._id)).toBe(
        100_000_000 + (500_000 - 5_000),
      );
    });

    it('credits nothing for a webhook SafeHaven does not confirm, and books it once it does', async () => {
      // A forged (or early) webhook: nothing on the statement.
      expect(
        await donations.handleCreditWebhook({
          creditAccountNumber: ACCOUNT_NUMBER,
          amountNaira: 1_000_000,
          reference: 'forged-1',
          payerName: 'Mallory',
        }),
      ).toBe(true);
      expect(await donationModel.countDocuments({})).toBe(0);
      expect(await balanceOf(general._id)).toBe(0);
      const held = await pendingCreditModel.findOne({ reference: 'forged-1' });
      expect(held!.status).toBe(PendingCreditStatus.PENDING);
      expect(held!.last_error).toMatch(/not on the SafeHaven statement/);
      // Operations can see it, with what was claimed.
      const forOps = await recovery.ledger(merchant._id.toString());
      expect(forOps.credits_unconfirmed).toEqual([
        expect.objectContaining({
          reference: 'forged-1',
          claimed_amount_kobo: 100_000_000,
          status: 'pending',
        }),
      ]);

      // Later it really arrives, for ₦100, not the ₦1,000,000 claimed.
      statement.push({
        _id: 'tx-forged-1',
        type: 'Credit',
        amount: 100,
        fees: GIFT_FEE / 100,
        paymentReference: 'forged-1',
      });
      await pendingCreditModel.updateOne(
        { reference: 'forged-1' },
        { $set: { next_check_at: new Date(0) } },
      );
      expect(await donations.retryPendingCredits()).toBe(1);

      expect(await balanceOf(general._id)).toBe(net(100));
      const confirmed = await pendingCreditModel.findOne({
        reference: 'forged-1',
      });
      expect(confirmed!.status).toBe(PendingCreditStatus.CONFIRMED);
      expect(confirmed!.confirmed_amount_kobo).toBe(10_000);
      // Re-delivery after confirmation books nothing more.
      await donations.handleCreditWebhook({
        creditAccountNumber: ACCOUNT_NUMBER,
        amountNaira: 100,
        reference: 'forged-1',
      });
      expect(await donationModel.countDocuments({})).toBe(1);
    });

    it('books one real credit once, however many forged webhooks name it', async () => {
      // A real ₦100,000 credit, announced honestly once.
      statement.push({
        _id: 'tx-real',
        type: 'Credit',
        amount: 100_000,
        fees: GIFT_FEE / 100,
        paymentReference: 'pay-real',
        sessionId: '000015261001062525582392359896',
        narration: 'Gift',
      });
      await donations.handleCreditWebhook({
        creditAccountNumber: ACCOUNT_NUMBER,
        amountNaira: 100_000,
        reference: 'pay-real',
        sessionId: '000015261001062525582392359896',
      });
      // Replays under new references, pointing at the same line by its
      // session id (printed on the payer's receipt) or by its own id.
      for (const forged of ['anything-1', 'anything-2']) {
        await donations.handleCreditWebhook({
          creditAccountNumber: ACCOUNT_NUMBER,
          amountNaira: 100_000,
          reference: forged,
          sessionId: '000015261001062525582392359896',
        });
      }
      await donations.handleCreditWebhook({
        creditAccountNumber: ACCOUNT_NUMBER,
        amountNaira: 100_000,
        reference: 'anything-3',
        transactionId: 'tx-real',
      });

      expect(await donationModel.countDocuments({})).toBe(1);
      expect(await balanceOf(general._id)).toBe(net(100_000));
    });

    it('does not re-book a credit booked before the statement-line keys', async () => {
      statement.push({
        _id: 'tx-old',
        type: 'Credit',
        amount: 5_000,
        fees: GIFT_FEE / 100,
        paymentReference: 'pay-old',
        sessionId: '000015261001062525582392350000',
      });
      // Booked by the old code under the webhook's reference.
      await donations.record({
        merchantId: merchant._id.toString(),
        amountKobo: 500_000,
        source: DonationSource.TRANSFER,
        providerReference: 'pay-old',
      });
      // A replay naming the same line under a new reference.
      await donations.handleCreditWebhook({
        creditAccountNumber: ACCOUNT_NUMBER,
        amountNaira: 5_000,
        reference: 'replay-1',
        sessionId: '000015261001062525582392350000',
      });
      expect(await donationModel.countDocuments({})).toBe(1);
    });

    it('takes the purpose from SafeHaven’s narration, never the webhook’s', async () => {
      statement.push({
        _id: 'tx-untagged',
        type: 'Credit',
        amount: 300,
        fees: GIFT_FEE / 100,
        paymentReference: 'pay-untagged',
        narration: 'Offering',
      });
      await donations.handleCreditWebhook({
        creditAccountNumber: ACCOUNT_NUMBER,
        amountNaira: 300,
        reference: 'pay-untagged',
        narration: `BPP:${building._id.toString()} redirect me`,
      });
      expect(await balanceOf(building._id)).toBe(0);
      expect(await balanceOf(general._id)).toBe(net(300));
    });

    it('leaves a BridgePay app gift to the app, which books it to the donor’s purpose', async () => {
      const giftRef = 'BPD-01K6XZ3M7QABCDEFGHJKMNPQRS';
      statement.push({
        _id: 'tx-app-gift',
        type: 'Credit',
        amount: 2_000,
        fees: GIFT_FEE / 100,
        paymentReference: giftRef,
        narration: `BridgePay gift|${giftRef}`,
      });
      // The credit webhook arrives first: nothing is booked from it.
      await donations.handleCreditWebhook({
        creditAccountNumber: ACCOUNT_NUMBER,
        amountNaira: 2_000,
        reference: giftRef,
      });
      expect(await donationModel.countDocuments({})).toBe(0);
      expect(
        (await pendingCreditModel.findOne({ reference: giftRef }))!.status,
      ).toBe(PendingCreditStatus.CONFIRMED);
      // The gift itself then books it, to the purpose the donor chose.
      await donations.record({
        merchantId: merchant._id.toString(),
        purposeId: building._id.toString(),
        amountKobo: 200_000,
        source: DonationSource.APP,
        donorName: 'Ada Okoro',
        providerReference: giftRef,
      });
      expect(await donationModel.countDocuments({})).toBe(1);
      // The whole gift: its fee was the donor's, paid on top.
      expect(await balanceOf(building._id)).toBe(200_000);
    });

    it('holds a credit SafeHaven flags as a reversal instead of booking it', async () => {
      statement.push({
        _id: 'tx-rev-flag',
        type: 'Credit',
        amount: 800,
        fees: GIFT_FEE / 100,
        paymentReference: 'pay-rev-flag',
        narration: 'Returned',
      });
      await donations.handleCreditWebhook({
        creditAccountNumber: ACCOUNT_NUMBER,
        amountNaira: 800,
        reference: 'pay-rev-flag',
        isReversal: true,
      });
      expect(await donationModel.countDocuments({})).toBe(0);
      const held = await pendingCreditModel.findOne({
        reference: 'pay-rev-flag',
      });
      expect(held!.status).toBe(PendingCreditStatus.NEEDS_REVIEW);
    });

    it('never counts a debit on the statement as a credit', async () => {
      statement.push({
        _id: 'tx-debit',
        type: 'Debit',
        amount: 500,
        paymentReference: 'looks-like-a-credit',
      });
      await donations.handleCreditWebhook({
        creditAccountNumber: ACCOUNT_NUMBER,
        amountNaira: 500,
        reference: 'looks-like-a-credit',
      });
      expect(await donationModel.countDocuments({})).toBe(0);
    });

    it('ignores credits to accounts that are not an organisation', async () => {
      expect(
        await creditViaWebhook({
          creditAccountNumber: '0000000000',
          amountNaira: 10,
          reference: 'x',
        }),
      ).toBe(false);
      expect(await donationModel.countDocuments({})).toBe(0);
    });
  });

  // ─── Withdrawals ──────────────────────────────────────────────────────────

  describe('share links', () => {
    const tokenOf = (url: string) => url.split('/').pop() as string;

    it('makes one link per pocket and gives the same one every time', async () => {
      const first = await share.link(STAFF_ID, building._id.toString());
      const [again, other] = await Promise.all([
        share.link(STAFF_ID, building._id.toString()),
        share.link(STAFF_ID, general._id.toString()),
      ]);

      expect(first.url).toMatch(/^https:\/\/bridgepay\.com\.ng\/pay\/[A-Za-z0-9_-]{22}$/);
      expect(first.code).toMatch(/^BP-[A-Z2-9]{6}$/);
      expect(again).toEqual(first);
      expect(other.url).not.toBe(first.url);
      expect(other.code).not.toBe(first.code);
      expect(first.account.number).toBe(ACCOUNT_NUMBER);
    });

    it('uses the configured address for the page', async () => {
      config.PAY_LINK_BASE_URL = 'https://pay.example.test/p/';
      try {
        const link = await share.link(STAFF_ID, building._id.toString());
        expect(link.url).toMatch(/^https:\/\/pay\.example\.test\/p\/[A-Za-z0-9_-]{22}$/);
      } finally {
        delete config.PAY_LINK_BASE_URL;
      }
    });

    it('shows the public page what a payer needs, and nothing about the money held', async () => {
      await purposeModel.updateOne(
        { _id: building._id },
        { $set: { balance_kobo: 5_000_000 } },
      );
      const link = await share.link(STAFF_ID, building._id.toString());

      const page = await share.publicLink(tokenOf(link.url));

      expect(page).toEqual({
        organisation: { name: merchant.name, logo_url: null },
        kind: expect.stringMatching(/^(pocket|purpose)$/),
        name: building.name,
        is_default: false,
        account: {
          number: ACCOUNT_NUMBER,
          name: expect.any(String),
          bank: 'Safe Haven MFB',
        },
        code: link.code,
        instant_account: false,
        instant_fee: {
          bps: 120,
          min_kobo: 0,
          max_kobo: 100_000,
          flat_kobo: 0,
          partner_bands: DEFAULT_SCHEDULE.inflow.bank_partner_notice,
          partner_vat_bps: 750,
        },
      });
      expect(JSON.stringify(page)).not.toContain('5000000');
    });

    it('answers "not available" for a made-up link, a deleted pocket and an organisation that is not active', async () => {
      const link = await share.link(STAFF_ID, building._id.toString());
      const token = tokenOf(link.url);
      const gone = 'This payment link is not available';

      await expect(share.publicLink('nope')).rejects.toThrow(gone);
      await expect(share.publicLink('A'.repeat(22))).rejects.toThrow(gone);

      await merchantModel.updateOne(
        { _id: merchant._id },
        { $set: { status: 'SUSPENDED' } },
      );
      await expect(share.publicLink(token)).rejects.toThrow(gone);
      await expect(
        share.link(STAFF_ID, building._id.toString()),
      ).rejects.toThrow('nothing to share');
      await merchantModel.updateOne(
        { _id: merchant._id },
        { $set: { status: 'ACTIVE' } },
      );
      await expect(share.publicLink(token)).resolves.toBeTruthy();

      await purposeModel.updateOne(
        { _id: building._id },
        { $set: { status: 'DELETED' } },
      );
      await expect(share.publicLink(token)).rejects.toThrow(gone);
    });

    it('books a transfer carrying the link’s code to that pocket, however the bank wrote it', async () => {
      const { code } = await share.link(STAFF_ID, building._id.toString());
      const bare = code.replace('-', '');

      await creditViaWebhook({
        creditAccountNumber: ACCOUNT_NUMBER,
        amountNaira: 100,
        reference: 'link-1',
        narration: `${code} school fees`,
      });
      await creditViaWebhook({
        creditAccountNumber: ACCOUNT_NUMBER,
        amountNaira: 200,
        reference: 'link-2',
        narration: `trf/${bare.toLowerCase()}/ada`,
      });
      await creditViaWebhook({
        creditAccountNumber: ACCOUNT_NUMBER,
        amountNaira: 300,
        reference: 'link-3',
        narration: `fees ${code.replace('-', ' ')}`,
      });
      await settle();

      expect(await balanceOf(building._id)).toBe(net(100) + net(200) + net(300));
      expect(await balanceOf(general._id)).toBe(0);
    });

    it('sends a transfer with no code, or a code no pocket has, to General', async () => {
      await share.link(STAFF_ID, building._id.toString());

      await creditViaWebhook({
        creditAccountNumber: ACCOUNT_NUMBER,
        amountNaira: 100,
        reference: 'link-4',
        narration: 'BP-ZZZZZZ wrong code',
      });
      await creditViaWebhook({
        creditAccountNumber: ACCOUNT_NUMBER,
        amountNaira: 50,
        reference: 'link-5',
        narration: 'no code at all',
      });
      await settle();

      expect(await balanceOf(building._id)).toBe(0);
      expect(await balanceOf(general._id)).toBe(net(100) + net(50));
    });

    describe('progress for a website', () => {
      const gone = 'This payment link is not available';
      const NEXT_YEAR = new Date(Date.now() + 365 * 24 * 60 * 60_000).toISOString();

      it('shows nothing about the money until the organisation turns it on', async () => {
        const link = await share.link(STAFF_ID, building._id.toString());

        expect(link.embed_url).toBe(`${link.url}/embed`);
        expect(link.progress).toEqual({
          enabled: false,
          target_kobo: null,
          ends_at: null,
        });
        await expect(share.publicProgress(tokenOf(link.url))).rejects.toThrow(gone);
      });

      it('shows payments, what they came to and how far along, once on', async () => {
        const link = await share.link(STAFF_ID, building._id.toString());
        const token = tokenOf(link.url);
        await creditViaWebhook({
          creditAccountNumber: ACCOUNT_NUMBER,
          amountNaira: 1_000,
          reference: 'progress-1',
          narration: link.code,
        });
        await creditViaWebhook({
          creditAccountNumber: ACCOUNT_NUMBER,
          amountNaira: 2_250,
          reference: 'progress-2',
          narration: link.code,
        });
        // Another pocket's money is not this one's.
        await creditViaWebhook({
          creditAccountNumber: ACCOUNT_NUMBER,
          amountNaira: 9_000,
          reference: 'progress-3',
          narration: 'no code',
        });
        await settle();

        const saved = await share.setProgress(STAFF_ID, building._id.toString(), {
          enabled: true,
          target_kobo: 500_000,
          ends_at: NEXT_YEAR,
        });
        const progress = await share.publicProgress(token);

        expect(saved).toEqual({
          enabled: true,
          target_kobo: 500_000,
          ends_at: NEXT_YEAR,
        });
        expect(progress).toEqual({
          organisation: { name: merchant.name, logo_url: null },
          kind: expect.stringMatching(/^(pocket|purpose)$/),
          name: building.name,
          is_default: false,
          contributors: 2,
          // What the payers sent, not what was left after the fee.
          raised_kobo: 325_000,
          target_kobo: 500_000,
          percent: 65,
          ends_at: NEXT_YEAR,
          pay_url: link.url,
        });
        expect((await share.link(STAFF_ID, building._id.toString())).progress).toEqual(
          saved,
        );
      });

      it('leaves out the percentage and the end without a target, and counts no commission', async () => {
        const link = await share.link(STAFF_ID, building._id.toString());
        await donationModel.create({
          merchant_id: merchant._id.toString(),
          purpose_id: building._id.toString(),
          amount_kobo: 70_000,
          fee_kobo: 0,
          net_kobo: 70_000,
          reference: 'BPD-COMMISSION-1',
          source: 'COMMISSION',
        });

        await share.setProgress(STAFF_ID, building._id.toString(), { enabled: true });

        expect(await share.publicProgress(tokenOf(link.url))).toMatchObject({
          contributors: 0,
          raised_kobo: 0,
          target_kobo: null,
          percent: null,
          ends_at: null,
        });
      });

      it('hides it again when turned off, and clears a target left out', async () => {
        const link = await share.link(STAFF_ID, building._id.toString());
        const id = building._id.toString();
        await share.setProgress(STAFF_ID, id, {
          enabled: true,
          target_kobo: 500_000,
          ends_at: NEXT_YEAR,
        });

        const off = await share.setProgress(STAFF_ID, id, { enabled: false });

        expect(off).toEqual({ enabled: false, target_kobo: null, ends_at: null });
        await expect(share.publicProgress(tokenOf(link.url))).rejects.toThrow(gone);
      });

      it('refuses an end date that has passed, and a pocket of another organisation', async () => {
        await expect(
          share.setProgress(STAFF_ID, building._id.toString(), {
            enabled: true,
            ends_at: new Date(Date.now() - 60_000).toISOString(),
          }),
        ).rejects.toThrow(/hasn’t passed/);
        await expect(
          share.setProgress(STAFF_ID, new Types.ObjectId().toString(), {
            enabled: true,
          }),
        ).rejects.toThrow('Purpose not found');
      });
    });
  });

  describe('withdrawals', () => {
    const fund = async (purposeId: Types.ObjectId, kobo: number) =>
      purposeModel.updateOne(
        { _id: purposeId },
        { $set: { balance_kobo: kobo } },
      );

    const quoteFor = async (purposeId: Types.ObjectId, amountKobo: number) =>
      withdrawals.quote(STAFF_ID, {
        purpose_id: purposeId.toString(),
        amount_kobo: amountKobo,
      });

    it('pays a quote out once when two confirmations race with different keys', async () => {
      await fund(general._id, 1_000_000);
      const quote = await quoteFor(general._id, 50_000);
      const results = await Promise.allSettled([
        withdrawals.create(
          STAFF_ID,
          { quote_id: quote.quote_id, pin: '1234' },
          'phone-a',
        ),
        withdrawals.create(
          STAFF_ID,
          { quote_id: quote.quote_id, pin: '1234' },
          'phone-b',
        ),
      ]);
      await settle();

      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      expect(transfers.transfer).toHaveBeenCalledTimes(1);
      expect(await withdrawalModel.countDocuments({})).toBe(1);
      expect(await balanceOf(general._id)).toBe(
        1_000_000 - 50_000 - PAYOUT_FEE_KOBO,
      );
    });

    it('never refunds a transfer SafeHaven accepted when our own save then fails', async () => {
      await fund(general._id, 100_000);
      const quote = await quoteFor(general._id, 50_000);
      transfers.transfer.mockResolvedValueOnce({
        status: 'Processing',
        reference: 'SH-OK',
        sessionId: 'sess-accepted',
      });
      // The bank said yes; then our database write fails as if it went away.
      const save = jest
        .spyOn(withdrawalModel.prototype, 'save')
        .mockImplementationOnce(function (this: WithdrawalDocument) {
          return Promise.resolve(this);
        })
        .mockImplementationOnce(() =>
          Promise.reject(new Error('connect ECONNREFUSED 127.0.0.1:27017')),
        );
      await expect(
        withdrawals.create(
          STAFF_ID,
          { quote_id: quote.quote_id, pin: '1234' },
          'idem-db-down',
        ),
      ).rejects.toThrow('held');
      save.mockRestore();
      await settle();

      // Not refunded: the money stays held, and a person checks it.
      expect(await balanceOf(general._id)).toBe(100_000 - (50_000 + PAYOUT_FEE_KOBO));
      const held = await withdrawalModel.findOne({}).lean();
      expect(held!.status).toBe(WithdrawalStatus.NEEDS_REVIEW);
      expect(held!.provider_session_id).toBe('sess-accepted');
    });

    it('a refund never disappears into a deleted pocket', async () => {
      await fund(building._id, (50_000 + PAYOUT_FEE_KOBO));
      const quote = await quoteFor(building._id, 50_000);
      transfers.transfer.mockResolvedValueOnce({
        status: 'Processing',
        reference: 'SH-P',
        sessionId: 'sess-p',
      });
      await withdrawals.create(
        STAFF_ID,
        { quote_id: quote.quote_id, pin: '1234' },
        'idem-pocket',
      );
      // Empty now, but its transfer is still open: it can't be deleted.
      await expect(
        purposes.remove(STAFF_ID, building._id.toString()),
      ).rejects.toThrow('still in progress');

      // Even if it was deleted by some other route, the refund restores it.
      await purposeModel.updateOne(
        { _id: building._id },
        { $set: { status: PurposeStatus.DELETED } },
      );
      const [w] = await withdrawalModel.find({}).lean();
      transfers.getStatus.mockResolvedValueOnce({ status: 'Failed' });
      await withdrawals.applyTransferWebhook(w.reference, 'Failed');
      await settle();
      const pocket = await purposeModel.findById(building._id).lean();
      expect(pocket!.balance_kobo).toBe((50_000 + PAYOUT_FEE_KOBO));
      expect(pocket!.status).toBe(PurposeStatus.ACTIVE);
    });

    it('money sent back for a completed transfer is not a payment; operations reverse it once', async () => {
      await fund(general._id, 100_000);
      const quote = await quoteFor(general._id, 50_000);
      const sent = await withdrawals.create(
        STAFF_ID,
        { quote_id: quote.quote_id, pin: '1234' },
        'idem-rev',
      );
      await settle();
      expect(sent.status).toBe('completed');
      expect(await balanceOf(general._id)).toBe(100_000 - (50_000 + PAYOUT_FEE_KOBO));

      // The bank sends it back: a credit naming our transfer reference.
      statement.push({
        _id: 'tx-return',
        type: 'Credit',
        amount: 500,
        fees: GIFT_FEE / 100,
        paymentReference: 'NIP-RET-1',
        narration: `REVERSAL|${sent.reference}`,
      });
      await donations.handleCreditWebhook({
        creditAccountNumber: ACCOUNT_NUMBER,
        amountNaira: 500,
        reference: 'NIP-RET-1',
      });
      expect(await donationModel.countDocuments({})).toBe(0);
      expect(await balanceOf(general._id)).toBe(100_000 - (50_000 + PAYOUT_FEE_KOBO));
      const held = await pendingCreditModel.findOne({ reference: 'NIP-RET-1' });
      expect(held!.status).toBe(PendingCreditStatus.NEEDS_REVIEW);
      expect(held!.last_error).toContain(sent.reference);
      const forOps = await recovery.ledger(merchant._id.toString());
      expect(forOps.credits_unconfirmed).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            reference: 'NIP-RET-1',
            status: 'needs_review',
            returned_transfer: expect.objectContaining({
              id: sent.id,
              status: 'completed',
              total_debit_kobo: (50_000 + PAYOUT_FEE_KOBO),
            }) as object,
          }),
        ]),
      );

      // Operations mark the transfer reversed: refunded once.
      const done = await recovery.resolveWithdrawal(
        sent.id,
        'admin',
        'reversed',
        'Beneficiary bank returned the funds',
      );
      expect(done).toMatchObject({ status: 'reversed', refunded_kobo: (50_000 + PAYOUT_FEE_KOBO) });
      expect(await balanceOf(general._id)).toBe(100_000);
      expect(
        (await pendingCreditModel.findOne({ reference: 'NIP-RET-1' }))!.status,
      ).toBe(PendingCreditStatus.CONFIRMED);
      await expect(
        recovery.resolveWithdrawal(sent.id, 'admin', 'reversed', 'again'),
      ).rejects.toThrow('Only a completed transfer');
      expect(await balanceOf(general._id)).toBe(100_000);
    });

    it('operations can only refund a transfer in review that SafeHaven says was not paid', async () => {
      await fund(general._id, 100_000);
      const quote = await quoteFor(general._id, 50_000);
      transfers.transfer.mockResolvedValueOnce({
        status: 'Processing',
        reference: 'SH-W',
        sessionId: 'sess-waiting',
      });
      const w = await withdrawals.create(
        STAFF_ID,
        { quote_id: quote.quote_id, pin: '1234' },
        'idem-guard',
      );
      // Still with the bank: no refund.
      await expect(
        recovery.resolveWithdrawal(w.id, 'admin', 'refund', 'impatient'),
      ).rejects.toThrow('Only a transfer in review');

      await withdrawalModel.updateOne(
        { _id: w.id },
        { $set: { status: WithdrawalStatus.NEEDS_REVIEW } },
      );
      // SafeHaven says it was paid: no refund.
      transfers.getStatus.mockResolvedValueOnce({ responseCode: '00' });
      await expect(
        recovery.resolveWithdrawal(w.id, 'admin', 'refund', 'looks failed'),
      ).rejects.toThrow('SafeHaven says this transfer was paid');
      expect(await balanceOf(general._id)).toBe(100_000 - (50_000 + PAYOUT_FEE_KOBO));

      // SafeHaven says it failed: refunded.
      transfers.getStatus.mockResolvedValueOnce({ status: 'Failed' });
      const done = await recovery.resolveWithdrawal(
        w.id,
        'admin',
        'refund',
        'SafeHaven confirmed it failed',
      );
      expect(done.status).toBe('failed');
      expect(await balanceOf(general._id)).toBe(100_000);
    });

    it('debits amount plus fee at creation and completes when SafeHaven completes', async () => {
      await fund(general._id, 100_000);
      const quote = await quoteFor(general._id, 50_000);
      expect(quote.total_debit_kobo).toBe(50_000 + PAYOUT_FEE_KOBO);

      const result = await withdrawals.create(
        STAFF_ID,
        { quote_id: quote.quote_id, pin: '1234' },
        'idem-1',
      );
      await settle();

      expect(result.status).toBe('completed');
      expect(await balanceOf(general._id)).toBe(100_000 - (50_000 + PAYOUT_FEE_KOBO));
      expect(transfers.transfer).toHaveBeenCalledWith(
        expect.objectContaining({
          amount: 500,
          paymentReference: result.reference,
          debitAccountNumber: ACCOUNT_NUMBER,
        }),
      );
      expect(
        await notificationModel.countDocuments({
          type: 'withdrawal',
          title: 'Withdrawal completed',
        }),
      ).toBe(1);
    });

    it('refunds the purpose exactly when the bank rejects the transfer', async () => {
      await fund(general._id, 100_000);
      const quote = await quoteFor(general._id, 50_000);
      // What the SafeHaven client throws for an explicit refusal.
      transfers.transfer.mockRejectedValueOnce(
        new BadRequestException('Invalid Account'),
      );

      await expect(
        withdrawals.create(
          STAFF_ID,
          { quote_id: quote.quote_id, pin: '1234' },
          'idem-2',
        ),
      ).rejects.toThrow(/did not accept this payout \(Invalid Account\)/);

      expect(await balanceOf(general._id)).toBe(100_000);
      const [w] = await withdrawalModel.find({}).lean();
      expect(w.status).toBe(WithdrawalStatus.FAILED);
      expect(w.failure_reason).toBe('Invalid Account');
    });

    it('holds the money, and does not refund, when the bank gives no answer', async () => {
      await fund(general._id, 100_000);
      const quote = await quoteFor(general._id, 50_000);
      // A dropped connection after the request went out: it may have been paid.
      transfers.transfer.mockRejectedValueOnce(new Error('ECONNRESET'));

      await expect(
        withdrawals.create(
          STAFF_ID,
          { quote_id: quote.quote_id, pin: '1234' },
          'idem-unknown',
        ),
      ).rejects.toThrow(/couldn’t confirm with the bank/);

      expect(await balanceOf(general._id)).toBe(100_000 - (50_000 + PAYOUT_FEE_KOBO));
      const [w] = await withdrawalModel.find({}).lean();
      expect(w.status).toBe(WithdrawalStatus.NEEDS_REVIEW);
      expect(w.review_reason).toMatch(/no definite answer.*ECONNRESET/);

      // The same key must not send a second transfer.
      const again = await withdrawals.create(
        STAFF_ID,
        { quote_id: quote.quote_id, pin: '1234' },
        'idem-unknown',
      );
      expect(again.status).toBe('needs_review');
      expect(transfers.transfer).toHaveBeenCalledTimes(1);
    });

    it('holds the money when a retried request is turned away as a duplicate', async () => {
      await fund(general._id, 100_000);
      const quote = await quoteFor(general._id, 50_000);
      // The first attempt timed out after SafeHaven accepted it; the client's
      // automatic retry is what we get an answer to.
      transfers.transfer.mockRejectedValueOnce(
        new BadRequestException('Duplicate transaction'),
      );

      await expect(
        withdrawals.create(
          STAFF_ID,
          { quote_id: quote.quote_id, pin: '1234' },
          'idem-duplicate',
        ),
      ).rejects.toThrow(/couldn’t confirm with the bank/);

      expect(await balanceOf(general._id)).toBe(100_000 - (50_000 + PAYOUT_FEE_KOBO));
      const [w] = await withdrawalModel.find({}).lean();
      expect(w.status).toBe(WithdrawalStatus.NEEDS_REVIEW);
    });

    it('never settles a held payout on a webhook’s word alone', async () => {
      await fund(general._id, 200_000);
      const paid = await quoteFor(general._id, 50_000);
      const notPaid = await quoteFor(general._id, 50_000);
      transfers.transfer.mockRejectedValue(new Error('socket hang up'));
      for (const [quote, key] of [
        [paid, 'late-1'],
        [notPaid, 'late-2'],
      ] as const) {
        await withdrawals
          .create(STAFF_ID, { quote_id: quote.quote_id, pin: '1234' }, key)
          .catch(() => undefined);
      }
      expect(await balanceOf(general._id)).toBe(200_000 - 2 * (50_000 + PAYOUT_FEE_KOBO));
      const [first, second] = await withdrawalModel
        .find({})
        .sort({ created_at: 1 })
        .lean();

      // SafeHaven never gave these a session id, so they are looked up by
      // our own reference. SafeHaven has no final answer yet, so a webhook
      // (which could be forged) settles neither: they stay held.
      transfers.getStatus.mockResolvedValue({ responseCode: '09' });
      await withdrawals.applyTransferWebhook(first.reference, 'Completed');
      await withdrawals.applyTransferWebhook(second.reference, 'Failed');

      expect(transfers.getStatus).toHaveBeenCalledWith({
        paymentReference: first.reference,
      });
      expect(await balanceOf(general._id)).toBe(200_000 - 2 * (50_000 + PAYOUT_FEE_KOBO));
      const after = await withdrawalModel
        .find({})
        .sort({ created_at: 1 })
        .lean();
      expect(after.map((w) => w.status)).toEqual([
        WithdrawalStatus.NEEDS_REVIEW,
        WithdrawalStatus.NEEDS_REVIEW,
      ]);
    });

    it('settles a pending payout from SafeHaven’s status, not the webhook’s', async () => {
      await fund(general._id, 100_000);
      transfers.transfer.mockResolvedValue({
        status: 'Pending',
        reference: 'SH-P',
        sessionId: 'sess-pending',
      });
      const quote = await quoteFor(general._id, 50_000);
      const pending = await withdrawals.create(
        STAFF_ID,
        { quote_id: quote.quote_id, pin: '1234' },
        'idem-tqs',
      );

      // The webhook says completed; SafeHaven says still in progress (09).
      transfers.getStatus.mockResolvedValueOnce({ responseCode: '09' });
      await withdrawals.applyTransferWebhook(pending.reference, 'Completed');
      expect(transfers.getStatus).toHaveBeenCalledWith({
        sessionId: 'sess-pending',
      });
      let w = await withdrawalModel.findOne({ reference: pending.reference });
      expect(w!.status).toBe(WithdrawalStatus.PROCESSING);

      // A webhook claiming failure doesn't refund while SafeHaven says 00.
      transfers.getStatus.mockResolvedValueOnce({ responseCode: '00' });
      await withdrawals.applyTransferWebhook(pending.reference, 'Failed');
      w = await withdrawalModel.findOne({ reference: pending.reference });
      expect(w!.status).toBe(WithdrawalStatus.COMPLETED);
      expect(await balanceOf(general._id)).toBe(100_000 - (50_000 + PAYOUT_FEE_KOBO));
    });

    it('refunds when the failure came before the transfer was even requested', async () => {
      await fund(general._id, 100_000);
      const quote = await quoteFor(general._id, 50_000);
      // The quote's enquiry session is gone, and the fresh enquiry times out.
      await moduleRef
        .get<Model<unknown>>(getModelToken(WithdrawalQuote.name))
        .updateOne(
          { _id: quote.quote_id },
          { $set: { name_enquiry_reference: null } },
        );
      // Every enquiry times out (the limit check's KYC lookup asks too).
      transfers.nameEnquiry.mockRejectedValue(new Error('timeout'));

      await expect(
        withdrawals.create(
          STAFF_ID,
          { quote_id: quote.quote_id, pin: '1234' },
          'idem-enquiry',
        ),
      ).rejects.toBeInstanceOf(ProviderException);

      expect(transfers.transfer).not.toHaveBeenCalled();
      expect(await balanceOf(general._id)).toBe(100_000);
      const [w] = await withdrawalModel.find({}).lean();
      expect(w.status).toBe(WithdrawalStatus.FAILED);
    });

    it('returns the same withdrawal for a repeated idempotency key without debiting again', async () => {
      await fund(general._id, 100_000);
      const quote = await quoteFor(general._id, 50_000);

      const first = await withdrawals.create(
        STAFF_ID,
        { quote_id: quote.quote_id, pin: '1234' },
        'idem-3',
      );
      const again = await withdrawals.create(
        STAFF_ID,
        { quote_id: quote.quote_id, pin: '1234' },
        'idem-3',
      );

      expect(again.id).toBe(first.id);
      expect(await withdrawalModel.countDocuments({})).toBe(1);
      expect(await balanceOf(general._id)).toBe(100_000 - (50_000 + PAYOUT_FEE_KOBO));
      expect(transfers.transfer).toHaveBeenCalledTimes(1);
    });

    it('never overdraws when two quotes race for the same balance', async () => {
      await fund(general._id, 60_000);
      const [q1, q2] = await Promise.all([
        quoteFor(general._id, 40_000),
        quoteFor(general._id, 40_000),
      ]);

      const outcomes = await Promise.allSettled([
        withdrawals.create(
          STAFF_ID,
          { quote_id: q1.quote_id, pin: '1234' },
          'race-1',
        ),
        withdrawals.create(
          STAFF_ID,
          { quote_id: q2.quote_id, pin: '1234' },
          'race-2',
        ),
      ]);

      const fulfilled = outcomes.filter((o) => o.status === 'fulfilled');
      const rejected = outcomes.filter(
        (o): o is PromiseRejectedResult => o.status === 'rejected',
      );
      expect(fulfilled).toHaveLength(1);
      expect(rejected).toHaveLength(1);
      expect(rejected[0].reason).toBeInstanceOf(BaseException);
      expect(await balanceOf(general._id)).toBe(60_000 - (40_000 + PAYOUT_FEE_KOBO));
      // Both attempts leave a record; only one ever debited.
      expect(
        await withdrawalModel.countDocuments({
          status: WithdrawalStatus.COMPLETED,
        }),
      ).toBe(1);
      const loser = await withdrawalModel.findOne({
        status: WithdrawalStatus.FAILED,
      });
      expect(loser?.debited_at).toBeNull();
      expect(loser?.failure_reason).toMatch(/Insufficient balance/);
    });

    it("never returns another organisation's withdrawal for a colliding idempotency key", async () => {
      await withdrawalModel.create({
        merchant_id: new Types.ObjectId().toString(),
        purpose_id: new Types.ObjectId().toString(),
        initiated_by: new Types.ObjectId().toString(),
        amount_kobo: 1_000,
        fee_kobo: 0,
        total_debit_kobo: 1_000,
        status: WithdrawalStatus.COMPLETED,
        reference: 'BPW-FOREIGN',
        beneficiary: {
          bank_name: 'X',
          bank_code: '000',
          account_number: '0000000000',
          account_name: 'X',
        },
        idempotency_key: 'shared-key',
      });
      // Same key, our organisation: it must fall through to a real attempt (unknown quote → 404),
      // not hand back the foreign record.
      await expect(
        withdrawals.create(
          STAFF_ID,
          { quote_id: new Types.ObjectId().toString(), pin: '1234' },
          'shared-key',
        ),
      ).rejects.toThrow('Quote not found');
    });

    it('refuses a used or expired quote', async () => {
      await fund(general._id, 100_000);
      const quote = await quoteFor(general._id, 50_000);
      await withdrawals.create(
        STAFF_ID,
        { quote_id: quote.quote_id, pin: '1234' },
        'idem-4',
      );

      await expect(
        withdrawals.create(
          STAFF_ID,
          { quote_id: quote.quote_id, pin: '1234' },
          'idem-5',
        ),
      ).rejects.toThrow('already been used');
      expect(await balanceOf(general._id)).toBe(100_000 - (50_000 + PAYOUT_FEE_KOBO));
    });

    it('a confirmed reversal refunds a pending payout exactly once', async () => {
      await fund(general._id, 100_000);
      transfers.transfer.mockResolvedValue({
        status: 'Pending',
        reference: 'SH-P',
        sessionId: 'sess-reversed',
      });
      transfers.getStatus.mockResolvedValue({ status: 'Reversed' });
      const quote = await quoteFor(general._id, 50_000);
      const pending = await withdrawals.create(
        STAFF_ID,
        { quote_id: quote.quote_id, pin: '1234' },
        'idem-6',
      );
      expect(pending.status).toBe('processing');
      expect(await balanceOf(general._id)).toBe(100_000 - (50_000 + PAYOUT_FEE_KOBO));

      await withdrawals.applyTransferWebhook(pending.reference, 'Reversed');
      await withdrawals.applyTransferWebhook(pending.reference, 'Reversed');
      // Once final, a later answer changes nothing.
      transfers.getStatus.mockResolvedValue({ responseCode: '00' });
      await withdrawals.applyTransferWebhook(pending.reference, 'Completed');

      expect(await balanceOf(general._id)).toBe(100_000);
      const w = await withdrawalModel
        .findOne({ reference: pending.reference })
        .lean();
      expect(w!.status).toBe(WithdrawalStatus.FAILED);
    });
  });

  // ─── Pockets: moving money between a business's purposes ──────────────────

  describe('moving money between pockets', () => {
    /** ₦5,000 in; ₦4,984.25 lands in General after the ₦15.75 fee. */
    const FUNDED = net(5_000);
    const becomeBusiness = () =>
      merchantModel.updateOne(
        { _id: merchant._id },
        { $set: { type: OrganisationType.BUSINESS, type_detail: 'Retail' } },
      );
    // Through the ledger, not a raw $set, so reconciliation stays meaningful.
    const fundGeneral = () =>
      creditViaWebhook({
        creditAccountNumber: ACCOUNT_NUMBER,
        amountNaira: 5000,
        reference: `fund-${Date.now()}-${Math.random()}`,
        payerName: 'Chidi Okeke',
      });
    const move = (amountKobo: number, key: string) =>
      moves.move(
        STAFF_ID,
        {
          from_purpose_id: general._id.toString(),
          to_purpose_id: building._id.toString(),
          amount_kobo: amountKobo,
        },
        key,
      );
    const reconciled = async () =>
      (await recovery.reconcile(merchant._id.toString())).ok;
    const markersOn = async (id: Types.ObjectId) =>
      (await purposeModel.findById(id).lean())!.pending_moves ?? [];
    /** A move record as a crashed process would have left it, two minutes old. */
    const interrupted = async (amountKobo: number) => {
      const record = await moveModel.create({
        merchant_id: merchant._id.toString(),
        from_purpose_id: general._id.toString(),
        to_purpose_id: building._id.toString(),
        amount_kobo: amountKobo,
        initiated_by: STAFF_ID,
        status: PurposeMoveStatus.PENDING,
        reference: `BPM-TEST-${Math.random()}`,
        idempotency_key: `crash-${Math.random()}`,
      });
      await moveModel.collection.updateOne(
        { _id: record._id },
        { $set: { created_at: new Date(Date.now() - 2 * 60_000) } },
      );
      return record;
    };

    beforeEach(async () => {
      await becomeBusiness();
      await fundGeneral();
    });

    it('moves the amount, leaves no markers behind and keeps the ledger reconciled', async () => {
      const result = await move(200_000, 'move-1');

      expect(result).toMatchObject({
        status: 'completed',
        amount_kobo: 200_000,
        from: { name: 'General', balance_kobo: FUNDED - 200_000 },
        to: { name: 'Building Fund', balance_kobo: 200_000 },
      });
      expect(await balanceOf(general._id)).toBe(FUNDED - 200_000);
      expect(await balanceOf(building._id)).toBe(200_000);
      const [record] = await moveModel.find({}).lean();
      expect(record.status).toBe(PurposeMoveStatus.COMPLETED);
      expect(record.reference).toMatch(/^BPM-/);
      expect(await markersOn(general._id)).toEqual([]);
      expect(await markersOn(building._id)).toEqual([]);
      expect(await reconciled()).toBe(true);
    });

    it('moves once for a repeated idempotency key', async () => {
      const first = await move(200_000, 'move-2');
      const again = await move(200_000, 'move-2');

      expect(again.id).toBe(first.id);
      expect(await moveModel.countDocuments({})).toBe(1);
      expect(await balanceOf(general._id)).toBe(FUNDED - 200_000);
      expect(await balanceOf(building._id)).toBe(200_000);
    });

    it('applies a move once when its request, retries and the recovery job all race', async () => {
      const outcomes = await Promise.allSettled([
        move(200_000, 'move-race'),
        move(200_000, 'move-race'),
        move(200_000, 'move-race'),
        moves.resumeInterrupted(new Date(Date.now() + 5 * 60_000)),
      ]);
      // Every request either got the move or was told it's in progress.
      for (const o of outcomes) {
        if (o.status === 'rejected') {
          expect(String(o.reason)).toMatch(/still being processed/);
        }
      }
      await moves.resumeInterrupted(new Date(Date.now() + 5 * 60_000));

      expect(await moveModel.countDocuments({})).toBe(1);
      expect(await balanceOf(general._id)).toBe(FUNDED - 200_000);
      expect(await balanceOf(building._id)).toBe(200_000);
      expect(await markersOn(general._id)).toEqual([]);
      expect(await reconciled()).toBe(true);
    });

    it('never overdraws when two moves race for the same balance', async () => {
      const results = await Promise.allSettled([
        move(300_000, 'race-1'),
        move(300_000, 'race-2'),
      ]);

      expect(results.map((r) => r.status).sort()).toEqual([
        'fulfilled',
        'rejected',
      ]);
      expect(await balanceOf(general._id)).toBe(FUNDED - 300_000);
      expect(await balanceOf(building._id)).toBe(300_000);
      expect(await markersOn(general._id)).toEqual([]);
      expect(await markersOn(building._id)).toEqual([]);
      expect(await reconciled()).toBe(true);
    });

    it('refuses more than the pocket holds, the same pocket twice and a pocket that is not theirs', async () => {
      await expect(move(FUNDED + 1, 'bad-1')).rejects.toThrow(
        /not enough for this move/,
      );
      await expect(
        moves.move(
          STAFF_ID,
          {
            from_purpose_id: general._id.toString(),
            to_purpose_id: general._id.toString(),
            amount_kobo: 1_000,
          },
          'bad-2',
        ),
      ).rejects.toBeInstanceOf(ValidationException);
      await expect(
        moves.move(
          STAFF_ID,
          {
            from_purpose_id: general._id.toString(),
            to_purpose_id: new Types.ObjectId().toString(),
            amount_kobo: 1_000,
          },
          'bad-3',
        ),
      ).rejects.toThrow('Pocket not found');

      expect(await balanceOf(general._id)).toBe(FUNDED);
      expect(await moveModel.countDocuments({})).toBe(0);
    });

    it('is refused for a non-profit, whose purposes hold designated gifts', async () => {
      await merchantModel.updateOne(
        { _id: merchant._id },
        { $set: { type: OrganisationType.NON_PROFIT } },
      );

      await expect(move(100_000, 'np-1')).rejects.toMatchObject({
        status: 403,
      });
      expect(await balanceOf(general._id)).toBe(FUNDED);
    });

    it('finishes a move that died before either leg ran', async () => {
      await interrupted(100_000);

      expect(await moves.resumeInterrupted()).toBe(1);

      expect(await balanceOf(general._id)).toBe(FUNDED - 100_000);
      expect(await balanceOf(building._id)).toBe(100_000);
      const [record] = await moveModel.find({}).lean();
      expect(record.status).toBe(PurposeMoveStatus.COMPLETED);
      expect(await reconciled()).toBe(true);
    });

    it('finishes a move that died after the debit, crediting exactly once', async () => {
      const record = await interrupted(100_000);
      const markers = moveMarkers(record._id.toString());
      // What the dead process had done: held the destination, debited the source.
      await purposeModel.updateOne(
        { _id: building._id },
        { $push: { pending_moves: markers.hold } },
      );
      await purposeModel.updateOne(
        { _id: general._id },
        {
          $inc: { balance_kobo: -100_000 },
          $push: { pending_moves: markers.out },
        },
      );
      // Caught mid-flight, the ledger still adds up: the debit leg is counted.
      expect(await reconciled()).toBe(true);

      await moves.resumeInterrupted();
      await moves.resumeInterrupted(); // a second pass changes nothing

      expect(await balanceOf(general._id)).toBe(FUNDED - 100_000);
      expect(await balanceOf(building._id)).toBe(100_000);
      expect(await markersOn(general._id)).toEqual([]);
      expect(await markersOn(building._id)).toEqual([]);
      expect(await reconciled()).toBe(true);
    });

    it('closes an interrupted move as failed when the money is no longer there', async () => {
      await interrupted(FUNDED + 50_000);

      await moves.resumeInterrupted();

      const [record] = await moveModel.find({}).lean();
      expect(record.status).toBe(PurposeMoveStatus.FAILED);
      expect(await balanceOf(general._id)).toBe(FUNDED);
      expect(await balanceOf(building._id)).toBe(0);
      expect(await markersOn(building._id)).toEqual([]);
      expect(await reconciled()).toBe(true);
    });

    it('leaves a move younger than a minute to the request that owns it', async () => {
      const record = await interrupted(100_000);
      await moveModel.collection.updateOne(
        { _id: record._id },
        { $set: { created_at: new Date() } },
      );

      expect(await moves.resumeInterrupted()).toBe(0);
      expect(await balanceOf(general._id)).toBe(FUNDED);
    });

    it('will not delete a pocket that money is on its way to', async () => {
      const record = await interrupted(100_000);
      await purposeModel.updateOne(
        { _id: building._id },
        { $push: { pending_moves: moveMarkers(record._id.toString()).hold } },
      );

      await expect(
        purposes.remove(STAFF_ID, building._id.toString()),
      ).rejects.toThrow(/Money is moving into or out of this pocket/);

      await moves.resumeInterrupted();
      expect(await balanceOf(building._id)).toBe(100_000);
    });

    it('shows the move in each pocket’s own history, and not in the organisation feed', async () => {
      await move(200_000, 'history-1');
      const merchantId = merchant._id.toString();

      const inGeneral = await activity.recentActivity(merchantId, {
        limit: 10,
        purposeId: general._id.toString(),
      });
      const inBuilding = await activity.recentActivity(merchantId, {
        limit: 10,
        purposeId: building._id.toString(),
      });
      const feed = await activity.recentActivity(merchantId, { limit: 10 });

      expect(
        inGeneral.map((i) => [i.type, i.counterparty_name, i.amount_kobo]),
      ).toContainEqual(['move_out', 'Building Fund', 200_000]);
      expect(
        inBuilding.map((i) => [i.type, i.counterparty_name, i.amount_kobo]),
      ).toEqual([['move_in', 'General', 200_000]]);
      expect(feed.map((i) => i.type)).toEqual(['donation']);
    });

    it('lets a withdrawal leave a pocket that was filled by a move', async () => {
      await move(200_000, 'then-withdraw');
      const quote = await withdrawals.quote(STAFF_ID, {
        purpose_id: building._id.toString(),
        amount_kobo: 100_000,
      });
      await withdrawals.create(
        STAFF_ID,
        { quote_id: quote.quote_id, pin: '1234' },
        'pocket-payout',
      );

      expect(await balanceOf(building._id)).toBe(
        200_000 - 100_000 - PAYOUT_FEE_KOBO,
      );
      expect(await reconciled()).toBe(true);
    });
  });

  // ─── Fee sweep: BridgePay's fees out of the sub-account ────────────────────

  describe('fee sweep', () => {
    let sweeps: MerchantFeeSweepService;
    beforeAll(() => {
      sweeps = moduleRef.get(MerchantFeeSweepService);
    });
    beforeEach(() => {
      config.SAFEHAVEN_REVENUE_ACCOUNT = '0119999999';
    });
    afterEach(() => {
      config.SAFEHAVEN_REVENUE_ACCOUNT = '';
      config.SAFEHAVEN_MOCK_ENABLED = 'false';
    });
    const holds = (naira: number) =>
      accounts.getAccount.mockResolvedValue({ accountBalance: naira });
    /**
     * 70 bank-transfer gifts of ₦1,000 booked under the earlier pricing, when
     * BridgePay kept ₦15.75 of each: ₦1,102.50 earned. Fees from then are
     * still BridgePay's.
     */
    const GIFTS = 70;
    const OLD_GIFT_FEE = 1_575;
    const EARNED = GIFTS * OLD_GIFT_FEE; // 110,250 kobo
    const TO_PURPOSES = GIFTS * (100_000 - OLD_GIFT_FEE);
    const giveSeventy = async (tag: string) => {
      for (let i = 0; i < GIFTS; i++) {
        await donations.record({
          merchantId: merchant._id.toString(),
          amountKobo: 100_000,
          source: DonationSource.TRANSFER,
          donorName: 'Chidi Okeke',
          providerReference: `${tag}-${i}`,
          bankChargeKobo: OLD_GIFT_FEE,
        });
      }
      // As the earlier pricing booked them: no "charged by the bank" mark.
      await donationModel.updateMany(
        { provider_reference: { $regex: `^${tag}-` } },
        { $unset: { 'fee_breakdown.charged_by_bank': '' } },
      );
    };

    it('never sweeps the bank’s own charge on money received', async () => {
      for (let i = 0; i < GIFTS; i++) {
        await donations.record({
          merchantId: merchant._id.toString(),
          amountKobo: 100_000,
          source: DonationSource.TRANSFER,
          donorName: 'Chidi Okeke',
          providerReference: `sweep-new-${i}`,
          bankChargeKobo: OLD_GIFT_FEE,
        });
      }
      holds(GIFTS * 1_000);

      accounts.getAccount.mockClear();
      expect(await sweeps.sweepOne(merchant._id.toString())).toMatchObject({
        swept: false,
        reason: 'nothing to sweep',
      });
      expect(transfers.transfer).not.toHaveBeenCalled();
      // Owing nothing, SafeHaven is not even asked for the balance.
      expect(accounts.getAccount).not.toHaveBeenCalled();
    });

    it('sweeps a gift’s BridgePay fee as soon as it is credited', async () => {
      await giveSeventy('sweep-event');
      holds(70_000);
      transfers.nameEnquiry.mockResolvedValue({
        sessionId: 'sess-rev',
        accountName: 'BRIDGEPAY REVENUE',
      });
      transfers.transfer.mockResolvedValue({
        status: 'Completed',
        sessionId: 'sess-sweep-event',
      });

      await sweeps.onFeeEarned({
        merchant_id: merchant._id.toString(),
        source_reference: 'BPD-TEST',
      });

      expect(transfers.transfer).toHaveBeenCalledTimes(1);
      expect(transfers.transfer).toHaveBeenCalledWith(
        expect.objectContaining({
          beneficiaryAccountNumber: '0119999999',
          amount: EARNED / 100,
          narration: 'BridgePay fee for BPD-TEST',
        }),
      );
    });

    it('backfills every organisation still owed, once, and never twice', async () => {
      // Fees the old daily sweep had not yet taken at the switch-over.
      await giveSeventy('sweep-backfill');
      holds(70_000);
      transfers.nameEnquiry.mockResolvedValue({
        sessionId: 'sess-rev',
        accountName: 'BRIDGEPAY REVENUE',
      });
      transfers.transfer.mockResolvedValue({
        status: 'Completed',
        sessionId: 'sess-sweep-backfill',
      });

      await Promise.all([sweeps.sweepAll(), sweeps.sweepAll()]);
      expect(transfers.transfer).toHaveBeenCalledTimes(1);
      expect(transfers.transfer).toHaveBeenCalledWith(
        expect.objectContaining({ amount: EARNED / 100 }),
      );

      holds(TO_PURPOSES / 100);
      transfers.transfer.mockClear();
      await sweeps.sweepAll();
      expect(transfers.transfer).not.toHaveBeenCalled();
    });

    it('sends one sweep when two start at once (the backfill and an operator)', async () => {
      await giveSeventy('sweep-race');
      holds(70_000);
      transfers.nameEnquiry.mockResolvedValue({
        sessionId: 'sess-rev',
        accountName: 'BRIDGEPAY REVENUE',
      });
      transfers.transfer.mockResolvedValue({
        status: 'Completed',
        sessionId: 'sess-sweep-race',
      });

      const outcomes = await Promise.all([
        sweeps.sweepOne(merchant._id.toString()),
        sweeps.sweepOne(merchant._id.toString()),
      ]);

      expect(outcomes.filter((o) => o.swept)).toHaveLength(1);
      expect(transfers.transfer).toHaveBeenCalledTimes(1);
      // And the lock is released for the next run.
      const after = await merchantModel.findById(merchant._id).lean();
      expect(after!.fee_sweep_lock_until).toBeNull();
    });

    it('moves exactly the earned fees to the revenue account, and leaves unannounced money', async () => {
      await giveSeventy('sweep-1');
      // SafeHaven holds the ₦70,000 given, plus ₦10 that never had a webhook.
      holds(70_010);
      transfers.nameEnquiry.mockResolvedValue({
        sessionId: 'sess-rev',
        accountName: 'BRIDGEPAY REVENUE',
      });
      transfers.transfer.mockResolvedValue({
        status: 'Completed',
        sessionId: 'sess-sweep-1',
      });

      const outcome = await sweeps.sweepOne(merchant._id.toString());

      expect(outcome).toMatchObject({
        swept: true,
        amount_kobo: EARNED,
        status: FeeSweepStatus.COMPLETED,
      });
      const [sent] = transfers.transfer.mock.calls[0] as [
        {
          debitAccountNumber: string;
          beneficiaryAccountNumber: string;
          amount: number;
          paymentReference: string;
        },
      ];
      expect(sent).toMatchObject({
        debitAccountNumber: ACCOUNT_NUMBER,
        beneficiaryAccountNumber: '0119999999',
        amount: EARNED / 100,
      });
      expect(sent.paymentReference).toMatch(/^BPS-/);
      // The purposes are untouched: the fee was never theirs.
      expect(await balanceOf(general._id)).toBe(TO_PURPOSES);

      // Nothing more is owed, so nothing more moves (the ₦10 stays).
      holds(TO_PURPOSES / 100 + 10);
      transfers.transfer.mockClear();
      expect(await sweeps.sweepOne(merchant._id.toString())).toMatchObject({
        swept: false,
        reason: 'nothing to sweep',
      });
      expect(transfers.transfer).not.toHaveBeenCalled();
    });

    it('never takes more than is spare, and holds an unanswered sweep for review', async () => {
      await giveSeventy('sweep-2');
      // ₦1,102.50 earned, but only ₦1,000 beyond what the purpose is owed.
      holds(TO_PURPOSES / 100 + 1_000);
      transfers.nameEnquiry.mockResolvedValue({
        sessionId: 'sess-rev',
        accountName: 'BRIDGEPAY REVENUE',
      });
      transfers.transfer.mockRejectedValueOnce(new Error('socket hang up'));

      const outcome = await sweeps.sweepOne(merchant._id.toString());

      expect(outcome).toMatchObject({
        swept: true,
        amount_kobo: 100_000,
        status: FeeSweepStatus.NEEDS_REVIEW,
      });
      const summary = await sweeps.summary(merchant._id.toString());
      expect(summary).toMatchObject({
        fees_earned_kobo: EARNED,
        fees_swept_kobo: 100_000,
        fees_unswept_kobo: EARNED - 100_000,
      });
      // Held as possibly taken: the next run doesn't take it again, only
      // the rest still owed.
      holds(TO_PURPOSES / 100 + 1_000);
      const again = await sweeps.sweepOne(merchant._id.toString());
      expect(again.amount_kobo).toBe(EARNED - 100_000);
    });

    it('sweeps a completed transfer’s BridgePay fee at once, labelled with the transfer', async () => {
      await purposeModel.updateOne(
        { _id: general._id },
        { $set: { balance_kobo: 100_000 } },
      );
      transfers.nameEnquiry.mockResolvedValue({
        sessionId: 'sess-x',
        accountName: 'GRACE CHAPEL LAGOS',
      });
      transfers.transfer.mockResolvedValue({
        status: 'Completed',
        sessionId: 'sess-out',
      });
      const quote = await withdrawals.quote(STAFF_ID, {
        purpose_id: general._id.toString(),
        amount_kobo: 50_000,
      });
      // After the payout SafeHaven holds what the purpose is owed, plus
      // BridgePay's ₦5 (₦10.75 of the ₦15.75 was the bank's own charge).
      holds((100_000 - 51_575 + 500) / 100);

      const payout = await withdrawals.create(
        STAFF_ID,
        { quote_id: quote.quote_id, pin: '1234' },
        'sweep-after-transfer',
      );
      // The sweep runs in the background once the payout completes.
      let sweep: { amount_kobo: number } | null = null;
      for (let i = 0; i < 120 && !sweep; i++) {
        await new Promise((r) => setTimeout(r, 25));
        sweep = await moduleRef
          .get<Model<{ source_reference: string | null; amount_kobo: number }>>(
            getModelToken(MerchantFeeSweep.name),
          )
          .findOne({ source_reference: payout.reference })
          .lean();
      }

      expect(sweep).toMatchObject({ amount_kobo: 500 });
      const calls = transfers.transfer.mock.calls as [{ narration: string; amount: number }][];
      const [feeCall] = calls[calls.length - 1];
      expect(feeCall).toMatchObject({
        narration: `BridgePay fee for ${payout.reference}`,
        amount: 5,
      });
    });

    it('does nothing without a revenue account, or with SafeHaven mocked', async () => {
      config.SAFEHAVEN_REVENUE_ACCOUNT = '';
      expect(await sweeps.sweepOne(merchant._id.toString())).toEqual({
        swept: false,
        reason: 'sweeping is off',
      });
      config.SAFEHAVEN_REVENUE_ACCOUNT = '0119999999';
      config.SAFEHAVEN_MOCK_ENABLED = 'true';
      expect(await sweeps.sweepOne(merchant._id.toString())).toEqual({
        swept: false,
        reason: 'sweeping is off',
      });
      expect(transfers.transfer).not.toHaveBeenCalled();
    });
  });

  // ─── A business collects payments, not gifts ──────────────────────────────

  describe('business wording', () => {
    const credit = (reference: string) =>
      creditViaWebhook({
        creditAccountNumber: ACCOUNT_NUMBER,
        amountNaira: 5000,
        reference,
        payerName: 'Chidi Okeke',
        narration: 'Order 17',
      });

    it('notifies a business of a payment, in the same ledger as a gift', async () => {
      await merchantModel.updateOne(
        { _id: merchant._id },
        { $set: { type: OrganisationType.BUSINESS, type_detail: 'Retail' } },
      );

      expect(await credit('pay-1')).toBe(true);
      await settle();

      const [notice] = await notificationModel.find({}).lean();
      expect(notice.title).toBe('Payment received');
      expect(notice.message).toMatch(/^Chidi O\. paid ₦5,000 into General\.$/);
      // Same record, same fee, same credit as a gift.
      const [record] = await donationModel.find({}).lean();
      expect(record.net_kobo).toBe(net(5_000));
      expect(await balanceOf(general._id)).toBe(net(5_000));
    });

    it('keeps the gift wording for a non-profit', async () => {
      expect(await credit('gift-1')).toBe(true);
      await settle();

      const [notice] = await notificationModel.find({}).lean();
      expect(notice.title).toBe('Gift received');
      expect(notice.message).toMatch(/^Chidi O\. gave ₦5,000 to General\.$/);
    });

    it('heads the export with "Paid by" for a business and "Donor" for a non-profit', async () => {
      await credit('row-1');
      // The export's month is the Africa/Lagos one (UTC+1).
      const month = new Date(Date.now() + 3_600_000).toISOString().slice(0, 7);

      const gifts = await donations.exportCsv(STAFF_ID, { month });
      expect(gifts.split('\r\n')[0]).toContain('Purpose,Donor,Donor email');

      await merchantModel.updateOne(
        { _id: merchant._id },
        { $set: { type: OrganisationType.BUSINESS } },
      );
      const payments = await donations.exportCsv(STAFF_ID, { month });
      expect(payments.split('\r\n')[0]).toContain(
        'Purpose,Paid by,Payer email',
      );
      // Only the heading changes; the rows are the same records.
      expect(payments.split('\r\n').slice(1)).toEqual(
        gifts.split('\r\n').slice(1),
      );
    });
  });

  // ─── Transfers to other accounts ──────────────────────────────────────────

  describe('transfers to other accounts', () => {
    const RECIPIENT = { bank_code: '000015', account_number: '2000000001' };

    const becomeBusiness = () =>
      merchantModel.updateOne(
        { _id: merchant._id },
        { $set: { type: OrganisationType.BUSINESS, type_detail: 'Retail' } },
      );
    const fund = async (purposeId: Types.ObjectId, kobo: number) =>
      purposeModel.updateOne(
        { _id: purposeId },
        { $set: { balance_kobo: kobo } },
      );
    const quoteFor = (
      amountKobo: number,
      extra: Record<string, unknown> = {},
    ) =>
      merchantTransfers.quote(STAFF_ID, {
        purpose_id: general._id.toString(),
        amount_kobo: amountKobo,
        ...RECIPIENT,
        ...extra,
      });
    const send = (quoteId: string, key: string) =>
      merchantTransfers.create(
        STAFF_ID,
        { quote_id: quoteId, pin: '1234' },
        key,
      );

    beforeEach(() => {
      transfers.nameEnquiry.mockResolvedValue({
        sessionId: 'sess-recipient',
        accountName: 'ADA OBI VENTURES',
      });
    });

    it('is open to a business exactly as it is to a non-profit', async () => {
      // Every other test here runs as the default non-profit organisation.
      await becomeBusiness();
      await fund(general._id, 100_000);

      const overview = await withdrawals.getOverview(STAFF_ID);
      expect(overview.transfers).toMatchObject({
        can_transfer: true,
        blocked_reason: null,
      });

      const quote = await quoteFor(50_000);
      await expect(send(quote.quote_id, 'business-1')).resolves.toMatchObject({
        kind: 'transfer',
        status: 'completed',
      });
      expect(await balanceOf(general._id)).toBe(
        100_000 - 50_000 - TRANSFER_FEE_KOBO,
      );
    });

    it('answers 403, not 401, when the organisation may not transfer', async () => {
      await merchantModel.updateOne(
        { _id: merchant._id },
        { $set: { status: MerchantStatus.SUSPENDED } },
      );

      const refusal = merchantTransfers.getBanks(STAFF_ID);
      await expect(refusal).rejects.toBeInstanceOf(CustomException);
      await expect(refusal).rejects.toMatchObject({ status: 403 });
    });

    it('lists BridgePay first, then the banks by name', async () => {
      const banks = await merchantTransfers.getBanks(STAFF_ID);

      expect(banks).toEqual([
        {
          code: BRIDGEPAY_BANK_CODE,
          name: 'BridgePay (Safe Haven MFB)',
          is_bridgepay: true,
          logo_url: null,
        },
        {
          code: '000013',
          name: 'GTBank',
          is_bridgepay: false,
          logo_url: '/public/bank-logos/guaranty-trust-bank.png',
        },
        {
          code: '000015',
          name: 'Zenith Bank',
          is_bridgepay: false,
          logo_url: '/public/bank-logos/zenith-bank.png',
        },
      ]);
    });

    it('sends to the confirmed recipient, debiting amount plus fee from the purpose', async () => {
      await fund(general._id, 100_000);

      const recipient = await merchantTransfers.resolve(STAFF_ID, RECIPIENT);
      expect(recipient).toEqual({
        ...RECIPIENT,
        bank_name: 'Zenith Bank',
        account_name: 'ADA OBI VENTURES',
      });

      const quote = await quoteFor(50_000, { narration: 'Invoice 204' });
      expect(quote.total_debit_kobo).toBe(50_000 + TRANSFER_FEE_KOBO);
      expect(quote.beneficiary).toEqual({
        bank_name: 'Zenith Bank',
        account_name: 'ADA OBI VENTURES',
        account_last4: '0001',
        verified: true,
      });

      const result = await send(quote.quote_id, 'transfer-1');
      await settle();

      expect(result).toMatchObject({
        status: 'completed',
        kind: 'transfer',
        beneficiary: {
          account_name: 'ADA OBI VENTURES',
          account_last4: '0001',
        },
      });
      expect(await balanceOf(general._id)).toBe(
        100_000 - 50_000 - TRANSFER_FEE_KOBO,
      );
      expect(transfers.transfer).toHaveBeenCalledWith(
        expect.objectContaining({
          amount: 500,
          debitAccountNumber: ACCOUNT_NUMBER,
          beneficiaryBankCode: '000015',
          beneficiaryAccountNumber: '2000000001',
          beneficiaryAccountName: 'ADA OBI VENTURES',
          nameEnquiryReference: 'sess-recipient',
          narration: 'Grace Chapel Lagos: Invoice 204',
          paymentReference: result.reference,
        }),
      );
      const [stored] = await withdrawalModel.find({}).lean();
      expect(stored).toMatchObject({
        kind: WithdrawalKind.TRANSFER,
        narration: 'Invoice 204',
        beneficiary: { bank_code: '000015', account_number: '2000000001' },
      });
      expect(
        await notificationModel.countDocuments({ title: 'Transfer completed' }),
      ).toBe(1);
    });

    it('uses the bank’s name for the recipient, never one sent by the client', async () => {
      await fund(general._id, 100_000);

      const quote = await quoteFor(50_000, { account_name: 'SOMEONE ELSE' });

      expect(quote.beneficiary.account_name).toBe('ADA OBI VENTURES');
    });

    it('refunds the purpose when the bank rejects the transfer', async () => {
      await fund(general._id, 100_000);
      const quote = await quoteFor(50_000);
      transfers.transfer.mockRejectedValueOnce(
        new BadRequestException('Invalid Account'),
      );

      await expect(send(quote.quote_id, 'transfer-2')).rejects.toBeInstanceOf(
        ProviderException,
      );

      expect(await balanceOf(general._id)).toBe(100_000);
      const [w] = await withdrawalModel.find({}).lean();
      expect([w.kind, w.status]).toEqual(['transfer', WithdrawalStatus.FAILED]);
    });

    it('a transfer quote cannot be confirmed as a withdrawal, nor the reverse', async () => {
      await fund(general._id, 200_000);
      const transferQuote = await quoteFor(50_000);
      const withdrawalQuote = await withdrawals.quote(STAFF_ID, {
        purpose_id: general._id.toString(),
        amount_kobo: 50_000,
      });

      await expect(
        withdrawals.create(
          STAFF_ID,
          { quote_id: transferQuote.quote_id, pin: '1234' },
          'cross-1',
        ),
      ).rejects.toThrow('Quote not found');
      await expect(send(withdrawalQuote.quote_id, 'cross-2')).rejects.toThrow(
        'Quote not found',
      );

      expect(await withdrawalModel.countDocuments({})).toBe(0);
      expect(await balanceOf(general._id)).toBe(200_000);
      expect(transfers.transfer).not.toHaveBeenCalled();
    });

    it('returns the same transfer for a repeated idempotency key', async () => {
      await fund(general._id, 100_000);
      const quote = await quoteFor(50_000);

      const first = await send(quote.quote_id, 'transfer-3');
      const again = await send(quote.quote_id, 'transfer-3');

      expect(again.id).toBe(first.id);
      expect(await balanceOf(general._id)).toBe(
        100_000 - 50_000 - TRANSFER_FEE_KOBO,
      );
      expect(transfers.transfer).toHaveBeenCalledTimes(1);
    });

    it('prices from the sheet: interbank by amount, BridgePay to BridgePay free up to ₦5,000', async () => {
      await fund(general._id, 1_000_000);

      const interbank = await quoteFor(50_000);
      expect(interbank.fee_kobo).toBe(TRANSFER_FEE_KOBO);
      expect(interbank.fee_breakdown).toEqual({
        tier: 'tier_1',
        internal: false,
        bank_fee_kobo: 1_000,
        vat_kobo: 75,
        bridgepay_fee_kobo: 500,
        total_kobo: TRANSFER_FEE_KOBO,
        // Priced under the pricing version in force (the stub serves 1).
        pricing_version: 1,
      });

      const toBridgePay = {
        bank_code: BRIDGEPAY_BANK_CODE,
        account_number: '2000000009',
      };
      const small = await quoteFor(500_000, toBridgePay);
      expect(small.fee_kobo).toBe(0);
      expect(small.total_debit_kobo).toBe(500_000);

      const large = await quoteFor(500_001, toBridgePay);
      expect(large.fee_kobo).toBe(1_000);
      expect(large.fee_breakdown).toMatchObject({
        internal: true,
        tier: null,
        vat_kobo: 0,
      });

      // The breakdown travels with the transfer it priced.
      const sent = await send(interbank.quote_id, 'priced-1');
      expect(sent.fee_breakdown).toEqual(interbank.fee_breakdown);
    });

    it('refuses the organisation’s own BridgePay account and unknown banks', async () => {
      await fund(general._id, 100_000);

      await expect(
        merchantTransfers.resolve(STAFF_ID, {
          bank_code: BRIDGEPAY_BANK_CODE,
          account_number: ACCOUNT_NUMBER,
        }),
      ).rejects.toThrow(/own BridgePay account/);
      await expect(
        merchantTransfers.resolve(STAFF_ID, {
          bank_code: '777777',
          account_number: '2000000001',
        }),
      ).rejects.toBeInstanceOf(ValidationException);
      expect(transfers.nameEnquiry).not.toHaveBeenCalled();
    });

    it('refuses an account the bank cannot confirm', async () => {
      await fund(general._id, 100_000);
      transfers.nameEnquiry.mockRejectedValue(new Error('Account not found'));

      await expect(
        merchantTransfers.resolve(STAFF_ID, RECIPIENT),
      ).rejects.toThrow(/couldn’t confirm that account/);
      await expect(quoteFor(50_000)).rejects.toBeInstanceOf(
        ValidationException,
      );
    });

    it('caps a single transfer and the day’s total, and frees the day when one fails', async () => {
      await fund(general._id, 1_000_000);
      Object.assign(tierLimits, {
        single_limit: 100_000,
        daily_limit: 150_000,
      });

      await expect(quoteFor(120_000)).rejects.toThrow(
        /most you can send in one transfer is ₦1,000/,
      );

      const first = await quoteFor(100_000);
      await send(first.quote_id, 'limit-1');
      await expect(quoteFor(60_000)).rejects.toThrow(
        /today’s transfer limit of ₦1,500\. You can still send ₦500 today/,
      );

      // Priced while there was room, confirmed after the room was used up.
      const second = await quoteFor(50_000);
      const third = await quoteFor(50_000);
      await send(second.quote_id, 'limit-2');
      await expect(send(third.quote_id, 'limit-3')).rejects.toThrow(
        /reached today’s transfer limit/,
      );
      expect(await withdrawalModel.countDocuments({})).toBe(2);

      // A failed (refunded) transfer gives its amount back to the day.
      await withdrawalModel.updateOne(
        { idempotency_key: 'limit-2' },
        { $set: { status: WithdrawalStatus.FAILED } },
      );
      const overview = await withdrawals.getOverview(STAFF_ID);
      expect(overview.transfers).toEqual({
        can_transfer: true,
        blocked_reason: null,
        limits: {
          kyc_level: null,
          single_limit_kobo: 100_000,
          daily_limit_kobo: 150_000,
          used_today_kobo: 100_000,
          daily_remaining_kobo: 50_000,
        },
      });
    });

    it('counts settlement withdrawals against the day, as SafeHaven does', async () => {
      await fund(general._id, 1_000_000);
      Object.assign(tierLimits, {
        single_limit: 300_000,
        daily_limit: 300_000,
      });

      // ₦2,000 to the settlement account uses most of today's ₦3,000.
      const payout = await withdrawals.quote(STAFF_ID, {
        purpose_id: general._id.toString(),
        amount_kobo: 200_000,
      });
      await withdrawals.create(
        STAFF_ID,
        { quote_id: payout.quote_id, pin: '1234' },
        'payout-1',
      );

      // Refused as soon as it's priced: ₦1,000 is all that's left today.
      await expect(quoteFor(150_000)).rejects.toThrow(
        /You can still send ₦1,000 today/,
      );
    });

    it('two payouts at the same moment can’t both pass a limit only one fits', async () => {
      await fund(general._id, 1_000_000);
      Object.assign(tierLimits, {
        single_limit: 200_000,
        daily_limit: 200_000,
      });
      const [a, b] = await Promise.all([quoteFor(150_000), quoteFor(150_000)]);
      const results = await Promise.allSettled([
        send(a.quote_id, 'race-a'),
        send(b.quote_id, 'race-b'),
      ]);
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      expect(transfers.transfer).toHaveBeenCalledTimes(1);
    });

    it('stays locked for an organisation that is not yet approved', async () => {
      await merchantModel.updateOne(
        { _id: merchant._id },
        { $set: { status: MerchantStatus.PENDING_APPROVAL } },
      );

      await expect(quoteFor(50_000)).rejects.toThrow(
        /Transfers unlock once BridgePay has approved/,
      );
      const overview = await withdrawals.getOverview(STAFF_ID);
      expect(overview.transfers).toMatchObject({
        can_transfer: false,
        blocked_reason: expect.stringContaining('approved') as string,
      });
    });

    it('lists payments in and transfers out for operations, newest first', async () => {
      await fund(general._id, 1_000_000);
      const quote = await quoteFor(50_000);
      const sent = await send(quote.quote_id, 'admin-history-1');
      await donations.record({
        merchantId: merchant._id.toString(),
        amountKobo: 100_000,
        source: DonationSource.APP,
        donorName: 'Ada Okoro',
      });

      const history = await admin.transactions(merchant._id.toString());

      expect(history.items.map((i) => i.direction)).toEqual(['in', 'out']);
      expect(history.items[0]).toMatchObject({
        kind: 'payment',
        counterparty: 'Ada O.',
        bank: 'BridgePay',
        amount_kobo: 100_000,
      });
      expect(history.items[1]).toMatchObject({
        kind: 'transfer',
        counterparty: 'ADA OBI VENTURES',
        account_last4: '0001',
        amount_kobo: 50_000,
        fee_kobo: TRANSFER_FEE_KOBO,
        status: 'completed',
        reference: sent.reference,
      });
      expect(history.totals).toMatchObject({
        received_kobo: 100_000,
        received_count: 1,
        sent_kobo: 50_000,
        sent_count: 1,
      });
      expect(history.truncated).toBe(false);
    });
  });

  // ─── Reporting ────────────────────────────────────────────────────────────

  describe('crash windows and recovery', () => {
    // Fund through the ledger, not a raw $set, so reconciliation stays meaningful:
    // a ₦1,000 gift from the BridgePay app arrives whole (the donor paid the fee).
    const fund = async (netKobo: number) => {
      if (netKobo !== 100_000)
        throw new Error('fund() is calibrated for 100_000');
      await donations.record({
        merchantId: merchant._id.toString(),
        purposeId: general._id.toString(),
        amountKobo: 100_000,
        source: DonationSource.APP,
        donorName: 'Seed Giver',
      });
    };
    const quoteGeneral = (amountKobo: number) =>
      withdrawals.quote(STAFF_ID, {
        purpose_id: general._id.toString(),
        amount_kobo: amountKobo,
      });
    // Mongoose makes created_at immutable, so age records through the driver.
    const ageBy = (id: Types.ObjectId, ms: number) =>
      withdrawalModel.collection.updateOne(
        { _id: id },
        { $set: { created_at: new Date(Date.now() - ms) } },
      );

    it('writes the withdrawal before debiting, so a crash at the debit leaves a record and an intact balance', async () => {
      await fund(100_000);
      const quote = await quoteGeneral(50_000);
      const boom = jest
        .spyOn(purposeModel, 'updateOne')
        .mockImplementationOnce(() => {
          throw new Error('process died');
        });

      await expect(
        withdrawals.create(
          STAFF_ID,
          { quote_id: quote.quote_id, pin: '1234' },
          'crash-1',
        ),
      ).rejects.toThrow('process died');
      boom.mockRestore();

      const [w] = await withdrawalModel.find({ idempotency_key: 'crash-1' });
      expect(w.status).toBe(WithdrawalStatus.PENDING_DEBIT);
      expect(w.debited_at).toBeNull();
      expect(await balanceOf(general._id)).toBe(100_000);

      // The recovery job parks it for a person instead of guessing.
      await ageBy(w._id, 3 * 60_000);
      await recovery.flagStaleStates();
      const flagged = await withdrawalModel.findById(w._id);
      expect(flagged!.status).toBe(WithdrawalStatus.NEEDS_REVIEW);

      // Resolving it as a refund does not credit the purpose: nothing left it.
      const resolved = await recovery.resolveWithdrawal(
        w._id.toString(),
        'admin',
        'refund',
        'Ledger shows the debit never landed',
      );
      expect(resolved.refunded_kobo).toBe(0);
      expect(await balanceOf(general._id)).toBe(100_000);
      expect((await recovery.reconcile(merchant._id.toString())).ok).toBe(true);
    });

    it('a payout SafeHaven gave no session id is chased by our own reference', async () => {
      await fund(100_000);
      const quote = await withdrawals.quote(STAFF_ID, {
        purpose_id: general._id.toString(),
        amount_kobo: 20_000,
      });
      transfers.transfer.mockResolvedValueOnce({ status: 'Pending' });
      const w = await withdrawals.create(
        STAFF_ID,
        { quote_id: quote.quote_id, pin: '1234' },
        'no-session',
      );
      // Straight to the collection: Mongoose won't change created_at.
      await withdrawalModel.collection.updateOne(
        { _id: new Types.ObjectId(w.id) },
        { $set: { created_at: new Date(Date.now() - 10 * 60_000) } },
      );
      transfers.getStatus.mockResolvedValue({ responseCode: '00' });
      await recovery.pollProcessingWithdrawals();

      expect(transfers.getStatus).toHaveBeenCalledWith({
        paymentReference: w.reference,
      });
      expect((await withdrawalModel.findById(w.id).lean())!.status).toBe(
        WithdrawalStatus.COMPLETED,
      );
    });

    it('a pending payout is chased by status query and completed when the bank confirms', async () => {
      await fund(100_000);
      transfers.transfer.mockResolvedValueOnce({
        status: 'Pending',
        reference: 'SH-P',
        sessionId: 'sess-p',
      });
      const quote = await quoteGeneral(50_000);
      const pending = await withdrawals.create(
        STAFF_ID,
        { quote_id: quote.quote_id, pin: '1234' },
        'poll-1',
      );
      expect(pending.status).toBe('processing');

      transfers.getStatus.mockResolvedValueOnce({
        status: 'Pending',
        reference: 'SH-P',
      });
      await ageBy(new Types.ObjectId(pending.id), 2 * 60_000); // past the first 1-minute wait
      await recovery.pollProcessingWithdrawals();
      let w = await withdrawalModel.findById(pending.id);
      expect(w!.status).toBe(WithdrawalStatus.PROCESSING);
      expect(w!.status_checks).toBe(1);

      transfers.getStatus.mockResolvedValueOnce({
        status: 'Completed',
        reference: 'SH-P',
      });
      await withdrawalModel.updateOne(
        { _id: pending.id },
        { $set: { last_status_check_at: new Date(Date.now() - 10 * 60_000) } },
      );
      await recovery.pollProcessingWithdrawals();
      w = await withdrawalModel.findById(pending.id);
      expect(w!.status).toBe(WithdrawalStatus.COMPLETED);
      expect(await balanceOf(general._id)).toBe(100_000 - (50_000 + PAYOUT_FEE_KOBO));
      expect(transfers.getStatus).toHaveBeenCalledWith({ sessionId: 'sess-p' });
    });

    it('refunds when the bank confirms failure, and parks after 24 hours without an answer', async () => {
      await fund(100_000);
      transfers.transfer.mockResolvedValue({
        status: 'Pending',
        reference: 'SH-P',
        sessionId: 'sess-f',
      });
      const q1 = await quoteGeneral(20_000);
      const failing = await withdrawals.create(
        STAFF_ID,
        { quote_id: q1.quote_id, pin: '1234' },
        'poll-2',
      );
      const q2 = await quoteGeneral(20_000);
      const silent = await withdrawals.create(
        STAFF_ID,
        { quote_id: q2.quote_id, pin: '1234' },
        'poll-3',
      );
      expect(await balanceOf(general._id)).toBe(100_000 - 2 * (20_000 + PAYOUT_FEE_KOBO));

      await ageBy(new Types.ObjectId(failing.id), 2 * 60_000);
      await ageBy(new Types.ObjectId(silent.id), 25 * 60 * 60_000);
      transfers.getStatus.mockResolvedValueOnce({
        status: 'Failed',
        reference: 'SH-P',
      });
      await recovery.pollProcessingWithdrawals();

      const f = await withdrawalModel.findById(failing.id);
      const s = await withdrawalModel.findById(silent.id);
      expect(f!.status).toBe(WithdrawalStatus.FAILED);
      expect(s!.status).toBe(WithdrawalStatus.NEEDS_REVIEW);
      // Only the confirmed failure was refunded; the unknown one stays reserved.
      expect(await balanceOf(general._id)).toBe(100_000 - (20_000 + PAYOUT_FEE_KOBO));

      // Operations later learn it was paid.
      const done = await recovery.resolveWithdrawal(
        silent.id,
        'admin',
        'complete',
        'SafeHaven support confirmed settlement',
      );
      expect(done.status).toBe('completed');
      expect(await balanceOf(general._id)).toBe(100_000 - (20_000 + PAYOUT_FEE_KOBO));
      expect((await recovery.reconcile(merchant._id.toString())).ok).toBe(true);
    });

    it('reconciliation spots a balance the ledger cannot explain, and repair fixes it', async () => {
      const merchantId = merchant._id.toString();
      await donations.record({
        merchantId,
        amountKobo: 10_000,
        source: DonationSource.APP,
        donorName: 'Ada Okoro',
      });
      expect((await recovery.reconcile(merchantId)).ok).toBe(true);

      // Simulate a donation whose credit was interrupted: recorded, never credited.
      await donationModel.updateOne(
        { merchant_id: merchantId },
        { $set: { credited_at: null } },
      );
      await purposeModel.updateOne(
        { _id: general._id },
        { $set: { balance_kobo: 0 } },
      );
      await donationModel.updateOne(
        { merchant_id: merchantId },
        { $set: { created_at: new Date(Date.now() - 3 * 60_000) } },
      );
      await donationModel.collection.updateMany(
        { merchant_id: merchantId },
        { $set: { created_at: new Date(Date.now() - 3 * 60_000) } },
      );
      await recovery.flagStaleStates();
      const ledger = await recovery.ledger(merchantId);
      expect(ledger.donations_in_review).toHaveLength(1);
      expect(ledger.reconciliation.ok).toBe(true); // uncredited gifts aren't expected in the balance yet

      const repaired = await recovery.repairBalances(
        merchantId,
        'admin',
        'Interrupted credit confirmed against SafeHaven statement',
      );
      expect(await balanceOf(general._id)).toBe(10_000);
      expect(repaired.after.ok).toBe(true);
      expect(
        (await recovery.ledger(merchantId)).donations_in_review,
      ).toHaveLength(0);
    });
  });

  describe('ledger repair', () => {
    it('refuses while a payout is part-way through its debit', async () => {
      const merchantId = merchant._id.toString();
      // A payout written, maybe debited, not yet marked: the ledger can't
      // see the debit, so a repair now would put the money back.
      await withdrawalModel.collection.insertOne({
        merchant_id: merchantId,
        purpose_id: general._id.toString(),
        status: WithdrawalStatus.PENDING_DEBIT,
        amount_kobo: 10_000,
        total_debit_kobo: 10_000,
        reference: 'BPW-INFLIGHT',
        idempotency_key: 'k-inflight',
        created_at: new Date(),
      });
      await expect(
        recovery.repairBalances(merchantId, 'admin', 'too eager'),
      ).rejects.toThrow('Money is moving');
    });
  });

  describe('settling races', () => {
    it('two callers settling the same withdrawal refund it exactly once', async () => {
      await donations.record({
        merchantId: merchant._id.toString(),
        purposeId: general._id.toString(),
        amountKobo: 100_000,
        source: DonationSource.APP,
        donorName: 'Seed Giver',
      });
      transfers.transfer.mockResolvedValueOnce({
        status: 'Pending',
        reference: 'SH-P',
        sessionId: 'sess-r',
      });
      const quote = await withdrawals.quote(STAFF_ID, {
        purpose_id: general._id.toString(),
        amount_kobo: 20_000,
      });
      const pending = await withdrawals.create(
        STAFF_ID,
        { quote_id: quote.quote_id, pin: '1234' },
        'race-settle',
      );
      expect(await balanceOf(general._id)).toBe(100_000 - (20_000 + PAYOUT_FEE_KOBO));

      // The webhook and the status-query job each hold their own copy.
      const [copyA, copyB] = await Promise.all([
        withdrawalModel.findById(pending.id),
        withdrawalModel.findById(pending.id),
      ]);
      await Promise.all([
        withdrawals.failAndRefund(copyA!, 'webhook: Failed'),
        withdrawals.failAndRefund(copyB!, 'status query: Failed'),
      ]);

      expect(await balanceOf(general._id)).toBe(100_000);
      const settled = await withdrawalModel.findById(pending.id);
      expect(settled!.status).toBe(WithdrawalStatus.FAILED);

      // And a late "completed" after a refund is ignored, not applied on top.
      expect(await withdrawals.complete(copyA!)).toBe(false);
      expect((await withdrawalModel.findById(pending.id))!.status).toBe(
        WithdrawalStatus.FAILED,
      );
      expect(await balanceOf(general._id)).toBe(100_000);
    });
  });

  describe('legacy gifts', () => {
    it('gifts recorded before credited_at existed are stamped on boot and never parked', async () => {
      const merchantId = merchant._id.toString();
      const createdAt = new Date(Date.now() - 3 * 24 * 60 * 60_000);
      // Straight through the driver: no credited_at key at all, like a pre-migration record.
      await donationModel.collection.insertOne({
        merchant_id: merchantId,
        purpose_id: general._id.toString(),
        donor_user_id: null,
        donor_name: 'Old Giver',
        donor_email: null,
        is_anonymous: false,
        amount_kobo: 10_000,
        fee_kobo: 150,
        net_kobo: 9_850,
        reference: 'BPD-LEGACY',
        source: DonationSource.TRANSFER,
        narration: null,
        created_at: createdAt,
        updated_at: createdAt,
      });
      await purposeModel.updateOne(
        { _id: general._id },
        { $set: { balance_kobo: 9_850 } },
      );

      await recovery.onModuleInit();
      await recovery.flagStaleStates();

      const legacy = await donationModel
        .findOne({ reference: 'BPD-LEGACY' })
        .lean();
      expect(legacy!.credited_at).toEqual(createdAt);
      expect(legacy!.review_reason).toBeNull();
      expect(
        (await recovery.ledger(merchantId)).donations_in_review,
      ).toHaveLength(0);
      expect((await recovery.reconcile(merchantId)).ok).toBe(true);
    });
  });

  describe('legacy organisation types', () => {
    const legacyOrganisation = (type: string, registrationNumber: string) => ({
      name: `Legacy ${type}`,
      type,
      registration_number: registrationNumber,
      address: { state: 'Lagos', lga: 'Ikeja', city: 'Ikeja', street: '1 Rd' },
      email: `${type}@legacy.org`,
      phone: { phone_country_code: '+234', phone_number: '8100000000' },
      status: MerchantStatus.ACTIVE,
      owner_id: STAFF_ID,
      created_at: new Date(),
      updated_at: new Date(),
    });

    it('moves the old six types to non_profit and keeps the old label as the detail', async () => {
      // Straight through the driver: these values are no longer in the enum.
      await merchantModel.collection.insertMany([
        legacyOrganisation('mosque', 'RC900001'),
        legacyOrganisation('other', 'RC900002'),
      ]);

      expect(await migrateLegacyOrganisationTypes(merchantModel)).toBe(2);

      const mosque = await merchantModel.findOne({
        registration_number: 'RC900001',
      });
      const other = await merchantModel.findOne({
        registration_number: 'RC900002',
      });
      expect([mosque?.type, mosque?.type_detail]).toEqual([
        OrganisationType.NON_PROFIT,
        'Mosque',
      ]);
      expect([other?.type, other?.type_detail]).toEqual([
        OrganisationType.NON_PROFIT,
        'Other',
      ]);
      // A migrated record passes schema validation again, so it can be saved.
      await expect(mosque!.save()).resolves.toBeDefined();
    });

    it('is idempotent and leaves current records alone', async () => {
      await merchantModel.collection.insertOne(
        legacyOrganisation('church', 'RC900003'),
      );
      await migrateLegacyOrganisationTypes(merchantModel);

      expect(await migrateLegacyOrganisationTypes(merchantModel)).toBe(0);
      const current = await merchantModel.findById(merchant._id);
      expect([current?.type, current?.type_detail]).toEqual([
        OrganisationType.NON_PROFIT,
        'Church',
      ]);
    });
  });

  describe('admin overview', () => {
    it('sums the month, counts organisations by status and ranks the top earners', async () => {
      const merchantId = merchant._id.toString();
      const other = await merchantModel.create({
        name: 'Al-Noor Mosque',
        type: OrganisationType.NON_PROFIT,
        type_detail: 'Mosque',
        registration_number: 'BN765432',
        address: {
          state: 'Lagos',
          lga: 'Surulere',
          city: 'Surulere',
          street: '1 Bode Thomas',
        },
        email: 'admin@alnoor.org',
        phone: { phone_country_code: '+234', phone_number: '8000000000' },
        status: MerchantStatus.PENDING_APPROVAL,
        owner_id: new Types.ObjectId().toString(),
      });
      const otherGeneral = await purposeModel.create({
        merchant_id: other._id.toString(),
        name: 'General',
        icon: 'chart',
        color: 'purple',
        is_default: true,
      });

      await donations.record({
        merchantId,
        amountKobo: 10_000,
        source: DonationSource.APP,
        donorName: 'Ada Okoro',
      });
      await donations.record({
        merchantId,
        amountKobo: 30_000,
        source: DonationSource.APP,
        donorName: 'Chidi Nwosu',
      });
      await donations.record({
        merchantId: other._id.toString(),
        purposeId: otherGeneral._id.toString(),
        amountKobo: 100_000,
        source: DonationSource.APP,
        donorName: 'Musa Bello',
      });
      await purposeModel.updateOne(
        { _id: general._id },
        { $set: { balance_kobo: 100_000 } },
      );
      const quote = await withdrawals.quote(STAFF_ID, {
        purpose_id: general._id.toString(),
        amount_kobo: 20_000,
      });
      await withdrawals.create(
        STAFF_ID,
        { quote_id: quote.quote_id, pin: '1234' },
        'idem-ov',
      );

      const overview = await admin.overview();

      expect(overview.organisations).toEqual({
        total: 2,
        pending_approval: 1,
        active: 1,
        suspended: 0,
        deactivated: 0,
        under_review: 0,
      });
      // Gifts from the BridgePay app are free up to ₦1,000; all three are.
      expect(overview.gifts_this_month).toEqual({
        count: 3,
        amount_kobo: 140_000,
        fee_kobo: 0,
        net_kobo: 140_000,
      });
      expect(overview.gifts_all_time.count).toBe(3);
      expect(overview.payouts_this_month).toEqual({
        count: 1,
        amount_kobo: 20_000,
        fee_kobo: PAYOUT_FEE_KOBO,
        pending_count: 0,
      });
      expect(
        overview.top_organisations.map((o) => [
          o.name,
          o.raised_kobo,
          o.donation_count,
        ]),
      ).toEqual([
        ['Al-Noor Mosque', 100_000, 1],
        ['Grace Chapel Lagos', 40_000, 2],
      ]);
    });
  });

  describe('monthly figures', () => {
    it('sums net giving per purpose for the month and merges recent activity', async () => {
      const merchantId = merchant._id.toString();
      await donations.record({
        merchantId,
        purposeId: general._id.toString(),
        amountKobo: 10_000,
        source: DonationSource.APP,
        donorName: 'Ada Okoro',
      });
      await donations.record({
        merchantId,
        purposeId: building._id.toString(),
        amountKobo: 20_000,
        source: DonationSource.APP,
        isAnonymous: true,
        donorName: 'Hidden',
      });
      await purposeModel.updateOne(
        { _id: general._id },
        { $set: { balance_kobo: 100_000 } },
      );
      const quote = await withdrawals.quote(STAFF_ID, {
        purpose_id: general._id.toString(),
        amount_kobo: 10_000,
      });
      await withdrawals.create(
        STAFF_ID,
        { quote_id: quote.quote_id, pin: '1234' },
        'idem-7',
      );

      const range = activity.monthRange();
      const raised = await activity.raisedByPurpose(merchantId, range);
      expect(raised.get(general._id.toString())).toEqual({
        raised_kobo: 10_000,
        donation_count: 1,
      });
      expect(raised.get(building._id.toString())).toEqual({
        raised_kobo: 20_000,
        donation_count: 1,
      });
      expect(await activity.givingSummary(merchantId, range)).toEqual({
        raised_kobo: 30_000,
        donation_count: 2,
      });

      const recent = await activity.recentActivity(merchantId, { limit: 10 });
      expect(recent.map((r) => r.type)).toEqual([
        'withdrawal',
        'donation',
        'donation',
      ]);
      expect(recent[1]).toMatchObject({
        counterparty_name: null,
        purpose_name: 'Building Fund',
      });
      expect(recent[2]).toMatchObject({
        counterparty_name: 'Ada O.',
        purpose_name: 'General',
      });
    });
  });
});
