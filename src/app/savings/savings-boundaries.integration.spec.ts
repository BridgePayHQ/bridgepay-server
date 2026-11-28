/**
 * Where savings meet the rest of the server, against a real (in-memory)
 * MongoDB (SAVINGS_IMPLEMENTATION_PLAN.md §3, §4.6, §4.7):
 *  - every spend path refuses a short wallet even when SafeHaven (which
 *    also holds the savings) has enough, with the details the apps need;
 *  - savings moves don't count toward the transfer limit, inflow/outflow or
 *    admin volume;
 *  - the dashboard shows SafeHaven's balance less savings (never savings
 *    as available), synced at most every 15 seconds;
 *  - the daily reconciliation flags a ₦1 difference in master, and any
 *    difference between saved/held/owed and the records.
 */
import { Test, TestingModule } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { MongooseModule, getModelToken } from '@nestjs/mongoose';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { JwtService } from '@nestjs/jwt';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { Model, Types } from 'mongoose';
import * as bcrypt from 'bcrypt';
import { BaseException } from '@common/exceptions/base.exception';
import { ErrorCodes } from '@common/exceptions/error-codes.enum';
import { UserStatus } from '@common/enums/status.enum';
import { TransactionStatus } from '@common/schemas/status.schema';
import { SafeHavenService } from '@common/http/safehaven/safehaven.service';
import { CacheService } from '@common/redis/cache.service';
import { StorageService } from '@common/storage/storage.service';
import { Address } from '@common/schemas/address.schema';
import { NextOfKin } from '@common/schemas/next-of-kin.schema';
import { User, UserSchema } from '../users/schemas/user.schema';
import { Account, AccountSchema } from '../auth/schemas/account.schema';
import { Wallet, WalletDocument, WalletSchema } from '../wallets/schemas/wallet.schema';
import { WalletService } from '../wallets/services/wallet.service';
import { WalletLedgerService } from '../wallets/services/wallet-ledger.service';
import { TransferLookupService } from '../wallets/services/transfer-lookup.service';
import {
  BalanceHold,
  BalanceHoldSchema,
  HoldKind,
} from '../wallets/schemas/balance-hold.schema';
import {
  Transaction,
  TransactionDocument,
  TransactionMode,
  TransactionSchema,
  TransactionType,
} from '../transactions/schemas/transaction.schema';
import { Tier, TierSchema } from '../master/kyc/schemas/tier.schema';
import { TierService } from '../master/kyc/services/tier.service';
import { SettingsService } from '../master/settings/services/settings.service';
import { NotificationService } from '../notifications/notification.service';
import { SafeHavenAuditLogService } from '../audit/safehaven-audit-log.service';
import { OtpService } from '../auth/services/otp.service';
import { RefreshTokenService } from '../auth/services/refresh-token.service';
import { SessionService } from '../security/services/session.service';
import { MailService } from '../modules/mail/mail.service';
import { UsersService } from '../users/services/users.service';
import { Admin } from '../admin/schemas/admin.schema';
import { AdminService } from '../admin/services/admin.service';
import {
  FundingMethod,
  PaymentRequest,
  PaymentRequestSchema,
  PaymentRequestStatus,
} from '../payment-requests/schemas/payment-request.schema';
import { PaymentRequestsService } from '../payment-requests/services/payment-requests.service';
import { Assistant } from '../assistants/schemas/assistant.schema';
import { AssistantInvite } from '../assistants/schemas/assistant-invite.schema';
import { AssistantCard } from '../assistants/schemas/assistant-card.schema';
import {
  Merchant,
  MerchantSchema,
  MerchantStatus,
  OrganisationType,
} from '../merchants/schemas/merchant.schema';
import { Purpose, PurposeSchema, PurposeStatus } from '../merchants/schemas/purpose.schema';
import { DonationsService } from '../merchants/services/donations.service';
import { GivingService } from '../giving/services/giving.service';
import { TransfersService } from '../transfers/services/transfers.service';
import { FeeService } from '../transfers/services/fee.service';
import { TransferSettlementService } from '../transfers/services/transfer-settlement.service';
import { BeneficiariesService } from '../beneficiaries/services/beneficiaries.service';
import { ConsumerFeeSweepService } from '../transfers/services/consumer-fee-sweep.service';
import { estimateSafeHavenChargeKobo } from '../transfers/safehaven-charges';
import {
  ConsumerFeeSweep,
  ConsumerFeeSweepSchema,
} from '../transfers/schemas/consumer-fee-sweep.schema';
import {
  ConsumerCreditStatus,
  ConsumerPendingCredit,
  ConsumerPendingCreditDocument,
  ConsumerPendingCreditSchema,
} from '../webhooks/schemas/consumer-pending-credit.schema';
import { SavingsPlan, SavingsPlanSchema, SavingsPlanType } from './schemas/savings-plan.schema';
import { SavingsMove, SavingsMoveSchema } from './schemas/savings-move.schema';
import {
  SavingsPenaltySweep,
  SavingsPenaltySweepSchema,
} from './schemas/savings-penalty-sweep.schema';
import {
  LedgerReconciliation,
  LedgerReconciliationSchema,
  ReconciliationStatus,
} from './schemas/ledger-reconciliation.schema';
import { SavingsAccessService } from './services/savings-access.service';
import { SavingsLedgerService } from './services/savings-ledger.service';
import { SavingsMovesService } from './services/savings-moves.service';
import { SavingsPlansService } from './services/savings-plans.service';
import { SavingsNotifier } from './services/savings-notifier.service';
import { LedgerReconciliationService } from './services/ledger-reconciliation.service';
import { pricingStubProvider } from '../pricing/pricing.testing';

jest.setTimeout(120_000);

const PIN = '1234';
const naira = (n: number) => n * 100;

/** The error a refused call threw (or fails the test). */
async function refusal(p: Promise<unknown>): Promise<BaseException> {
  try {
    await p;
  } catch (err) {
    if (err instanceof BaseException) return err;
    throw err;
  }
  throw new Error('expected a rejection');
}

describe('Savings boundaries (integration)', () => {
  let mongod: MongoMemoryServer;
  let moduleRef: TestingModule;
  let plans: SavingsPlansService;
  let transfers: TransfersService;
  let feeService: FeeService;
  let paymentRequests: PaymentRequestsService;
  let giving: GivingService;
  let tiers: TierService;
  let users: UsersService;
  let admin: AdminService;
  let reconciliation: LedgerReconciliationService;
  let walletLedger: WalletLedgerService;
  let walletModel: Model<WalletDocument>;
  let txModel: Model<TransactionDocument>;
  let pendingModel: Model<ConsumerPendingCreditDocument>;
  let userModel: Model<unknown>;
  let accountModel: Model<unknown>;
  let prModel: Model<unknown>;
  let merchantModel: Model<unknown>;
  let purposeModel: Model<unknown>;

  /** SafeHaven's balance for each sub-account, in naira. */
  const shBalance = new Map<string, number>();
  const sh = {
    nameEnquiry: jest.fn(),
    transfer: jest.fn(),
    getStatus: jest.fn(),
    getAccount: jest.fn((id: string) =>
      Promise.resolve({ accountBalance: shBalance.get(id) ?? 0, status: 'Active' }),
    ),
  };
  const config: Record<string, string> = {
    SAFEHAVEN_BANK_CODE: '999240',
  };
  const notifications = {
    enqueueNotification: jest.fn().mockResolvedValue(undefined),
    emitBalanceUpdate: jest.fn(),
    emitSocketEvent: jest.fn(),
  };
  const stub = (token: unknown) => ({ provide: token as string, useValue: {} });

  beforeAll(async () => {
    mongod = await MongoMemoryServer.create();
    moduleRef = await Test.createTestingModule({
      imports: [
        MongooseModule.forRoot(mongod.getUri('bridgepay_savings_boundaries')),
        MongooseModule.forFeature([
          { name: User.name, schema: UserSchema },
          { name: Account.name, schema: AccountSchema },
          { name: Wallet.name, schema: WalletSchema },
          { name: Transaction.name, schema: TransactionSchema },
          { name: Tier.name, schema: TierSchema },
          { name: SavingsPlan.name, schema: SavingsPlanSchema },
          { name: SavingsMove.name, schema: SavingsMoveSchema },
          { name: SavingsPenaltySweep.name, schema: SavingsPenaltySweepSchema },
          { name: ConsumerFeeSweep.name, schema: ConsumerFeeSweepSchema },
          { name: ConsumerPendingCredit.name, schema: ConsumerPendingCreditSchema },
          { name: LedgerReconciliation.name, schema: LedgerReconciliationSchema },
          { name: PaymentRequest.name, schema: PaymentRequestSchema },
          { name: Merchant.name, schema: MerchantSchema },
          { name: Purpose.name, schema: PurposeSchema },
          { name: BalanceHold.name, schema: BalanceHoldSchema },
        ]),
      ],
      providers: [
        pricingStubProvider,
        SavingsAccessService,
        SavingsLedgerService,
        SavingsMovesService,
        SavingsPlansService,
        SavingsNotifier,
        LedgerReconciliationService,
        TransfersService,
        TransferSettlementService,
        ConsumerFeeSweepService,
        FeeService,
        WalletService,
        WalletLedgerService,
        TransferLookupService,
        TierService,
        UsersService,
        AdminService,
        PaymentRequestsService,
        GivingService,
        { provide: BeneficiariesService, useValue: { remember: jest.fn() } },
        { provide: ConfigService, useValue: { get: (k: string) => config[k] } },
        { provide: NotificationService, useValue: notifications },
        {
          provide: SafeHavenService,
          useValue: {
            transfers: () => sh,
            accounts: () => ({ getAccount: sh.getAccount }),
          },
        },
        { provide: SafeHavenAuditLogService, useValue: { log: jest.fn() } },
        { provide: EventEmitter2, useValue: { emit: jest.fn() } },
        { provide: CacheService, useValue: { get: () => null, set: () => 'OK', del: () => 1 } },
        {
          provide: SettingsService,
          useValue: { getManualRates: () => Promise.resolve({ value: { USD: 1500 } }) },
        },
        { provide: DonationsService, useValue: { recordGift: jest.fn() } },
        stub(OtpService),
        stub(StorageService),
        stub(RefreshTokenService),
        stub(SessionService),
        stub(MailService),
        stub(JwtService),
        stub(getModelToken(Address.name)),
        stub(getModelToken(NextOfKin.name)),
        stub(getModelToken(Admin.name)),
        stub(getModelToken(Assistant.name)),
        stub(getModelToken(AssistantInvite.name)),
        stub(getModelToken(AssistantCard.name)),
      ],
    }).compile();
    await moduleRef.init(); // TierService syncs the default tiers

    plans = moduleRef.get(SavingsPlansService);
    transfers = moduleRef.get(TransfersService);
    feeService = moduleRef.get(FeeService);
    paymentRequests = moduleRef.get(PaymentRequestsService);
    giving = moduleRef.get(GivingService);
    tiers = moduleRef.get(TierService);
    users = moduleRef.get(UsersService);
    admin = moduleRef.get(AdminService);
    reconciliation = moduleRef.get(LedgerReconciliationService);
    walletLedger = moduleRef.get(WalletLedgerService);
    walletModel = moduleRef.get(getModelToken(Wallet.name));
    txModel = moduleRef.get(getModelToken(Transaction.name));
    pendingModel = moduleRef.get(getModelToken(ConsumerPendingCredit.name));
    userModel = moduleRef.get(getModelToken(User.name));
    accountModel = moduleRef.get(getModelToken(Account.name));
    prModel = moduleRef.get(getModelToken(PaymentRequest.name));
    merchantModel = moduleRef.get(getModelToken(Merchant.name));
    purposeModel = moduleRef.get(getModelToken(Purpose.name));
    await Promise.all([txModel.syncIndexes(), pendingModel.syncIndexes()]);
  });

  afterAll(async () => {
    await moduleRef?.close();
    await mongod?.stop();
  });

  beforeEach(() => {
    jest.clearAllMocks();
    sh.transfer.mockRejectedValue(new Error('nothing may be sent in these tests'));
    sh.nameEnquiry.mockImplementation(({ accountNumber }: { accountNumber: string }) =>
      Promise.resolve({ sessionId: `NE-${accountNumber}`, accountName: 'Name', accountNumber }),
    );
  });

  let keyN = 0;
  const key = () => `boundary-key-${++keyN}-${Date.now()}`;
  let accountN = 2_000_000_000;

  /** A tier-1 user with `walletNaira`; SafeHaven holds the same until savings move. */
  async function makeUser(walletNaira: number) {
    const id = new Types.ObjectId();
    const userId = id.toString();
    await userModel.collection.insertOne({
      _id: id,
      email: `${userId}@boundaries.test`,
      username: `u${userId}`,
      firstname: 'Ada',
      lastname: 'Obi',
      referral_code: `R${userId}`,
      status: UserStatus.ACTIVE,
      tier: 1,
      transaction_pin: await bcrypt.hash(PIN, 4),
    });
    const wallet = await walletModel.create({
      user_id: userId,
      wallet_name: 'Naira Wallet',
      currency_code: 'NGN',
      balance: naira(walletNaira),
    });
    const accountNumber = String(++accountN);
    const safehavenId = `SH-${userId}`;
    await accountModel.create({
      user_id: userId,
      wallet_id: wallet._id.toString(),
      reference: `ACC-${userId}`,
      provider: 'safehaven',
      account_number: accountNumber,
      name: 'Ada Obi',
      bank: 'SafeHaven',
      safehaven_id: safehavenId,
    });
    shBalance.set(safehavenId, walletNaira);
    await walletLedger.syncMaster(userId);
    return { userId, accountNumber, safehavenId };
  }

  /** Moves `amountNaira` into a new Flexible goal (SafeHaven's balance is unchanged). */
  async function save(userId: string, amountNaira: number) {
    return plans.create(
      userId,
      {
        pin: PIN,
        name: 'Rent',
        target_kobo: naira(500_000),
        type: SavingsPlanType.FLEXIBLE,
        initial_amount_kobo: naira(amountNaira),
      },
      key(),
    );
  }

  const balance = async (userId: string) => {
    const w = (await walletModel.findOne({ user_id: userId }).lean())!;
    expect(w.balance).toBe(w.master_balance - w.saved_kobo - w.held_kobo - w.owed_kobo);
    return w.balance;
  };
  /** Lets the next dashboard load read SafeHaven again (past its 15 s throttle). */
  const expireSync = (userId: string) =>
    walletModel.updateOne({ user_id: userId }, { $set: { master_synced_at: new Date(0) } });

  // ─── Every spend path refuses a short wallet ──────────────────────────────

  describe('spend paths with ₦1,000 available and ₦50,000 saved (SafeHaven holds ₦51,000)', () => {
    let sender: Awaited<ReturnType<typeof makeUser>>;

    beforeEach(async () => {
      sender = await makeUser(51_000);
      await save(sender.userId, 50_000);
      expect(await balance(sender.userId)).toBe(naira(1_000));
    });

    const expectShort = (err: BaseException, neededKobo: number) => {
      expect(err.errorCode).toBe(ErrorCodes.INSUFFICIENT_FUNDS);
      expect(err.details).toEqual({
        available_kobo: naira(1_000),
        shortfall_kobo: neededKobo - naira(1_000),
        flexible_saved_kobo: naira(50_000),
      });
    };

    it('bank transfer: initiate is refused with the shortfall (amount + fee + SafeHaven charge)', async () => {
      const err = await refusal(
        transfers.initiateTransfer(sender.userId, {
          identifier: '0123456789',
          bank_code: '058',
          session_id: 'NE-1',
          amount: 2_000,
          recipient_name: 'Chidi',
          bank_name: 'GTBank',
        }),
      );
      const fee = feeService.calculate(1, TransactionType.BANK_TRANSFER, 2_000);
      expectShort(
        err,
        naira(2_000) +
          naira(fee.total_bridgepay) +
          estimateSafeHavenChargeKobo(TransactionType.BANK_TRANSFER, naira(2_000)),
      );
      expect(await txModel.countDocuments({ user_id: sender.userId, type: TransactionType.BANK_TRANSFER })).toBe(0);
    });

    it('book transfer: initiate and confirm are refused; nothing is sent', async () => {
      const recipient = await makeUser(0);
      const recipientUser = (await userModel.findById(recipient.userId).lean()) as unknown as { username: string };
      const fee = feeService.calculate(1, TransactionType.BOOK_TRANSFER, 2_000);
      const needed = naira(2_000) + naira(fee.total_bridgepay);

      expectShort(
        await refusal(
          transfers.initiateTransfer(sender.userId, {
            identifier: recipientUser.username,
            amount: 2_000,
          }),
        ),
        needed,
      );

      // A transfer initiated earlier, confirmed now the wallet is short.
      const pending = await txModel.create({
        user_id: sender.userId,
        amount: naira(2_000),
        currency_code: 'NGN',
        reference: `BPT-DR-${new Types.ObjectId().toString()}`,
        type: TransactionType.BOOK_TRANSFER,
        mode: TransactionMode.DEBIT,
        status: TransactionStatus.PENDING,
        recipient_id: recipient.userId,
        meta: { amount_naira: 2_000, recipient_name: 'Bola', account_number: recipient.accountNumber },
      });
      expectShort(
        await refusal(transfers.confirmTransfer(sender.userId, pending._id.toString(), { pin: PIN })),
        needed,
      );
      expect(sh.transfer).not.toHaveBeenCalled();
      expect(await balance(sender.userId)).toBe(naira(1_000));
      expect(await balance(recipient.userId)).toBe(0);
      expect((await txModel.findById(pending._id).lean())!.status).toBe(TransactionStatus.PENDING);
    });

    it('payment request funded from the wallet is refused with the shortfall', async () => {
      const prId = new Types.ObjectId();
      await prModel.collection.insertOne({
        _id: prId,
        user_id: sender.userId,
        idempotency_key: `pr-${prId.toString()}`,
        website_name: 'Shop',
        website_url: 'https://shop.example',
        is_checkout_session: false,
        target_amount: 1,
        target_currency: 'USD',
        fx_rate_used: 1_500,
        equivalent_ngn_amount: 1_500,
        service_fee_ngn: 100,
        vat_ngn: 7.5,
        status: PaymentRequestStatus.PENDING,
      });
      const err = await refusal(
        // Paying from the wallet needs the PIN, as a transfer does.
        paymentRequests.fund(sender.userId, prId.toString(), { funding_method: FundingMethod.WALLET, pin: PIN }),
      );
      expectShort(err, naira(1_607.5));
      expect(sh.transfer).not.toHaveBeenCalled();
      expect(await balance(sender.userId)).toBe(naira(1_000));
      const pr = (await prModel.findById(prId).lean()) as unknown as {
        status: string;
        safehaven_debit_reference?: string;
      };
      expect(pr.status).toBe(PaymentRequestStatus.PENDING);
      // The funding claim is let go, so the user can fund it once topped up.
      expect(pr.safehaven_debit_reference).toBeUndefined();
    });

    it('gift is refused with the shortfall; nothing is sent', async () => {
      const merchantId = new Types.ObjectId();
      await merchantModel.collection.insertOne({
        _id: merchantId,
        name: 'Grace Chapel',
        type: OrganisationType.NON_PROFIT,
        status: MerchantStatus.ACTIVE,
        account_number: '9978777577',
      });
      const purposeId = new Types.ObjectId();
      await purposeModel.collection.insertOne({
        _id: purposeId,
        merchant_id: merchantId.toString(),
        name: 'Tithe',
        status: PurposeStatus.ACTIVE,
      });
      const err = await refusal(
        giving.give(
          sender.userId,
          {
            organisation_id: merchantId.toString(),
            purpose_id: purposeId.toString(),
            amount_kobo: naira(2_000),
            pin: PIN,
          },
          key(),
        ),
      );
      // The gift and its 1% donor fee (₦20).
      expectShort(err, naira(2_000) + naira(20));
      expect(sh.transfer).not.toHaveBeenCalled();
      expect(await balance(sender.userId)).toBe(naira(1_000));
    });
  });

  // ─── Savings moves are not spending, income or volume ─────────────────────

  describe('savings moves are not transfers', () => {
    it('do not use up the daily transfer limit (tier 1: ₦200,000 a day)', async () => {
      const { userId } = await makeUser(300_000);
      await save(userId, 180_000);
      expect(
        (await txModel.countDocuments({ user_id: userId, type: TransactionType.SAVINGS_DEPOSIT })),
      ).toBe(1);
      // ₦180,000 saved + ₦50,000 sent would exceed ₦200,000 if savings counted.
      expect((await tiers.checkDailyVolume(userId, naira(50_000), 1)).allowed).toBe(true);
      // A real transfer of the same size still counts.
      await txModel.create({
        user_id: userId,
        amount: naira(180_000),
        currency_code: 'NGN',
        reference: `BPT-DR-${new Types.ObjectId().toString()}`,
        type: TransactionType.BANK_TRANSFER,
        mode: TransactionMode.DEBIT,
        status: TransactionStatus.COMPLETED,
      });
      expect((await tiers.checkDailyVolume(userId, naira(50_000), 1)).allowed).toBe(false);
    });

    it('are left out of inflow/outflow', async () => {
      const { userId } = await makeUser(20_000);
      const goal = await save(userId, 8_000);
      await plans.withdraw(userId, goal.id, { pin: PIN, amount_kobo: naira(3_000) }, key());
      expect(await txModel.countDocuments({ user_id: userId })).toBe(2);
      // One real credit of ₦1,000.
      await txModel.create({
        user_id: userId,
        amount: naira(1_000),
        currency_code: 'NGN',
        reference: `IN-${new Types.ObjectId().toString()}`,
        type: TransactionType.BANK_TRANSFER,
        mode: TransactionMode.CREDIT,
        status: TransactionStatus.COMPLETED,
      });
      expect(await users.getTransactionsMetrics(userId, {} as never)).toEqual({
        total_inflow: 1_000,
        total_outflow: 0,
      });
    });

    it('are left out of the admin transaction count and volume', async () => {
      const before = await admin.getDashboardSummary();
      const { userId } = await makeUser(20_000);
      const goal = await save(userId, 8_000);
      await plans.withdraw(userId, goal.id, { pin: PIN, amount_kobo: naira(3_000) }, key());
      const after = await admin.getDashboardSummary();
      expect(after.total_transactions).toBe(before.total_transactions);
      expect(after.total_transactions_volume).toBe(before.total_transactions_volume);
      expect(after.gross_revenue).toBe(before.gross_revenue);
      expect(after.all_users).toBe(before.all_users + 1);
    });
  });

  // ─── Dashboard (P0.1) ─────────────────────────────────────────────────────

  describe('dashboard with savings present', () => {
    it('shows SafeHaven less savings: never the savings as available', async () => {
      const { userId } = await makeUser(30_000);
      await save(userId, 20_000);
      // SafeHaven still holds ₦30,000: ₦10,000 available + ₦20,000 saved.
      await expireSync(userId);
      const dash = await users.getDashboardData(userId);
      expect(dash.naira_balance).toBe(10_000);
      expect(dash.lock_balance).toBe(20_000);
      expect(dash.master_balance).toBe(30_000);
      expect(await balance(userId)).toBe(naira(10_000));
    });

    it('follows SafeHaven both ways (a missed credit, a missed charge), read at most every 15 s', async () => {
      const { userId, safehavenId } = await makeUser(30_000);
      await save(userId, 20_000);
      shBalance.set(safehavenId, 30_700);
      await expireSync(userId);
      expect((await users.getDashboardData(userId)).naira_balance).toBe(10_700);

      // Within 15 s: the last synced figure, no SafeHaven read.
      shBalance.set(safehavenId, 25_000);
      sh.getAccount.mockClear();
      expect((await users.getDashboardData(userId)).naira_balance).toBe(10_700);
      expect(sh.getAccount).not.toHaveBeenCalled();

      // Later: the charge shows; available is never shown below 0.
      await expireSync(userId);
      expect((await users.getDashboardData(userId)).naira_balance).toBe(5_000);
      shBalance.set(safehavenId, 15_000);
      await expireSync(userId);
      const dash = await users.getDashboardData(userId);
      expect(dash.naira_balance).toBe(0);
      expect(dash.lock_balance).toBe(20_000);
      expect(await balance(userId)).toBe(-naira(5_000));
    });
  });

  // ─── Daily reconciliation (P0.9) ──────────────────────────────────────────

  describe('ledger reconciliation', () => {
    it('matches when master = SafeHaven and saved = goals; a ₦1 master difference is flagged and synced', async () => {
      const { userId, safehavenId } = await makeUser(30_000);
      await save(userId, 20_000);

      let row = await reconciliation.reconcileUser(userId);
      expect(row.status).toBe(ReconciliationStatus.MATCH);
      expect(row.saved_kobo).toBe(naira(20_000));
      expect(row.plans_kobo).toBe(naira(20_000));
      expect(row.difference_kobo).toBe(0);

      shBalance.set(safehavenId, 30_001);
      row = await reconciliation.reconcileUser(userId);
      expect(row.status).toBe(ReconciliationStatus.MISMATCH);
      expect(row.difference_kobo).toBe(naira(1));
      expect(row.master_corrected).toBe(true);
      expect(await balance(userId)).toBe(naira(10_001));

      shBalance.set(safehavenId, 30_000);
      row = await reconciliation.reconcileUser(userId);
      expect(row.status).toBe(ReconciliationStatus.MISMATCH);
      expect(row.difference_kobo).toBe(-naira(1));
      row = await reconciliation.reconcileUser(userId);
      expect(row.status).toBe(ReconciliationStatus.MATCH);
    });

    it('flags saved vs goals, held vs open holds and owed vs unswept differences', async () => {
      const { userId } = await makeUser(30_000);
      await save(userId, 5_000);
      await walletLedger.hold(userId, `BPT-DR-R-${userId}`, naira(1_000), HoldKind.TRANSFER);
      expect((await reconciliation.reconcileUser(userId)).status).toBe(ReconciliationStatus.MATCH);

      await walletModel.updateOne({ user_id: userId }, { $inc: { saved_kobo: 1 } });
      let row = await reconciliation.reconcileUser(userId);
      expect(row.status).toBe(ReconciliationStatus.MISMATCH);
      expect(row.note).toMatch(/saved .* vs goals/);
      await walletModel.updateOne({ user_id: userId }, { $inc: { saved_kobo: -1, held_kobo: 100 } });
      row = await reconciliation.reconcileUser(userId);
      expect(row.note).toMatch(/held .* vs open holds/);
      await walletModel.updateOne({ user_id: userId }, { $inc: { held_kobo: -100, owed_kobo: 50 } });
      row = await reconciliation.reconcileUser(userId);
      expect(row.note).toMatch(/owed 50 vs unswept 0/);
    });

    it('a credit whose row waits for the statement is informational: master already has it', async () => {
      const { userId, safehavenId } = await makeUser(30_000);
      await pendingModel.create({
        user_id: userId,
        reference: `HELD-R-${userId}`,
        claimed_amount_kobo: naira(500),
        status: ConsumerCreditStatus.PENDING,
        next_check_at: new Date(Date.now() + 60_000),
      });
      shBalance.set(safehavenId, 30_500);
      await walletLedger.syncMaster(userId); // the credit webhook's sync
      const row = await reconciliation.reconcileUser(userId);
      expect(row.status).toBe(ReconciliationStatus.MATCH);
      expect(row.pending_credits_kobo).toBe(naira(500));
      expect(await balance(userId)).toBe(naira(30_500));
    });
  });
});
