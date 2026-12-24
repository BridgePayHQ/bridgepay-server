/**
 * Consumer credit and outside-debit webhooks against a real (in-memory)
 * MongoDB (SAVINGS_IMPLEMENTATION_PLAN.md P0.6, P0.8), on the wallet
 * balance model (WALLET_BALANCE_MODEL.md). A webhook is only a claim: the
 * balance follows SafeHaven's own balance (a sync), and the "received" row
 * is written only for what SafeHaven's statement shows.
 */
import { Test, TestingModule } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { MongooseModule, getModelToken } from '@nestjs/mongoose';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { Model, Types } from 'mongoose';
import { SafeHavenService } from '@common/http/safehaven/safehaven.service';
import type { StatementEntry } from '@common/http/safehaven/resources/accounts/accounts.resource';
import { CacheService } from '@common/redis/cache.service';
import { TransactionStatus } from '@common/schemas/status.schema';
import { Account, AccountSchema } from '../auth/schemas/account.schema';
import {
  Wallet,
  WalletDocument,
  WalletSchema,
} from '../wallets/schemas/wallet.schema';
import {
  Transaction,
  TransactionDocument,
  TransactionMode,
  TransactionSchema,
  TransactionType,
} from '../transactions/schemas/transaction.schema';
import { NotificationService } from '../notifications/notification.service';
import { SafeHavenAuditLogService } from '../audit/safehaven-audit-log.service';
import { DonationsService } from '../merchants/services/donations.service';
import { PayLinkPaymentsService } from '../merchants/services/pay-link-payments.service';
import { WithdrawalsService } from '../merchants/services/withdrawals.service';
import { SafeHavenWebhookService } from './safehaven-webhook.service';
import { ConsumerCreditsService } from './services/consumer-credits.service';
import { TransferSettlementService } from '../transfers/services/transfer-settlement.service';
import { ConsumerFeeSweepService } from '../transfers/services/consumer-fee-sweep.service';
import { WalletService } from '../wallets/services/wallet.service';
import { WalletLedgerService } from '../wallets/services/wallet-ledger.service';
import { TransferLookupService } from '../wallets/services/transfer-lookup.service';
import {
  BalanceHold,
  BalanceHoldSchema,
  HoldKind,
} from '../wallets/schemas/balance-hold.schema';
import { SavingsPlan, SavingsPlanSchema } from '../savings/schemas/savings-plan.schema';
import { SavingsMove, SavingsMoveSchema } from '../savings/schemas/savings-move.schema';
import {
  SavingsPenaltySweep,
  SavingsPenaltySweepSchema,
} from '../savings/schemas/savings-penalty-sweep.schema';
import {
  ConsumerFeeSweep,
  ConsumerFeeSweepSchema,
} from '../transfers/schemas/consumer-fee-sweep.schema';
import {
  ConsumerCreditStatus,
  ConsumerPendingCredit,
  ConsumerPendingCreditDocument,
  ConsumerPendingCreditSchema,
} from './schemas/consumer-pending-credit.schema';
import { pricingStubProvider } from '../pricing/pricing.testing';
import { BillSettlementService } from '../bills/services/bill-settlement.service';
import type { BillReversalCreditPayload } from '../bills/bill.events';

jest.setTimeout(120_000);

const USER_ID = new Types.ObjectId().toString();
const SH_ACCOUNT_ID = 'sh-acct-1';
const ACCOUNT_NUMBER = '0101010101';

describe('Consumer credit verification and outside debits (integration)', () => {
  let mongod: MongoMemoryServer;
  let moduleRef: TestingModule;
  let webhook: SafeHavenWebhookService;
  let credits: ConsumerCreditsService;
  let settlement: TransferSettlementService;
  let ledger: WalletLedgerService;
  let walletModel: Model<WalletDocument>;
  let holdModel: Model<unknown>;
  let transactionModel: Model<TransactionDocument>;
  let pendingModel: Model<ConsumerPendingCreditDocument>;

  /** The user's SafeHaven statement, and SafeHaven's balance (kobo). */
  const statement: (StatementEntry & { fees?: number })[] = [];
  let shKobo = 0;
  const accounts = {
    getStatement: jest.fn(() => Promise.resolve([...statement])),
    getAccount: jest.fn(() =>
      Promise.resolve({ _id: SH_ACCOUNT_ID, accountBalance: shKobo / 100 }),
    ),
  };
  /** SafeHaven's transfer status query (TQS). */
  const transfers = { getStatus: jest.fn() };
  /** SafeHaven's bill status. */
  const vas = { transaction: jest.fn(), transactions: jest.fn() };
  const events = { emit: jest.fn(), emitAsync: jest.fn() };
  const config: Record<string, string> = {
    NODE_ENV: 'test',
    SAFEHAVEN_MOCK_ENABLED: 'false',
  };
  const notifications = {
    enqueueNotification: jest.fn().mockResolvedValue(undefined),
    emitBalanceUpdate: jest.fn(),
  };

  const creditWebhook = (
    ref: string,
    amount: number,
    extra: Record<string, unknown> = {},
  ) =>
    webhook.handleWebhook({
      eventType: 'account.credit',
      type: 'transfer',
      data: {
        _id: `sh-${ref}`,
        account: SH_ACCOUNT_ID,
        type: 'Inwards',
        status: 'Completed',
        responseCode: '00',
        amount,
        fees: 0,
        paymentReference: ref,
        sessionId: `sess-${ref}`,
        creditAccountNumber: ACCOUNT_NUMBER,
        debitAccountName: 'ADA OBI',
        narration: 'From Ada',
        ...extra,
      },
    });

  const onStatement = (ref: string, amount: number, fees?: number) =>
    statement.push({
      _id: `sh-${ref}`,
      type: 'Credit',
      amount,
      paymentReference: ref,
      sessionId: `sess-${ref}`,
      narration: `Transfer|${ref}`,
      ...(fees !== undefined && { fees }),
    });

  /** The available balance, with the invariant checked every time. */
  const balance = async () => {
    const w = (await walletModel.findOne({ user_id: USER_ID }).lean())!;
    expect(w.balance).toBe(w.master_balance - w.saved_kobo - w.held_kobo - w.owed_kobo);
    return w.balance;
  };
  /** "Received" rows; a refund row is checked on its own (refunds_). */
  const credits_ = () =>
    transactionModel.find({
      user_id: USER_ID,
      mode: TransactionMode.CREDIT,
      type: { $ne: TransactionType.REFUND },
    });
  /** The history rows saying money came back (one per refunded payment). */
  const refunds_ = () =>
    transactionModel.find({ user_id: USER_ID, type: TransactionType.REFUND }).lean();

  beforeAll(async () => {
    mongod = await MongoMemoryServer.create();
    moduleRef = await Test.createTestingModule({
      imports: [
        MongooseModule.forRoot(mongod.getUri('bridgepay_consumer_credits')),
        MongooseModule.forFeature([
          { name: Account.name, schema: AccountSchema },
          { name: Wallet.name, schema: WalletSchema },
          { name: BalanceHold.name, schema: BalanceHoldSchema },
          { name: SavingsPlan.name, schema: SavingsPlanSchema },
          { name: SavingsMove.name, schema: SavingsMoveSchema },
          { name: SavingsPenaltySweep.name, schema: SavingsPenaltySweepSchema },
          { name: ConsumerFeeSweep.name, schema: ConsumerFeeSweepSchema },
          { name: Transaction.name, schema: TransactionSchema },
          {
            name: ConsumerPendingCredit.name,
            schema: ConsumerPendingCreditSchema,
          },
        ]),
      ],
      providers: [
        pricingStubProvider,
        SafeHavenWebhookService,
        ConsumerCreditsService,
        TransferSettlementService,
        WalletService,
        WalletLedgerService,
        TransferLookupService,
        BillSettlementService,
        {
          provide: ConsumerFeeSweepService,
          useValue: { sweepForTransaction: jest.fn() },
        },
        { provide: ConfigService, useValue: { get: (k: string) => config[k] } },
        {
          provide: SafeHavenService,
          useValue: {
            accounts: () => accounts,
            transfers: () => transfers,
            vas: () => vas,
          },
        },
        { provide: NotificationService, useValue: notifications },
        { provide: SafeHavenAuditLogService, useValue: { log: jest.fn() } },
        // No Redis: every delivery is "new", so replays reach the handlers.
        {
          provide: CacheService,
          useValue: { set: () => Promise.resolve('OK') },
        },
        { provide: EventEmitter2, useValue: events },
        {
          provide: DonationsService,
          useValue: { handleCreditWebhook: jest.fn().mockResolvedValue(false) },
        },
        { provide: WithdrawalsService, useValue: {} },
        {
          provide: PayLinkPaymentsService,
          useValue: { handleWebhook: jest.fn().mockResolvedValue(false) },
        },
      ],
    }).compile();

    webhook = moduleRef.get(SafeHavenWebhookService);
    credits = moduleRef.get(ConsumerCreditsService);
    settlement = moduleRef.get(TransferSettlementService);
    const bills = moduleRef.get(BillSettlementService);
    // The bills module's listener, as EventEmitter2 would call it.
    events.emitAsync.mockImplementation((_event: string, payload: BillReversalCreditPayload) =>
      Promise.all([bills.onReversalCredit(payload)]),
    );
    ledger = moduleRef.get(WalletLedgerService);
    walletModel = moduleRef.get(getModelToken(Wallet.name));
    holdModel = moduleRef.get(getModelToken(BalanceHold.name));
    transactionModel = moduleRef.get(getModelToken(Transaction.name));
    pendingModel = moduleRef.get(getModelToken(ConsumerPendingCredit.name));
    await Promise.all(
      [transactionModel, pendingModel, holdModel].map((m) => (m as Model<unknown>).init()),
    );
    await moduleRef
      .get<Model<unknown>>(getModelToken(Account.name))
      .collection.insertOne({
        user_id: USER_ID,
        wallet_id: 'w-1',
        reference: 'acct-ref-1',
        provider: 'safehaven',
        account_number: ACCOUNT_NUMBER,
        name: 'Ada Obi',
        bank: 'SafeHaven',
        safehaven_id: SH_ACCOUNT_ID,
      });
  });

  afterAll(async () => {
    await moduleRef?.close();
    await mongod?.stop();
  });

  beforeEach(async () => {
    jest.clearAllMocks();
    statement.length = 0;
    config.SAFEHAVEN_MOCK_ENABLED = 'false';
    config.NODE_ENV = 'test';
    accounts.getStatement.mockImplementation(() =>
      Promise.resolve([...statement]),
    );
    // No final answer from the status query unless a test says otherwise.
    transfers.getStatus.mockResolvedValue({ responseCode: '09' });
    vas.transaction.mockResolvedValue({ transactionStatus: 'processing' });
    await Promise.all([
      walletModel.deleteMany({}),
      transactionModel.deleteMany({}),
      pendingModel.deleteMany({}),
      holdModel.deleteMany({}),
    ]);
    shKobo = 0;
    await walletModel.create({
      user_id: USER_ID,
      wallet_name: 'Main',
      currency_code: 'NGN',
      balance: 0,
    });
    await ledger.syncMaster(USER_ID);
  });

  describe('credits (P0.6)', () => {
    it('a forged webhook changes no balance (SafeHaven did not change) and writes no row', async () => {
      await creditWebhook('FORGED-1', 50_000);

      expect(accounts.getAccount).toHaveBeenCalled();
      expect(await balance()).toBe(0);
      expect(await credits_()).toHaveLength(0);
      const held = await pendingModel.findOne({ reference: 'FORGED-1-CREDIT' });
      expect(held!.status).toBe(ConsumerCreditStatus.PENDING);
      expect(held!.claimed_amount_kobo).toBe(5_000_000);

      // Still not there a day later: unconfirmed, nothing credited.
      await pendingModel.collection.updateOne(
        { _id: held!._id },
        {
          $set: {
            created_at: new Date(Date.now() - 25 * 60 * 60 * 1_000),
            next_check_at: new Date(0),
          },
        },
      );
      expect(await credits.retryDue()).toBe(1);
      expect((await pendingModel.findById(held!._id))!.status).toBe(
        ConsumerCreditStatus.UNCONFIRMED,
      );
      expect(await balance()).toBe(0);
      expect(await credits_()).toHaveLength(0);
    });

    it('a real credit: the balance follows SafeHaven at once; its row waits for the statement, exactly once', async () => {
      shKobo += 2_000_000;
      await creditWebhook('LATE-1', 20_000);
      expect(await balance()).toBe(2_000_000);
      expect(await credits_()).toHaveLength(0);

      // It lands on the statement; the retry job books the row.
      onStatement('LATE-1', 20_000);
      await pendingModel.updateMany(
        {},
        { $set: { next_check_at: new Date(0) } },
      );
      await credits.retryDue();
      expect(await balance()).toBe(2_000_000);

      // Re-delivered webhook and further runs change nothing.
      await creditWebhook('LATE-1', 20_000);
      await pendingModel.updateMany(
        {},
        { $set: { next_check_at: new Date(0) } },
      );
      await credits.retryDue();
      expect(await balance()).toBe(2_000_000);

      const rows = await credits_();
      expect(rows).toHaveLength(1);
      expect(rows[0].status).toBe(TransactionStatus.COMPLETED);
      expect(rows[0].meta.verified_by).toBe('statement');
      const held = await pendingModel.findOne({ reference: 'LATE-1-CREDIT' });
      expect(held!.status).toBe(ConsumerCreditStatus.CONFIRMED);
      expect(held!.transaction_id).toBe(String(rows[0]._id));
    });

    it("books SafeHaven's amount less SafeHaven's fee, whatever the webhook claimed", async () => {
      onStatement('FEE-1', 1_000, 10.75);
      shKobo += 98_925;
      await creditWebhook('FEE-1', 900_000, { fees: 0 });

      // ₦1,000 − ₦10.75 fee.
      expect(await balance()).toBe(98_925);
      const [row] = await credits_();
      expect(row.amount).toBe(100_000);
      expect(row.fee_kobo?.safehaven_fee).toBe(1_075);
      // The receipt agrees with the wallet (stripSensitive).
      const json = row.toJSON() as unknown as Record<string, number>;
      expect(json.total_amount).toBe(989.25);
      expect(json.previous_balance).toBe(0);
    });

    it('books one statement line once, even when two different webhooks name it', async () => {
      onStatement('REAL-1', 5_000);
      shKobo += 500_000;
      await creditWebhook('REAL-1', 5_000);
      // A second claim with another reference but the same SafeHaven id.
      await creditWebhook('COPY-1', 5_000, {
        _id: 'sh-REAL-1',
        sessionId: 'sess-REAL-1',
      });

      expect(await balance()).toBe(500_000);
      expect(await credits_()).toHaveLength(1);
      expect(
        (await pendingModel.findOne({ reference: 'COPY-1-CREDIT' }))!.status,
      ).toBe(ConsumerCreditStatus.DUPLICATE);
    });

    it('leaves a credit already recorded by the transfer that sent it (book transfer BPT-CR-)', async () => {
      await transactionModel.create({
        user_id: USER_ID,
        amount: 100_000,
        currency_code: 'NGN',
        reference: 'BPT-CR-01ABC',
        type: 'book-transfer',
        mode: TransactionMode.CREDIT,
        status: TransactionStatus.COMPLETED,
      });
      onStatement('BPT-DR-01ABC', 1_000);
      shKobo += 100_000;

      await creditWebhook('BPT-DR-01ABC', 1_000);

      // The balance is SafeHaven's; no second row.
      expect(await balance()).toBe(100_000);
      expect(await credits_()).toHaveLength(1);
      expect(await pendingModel.countDocuments()).toBe(0);
    });

    it('local mock mode: no SafeHaven reads; the webhook amount is added to master once', async () => {
      config.SAFEHAVEN_MOCK_ENABLED = 'true';
      accounts.getAccount.mockClear();
      await creditWebhook('MOCK-1', 3_000);
      await creditWebhook('MOCK-1', 3_000);
      expect(await balance()).toBe(300_000);
      expect(await credits_()).toHaveLength(1);
      expect(accounts.getStatement).not.toHaveBeenCalled();
      expect(accounts.getAccount).not.toHaveBeenCalled();
    });

    it('ignores the mock switch in production: the statement is still checked', async () => {
      config.SAFEHAVEN_MOCK_ENABLED = 'true';
      config.NODE_ENV = 'production';
      await creditWebhook('PROD-1', 3_000);
      expect(await balance()).toBe(0);
      expect(accounts.getStatement).toHaveBeenCalled();
    });

    it('does not let the dashboard sync count a held credit', async () => {
      await creditWebhook('HELD-1', 7_000);
      expect(await credits.pendingKobo(USER_ID)).toBe(700_000);
    });
  });

  describe('outside debits (P0.8)', () => {
    const debitWebhook = (ref: string, amount: number, fees = 0) =>
      webhook.handleWebhook({
        eventType: 'account.debit',
        type: 'transfer',
        data: {
          _id: `sh-${ref}`,
          account: SH_ACCOUNT_ID,
          type: 'Outwards',
          status: 'Completed',
          amount,
          fees,
          paymentReference: ref,
          debitAccountNumber: ACCOUNT_NUMBER,
          narration: 'SMS charges',
        },
      });

    it('a SafeHaven charge: master follows SafeHaven, the row is recorded; below zero is flagged, repaid by the next credit', async () => {
      // N100 at SafeHaven, N90 of it in a goal: N10 available.
      shKobo = 10_000;
      await ledger.syncMaster(USER_ID);
      const w = (await walletModel.findOne({ user_id: USER_ID }).lean())!;
      await ledger.savingsIn(String(w._id), 'goal:out', 9_000);
      expect(await balance()).toBe(1_000);

      shKobo -= 5_250;
      await debitWebhook('CHG-1', 50, 2.5);

      expect(await balance()).toBe(1_000 - 5_250);
      const debit = await transactionModel.findOne({ reference: 'CHG-1' });
      expect(debit!.status).toBe(TransactionStatus.COMPLETED);
      expect(debit!.balance).toBe(-4_250);
      expect(debit!.meta.overdrawn).toBe(true);
      expect(debit!.meta.shortfall_kobo).toBe(4_250);

      // A replay is not applied twice.
      await debitWebhook('CHG-1', 50, 2.5);
      expect(await balance()).toBe(-4_250);

      // The next credit repays it.
      onStatement('IN-1', 100);
      shKobo += 10_000;
      await creditWebhook('IN-1', 100);
      expect(await balance()).toBe(10_000 - 4_250);
    });

    it("SafeHaven's debit for a bill, less its commission, is not listed again; each bill matches one debit", async () => {
      // ₦50 of MTN airtime; SafeHaven debits ₦48.50 (3% commission).
      const billFields = (reference: string, number: string) => ({
        user_id: USER_ID,
        amount: 5_000,
        reference,
        type: TransactionType.BILL_PAYMENT,
        mode: TransactionMode.DEBIT,
        status: TransactionStatus.COMPLETED,
        created_at: new Date(),
        meta: { bill: true, customer_number: number },
      });
      await transactionModel.collection.insertMany([
        billFields('BPB-OTHER', '08011111111'),
        billFields('BPB-AIRTIME', '09035374708'),
      ]);
      const billDebit = (ref: string, narration: string) =>
        webhook.handleWebhook({
          eventType: 'account.debit',
          type: 'transfer',
          data: {
            _id: `sh-${ref}`,
            account: SH_ACCOUNT_ID,
            type: 'Outwards',
            status: 'Completed',
            amount: 48.5,
            fees: 0,
            paymentReference: ref,
            debitAccountNumber: ACCOUNT_NUMBER,
            narration,
          },
        });

      await billDebit('SH-DR-1', 'Airtime-09035374708');

      expect(await transactionModel.findOne({ reference: 'SH-DR-1' })).toBeNull();
      // The bill named in the narration is the one matched.
      const matched = await transactionModel.findOne({ reference: 'BPB-AIRTIME' }).lean();
      expect(matched!.meta).toMatchObject({
        safehaven_debit_matched: true,
        safehaven_debit_reference: 'SH-DR-1',
        safehaven_debit_kobo: 4_850,
      });

      // A second debit takes the other bill, a third has none left.
      await billDebit('SH-DR-2', 'Airtime-08011111111');
      expect(await transactionModel.findOne({ reference: 'SH-DR-2' })).toBeNull();
      await billDebit('SH-DR-3', 'Airtime-08011111111');
      expect(await transactionModel.findOne({ reference: 'SH-DR-3' })).not.toBeNull();
    });
  });

  describe('bill refunds', () => {
    // ₦500 of MTN airtime, held; SafeHaven took ₦485 then sent it back.
    const START = 100_000;
    async function heldBill(status = TransactionStatus.PROCESSING) {
      shKobo = START;
      await ledger.syncMaster(USER_ID);
      const reference = `BPB-${Date.now()}`;
      await ledger.hold(USER_ID, reference, 50_000, HoldKind.BILL, {
        takenKobo: 50_000,
        owedKobo: 0,
      });
      return transactionModel.create({
        user_id: USER_ID,
        amount: 50_000,
        currency_code: 'NGN',
        description: 'MTN airtime',
        reference,
        type: TransactionType.BILL_PAYMENT,
        mode: TransactionMode.DEBIT,
        status,
        meta: {
          bill: true,
          bill_label: 'Airtime',
          recipient_name: 'MTN',
          customer_number: '09035374708',
          provider_reference: `SH-VAS-${reference}`,
        },
      });
    }
    const refund = (ref: string, narration: string, extra: Record<string, unknown> = {}) => {
      statement.push({
        _id: `sh-${ref}`,
        type: 'Credit',
        amount: 485,
        paymentReference: ref,
        sessionId: `sess-${ref}`,
        narration,
      });
      return creditWebhook(ref, 485, { isReversed: true, narration, ...extra });
    };

    it('a refund naming the bill marks it reversed, releases the hold and writes one refund row', async () => {
      const b = await heldBill();
      expect(await balance()).toBe(START - 50_000);

      await refund('REV-1', 'Reversal', { reversalReference: `SH-VAS-${b.reference}` });

      const row = (await transactionModel.findById(b._id).lean())!;
      expect(row.status).toBe(TransactionStatus.REVERSED);
      expect(row.meta.reversed_kobo).toBe(48_500);
      expect(await balance()).toBe(START);
      expect(await credits_()).toHaveLength(0);
      const refunds = await refunds_();
      expect(refunds).toHaveLength(1);
      expect(refunds[0]).toMatchObject({ status: TransactionStatus.REFUNDED, amount: 50_000 });
      expect(vas.transaction).toHaveBeenCalledWith(b.reference);
    });

    it('a refund with only the phone number in its narration still finds the bill', async () => {
      const b = await heldBill();

      await refund('REV-2', 'Reversal Airtime-09035374708');

      expect((await transactionModel.findById(b._id).lean())!.status).toBe(
        TransactionStatus.REVERSED,
      );
      expect(await credits_()).toHaveLength(0);
      const refunds = await refunds_();
      expect(refunds).toHaveLength(1);
      expect(refunds[0]).toMatchObject({ status: TransactionStatus.REFUNDED, amount: 50_000 });
    });

    it('SafeHaven saying "Reversed" settles the bill before the statement is read', async () => {
      const b = await heldBill();
      vas.transaction.mockResolvedValue({ transactionStatus: 'Reversed', paymentStatus: 'DEBITED' });

      await refund('REV-3', 'Reversal', { reversalReference: b.reference });

      const row = (await transactionModel.findById(b._id).lean())!;
      expect(row.status).toBe(TransactionStatus.REVERSED);
      expect(await balance()).toBe(START);
      expect(await credits_()).toHaveLength(0);
      const refunds = await refunds_();
      expect(refunds).toHaveLength(1);
      expect(refunds[0]).toMatchObject({ status: TransactionStatus.REFUNDED, amount: 50_000 });
    });

    it('an ordinary credit of the same amount leaves a processing bill alone', async () => {
      const b = await heldBill();
      onStatement('PAY-1', 485);

      await creditWebhook('PAY-1', 485, { narration: 'From Ada 09035374708' });

      expect((await transactionModel.findById(b._id).lean())!.status).toBe(
        TransactionStatus.PROCESSING,
      );
      expect(await credits_()).toHaveLength(1);
    });
  });

  describe('our own transfers: reversal credits and debit webhooks', () => {
    /** ₦10,000 bank transfer: + ₦5 BridgePay fee + ₦10.75 SafeHaven charge hold. */
    const HELD = 1_000_000 + 500 + 1_075;
    const START = 2_000_000;
    let refN = 0;

    /** SafeHaven taking the transfer (amount + N10.75 charge). */
    const TAKEN = 1_000_000 + 1_075;

    /** A transfer sent to SafeHaven and held (PROCESSING); COMPLETED: captured. */
    async function heldTransfer(status = TransactionStatus.PROCESSING) {
      const reference = `BPT-DR-OWN${++refN}${Date.now()}`;
      if (shKobo === 0) {
        shKobo = START;
        await ledger.syncMaster(USER_ID);
      }
      await ledger.hold(USER_ID, reference, HELD, HoldKind.TRANSFER, {
        takenKobo: TAKEN,
        owedKobo: 500,
      });
      if (status === TransactionStatus.COMPLETED) {
        shKobo -= TAKEN;
        await ledger.capture(reference, {}, { sync: false });
      }
      return transactionModel.create({
        user_id: USER_ID,
        amount: 1_000_000,
        fee: { bridgepay_fee: 5, vat: 0, total_bridgepay: 5 },
        currency_code: 'NGN',
        description: 'Rent',
        reference,
        type: TransactionType.BANK_TRANSFER,
        mode: TransactionMode.DEBIT,
        status,
        meta: {
          amount_naira: 10_000,
          recipient_name: 'Chidi',
          settlement: status === TransactionStatus.COMPLETED ? 'done' : 'open',
          debit_started_at: new Date().toISOString(),
          debited_at: new Date().toISOString(),
          held_kobo: HELD,
          safehaven_charge_hold_kobo: 1_075,
          fee_sweep_tracked: true,
          sent_at: new Date().toISOString(),
          safehaven_session_id: `S-${reference}`,
        },
      });
    }

    /** SafeHaven sending the money back to the sender's sub-account. */
    const reversal = (
      t: TransactionDocument,
      extra: Record<string, unknown> = {},
    ) =>
      creditWebhook(t.reference, 10_000, {
        _id: `rev-${t.reference}`,
        sessionId: `S-${t.reference}`,
        isReversed: true,
        narration: `REVERSAL ${t.reference}`,
        ...extra,
      });
    const reversalOnStatement = (t: TransactionDocument) =>
      statement.push({
        _id: `rev-${t.reference}`,
        type: 'Credit',
        amount: 10_000,
        paymentReference: t.reference,
        sessionId: `S-${t.reference}`,
        narration: `REVERSAL ${t.reference}`,
      });
    const debitWebhook = (t: TransactionDocument, status: string) =>
      webhook.handleWebhook({
        eventType: 'account.debit',
        type: 'transfer',
        data: {
          _id: `dr-${t.reference}`,
          account: SH_ACCOUNT_ID,
          type: 'Outwards',
          status,
          amount: 10_000,
          paymentReference: t.reference,
          sessionId: `S-${t.reference}`,
          debitAccountNumber: ACCOUNT_NUMBER,
        },
      });
    const tx = async (t: TransactionDocument) =>
      (await transactionModel.findById(t._id).lean())!;
    const heldFor = (t: TransactionDocument) =>
      pendingModel.findOne({ own_transfer_id: String(t._id) });

    it('a reversal credit for a held transfer releases it once, through the transfer, with no credit row', async () => {
      const t = await heldTransfer();
      reversalOnStatement(t);
      transfers.getStatus.mockResolvedValue({ status: 'Reversed' });

      await reversal(t);

      // Settled on the status query: released once, by the transfer.
      expect(transfers.getStatus).toHaveBeenCalledWith({
        sessionId: `S-${t.reference}`,
      });
      const row = await tx(t);
      expect(row.status).toBe(TransactionStatus.FAILED);
      expect(row.meta.released_kobo).toBe(HELD);
      expect(await balance()).toBe(START);
      expect(await credits_()).toHaveLength(0);
      const refunds = await refunds_();
      expect(refunds).toHaveLength(1);
      expect(refunds[0]).toMatchObject({ status: TransactionStatus.REFUNDED, amount: HELD });
      expect((await heldFor(t))!.status).toBe(ConsumerCreditStatus.DUPLICATE);

      // A second reversal claim, the retry job and a late release pay nothing more.
      await reversal(t, {
        _id: `rev2-${t.reference}`,
        paymentReference: `REV-${t.reference}`,
        reversalReference: t.reference,
      });
      await pendingModel.updateMany(
        {},
        { $set: { next_check_at: new Date(0) } },
      );
      await credits.retryDue();
      expect(await settlement.failAndRelease(t._id, 'again')).toBe(false);
      expect(await balance()).toBe(START);
      expect(await credits_()).toHaveLength(0);
      expect(await refunds_()).toHaveLength(1);
    });

    it('a transfer already released by the status query: its reversal credit gets no row', async () => {
      const t = await heldTransfer();
      await settlement.failAndRelease(t._id, 'SafeHaven reported Failed');
      expect(await balance()).toBe(START);
      reversalOnStatement(t);

      await reversal(t);

      expect(await balance()).toBe(START);
      expect(await credits_()).toHaveLength(0);
      const refunds = await refunds_();
      expect(refunds).toHaveLength(1);
      expect(refunds[0]).toMatchObject({ status: TransactionStatus.REFUNDED, amount: HELD });
      expect((await heldFor(t))!.status).toBe(ConsumerCreditStatus.DUPLICATE);
    });

    it('no final answer yet: the reversal waits, then gets no row once the transfer is released', async () => {
      const t = await heldTransfer();
      reversalOnStatement(t);

      await reversal(t);
      expect((await tx(t)).status).toBe(TransactionStatus.PROCESSING);
      expect(await balance()).toBe(START - HELD);
      const held = (await heldFor(t))!;
      expect(held.status).toBe(ConsumerCreditStatus.PENDING);
      expect(held.last_error).toMatch(/transfer still held/);

      // The recovery job releases the transfer; the held credit is then dropped.
      await settlement.failAndRelease(t._id, 'SafeHaven reported Reversed');
      await pendingModel.updateMany(
        {},
        { $set: { next_check_at: new Date(0) } },
      );
      await credits.retryDue();
      expect((await pendingModel.findById(held._id))!.status).toBe(
        ConsumerCreditStatus.DUPLICATE,
      );
      expect(await balance()).toBe(START);
      expect(await credits_()).toHaveLength(0);
      const refunds = await refunds_();
      expect(refunds).toHaveLength(1);
      expect(refunds[0]).toMatchObject({ status: TransactionStatus.REFUNDED, amount: HELD });
    });

    it('a reversal of a completed transfer: marked reversed (once), no second row; its owed fee is cancelled and refunded with it', async () => {
      const t = await heldTransfer(TransactionStatus.COMPLETED);
      reversalOnStatement(t);
      shKobo += 1_000_000;
      const FEE = 500; // ₦5, still owed: the nightly collection hasn't run.

      await reversal(t);
      await reversal(t);

      expect(await balance()).toBe(START - HELD + 1_000_000 + FEE);
      expect(await credits_()).toHaveLength(0);
      const refunds = await refunds_();
      expect(refunds).toHaveLength(1);
      expect(refunds[0]).toMatchObject({
        status: TransactionStatus.REFUNDED,
        amount: 1_000_000 + FEE,
      });
      const row = await tx(t);
      expect(row.status).toBe(TransactionStatus.REVERSED);
      expect(row.meta.reversal_credit).toBeDefined();
      expect(row.meta.reversed_kobo).toBe(1_000_000);
      expect(row.meta.fee_state).toBe('cancelled');
      expect(row.meta.fee_refund_due_kobo).toBeUndefined();
      expect(
        notifications.enqueueNotification.mock.calls.filter(([n]: [{ title: string }]) => n.title === 'Transfer Reversed'),
      ).toHaveLength(1);
    });

    it('a debit webhook saying "Completed" completes a held transfer only once the status query agrees', async () => {
      const t = await heldTransfer();

      await debitWebhook(t, 'Completed');
      expect(transfers.getStatus).toHaveBeenCalledWith({
        sessionId: `S-${t.reference}`,
      });
      expect((await tx(t)).status).toBe(TransactionStatus.PROCESSING);

      transfers.getStatus.mockResolvedValue({
        status: 'Completed',
        fees: 10,
        vat: 0.75,
      });
      shKobo -= TAKEN;
      await debitWebhook(t, 'Completed');
      const row = await tx(t);
      expect(row.status).toBe(TransactionStatus.COMPLETED);
      expect(row.meta.settlement).toBe('done');
      expect(row.fee.safehaven_fee).toBe(10);
      // Captured: master down by amount + charge, the N5 fee owed.
      expect(await balance()).toBe(START - HELD);
      expect((await walletModel.findOne({ user_id: USER_ID }).lean())!.owed_kobo).toBe(500);
    });

    it('a debit webhook saying "Failed" releases only if SafeHaven agrees', async () => {
      const t = await heldTransfer();
      transfers.getStatus.mockResolvedValue({
        status: 'Completed',
        fees: 10,
        vat: 0.75,
      });
      shKobo -= TAKEN;
      await debitWebhook(t, 'Failed');
      expect((await tx(t)).status).toBe(TransactionStatus.COMPLETED);
      expect(await balance()).toBe(START - HELD);

      // More money arrives, then a second transfer is held and fails.
      shKobo += START;
      await ledger.syncMaster(USER_ID);
      const t2 = await heldTransfer();
      expect(await balance()).toBe(2 * START - 2 * HELD);
      transfers.getStatus.mockResolvedValue({ status: 'Failed' });
      await debitWebhook(t2, 'Failed');
      expect((await tx(t2)).status).toBe(TransactionStatus.FAILED);
      expect(await balance()).toBe(2 * START - HELD);
    });
  });
});
