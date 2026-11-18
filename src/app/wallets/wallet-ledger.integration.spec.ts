/**
 * The wallet balance model (WALLET_BALANCE_MODEL.md) against a real
 * (in-memory) MongoDB, with SafeHaven mocked:
 *   available = master − saved − held − owed, master copied from SafeHaven.
 */
import { Test, TestingModule } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { MongooseModule, getModelToken } from '@nestjs/mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { Model, Types } from 'mongoose';
import { TransactionStatus } from '@common/schemas/status.schema';
import { SafeHavenService } from '@common/http/safehaven/safehaven.service';
import { CustomException } from '@common/exceptions/custom.exception';
import { Wallet, WalletDocument, WalletSchema } from './schemas/wallet.schema';
import {
  BalanceHold,
  BalanceHoldDocument,
  BalanceHoldSchema,
  HoldKind,
  HoldStatus,
} from './schemas/balance-hold.schema';
import { WalletLedgerService } from './services/wallet-ledger.service';
import { Account, AccountSchema } from '../auth/schemas/account.schema';
import {
  Transaction,
  TransactionDocument,
  TransactionMode,
  TransactionSchema,
  TransactionType,
} from '../transactions/schemas/transaction.schema';
import {
  SavingsPlan,
  SavingsPlanSchema,
  SavingsPlanStatus,
  SavingsPlanType,
} from '../savings/schemas/savings-plan.schema';
import { SavingsMove, SavingsMoveSchema } from '../savings/schemas/savings-move.schema';
import {
  SavingsPenaltySweep,
  SavingsPenaltySweepDocument,
  SavingsPenaltySweepSchema,
} from '../savings/schemas/savings-penalty-sweep.schema';
import {
  ConsumerFeeSweep,
  ConsumerFeeSweepDocument,
  ConsumerFeeSweepSchema,
  ConsumerFeeSweepStatus,
} from '../transfers/schemas/consumer-fee-sweep.schema';
import { FeeSweepStatus } from '../merchants/schemas/merchant-fee-sweep.schema';

jest.setTimeout(120_000);

const naira = (n: number) => Math.round(n * 100);

describe('Wallet ledger: master / saved / held / owed (integration)', () => {
  let mongod: MongoMemoryServer;
  let moduleRef: TestingModule;
  let ledger: WalletLedgerService;
  let walletModel: Model<WalletDocument>;
  let holdModel: Model<BalanceHoldDocument>;
  let txModel: Model<TransactionDocument>;
  let feeSweepModel: Model<ConsumerFeeSweepDocument>;
  let penaltySweepModel: Model<SavingsPenaltySweepDocument>;
  let accountModel: Model<unknown>;
  let planModel: Model<unknown>;

  const config: Record<string, string> = {};
  /** SafeHaven's balance per sub-account id, in naira. */
  const shBalance = new Map<string, number>();
  const getAccount = jest.fn((id: string) =>
    Promise.resolve({ _id: id, accountBalance: shBalance.get(id) ?? 0, status: 'Active' }),
  );
  const safeHaven = { accounts: () => ({ getAccount }) };

  beforeAll(async () => {
    mongod = await MongoMemoryServer.create();
    moduleRef = await Test.createTestingModule({
      imports: [
        MongooseModule.forRoot(mongod.getUri('bridgepay_wallet_ledger_test')),
        MongooseModule.forFeature([
          { name: Wallet.name, schema: WalletSchema },
          { name: BalanceHold.name, schema: BalanceHoldSchema },
          { name: Account.name, schema: AccountSchema },
          { name: Transaction.name, schema: TransactionSchema },
          { name: SavingsPlan.name, schema: SavingsPlanSchema },
          { name: SavingsMove.name, schema: SavingsMoveSchema },
          { name: SavingsPenaltySweep.name, schema: SavingsPenaltySweepSchema },
          { name: ConsumerFeeSweep.name, schema: ConsumerFeeSweepSchema },
        ]),
      ],
      providers: [
        WalletLedgerService,
        { provide: ConfigService, useValue: { get: (k: string) => config[k] } },
        { provide: SafeHavenService, useValue: safeHaven },
      ],
    }).compile();
    await moduleRef.init();
    ledger = moduleRef.get(WalletLedgerService);
    walletModel = moduleRef.get(getModelToken(Wallet.name));
    holdModel = moduleRef.get(getModelToken(BalanceHold.name));
    txModel = moduleRef.get(getModelToken(Transaction.name));
    feeSweepModel = moduleRef.get(getModelToken(ConsumerFeeSweep.name));
    penaltySweepModel = moduleRef.get(getModelToken(SavingsPenaltySweep.name));
    accountModel = moduleRef.get(getModelToken(Account.name));
    planModel = moduleRef.get(getModelToken(SavingsPlan.name));
    await Promise.all([holdModel.syncIndexes(), txModel.syncIndexes()]);
  });

  afterAll(async () => {
    await moduleRef?.close();
    await mongod?.stop();
  });

  beforeEach(() => {
    jest.clearAllMocks();
    delete config.SAFEHAVEN_MOCK_ENABLED;
  });

  /** A user whose wallet is still on the old model (balance only). */
  async function legacyUser(oldBalanceNaira: number, safeHavenNaira: number) {
    const userId = new Types.ObjectId().toString();
    const wallet = await walletModel.create({
      user_id: userId,
      wallet_name: 'Naira Wallet',
      currency_code: 'NGN',
      balance: naira(oldBalanceNaira),
    });
    const shId = `SH-${userId}`;
    shBalance.set(shId, safeHavenNaira);
    await accountModel.create({
      user_id: userId,
      wallet_id: wallet._id.toString(),
      reference: `ACC-${userId}`,
      provider: 'safehaven',
      account_number: String(Math.floor(Math.random() * 1e10)).padStart(10, '0'),
      name: 'Ada Obi',
      bank: 'SafeHaven',
      safehaven_id: shId,
    });
    return { userId, shId, walletId: wallet._id.toString() };
  }

  async function user(safeHavenNaira: number) {
    const u = await legacyUser(0, safeHavenNaira);
    await ledger.syncMaster(u.userId);
    return u;
  }

  const w = async (userId: string) =>
    (await walletModel.findOne({ user_id: userId }).lean())!;
  const expectInvariant = async (userId: string) => {
    const x = await w(userId);
    expect(x.balance).toBe(x.master_balance - x.saved_kobo - x.held_kobo - x.owed_kobo);
    return x;
  };

  // ─── No savings: available == master == SafeHaven ─────────────────────────

  it('without savings, available == master == SafeHaven after credits, debits, charges and syncs', async () => {
    const { userId, shId } = await user(5_000);
    let x = await expectInvariant(userId);
    expect(x.master_balance).toBe(naira(5_000));
    expect(x.balance).toBe(naira(5_000));

    // A credit: SafeHaven now holds more; a sync copies it (no amount from us).
    shBalance.set(shId, 7_500);
    await ledger.syncMaster(userId, { reason: 'credit webhook' });
    x = await expectInvariant(userId);
    expect(x.balance).toBe(naira(7_500));

    // A transfer of ₦1,000 + ₦10.75 charge: held, then captured, then synced.
    const ref = `BPT-DR-${new Types.ObjectId().toString()}`;
    const held = await ledger.hold(userId, ref, naira(1_010.75), HoldKind.TRANSFER);
    expect(held.held).toBe(true);
    expect((await expectInvariant(userId)).balance).toBe(naira(6_489.25));
    shBalance.set(shId, 6_489.25);
    await ledger.capture(ref, { takenKobo: naira(1_010.75), owedKobo: 0 });
    x = await expectInvariant(userId);
    expect(x.held_kobo).toBe(0);
    expect(x.master_balance).toBe(naira(6_489.25));
    expect(x.balance).toBe(naira(6_489.25));

    // An outside SafeHaven charge: only a sync, master follows.
    shBalance.set(shId, 6_439.25);
    await ledger.debitObserved(userId, 'CHG-1', naira(50));
    x = await expectInvariant(userId);
    expect(x.balance).toBe(naira(6_439.25));
    expect(x.master_balance).toBe(naira(6_439.25));
  });

  it('the ₦941 case: the wallet says 94132, SafeHaven 112; after sync available is 112 and ₦900 is refused', async () => {
    const { userId } = await legacyUser(941.32, 1.12);
    const r = await ledger.syncMaster(userId);
    expect(r.ok).toBe(true);
    const x = await expectInvariant(userId);
    expect(x.balance).toBe(112);
    expect(x.master_balance).toBe(112);
    expect(x.ledger_initialised_at).toBeTruthy();

    const held = await ledger.reserve(userId, 'BPT-DR-941', naira(900), HoldKind.TRANSFER);
    expect(held).toMatchObject({ held: false, reason: 'insufficient' });
    expect((await w(userId)).held_kobo).toBe(0);
    expect((await holdModel.findOne({ reference: 'BPT-DR-941' }).lean())?.status).toBe(
      HoldStatus.REJECTED,
    );
  });

  it('initialising an old wallet: savings, in-flight debits and unswept fees become components', async () => {
    const { userId, walletId } = await legacyUser(500, 1_400);
    await planModel.collection.insertOne({
      user_id: userId,
      type: SavingsPlanType.FLEXIBLE,
      status: SavingsPlanStatus.ACTIVE,
      name: 'Rent',
      balance_kobo: naira(600),
    });
    // An old-model transfer still in flight (the old wallet was already debited).
    await txModel.create({
      user_id: userId,
      amount: naira(250),
      currency_code: 'NGN',
      reference: 'BPT-DR-LEGACY',
      type: TransactionType.BANK_TRANSFER,
      mode: TransactionMode.DEBIT,
      status: TransactionStatus.PROCESSING,
      meta: { settlement: 'open', debited_at: new Date().toISOString(), held_kobo: naira(260) },
    });
    // A completed transfer whose ₦40 fee sweep is still open (owed).
    await txModel.create({
      user_id: userId,
      amount: naira(1_000),
      fee: { bridgepay_fee: 40, vat: 0, total_bridgepay: 40, safehaven_fee: 0, safehaven_vat: 0, safehaven_stamp_duty: 0 },
      currency_code: 'NGN',
      reference: 'BPT-DR-DONE',
      type: TransactionType.BANK_TRANSFER,
      mode: TransactionMode.DEBIT,
      status: TransactionStatus.COMPLETED,
      meta: { settlement: 'done', fee_sweep_tracked: true },
    });
    await ledger.syncMaster(userId);
    const x = await expectInvariant(userId);
    expect(x).toMatchObject({
      master_balance: naira(1_400),
      saved_kobo: naira(600),
      held_kobo: naira(260),
      owed_kobo: naira(40),
      balance: naira(500),
      active_holds: ['BPT-DR-LEGACY'],
    });
    const hold = await holdModel.findOne({ reference: 'BPT-DR-LEGACY' }).lean();
    expect(hold).toMatchObject({ status: HoldStatus.ACTIVE, kind: HoldKind.LEGACY, wallet_id: walletId });
    // The legacy transfer later fails: the hold is released once.
    await ledger.release('BPT-DR-LEGACY', 'failed');
    await ledger.release('BPT-DR-LEGACY', 'failed again');
    expect((await expectInvariant(userId)).balance).toBe(naira(760));
  });

  // ─── Savings ──────────────────────────────────────────────────────────────

  it('savings present: a hold can never reach into goals', async () => {
    const { userId, walletId } = await user(100_000);
    // ₦33,000 in goals (ledger legs as SavingsMovesService runs them).
    await ledger.savingsIn(walletId, 'm1:out', naira(20_000));
    await ledger.savingsIn(walletId, 'm2:out', naira(13_000));
    let x = await expectInvariant(userId);
    expect(x.saved_kobo).toBe(naira(33_000));
    expect(x.balance).toBe(naira(67_000));

    const refused = await ledger.hold(userId, 'BPT-DR-70K', naira(70_000), HoldKind.TRANSFER);
    expect(refused.held).toBe(false);
    // A deposit the available balance can't cover is refused by the same guard.
    expect(await ledger.savingsIn(walletId, 'm3:out', naira(67_000.01))).toBeNull();
    // Replaying a leg never moves the money twice.
    await ledger.savingsIn(walletId, 'm1:out', naira(20_000));
    x = await expectInvariant(userId);
    expect(x.saved_kobo).toBe(naira(33_000));

    // A break: saved −= 20,000, owed += 500 → available +19,500.
    await ledger.savingsOut(walletId, 'm4:in', naira(20_000), naira(500));
    x = await expectInvariant(userId);
    expect(x.saved_kobo).toBe(naira(13_000));
    expect(x.owed_kobo).toBe(naira(500));
    expect(x.balance).toBe(naira(86_500));
  });

  // ─── Concurrency ──────────────────────────────────────────────────────────

  it('two concurrent spends when only one fits: exactly one is held', async () => {
    const { userId } = await user(1_000);
    const results = await Promise.all([
      ledger.hold(userId, 'BPT-DR-A', naira(700), HoldKind.TRANSFER),
      ledger.hold(userId, 'BPT-DR-B', naira(700), HoldKind.TRANSFER),
      ledger.hold(userId, 'BPT-DR-C', naira(700), HoldKind.GIFT),
    ]);
    expect(results.filter((r) => r.held)).toHaveLength(1);
    const x = await expectInvariant(userId);
    expect(x.held_kobo).toBe(naira(700));
    expect(x.active_holds).toHaveLength(1);
  });

  it('the same reference is never held twice (replays and races)', async () => {
    const { userId } = await user(1_000);
    const [a, b] = await Promise.all([
      ledger.hold(userId, 'BPT-DR-SAME', naira(300), HoldKind.TRANSFER),
      ledger.hold(userId, 'BPT-DR-SAME', naira(300), HoldKind.TRANSFER),
    ]);
    expect(a.held || b.held).toBe(true);
    await ledger.hold(userId, 'BPT-DR-SAME', naira(300), HoldKind.TRANSFER);
    expect((await expectInvariant(userId)).held_kobo).toBe(naira(300));
  });

  // ─── capture / release / master_version ───────────────────────────────────

  it('release gives the money back without any credit; capture and release are each once', async () => {
    const { userId } = await user(2_000);
    await ledger.hold(userId, 'R1', naira(500), HoldKind.TRANSFER);
    await ledger.release('R1', 'failed');
    await ledger.release('R1', 'failed');
    await ledger.capture('R1', { takenKobo: naira(500) });
    let x = await expectInvariant(userId);
    expect(x.master_balance).toBe(naira(2_000));
    expect(x.balance).toBe(naira(2_000));

    await ledger.hold(userId, 'C1', naira(500), HoldKind.TRANSFER);
    await ledger.capture('C1', { takenKobo: naira(480), owedKobo: naira(20) }, { sync: false });
    await ledger.capture('C1', { takenKobo: naira(480), owedKobo: naira(20) }, { sync: false });
    await ledger.release('C1', 'too late');
    x = await expectInvariant(userId);
    expect(x.master_balance).toBe(naira(1_520));
    expect(x.owed_kobo).toBe(naira(20));
    expect(x.held_kobo).toBe(0);
    expect(x.balance).toBe(naira(1_500));
  });

  it('a sync that read SafeHaven before a capture cannot overwrite it (master_version)', async () => {
    const { userId, shId } = await user(3_000);
    await ledger.hold(userId, 'BPT-DR-RACE', naira(1_000), HoldKind.TRANSFER);
    // The sync reads SafeHaven's old figure; meanwhile the capture lands
    // and SafeHaven's balance drops.
    getAccount.mockImplementationOnce(async (id: string) => {
      const stale = { _id: id, accountBalance: 3_000, status: 'Active' };
      await ledger.capture('BPT-DR-RACE', { takenKobo: naira(1_000) }, { sync: false });
      shBalance.set(shId, 2_000);
      return stale;
    });
    getAccount.mockClear();
    const r = await ledger.syncMaster(userId);
    expect(r.ok).toBe(true);
    expect(getAccount).toHaveBeenCalledTimes(2); // re-read after the version moved
    const x = await expectInvariant(userId);
    expect(x.master_balance).toBe(naira(2_000));
    expect(x.balance).toBe(naira(2_000));
  });

  it('a SafeHaven read error never zeroes master; a spend on a stale master is refused', async () => {
    const { userId } = await user(800);
    getAccount.mockRejectedValueOnce(new Error('timeout'));
    const r = await ledger.syncMaster(userId);
    expect(r.ok).toBe(false);
    expect((await w(userId)).master_balance).toBe(naira(800));
    getAccount.mockResolvedValueOnce({ _id: 'x', accountBalance: undefined } as never);
    expect((await ledger.syncMaster(userId)).ok).toBe(false);
    expect((await w(userId)).master_balance).toBe(naira(800));

    // Synced just now: a spend may use it even if this read fails.
    getAccount.mockRejectedValueOnce(new Error('timeout'));
    await expect(ledger.syncForSpend(userId)).resolves.toBeTruthy();
    // Synced long ago: refused.
    await walletModel.updateOne({ user_id: userId }, { $set: { master_synced_at: new Date(0) } });
    getAccount.mockRejectedValueOnce(new Error('timeout'));
    const err = await ledger.syncForSpend(userId).catch((e: CustomException) => e);
    expect(err).toBeInstanceOf(CustomException);
    expect((err as CustomException).getStatus()).toBe(503);
  });

  it('available below zero when SafeHaven holds less than savings + holds + owed (alerted, not hidden)', async () => {
    const { userId, shId, walletId } = await user(1_000);
    await ledger.savingsIn(walletId, 'neg:out', naira(900));
    shBalance.set(shId, 600);
    await ledger.syncMaster(userId);
    const x = await expectInvariant(userId);
    expect(x.balance).toBe(naira(-300));
  });

  // ─── Fees and penalties owed, then swept ──────────────────────────────────

  it('a fee owed on capture leaves owed and master together when its sweep completes', async () => {
    const { userId, shId } = await user(10_000);
    await ledger.hold(userId, 'BPT-DR-FEE', naira(1_015.75), HoldKind.TRANSFER);
    shBalance.set(shId, 8_989.25);
    await ledger.capture('BPT-DR-FEE', { takenKobo: naira(1_010.75), owedKobo: naira(5) });
    let x = await expectInvariant(userId);
    expect(x.owed_kobo).toBe(naira(5));
    expect(x.master_balance).toBe(naira(8_989.25));
    expect(x.balance).toBe(naira(8_984.25));

    const sweep = await feeSweepModel.create({
      user_id: userId,
      source_reference: 'BPT-DR-FEE',
      transaction_id: new Types.ObjectId().toString(),
      reference: 'BPT-SWP-1',
      amount_kobo: naira(5),
      status: ConsumerFeeSweepStatus.COMPLETED,
    });
    shBalance.set(shId, 8_984.25);
    expect(await ledger.settleSweep('fee', String(sweep._id))).toBe(true);
    expect(await ledger.settleSweep('fee', String(sweep._id))).toBe(false);
    x = await expectInvariant(userId);
    expect(x.owed_kobo).toBe(0);
    expect(x.master_balance).toBe(naira(8_984.25));
    expect(x.balance).toBe(naira(8_984.25));
  });

  it('a break penalty is owed, then swept off owed and master once', async () => {
    const { userId, walletId, shId } = await user(5_000);
    await ledger.savingsIn(walletId, 'p1:out', naira(2_000));
    await ledger.savingsOut(walletId, 'p2:in', naira(2_000), naira(50));
    let x = await expectInvariant(userId);
    expect(x.owed_kobo).toBe(naira(50));
    expect(x.balance).toBe(naira(4_950));

    const sweep = await penaltySweepModel.create({
      user_id: userId,
      reference: 'BPT-SVP-1',
      amount_kobo: naira(50),
      owed_kobo: naira(50),
      status: FeeSweepStatus.COMPLETED,
    });
    shBalance.set(shId, 4_950);
    await ledger.settleSweep('penalty', String(sweep._id));
    // A crash after the wallet update but before the sweep was flagged: replay.
    await penaltySweepModel.updateOne({ _id: sweep._id }, { $set: { ledger_settled_at: null } });
    await ledger.settleSweep('penalty', String(sweep._id));
    x = await expectInvariant(userId);
    expect(x.owed_kobo).toBe(0);
    expect(x.master_balance).toBe(naira(4_950));
    expect(x.balance).toBe(naira(4_950));
  });

  // ─── Mocked SafeHaven (local dev) ─────────────────────────────────────────

  it('mocked: no SafeHaven reads; credits add to master and captures take from it', async () => {
    config.SAFEHAVEN_MOCK_ENABLED = 'true';
    const { userId } = await legacyUser(1_000, 999_999);
    await ledger.syncMaster(userId);
    expect(getAccount).not.toHaveBeenCalled();
    let x = await expectInvariant(userId);
    expect(x.master_balance).toBe(naira(1_000)); // the old balance is kept
    await ledger.creditReceived(userId, 'BPT-CR-1', naira(500));
    await ledger.creditReceived(userId, 'BPT-CR-1', naira(500)); // replay
    await ledger.hold(userId, 'BPT-DR-M', naira(300), HoldKind.TRANSFER);
    await ledger.capture('BPT-DR-M', { takenKobo: naira(300) });
    x = await expectInvariant(userId);
    expect(x.master_balance).toBe(naira(1_200));
    expect(x.balance).toBe(naira(1_200));
    expect(getAccount).not.toHaveBeenCalled();
  });

  // ─── Crash recovery ───────────────────────────────────────────────────────

  it('a crash between the hold record and the wallet update is recovered, never doubled', async () => {
    const { userId, walletId } = await user(1_000);
    const later = new Date(Date.now() + 60_000);

    // 1. Crashed after the record, before the wallet: recovered as never held.
    await holdModel.create({
      user_id: userId,
      wallet_id: walletId,
      reference: 'CRASH-1',
      amount_kobo: naira(400),
      kind: HoldKind.TRANSFER,
      status: HoldStatus.PENDING,
    });
    await ledger.recoverHolds(later);
    expect((await holdModel.findOne({ reference: 'CRASH-1' }).lean())?.status).toBe(HoldStatus.REJECTED);
    expect((await expectInvariant(userId)).held_kobo).toBe(0);
    // The payment retries the same reference: held exactly once.
    expect((await ledger.hold(userId, 'CRASH-1', naira(400), HoldKind.TRANSFER)).held).toBe(true);
    expect((await expectInvariant(userId)).held_kobo).toBe(naira(400));

    // 2. Crashed after the wallet, before the record was marked ACTIVE.
    await ledger.hold(userId, 'CRASH-2', naira(100), HoldKind.TRANSFER);
    await holdModel.updateOne({ reference: 'CRASH-2' }, { $set: { status: HoldStatus.PENDING } });
    await ledger.recoverHolds(later);
    expect((await holdModel.findOne({ reference: 'CRASH-2' }).lean())?.status).toBe(HoldStatus.ACTIVE);
    await ledger.hold(userId, 'CRASH-2', naira(100), HoldKind.TRANSFER);
    expect((await expectInvariant(userId)).held_kobo).toBe(naira(500));

    // 3. Crashed mid-release (record says releasing, wallet not yet): finished once.
    await holdModel.updateOne({ reference: 'CRASH-2' }, { $set: { status: HoldStatus.RELEASING } });
    await ledger.recoverHolds(later);
    await ledger.recoverHolds(later);
    expect((await holdModel.findOne({ reference: 'CRASH-2' }).lean())?.status).toBe(HoldStatus.RELEASED);
    expect((await expectInvariant(userId)).held_kobo).toBe(naira(400));
  });

  it('an active hold whose payment settled without capture/release is settled by the recovery job', async () => {
    const { userId } = await user(1_000);
    await ledger.hold(userId, 'BPT-PR-X', naira(300), HoldKind.PAYMENT_REQUEST, { takenKobo: naira(300) });
    await txModel.create({
      user_id: userId,
      amount: naira(300),
      currency_code: 'NGN',
      reference: 'BPT-PR-X',
      type: TransactionType.PAYMENT_REQUEST,
      mode: TransactionMode.DEBIT,
      status: TransactionStatus.COMPLETED,
      meta: {},
    });
    await ledger.hold(userId, 'BPD-Y', naira(200), HoldKind.GIFT);
    await txModel.create({
      user_id: userId,
      amount: naira(200),
      currency_code: 'NGN',
      reference: 'BPD-Y',
      type: TransactionType.BOOK_TRANSFER,
      mode: TransactionMode.DEBIT,
      status: TransactionStatus.FAILED,
      meta: { donation: true },
    });
    shBalance.set(`SH-${userId}`, 700);
    await ledger.recoverHolds(new Date(Date.now() + 11 * 60_000));
    const x = await expectInvariant(userId);
    expect(x.held_kobo).toBe(0);
    expect(x.master_balance).toBe(naira(700));
    expect(x.balance).toBe(naira(700));
  });
});
