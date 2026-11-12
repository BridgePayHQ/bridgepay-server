/**
 * The one-time wallet migration (scripts/wallet-master-migration.ts) against
 * an in-memory MongoDB with SafeHaven mocked. Never a real database.
 */
import { MongoMemoryServer } from 'mongodb-memory-server';
import mongoose, { Connection, Types } from 'mongoose';
import { TransactionStatus } from '@common/schemas/status.schema';
import {
  TransactionMode,
  TransactionType,
} from '../transactions/schemas/transaction.schema';
import { SavingsPlanStatus, SavingsPlanType } from '../savings/schemas/savings-plan.schema';
import { HoldStatus } from './schemas/balance-hold.schema';
import {
  MigrationModels,
  PRODUCTION_FLAG,
  ReportRow,
  applyReport,
  buildReport,
  describeTarget,
  isProductionTarget,
  modelsFor,
  parseCsv,
  resetInitialised,
  runCli,
  toCsv,
} from './wallet-master-migration';

jest.setTimeout(120_000);

interface WalletRow {
  balance: number;
  master_balance: number;
  held_kobo: number;
  active_holds: string[];
  ledger_initialised_at: Date | null;
}

describe('Wallet master migration (in-memory MongoDB)', () => {
  let mongod: MongoMemoryServer;
  let connection: Connection;
  let models: MigrationModels;
  const sh = new Map<string, number>();
  const readBalance = jest.fn((id: string) =>
    sh.has(id)
      ? Promise.resolve(sh.get(id)!)
      : Promise.reject(new Error('SafeHaven unreachable')),
  );

  beforeAll(async () => {
    mongod = await MongoMemoryServer.create();
    connection = await mongoose.createConnection(mongod.getUri('bridgepay_migration_test')).asPromise();
    models = modelsFor(connection);
    const all = Object.values(models) as unknown as { init(): Promise<unknown> }[];
    await Promise.all(all.map((m) => m.init()));
  });

  afterAll(async () => {
    await connection?.close();
    await mongod?.stop();
  });

  async function user(oldBalance: number, safeHaven: number | null) {
    const userId = new Types.ObjectId().toString();
    const wallet = (await models.wallet.create({
      user_id: userId,
      wallet_name: 'Naira Wallet',
      currency_code: 'NGN',
      balance: oldBalance,
    })) as { _id: Types.ObjectId };
    await models.account.create({
      user_id: userId,
      wallet_id: String(wallet._id),
      reference: `ACC-${userId}`,
      provider: 'safehaven',
      account_number: `01${Math.floor(Math.random() * 1e8)}`,
      name: 'Ada Obi',
      bank: 'SafeHaven',
      safehaven_id: `SH-${userId}`,
    });
    if (safeHaven !== null) sh.set(`SH-${userId}`, safeHaven);
    return userId;
  }

  const wallet = async (userId: string) =>
    (await models.wallet.findOne({ user_id: userId }).lean<WalletRow>())!;

  it('the report is read-only and shows old vs new for each user', async () => {
    const plain = await user(94_132, 112); // the ₦941 case
    const saver = await user(50_000, 150_000);
    await models.plan.collection.insertOne({
      user_id: saver,
      type: SavingsPlanType.FLEXIBLE,
      status: SavingsPlanStatus.ACTIVE,
      name: 'Rent',
      balance_kobo: 90_000,
    });
    await models.transaction.create({
      user_id: saver,
      amount: 9_000,
      currency_code: 'NGN',
      reference: `BPT-DR-MIG-${saver}`,
      type: TransactionType.BANK_TRANSFER,
      mode: TransactionMode.DEBIT,
      status: TransactionStatus.PROCESSING,
      meta: { settlement: 'open', debited_at: new Date().toISOString(), held_kobo: 10_000 },
    });
    const broken = await user(1_000, null);
    const before = await models.wallet.find({}).lean();

    const rows = await buildReport(models, readBalance, { userIds: [plain, saver, broken] });
    const by = (id: string) => rows.find((r) => r.user_id === id)!;
    expect(by(plain)).toMatchObject({
      old_balance_kobo: 94_132,
      safehaven_kobo: 112,
      saved_kobo: 0,
      held_kobo: 0,
      owed_kobo: 0,
      new_available_kobo: 112,
      difference_kobo: 112 - 94_132,
      error: '',
    });
    expect(by(saver)).toMatchObject({
      saved_kobo: 90_000,
      held_kobo: 10_000,
      new_available_kobo: 50_000,
      difference_kobo: 0,
    });
    expect(by(broken)).toMatchObject({ safehaven_kobo: null, error: 'SafeHaven unreachable' });
    // Nothing was written.
    expect(await models.wallet.find({}).lean()).toEqual(before);
    expect(await models.hold.countDocuments()).toBe(0);
    // The CSV round-trips.
    expect(parseCsv(toCsv(rows))).toEqual(rows);
  });

  it('apply fills in exactly the reviewed users; activity since the report aborts that user', async () => {
    const a = await user(94_132, 112);
    const b = await user(20_000, 20_000);
    const c = await user(5_000, 5_000);
    await models.transaction.create({
      user_id: b,
      amount: 3_000,
      currency_code: 'NGN',
      reference: `BPT-DR-MIG2-${b}`,
      type: TransactionType.BANK_TRANSFER,
      mode: TransactionMode.DEBIT,
      status: TransactionStatus.PROCESSING,
      meta: { settlement: 'open', debited_at: new Date().toISOString(), held_kobo: 3_000 },
    });
    const rows = await buildReport(models, readBalance, { userIds: [a, b, c] });
    // c spends after the report (old model): its row is stale.
    await models.wallet.updateOne({ user_id: c }, { $inc: { balance: -1 } });
    // Only a and c are in the reviewed file (b was left out on purpose).
    const reviewed = rows.filter((r) => r.user_id !== b);
    const results = await applyReport(models, reviewed);

    expect(results.find((r) => r.user_id === a)?.outcome).toBe('applied');
    expect(results.find((r) => r.user_id === c)?.outcome).toBe('aborted_changed');
    expect(await wallet(a)).toMatchObject({ master_balance: 112, balance: 112 });
    expect((await wallet(a)).ledger_initialised_at).toBeTruthy();
    expect((await wallet(b)).ledger_initialised_at).toBeNull();
    expect((await wallet(c)).ledger_initialised_at).toBeNull();
    expect((await wallet(c)).balance).toBe(4_999);

    // b applied later from its own report: its in-flight debit becomes a hold.
    const [rowB] = await buildReport(models, readBalance, { userIds: [b] });
    await applyReport(models, [rowB]);
    const wb = await wallet(b);
    expect(wb).toMatchObject({ master_balance: 20_000, held_kobo: 3_000, balance: 17_000 });
    expect(wb.active_holds).toEqual([`BPT-DR-MIG2-${b}`]);
    const hold = await models.hold
      .findOne({ reference: `BPT-DR-MIG2-${b}` })
      .lean<{ status: HoldStatus }>();
    expect(hold?.status).toBe(HoldStatus.ACTIVE);

    // Re-applying the same report changes nothing.
    const again = await applyReport(models, reviewed);
    expect(again.find((r) => r.user_id === a)?.outcome).toBe('skipped_initialised');
    expect((await wallet(a)).balance).toBe(112);
  });

  describe('the CLI', () => {
    const io = (files: Record<string, string> = {}) => {
      const out: string[] = [];
      const err: string[] = [];
      const connect = jest.fn(() => Promise.resolve(connection));
      return {
        out,
        err,
        connect,
        files,
        io: {
          log: (s: string) => out.push(s),
          error: (s: string) => err.push(s),
          readFile: (p: string) =>
            p in files ? Promise.resolve(files[p]) : Promise.reject(new Error('ENOENT')),
          writeFile: (p: string, t: string) => {
            files[p] = t;
            return Promise.resolve();
          },
          connect,
          disconnect: () => Promise.resolve(),
          balanceReader: () => readBalance,
        },
      };
    };

    it('prints the target host only, and refuses a production-looking host without the flag', async () => {
      const url = 'mongodb+srv://admin:s3cret@cluster0.od9wnka.mongodb.net/bridgepay?retryWrites=true';
      expect(describeTarget(url)).toEqual({ hosts: ['cluster0.od9wnka.mongodb.net'], database: 'bridgepay' });
      expect(isProductionTarget(describeTarget('mongodb://localhost:27017/bridgepay_prod'), [])).toBe(true);
      expect(isProductionTarget(describeTarget('mongodb://localhost:27017/bridge_pay'), ['x'])).toBe(false);

      for (const args of [['--report'], ['--apply', '--confirm=r.csv']]) {
        const t = io({ 'r.csv': toCsv([]) });
        expect(await runCli(args, { MONGO_URL: url }, t.io)).toBe(3);
        expect(t.connect).not.toHaveBeenCalled();
        expect(t.out.join('\n')).toContain('host cluster0.od9wnka.mongodb.net');
        expect(t.out.join('\n')).not.toContain('s3cret');
        expect(t.err.join('\n')).toContain(PRODUCTION_FLAG);
      }
    });

    it('a production report refuses to start unless NODE_ENV=production (SafeHaven would be the sandbox)', async () => {
      const url = 'mongodb+srv://admin:s3cret@cluster0.od9wnka.mongodb.net/?retryWrites=true';
      const t = io();
      expect(await runCli(['--report', PRODUCTION_FLAG], { MONGO_URL: url, NODE_ENV: 'development' }, t.io)).toBe(3);
      expect(t.connect).not.toHaveBeenCalled();
      expect(t.err.join(' ')).toContain('NODE_ENV');
    });

    it('reset takes a wallet filled in by mistake back off the model, only when nothing depends on it', async () => {
      const u = await user(94_132, 112);
      const [row] = await buildReport(models, readBalance, { userIds: [u], gapMs: 0 });
      await applyReport(models, [row]);
      expect((await wallet(u)).ledger_initialised_at).not.toBeNull();

      const busy = await user(10_000, 10_000);
      const [busyRow] = await buildReport(models, readBalance, { userIds: [busy], gapMs: 0 });
      await applyReport(models, [busyRow]);
      await models.wallet.updateOne({ user_id: busy }, { $set: { held_kobo: 500, active_holds: ['BPT-DR-X'] } });

      const results = await resetInitialised(models, [u, busy]);
      expect(results.map((r) => r.outcome)).toEqual(['applied', 'aborted_changed']);
      expect(await wallet(u)).toMatchObject({ balance: 112, master_balance: 0, ledger_initialised_at: null });
      expect((await wallet(busy)).ledger_initialised_at).not.toBeNull();

      // Back in the report as a fresh wallet, and the apply fills it in from SafeHaven.
      const [again] = await buildReport(models, readBalance, { userIds: [u], gapMs: 0 });
      expect(again).toMatchObject({ already_initialised: false, safehaven_kobo: 112 });
      expect((await applyReport(models, [again]))[0].outcome).toBe('applied');
      expect(await wallet(u)).toMatchObject({ master_balance: 112, balance: 112 });
    });

    it('apply refuses without a reviewed report, or with something that is not one', async () => {
      const local = { MONGO_URL: mongod.getUri('bridgepay_migration_test') };
      let t = io();
      expect(await runCli(['--apply'], local, t.io)).toBe(2);
      expect(t.connect).not.toHaveBeenCalled();
      t = io();
      expect(await runCli(['--apply', '--confirm=missing.csv'], local, t.io)).toBe(2);
      t = io({ 'bad.csv': 'user_id,balance\n1,2\n' });
      expect(await runCli(['--apply', '--confirm=bad.csv'], local, t.io)).toBe(2);
      expect(t.connect).not.toHaveBeenCalled();
    });

    it('report then apply end to end (with the production flag the same works)', async () => {
      const u = await user(70_000, 65_000);
      const local = { MONGO_URL: mongod.getUri('bridgepay_migration_test') };
      const t = io();
      expect(await runCli(['--report', `--user=${u}`, '--out=r.csv', '--gap-ms=0'], local, t.io)).toBe(0);
      const rows: ReportRow[] = parseCsv(t.files['r.csv']);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ old_balance_kobo: 70_000, new_available_kobo: 65_000 });
      expect((await wallet(u)).ledger_initialised_at).toBeNull();
      expect(await runCli(['--apply', '--confirm=r.csv'], local, t.io)).toBe(0);
      expect(await wallet(u)).toMatchObject({ master_balance: 65_000, balance: 65_000 });
    });
  });
});
