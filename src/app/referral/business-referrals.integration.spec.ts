/**
 * Business referrals: a business signs up with a person's or another
 * business's code, gets its own code, and its interbank transfers earn the
 * referrer a commission once their fees reach the revenue account (pricing
 * sheet: 10% of BridgePay's fee, Tier 2 and 3 only).
 */
import { Test, type TestingModule } from '@nestjs/testing';
import { MongooseModule, getModelToken } from '@nestjs/mongoose';
import { ConfigService } from '@nestjs/config';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { Types, type Model } from 'mongoose';
import { SafeHavenService } from '@common/http/safehaven/safehaven.service';
import { NotificationService } from '@app/notifications/notification.service';
import { WalletService } from '../wallets/services/wallet.service';
import { WalletLedgerService } from '../wallets/services/wallet-ledger.service';
import { User, UserSchema } from '../users/schemas/user.schema';
import { Account, AccountSchema } from '../auth/schemas/account.schema';
import {
  Transaction,
  TransactionSchema,
} from '../transactions/schemas/transaction.schema';
import { Merchant, MerchantSchema } from '../merchants/schemas/merchant.schema';
import {
  Withdrawal,
  WithdrawalSchema,
  WithdrawalStatus,
} from '../merchants/schemas/withdrawal.schema';
import {
  Referral,
  ReferralPartyType,
  ReferralSchema,
  ReferralStatus,
} from './schemas/referral.schema';
import {
  ReferralEarning,
  ReferralEarningSchema,
} from './schemas/referral-earning.schema';
import {
  PaymentRequest,
  PaymentRequestSchema,
} from '../payment-requests/schemas/payment-request.schema';
import { ReferralService } from './services/referral.service';
import { CommissionService } from './services/commission.service';
import { referralTerms } from './referral-terms';
import { DEFAULT_SCHEDULE } from '../pricing/pricing-schedule';

describe('Business referrals (integration)', () => {
  let mongod: MongoMemoryServer;
  let moduleRef: TestingModule;
  let referrals: ReferralService;
  let commissions: CommissionService;
  let users: Model<unknown>;
  let merchants: Model<unknown>;
  let withdrawals: Model<unknown>;
  let referralModel: Model<unknown>;
  let earnings: Model<unknown>;
  const transfers = {
    nameEnquiry: jest.fn(),
    transfer: jest.fn(),
  };
  const walletLedger = { creditReceived: jest.fn() };

  beforeAll(async () => {
    mongod = await MongoMemoryServer.create();
    moduleRef = await Test.createTestingModule({
      imports: [
        MongooseModule.forRoot(mongod.getUri('bridgepay_referrals_test')),
        MongooseModule.forFeature([
          { name: User.name, schema: UserSchema },
          { name: Account.name, schema: AccountSchema },
          { name: Transaction.name, schema: TransactionSchema },
          { name: Merchant.name, schema: MerchantSchema },
          { name: Withdrawal.name, schema: WithdrawalSchema },
          { name: Referral.name, schema: ReferralSchema },
          { name: ReferralEarning.name, schema: ReferralEarningSchema },
          { name: PaymentRequest.name, schema: PaymentRequestSchema },
        ]),
      ],
      providers: [
        ReferralService,
        CommissionService,
        { provide: SafeHavenService, useValue: { transfers: () => transfers } },
        { provide: WalletLedgerService, useValue: walletLedger },
        {
          provide: WalletService,
          useValue: {
            findByUserId: jest.fn(),
            incrementTotalCommissionEarned: jest.fn(),
          },
        },
        { provide: NotificationService, useValue: { emitBalanceUpdate: jest.fn() } },
        {
          provide: ConfigService,
          useValue: {
            get: (k: string) =>
              ({ SAFEHAVEN_REVENUE_ACCOUNT: '0100000001', SAFEHAVEN_BANK_CODE: '999240' })[k],
          },
        },
      ],
    }).compile();
    referrals = moduleRef.get(ReferralService);
    commissions = moduleRef.get(CommissionService);
    users = moduleRef.get(getModelToken(User.name));
    merchants = moduleRef.get(getModelToken(Merchant.name));
    withdrawals = moduleRef.get(getModelToken(Withdrawal.name));
    referralModel = moduleRef.get(getModelToken(Referral.name));
    earnings = moduleRef.get(getModelToken(ReferralEarning.name));
  });

  afterAll(async () => {
    await moduleRef.close();
    await mongod.stop();
  });

  beforeEach(async () => {
    jest.clearAllMocks();
    for (const m of [users, merchants, withdrawals, referralModel, earnings]) {
      await m.deleteMany({});
    }
    await moduleRef
      .get<Model<unknown>>(getModelToken(Account.name))
      .deleteMany({});
    transfers.nameEnquiry.mockResolvedValue({ sessionId: 's', accountName: 'X' });
    transfers.transfer.mockResolvedValue({ status: 'Completed' });
    walletLedger.creditReceived.mockResolvedValue({ balance: 1 });
  });

  // Raw inserts: the schemas' sign-up fields don't matter here.
  const person = async (code?: string) => {
    const _id = new Types.ObjectId();
    await users.collection.insertOne({
      _id,
      email: `${_id.toString()}@example.com`,
      firstname: 'Ada',
      lastname: 'Obi',
      tier: 2,
      ...(code && { referral_code: code }),
    });
    await moduleRef
      .get<Model<unknown>>(getModelToken(Account.name))
      .collection.insertOne({
        user_id: _id.toString(),
        // The one person paid in these tests has a code; others get their own number.
        account_number: code ? '0111111111' : `09${_id.toString().slice(-8).replace(/\D/g, '7').padStart(8, '7')}`,
        reference: `ref-${_id.toString()}`,
      });
    return _id.toString();
  };
  const business = async (fields: Record<string, unknown> = {}) => {
    const _id = new Types.ObjectId();
    await merchants.collection.insertOne({
      _id,
      name: 'Grace Chapel',
      registration_number: `RC${_id.toString()}`,
      account_number: '0222222222',
      safehaven_kyc_level: 2,
      ...fields,
    });
    return _id.toString();
  };

  it('a business signs up with a person’s code: referred, and given its own code', async () => {
    const ada = await person('bpada1');
    const shop = await business();

    await referrals.setupMerchantReferral(shop, 'bpada1');

    const referral = await referralModel.findOne({ referee_id: shop }).lean();
    expect(referral).toMatchObject({
      referrer_id: ada,
      referrer_type: ReferralPartyType.USER,
      referee_type: ReferralPartyType.MERCHANT,
      status: ReferralStatus.PENDING,
    });
    const saved = (await merchants.findById(shop).lean()) as {
      referral_code?: string;
      referred_by_id?: string;
    };
    expect(saved.referral_code).toMatch(/^bp/);
    expect(saved.referred_by_id).toBe(ada);
  });

  it('a business can refer a person or another business with its own code', async () => {
    const shop = await business();
    await referrals.setupMerchantReferral(shop, null);
    const code = ((await merchants.findById(shop).lean()) as unknown as { referral_code: string })
      .referral_code;

    expect(await referrals.resolveCode(code)).toEqual({
      id: shop,
      type: ReferralPartyType.MERCHANT,
    });
    const other = await business({ name: 'Mama Put' });
    await referrals.setupMerchantReferral(other, code);
    expect(await referralModel.findOne({ referee_id: other }).lean()).toMatchObject({
      referrer_id: shop,
      referrer_type: ReferralPartyType.MERCHANT,
    });
  });

  it('an unknown code changes nothing and never fails sign-up', async () => {
    const shop = await business();
    await expect(referrals.setupMerchantReferral(shop, 'nope99')).resolves.toBeUndefined();
    expect(await referralModel.countDocuments({})).toBe(0);
  });

  it('admin: one click gives every person and business without a code one, and keeps existing codes', async () => {
    await person('bpkeep');
    const early = await person();
    const shop = await business();

    expect(await referrals.generateMissingCodes()).toEqual({ users: 1, merchants: 1 });
    const codes = [
      ((await users.findById(early).lean()) as unknown as { referral_code: string }).referral_code,
      ((await merchants.findById(shop).lean()) as unknown as { referral_code: string }).referral_code,
    ];
    expect(codes.every((c) => /^bp/.test(c))).toBe(true);
    expect(new Set(codes).size).toBe(2);
    // Run again: nothing to do, nothing changed.
    expect(await referrals.generateMissingCodes()).toEqual({ users: 0, merchants: 0 });
    expect(await referrals.ensureUserCode(early)).toBe(codes[0]);
  });

  describe('commission on a referred business’s transfers', () => {
    const started = new Date(Date.now() - 24 * 60 * 60 * 1_000);
    const refer = async (
      referrer: { id: string; type: ReferralPartyType },
      referee: string,
    ) =>
      referralModel.create({
        referrer_id: referrer.id,
        referrer_type: referrer.type,
        referee_id: referee,
        referee_type: ReferralPartyType.MERCHANT,
        referral_code: 'x',
        status: ReferralStatus.ACTIVE,
        activated_at: started,
        ...referralTerms(started, DEFAULT_SCHEDULE.referral),
      });
    const transfer = async (
      merchantId: string,
      fields: Record<string, unknown> = {},
    ) => {
      const _id = new Types.ObjectId();
      await withdrawals.collection.insertOne({
        _id,
        merchant_id: merchantId,
        reference: `BPW-${_id.toString()}`,
        idempotency_key: `k-${_id.toString()}`,
        status: WithdrawalStatus.COMPLETED,
        amount_kobo: 5_000_000,
        fee_kobo: 2_075,
        fee_breakdown: {
          internal: false,
          bank_fee_kobo: 1_000,
          vat_kobo: 75,
          bridgepay_fee_kobo: 1_000,
          total_kobo: 2_075,
        },
        completed_at: new Date(),
        ...fields,
      });
      return _id.toString();
    };

    it('pays the person 10% of BridgePay’s fee into their wallet, once', async () => {
      const ada = await person('bpada2');
      const shop = await business();
      await refer({ id: ada, type: ReferralPartyType.USER }, shop);
      const w = await transfer(shop);

      expect(await commissions.payForMerchantTransfers(shop, new Date())).toBe(1);
      expect(transfers.transfer).toHaveBeenCalledWith(
        expect.objectContaining({
          beneficiaryAccountNumber: '0111111111',
          amount: 1, // 10% of ₦10
          paymentReference: `BPT-COM-${w}`,
        }),
      );
      expect(await earnings.findOne({ transaction_id: w }).lean()).toMatchObject({
        commission_kobo: 100,
        referee_type: ReferralPartyType.MERCHANT,
        referee_name: 'Grace Chapel',
      });
      expect(walletLedger.creditReceived).toHaveBeenCalled();

      // A later sweep covers it again: never paid twice.
      transfers.transfer.mockClear();
      await commissions.payForMerchantTransfers(shop, new Date());
      expect(transfers.transfer).not.toHaveBeenCalled();
    });

    it('pays a business referrer into its own account (booked into its General pocket)', async () => {
      const referrer = await business({ name: 'Provarex', account_number: '0333333333' });
      const shop = await business();
      await refer({ id: referrer, type: ReferralPartyType.MERCHANT }, shop);
      await transfer(shop);

      await commissions.payForMerchantTransfers(shop, new Date());
      expect(transfers.transfer).toHaveBeenCalledWith(
        expect.objectContaining({ beneficiaryAccountNumber: '0333333333' }),
      );
      // No personal wallet involved: the business's credit webhook books it.
      expect(walletLedger.creditReceived).not.toHaveBeenCalled();
    });

    it('pays nothing on BridgePay-to-BridgePay transfers, or while the business is Level 1', async () => {
      const ada = await person('bpada3');
      const levelOne = await business({ safehaven_kyc_level: 1 });
      await refer({ id: ada, type: ReferralPartyType.USER }, levelOne);
      await transfer(levelOne);
      await commissions.payForMerchantTransfers(levelOne, new Date());

      const shop = await business({ name: 'Other' });
      await referralModel.deleteMany({ referee_id: levelOne });
      await refer({ id: ada, type: ReferralPartyType.USER }, shop);
      await transfer(shop, { fee_breakdown: { internal: true, bridgepay_fee_kobo: 500 } });
      await commissions.payForMerchantTransfers(shop, new Date());

      expect(transfers.transfer).not.toHaveBeenCalled();
      expect(await earnings.countDocuments({})).toBe(0);
    });

    it('pays only for transfers whose fees the sweep covered', async () => {
      const ada = await person('bpada4');
      const shop = await business();
      await refer({ id: ada, type: ReferralPartyType.USER }, shop);
      await transfer(shop, { completed_at: new Date(Date.now() + 60_000) });

      expect(await commissions.payForMerchantTransfers(shop, new Date())).toBe(0);
    });
  });
});
