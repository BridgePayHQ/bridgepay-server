/**
 * Savings ledger integration tests against a real (in-memory) MongoDB.
 * They prove the guarded, replay-safe steps that keep the wallet model
 *   available = master − saved − held − owed,  saved = Σ plans
 * true (SAVINGS_IMPLEMENTATION_PLAN.md §4.7, WALLET_BALANCE_MODEL.md).
 */
import { Test, TestingModule } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { MongooseModule, getModelToken } from '@nestjs/mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { Model, Types } from 'mongoose';
import * as bcrypt from 'bcrypt';
import { BaseException } from '@common/exceptions/base.exception';
import { ErrorCodes } from '@common/exceptions/error-codes.enum';
import { UserStatus } from '@common/enums/status.enum';
import { User, UserSchema } from '../users/schemas/user.schema';
import { Wallet, WalletDocument, WalletSchema } from '../wallets/schemas/wallet.schema';
import { BalanceHold, BalanceHoldSchema } from '../wallets/schemas/balance-hold.schema';
import { WalletLedgerService } from '../wallets/services/wallet-ledger.service';
import { Account, AccountSchema } from '../auth/schemas/account.schema';
import { SafeHavenService } from '@common/http/safehaven/safehaven.service';
import {
  Transaction,
  TransactionDocument,
  TransactionSchema,
  TransactionType,
} from '../transactions/schemas/transaction.schema';
import { NotificationService } from '../notifications/notification.service';
import {
  AutoSaveFrequency,
  SavingsPlan,
  SavingsPlanDocument,
  SavingsPlanSchema,
  SavingsPlanStatus,
  SavingsPlanType,
} from './schemas/savings-plan.schema';
import {
  SavingsMove,
  SavingsMoveDocument,
  SavingsMoveInitiator,
  SavingsMoveKind,
  SavingsMoveSchema,
  SavingsMoveStatus,
  savingsMoveMarkers,
} from './schemas/savings-move.schema';
import {
  SavingsPenaltySweep,
  SavingsPenaltySweepSchema,
} from './schemas/savings-penalty-sweep.schema';
import {
  ConsumerFeeSweep,
  ConsumerFeeSweepSchema,
} from '../transfers/schemas/consumer-fee-sweep.schema';
import { SavingsAccessService } from './services/savings-access.service';
import { SavingsLedgerService } from './services/savings-ledger.service';
import { SavingsMovesService } from './services/savings-moves.service';
import { SavingsPlansService } from './services/savings-plans.service';
import { SavingsNotifier } from './services/savings-notifier.service';
import { SavingsAutoSaveService } from './services/savings-autosave.service';
import { SavingsMaturityService } from './services/savings-maturity.service';
import {
  DEFAULT_TERMS_VERSION,
  breakPenaltyKobo,
  lagosDate,
  lagosMidnightOf,
  lagosStartOfDay,
  nextAutoSaveRun,
} from './savings-config';

import {
  ConsumerPendingCredit,
  ConsumerPendingCreditSchema,
} from '../webhooks/schemas/consumer-pending-credit.schema';

jest.setTimeout(120_000);

const PIN = '1234';
const naira = (n: number) => n * 100;

/** Throws → the error code it threw with (or fails the test). */
async function codeOf(p: Promise<unknown>): Promise<ErrorCodes | number> {
  try {
    await p;
  } catch (err) {
    if (err instanceof BaseException) return err.errorCode;
    throw err;
  }
  throw new Error('expected a rejection');
}

describe('Savings ledger (integration)', () => {
  let mongod: MongoMemoryServer;
  let moduleRef: TestingModule;
  let plans: SavingsPlansService;
  let moves: SavingsMovesService;
  let ledger: SavingsLedgerService;
  let walletLedger: WalletLedgerService;
  let autoSave: SavingsAutoSaveService;
  let maturity: SavingsMaturityService;
  let walletModel: Model<WalletDocument>;
  let planModel: Model<SavingsPlanDocument>;
  let moveModel: Model<SavingsMoveDocument>;
  let txModel: Model<TransactionDocument>;
  let userModel: Model<unknown>;

  const config: Record<string, string> = {
    SAVINGS_ENABLED: 'true',
    SAVINGS_ALLOWLIST: '',
  };
  const notifications = {
    enqueueNotification: jest.fn().mockResolvedValue(undefined),
    emitBalanceUpdate: jest.fn(),
    emitSocketEvent: jest.fn(),
  };

  let userId: string;
  let keyN = 0;
  const key = () => `test-key-${++keyN}-${Date.now()}`;

  beforeAll(async () => {
    mongod = await MongoMemoryServer.create();
    moduleRef = await Test.createTestingModule({
      imports: [
        MongooseModule.forRoot(mongod.getUri('bridgepay_savings_test')),
        MongooseModule.forFeature([
          { name: User.name, schema: UserSchema },
          { name: Wallet.name, schema: WalletSchema },
          { name: Transaction.name, schema: TransactionSchema },
          { name: SavingsPlan.name, schema: SavingsPlanSchema },
          { name: SavingsMove.name, schema: SavingsMoveSchema },
          { name: SavingsPenaltySweep.name, schema: SavingsPenaltySweepSchema },
          { name: ConsumerFeeSweep.name, schema: ConsumerFeeSweepSchema },
          { name: ConsumerPendingCredit.name, schema: ConsumerPendingCreditSchema },
          { name: BalanceHold.name, schema: BalanceHoldSchema },
          { name: Account.name, schema: AccountSchema },
        ]),
      ],
      providers: [
        WalletLedgerService,
        // These users have no SafeHaven sub-account: master is never read.
        { provide: SafeHavenService, useValue: {} },
        SavingsAccessService,
        SavingsLedgerService,
        SavingsMovesService,
        SavingsPlansService,
        SavingsNotifier,
        SavingsAutoSaveService,
        SavingsMaturityService,
        { provide: ConfigService, useValue: { get: (k: string) => config[k] } },
        { provide: NotificationService, useValue: notifications },
      ],
    }).compile();
    await moduleRef.init();

    plans = moduleRef.get(SavingsPlansService);
    moves = moduleRef.get(SavingsMovesService);
    ledger = moduleRef.get(SavingsLedgerService);
    walletLedger = moduleRef.get(WalletLedgerService);
    autoSave = moduleRef.get(SavingsAutoSaveService);
    maturity = moduleRef.get(SavingsMaturityService);
    walletModel = moduleRef.get(getModelToken(Wallet.name));
    planModel = moduleRef.get(getModelToken(SavingsPlan.name));
    moveModel = moduleRef.get(getModelToken(SavingsMove.name));
    txModel = moduleRef.get(getModelToken(Transaction.name));
    userModel = moduleRef.get(getModelToken(User.name));
    await Promise.all([moveModel.syncIndexes(), txModel.syncIndexes(), planModel.syncIndexes()]);
  });

  afterAll(async () => {
    await moduleRef?.close();
    await mongod?.stop();
  });

  /** A fresh user with `walletNaira` available. */
  beforeEach(async () => {
    userId = new Types.ObjectId().toString();
    await userModel.collection.insertOne({
      _id: new Types.ObjectId(userId),
      email: `${userId}@savings.test`,
      username: `u${userId}`,
      referral_code: `R${userId}`,
      status: UserStatus.ACTIVE,
      tier: 1,
      transaction_pin: await bcrypt.hash(PIN, 4),
    });
    // ₦67,000 at SafeHaven (master), all of it available.
    await walletModel.create({
      user_id: userId,
      wallet_name: 'Naira Wallet',
      currency_code: 'NGN',
      balance: naira(67_000),
      master_balance: naira(67_000),
      master_version: 1,
      ledger_initialised_at: new Date(),
    });
    config.SAVINGS_ENABLED = 'true';
  });

  /**
   * The available balance; checks the invariant and that saved_kobo is
   * Σ plan balances (once no move is in flight).
   */
  const wallet = async () => {
    const w = (await walletModel.findOne({ user_id: userId }).lean())!;
    expect(w.balance).toBe(w.master_balance - w.saved_kobo - w.held_kobo - w.owed_kobo);
    if (!(w.pending_savings_moves ?? []).length) {
      const [row] = await planModel.aggregate<{ t: number }>([
        { $match: { user_id: userId } },
        { $group: { _id: null, t: { $sum: '$balance_kobo' } } },
      ]);
      expect(w.saved_kobo).toBe(row?.t ?? 0);
    }
    return w.balance;
  };
  const plan = async (id: string) => (await planModel.findById(id).lean())!;

  const createFlexible = (initial?: number) =>
    plans.create(
      userId,
      {
        pin: PIN,
        name: 'Rent',
        target_kobo: naira(500_000),
        type: SavingsPlanType.FLEXIBLE,
        ...(initial !== undefined && { initial_amount_kobo: naira(initial) }),
      },
      key(),
    );

  const createLocked = (initial?: number) =>
    plans.create(
      userId,
      {
        pin: PIN,
        name: 'Car',
        target_kobo: naira(500_000),
        type: SavingsPlanType.FIXED,
        lock_days: 90,
        accept_terms: true,
        terms_version: DEFAULT_TERMS_VERSION,
        ...(initial !== undefined && { initial_amount_kobo: naira(initial) }),
      },
      key(),
    );

  // ─── Deposits ─────────────────────────────────────────────────────────────

  it('creates a goal with a first deposit, moving the money once and writing one row', async () => {
    const created = await createFlexible(13_000);
    expect(created.balance_kobo).toBe(naira(13_000));
    expect(await wallet()).toBe(naira(54_000));

    const rows = await txModel.find({ user_id: userId }).lean();
    expect(rows).toHaveLength(1);
    expect(rows[0].type).toBe(TransactionType.SAVINGS_DEPOSIT);
    expect(rows[0].mode).toBe('DEBIT');
    expect(rows[0].balance).toBe(naira(54_000));
    expect(rows[0].meta.channel).toBe('Savings');
  });

  it('a retried deposit with the same key moves the money once', async () => {
    const goal = await createFlexible();
    const k = key();
    await plans.deposit(userId, goal.id, { pin: PIN, amount_kobo: naira(5_000) }, k);
    await plans.deposit(userId, goal.id, { pin: PIN, amount_kobo: naira(5_000) }, k);
    expect((await plan(goal.id)).balance_kobo).toBe(naira(5_000));
    expect(await wallet()).toBe(naira(62_000));
    expect(await txModel.countDocuments({ user_id: userId })).toBe(1);
  });

  it('two ₦40k deposits racing on a ₦67k wallet: one succeeds, one fails', async () => {
    const goal = await createFlexible();
    const results = await Promise.allSettled([
      plans.deposit(userId, goal.id, { pin: PIN, amount_kobo: naira(40_000) }, key()),
      plans.deposit(userId, goal.id, { pin: PIN, amount_kobo: naira(40_000) }, key()),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const rejected = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
    expect((rejected.reason as BaseException).errorCode).toBe(ErrorCodes.INSUFFICIENT_FUNDS);
    expect((await plan(goal.id)).balance_kobo).toBe(naira(40_000));
    expect(await wallet()).toBe(naira(27_000));
  });

  it('a move interrupted after the wallet debit finishes once on recovery', async () => {
    const goal = await createFlexible();
    const doc = await planModel.findById(goal.id);
    const w = await walletModel.findOne({ user_id: userId }).lean();
    // Simulate a crash right after step 2 (wallet debited, plan not yet credited).
    const move = await moveModel.create({
      user_id: userId,
      plan_id: goal.id,
      wallet_id: w!._id.toString(),
      kind: SavingsMoveKind.DEPOSIT,
      amount_kobo: naira(10_000),
      status: SavingsMoveStatus.PENDING,
      reference: `BPV-TEST-${Date.now()}`,
      idempotency_key: key(),
      initiated_by: SavingsMoveInitiator.USER,
      plan_name: doc!.name,
      plan_type: doc!.type,
      created_at: new Date(Date.now() - 5 * 60_000),
    });
    const m = savingsMoveMarkers(move._id.toString());
    await planModel.updateOne({ _id: goal.id }, { $push: { pending_moves: m.hold } });
    await walletLedger.savingsIn(w!._id.toString(), m.out, naira(10_000));

    await moves.resumeInterrupted(new Date());
    await moves.resumeInterrupted(new Date()); // and again: nothing changes

    expect((await plan(goal.id)).balance_kobo).toBe(naira(10_000));
    expect((await plan(goal.id)).pending_moves).toHaveLength(0);
    expect(await wallet()).toBe(naira(57_000));
    expect((await moveModel.findById(move._id).lean())!.status).toBe(SavingsMoveStatus.COMPLETED);
    expect(await txModel.countDocuments({ reference: move.reference })).toBe(1);
  });

  it('refuses a wrong PIN and a deposit below the minimum', async () => {
    const goal = await createFlexible();
    expect(
      await codeOf(plans.deposit(userId, goal.id, { pin: '0000', amount_kobo: naira(500) }, key())),
    ).toBe(ErrorCodes.INVALID_CREDENTIALS);
    expect(
      await codeOf(plans.deposit(userId, goal.id, { pin: PIN, amount_kobo: naira(50) }, key())),
    ).toBe(ErrorCodes.SAVINGS_MIN_AMOUNT);
  });

  it('the kill switch blocks deposits but not withdrawals', async () => {
    const goal = await createFlexible(5_000);
    config.SAVINGS_ENABLED = 'false';
    expect(
      await codeOf(plans.deposit(userId, goal.id, { pin: PIN, amount_kobo: naira(1_000) }, key())),
    ).toBe(ErrorCodes.SAVINGS_NOT_ENABLED);
    await plans.withdraw(userId, goal.id, { pin: PIN, amount_kobo: naira(5_000) }, key());
    expect(await wallet()).toBe(naira(67_000));
  });

  // ─── The worked example (plan §0) ─────────────────────────────────────────

  it('₦100k total, ₦67k available: a ₦70k spend is short ₦3k with ₦13k flexible to offer', async () => {
    await walletModel.updateOne(
      { user_id: userId },
      { $set: { master_balance: naira(100_000), balance: naira(100_000) } },
    );
    await createLocked(20_000);
    await createFlexible(13_000);
    expect(await wallet()).toBe(naira(67_000));
    expect(await ledger.lockedKobo(userId)).toBe(naira(33_000));

    const err = await ledger.insufficientFunds(userId, naira(70_000));
    expect(err.errorCode).toBe(ErrorCodes.INSUFFICIENT_FUNDS);
    expect(err.details).toEqual({
      available_kobo: naira(67_000),
      shortfall_kobo: naira(3_000),
      flexible_saved_kobo: naira(13_000),
    });
  });

  // ─── Locked goals ─────────────────────────────────────────────────────────

  it('a Locked goal refuses withdrawals and deletion before maturity', async () => {
    const goal = await createLocked(20_000);
    expect(
      await codeOf(plans.withdraw(userId, goal.id, { pin: PIN, amount_kobo: naira(1_000) }, key())),
    ).toBe(ErrorCodes.SAVINGS_LOCKED);
    expect(
      await codeOf(plans.close(userId, goal.id, { pin: PIN, withdraw_remaining: true })),
    ).toBe(ErrorCodes.SAVINGS_LOCKED);
  });

  it('early withdrawal: no fee, up to 50%, and the rest stays locked', async () => {
    const goal = await createLocked(20_000);
    const quote = await plans.breakQuote(userId, goal.id);
    expect(quote.max_kobo).toBe(naira(10_000)); // 50% of ₦20,000
    expect(quote.penalty_kobo).toBe(0);
    await plans.breakPlan(userId, goal.id, { pin: PIN, amount_kobo: naira(8_000) }, key());

    const after = await plan(goal.id);
    expect(after.status).toBe(SavingsPlanStatus.ACTIVE); // still locked
    expect(after.balance_kobo).toBe(naira(12_000));
    expect(after.early_withdrawn_kobo).toBe(naira(8_000));
    expect(await wallet()).toBe(naira(47_000 + 8_000));
    const w = (await walletModel.findOne({ user_id: userId }).lean())!;
    expect(w.owed_kobo).toBe(0); // no fee
    expect(w.saved_kobo).toBe(naira(12_000));
    expect(w.master_balance).toBe(naira(67_000)); // nothing moved at SafeHaven

    const row = await txModel.findOne({ user_id: userId, type: TransactionType.SAVINGS_BREAK });
    const json = row!.toJSON() as unknown as { total_amount: number; description: string };
    expect(json.total_amount).toBe(8_000);
    expect(json.description).toBe('Early withdrawal from Car goal');

    // Still locked: no ordinary withdrawal.
    expect(
      await codeOf(plans.withdraw(userId, goal.id, { pin: PIN, amount_kobo: naira(1_000) }, key())),
    ).toBe(ErrorCodes.SAVINGS_LOCKED);
  });

  it('early withdrawal: more than 50% is refused and nothing moves', async () => {
    const goal = await createLocked(20_000);
    expect(
      await codeOf(plans.breakPlan(userId, goal.id, { pin: PIN, amount_kobo: naira(10_000) + 1 }, key())),
    ).toBe(ErrorCodes.INVALID_TRANSACTION);
    expect((await plan(goal.id)).balance_kobo).toBe(naira(20_000));
    expect((await plan(goal.id)).early_withdrawn_at).toBeNull();
    expect(await wallet()).toBe(naira(47_000));
  });

  it('early withdrawal: only once per goal, even with two taps at the same time', async () => {
    const goal = await createLocked(20_000);
    const results = await Promise.allSettled([
      plans.breakPlan(userId, goal.id, { pin: PIN, amount_kobo: naira(10_000) }, key()),
      plans.breakPlan(userId, goal.id, { pin: PIN, amount_kobo: naira(10_000) }, key()),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect((await plan(goal.id)).balance_kobo).toBe(naira(10_000));
    expect(await wallet()).toBe(naira(47_000 + 10_000));

    // Later attempts are refused too, whatever the amount.
    await plans.deposit(userId, goal.id, { pin: PIN, amount_kobo: naira(5_000) }, key());
    expect(
      await codeOf(plans.breakPlan(userId, goal.id, { pin: PIN, amount_kobo: naira(100) }, key())),
    ).toBe(ErrorCodes.SAVINGS_LOCKED);
    expect(await codeOf(plans.breakQuote(userId, goal.id))).toBe(ErrorCodes.SAVINGS_LOCKED);
    expect(
      (plans.toView(await plan(goal.id), new Date()) as { actions: { can_break: boolean } }).actions.can_break,
    ).toBe(false);
  });

  it('after an early withdrawal, the rest is paid out in full at maturity', async () => {
    const goal = await createLocked(20_000);
    await plans.breakPlan(userId, goal.id, { pin: PIN, amount_kobo: naira(6_000) }, key());
    await planModel.updateOne({ _id: goal.id }, { $set: { maturity_at: new Date(Date.now() - 1_000) } });
    await maturity.runDue();
    expect((await plan(goal.id)).balance_kobo).toBe(0);
    expect(await wallet()).toBe(naira(67_000));
  });

  it('a matured goal pays out to the wallet automatically, once', async () => {
    const goal = await createLocked(20_000);
    await planModel.updateOne({ _id: goal.id }, { $set: { maturity_at: new Date(Date.now() - 1_000) } });
    await maturity.runDue();
    await maturity.runDue();
    expect((await plan(goal.id)).status).toBe(SavingsPlanStatus.MATURED);
    expect((await plan(goal.id)).balance_kobo).toBe(0);
    expect(await wallet()).toBe(naira(67_000));
    expect(
      await txModel.countDocuments({ user_id: userId, type: TransactionType.SAVINGS_WITHDRAWAL }),
    ).toBe(1);
  });

  // ─── Delete ───────────────────────────────────────────────────────────────

  it('deleting: refused with money in it; "withdraw all & delete" closes it', async () => {
    const goal = await createFlexible(8_000);
    expect(await codeOf(plans.close(userId, goal.id, { pin: PIN }))).toBe(
      ErrorCodes.SAVINGS_PLAN_NOT_EMPTY,
    );
    const closed = await plans.close(userId, goal.id, { pin: PIN, withdraw_remaining: true });
    expect(closed.status).toBe(SavingsPlanStatus.CLOSED);
    expect(await wallet()).toBe(naira(67_000));
    // History stays.
    expect(await txModel.countDocuments({ user_id: userId })).toBe(2);
  });

  it('a close never succeeds while a move holds the goal', async () => {
    const goal = await createFlexible();
    await planModel.updateOne({ _id: goal.id }, { $push: { pending_moves: 'x:hold' } });
    expect(await moves.closeIfEmpty(goal.id, userId)).toBe(false);
  });

  // ─── Auto-save ────────────────────────────────────────────────────────────

  it('auto-save runs once per period, skips when short and pauses after 3', async () => {
    const goal = await createFlexible();
    await plans.update(userId, goal.id, {
      pin: PIN,
      auto_save: { enabled: true, amount_kobo: naira(30_000), frequency: AutoSaveFrequency.DAILY },
    });
    const due = new Date(Date.now() - 60_000);
    await planModel.updateOne({ _id: goal.id }, { $set: { 'auto_save.next_run_at': due } });

    // Two job runs for the same period: one debit.
    await Promise.all([autoSave.runDue(), autoSave.runDue()]);
    expect((await plan(goal.id)).balance_kobo).toBe(naira(30_000));
    expect(await wallet()).toBe(naira(37_000));

    // Next periods: 30k, then short (7k left) ×3 → paused.
    for (let i = 0; i < 4; i++) {
      await planModel.updateOne(
        { _id: goal.id },
        { $set: { 'auto_save.next_run_at': new Date(Date.now() - (i + 2) * 86_400_000) } },
      );
      await autoSave.runDue();
    }
    const after = await plan(goal.id);
    expect(after.balance_kobo).toBe(naira(60_000));
    expect(after.auto_save.enabled).toBe(false);
    expect(after.auto_save.skipped_in_a_row).toBe(3);
    expect(await wallet()).toBe(naira(7_000));
  });

  // ─── Pure helpers ─────────────────────────────────────────────────────────

  it('penalty: whole kobo, minimum ₦50, never more than the balance', () => {
    expect(breakPenaltyKobo(naira(20_000), 250, 5_000)).toBe(50_000);
    expect(breakPenaltyKobo(naira(1_000), 250, 5_000)).toBe(5_000);
    expect(breakPenaltyKobo(3_000, 250, 5_000)).toBe(3_000);
    expect(breakPenaltyKobo(123_457, 250, 5_000)).toBe(5_000);
    expect(breakPenaltyKobo(1_234_567, 250, 5_000)).toBe(30_864);
  });

  it('Lagos dates: maturity at 00:00 Lagos (23:00 UTC the day before)', () => {
    expect(lagosMidnightOf('2027-01-12')!.toISOString()).toBe('2027-01-11T23:00:00.000Z');
    // 23:30 UTC on the 11th is already the 12th in Lagos.
    expect(lagosDate(new Date('2027-01-11T23:30:00Z'))).toBe('2027-01-12');
    expect(lagosStartOfDay(new Date('2027-01-11T23:30:00Z'), 1).toISOString()).toBe(
      '2027-01-12T23:00:00.000Z',
    );
    // Monthly on the 1st, 08:00 Lagos = 07:00 UTC.
    expect(
      nextAutoSaveRun('MONTHLY', 1, new Date('2027-01-15T10:00:00Z')).toISOString(),
    ).toBe('2027-02-01T07:00:00.000Z');
  });
});
