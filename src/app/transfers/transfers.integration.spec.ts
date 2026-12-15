/**
 * Consumer transfer settlement against a real (in-memory) MongoDB (Phase 0:
 * P0.3, P0.4, P0.5, P0.7) on the wallet balance model
 * (WALLET_BALANCE_MODEL.md): live sync → guarded hold → send → capture or
 * release. They prove that a transfer never releases an unknown outcome,
 * never pays twice, never credits a book recipient twice, records every fee
 * sweep, and never spends savings or money SafeHaven doesn't hold.
 *
 * SafeHaven is simulated: each sub-account has a balance that its
 * completed transfers really move, and `getAccount` reads it.
 */
import { Test, TestingModule } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { MongooseModule, getModelToken } from '@nestjs/mongoose';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { BadRequestException } from '@nestjs/common';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { Model, Types } from 'mongoose';
import * as bcrypt from 'bcrypt';
import { BaseException } from '@common/exceptions/base.exception';
import { ErrorCodes } from '@common/exceptions/error-codes.enum';
import { ProviderException } from '@common/exceptions/provider.exception';
import { TransactionStatus } from '@common/schemas/status.schema';
import { SafeHavenService } from '@common/http/safehaven/safehaven.service';
import { UserStatus } from '@common/enums/status.enum';
import { User, UserSchema } from '../users/schemas/user.schema';
import { Account, AccountSchema } from '../auth/schemas/account.schema';
import { Wallet, WalletDocument, WalletSchema } from '../wallets/schemas/wallet.schema';
import {
  BalanceHold,
  BalanceHoldDocument,
  BalanceHoldSchema,
  HoldKind,
  HoldStatus,
} from '../wallets/schemas/balance-hold.schema';
import { WalletLedgerService } from '../wallets/services/wallet-ledger.service';
import { TransferLookupService } from '../wallets/services/transfer-lookup.service';
import {
  Transaction,
  TransactionDocument,
  TransactionMode,
  TransactionSchema,
  TransactionType,
} from '../transactions/schemas/transaction.schema';
import { UsersService } from '../users/services/users.service';
import { NotificationService } from '../notifications/notification.service';
import { SafeHavenAuditLogService } from '../audit/safehaven-audit-log.service';
import { TierService } from '../master/kyc/services/tier.service';
import {
  SavingsPlan,
  SavingsPlanSchema,
  SavingsPlanStatus,
  SavingsPlanType,
} from '../savings/schemas/savings-plan.schema';
import { SavingsMove, SavingsMoveSchema } from '../savings/schemas/savings-move.schema';
import {
  SavingsPenaltySweep,
  SavingsPenaltySweepSchema,
} from '../savings/schemas/savings-penalty-sweep.schema';
import { SavingsLedgerService } from '../savings/services/savings-ledger.service';
import {
  ConsumerFeeSweep,
  ConsumerFeeSweepDocument,
  ConsumerFeeSweepSchema,
  ConsumerFeeSweepStatus,
} from './schemas/consumer-fee-sweep.schema';
import { TransfersService } from './services/transfers.service';
import { FeeService } from './services/fee.service';
import { TransferSettlementService } from './services/transfer-settlement.service';
import { StorageService } from '@common/storage/storage.service';
import { BeneficiariesService } from '../beneficiaries/services/beneficiaries.service';
import { ConsumerFeeSweepService } from './services/consumer-fee-sweep.service';
import { estimateSafeHavenChargeKobo } from './safehaven-charges';

import {
  ConsumerPendingCredit,
  ConsumerPendingCreditSchema,
} from '../webhooks/schemas/consumer-pending-credit.schema';

jest.setTimeout(120_000);

const PIN = '1234';
const naira = (n: number) => Math.round(n * 100);
/**
 * BridgePay's fee on the transfers below (the 15 Dec 2026 sheet): ₦10 on a
 * ₦10,000 bank transfer, and ₦10 on a ₦6,000 book transfer (free to ₦5,000).
 */
const BP_FEE = naira(10);
/** SafeHaven NIP charge estimate (≤ ₦1M): ₦10 + ₦0.75 VAT. */
const SH_HOLD = 1_075;
const REVENUE = '0000000001';

const timeout = () =>
  new ProviderException('SafeHaven timed out', ErrorCodes.PROVIDER_ERROR, 'safehaven', 'transfers', {
    originalError: 'timeout of 30000ms exceeded',
  });

type Payload = {
  paymentReference: string;
  debitAccountNumber: string;
  beneficiaryAccountNumber: string;
  amount: number;
};

describe('Consumer transfers (integration)', () => {
  let mongod: MongoMemoryServer;
  let moduleRef: TestingModule;
  let transfers: TransfersService;
  let settlement: TransferSettlementService;
  let sweeps: ConsumerFeeSweepService;
  let ledger: SavingsLedgerService;
  let walletLedger: WalletLedgerService;
  let walletModel: Model<WalletDocument>;
  let holdModel: Model<BalanceHoldDocument>;
  let txModel: Model<TransactionDocument>;
  let sweepModel: Model<ConsumerFeeSweepDocument>;
  let userModel: Model<unknown>;
  let accountModel: Model<unknown>;
  let planModel: Model<unknown>;

  const config: Record<string, string> = {
    SAFEHAVEN_REVENUE_ACCOUNT: REVENUE,
    SAFEHAVEN_BANK_CODE: '999240',
  };
  const notifications = {
    enqueueNotification: jest.fn().mockResolvedValue(undefined),
    emitBalanceUpdate: jest.fn(),
  };
  /** SafeHaven: balance (kobo) per account number, and account number per sub-account id. */
  const shKobo = new Map<string, number>();
  const shIds = new Map<string, string>();
  const sh = {
    nameEnquiry: jest.fn(),
    transfer: jest.fn(),
    getStatus: jest.fn(),
    getAccount: jest.fn(),
    getStatement: jest.fn(),
  };
  const safeHaven = {
    transfers: () => sh,
    accounts: () => ({ getAccount: sh.getAccount, getStatement: sh.getStatement }),
  };
  /** Money really moving at SafeHaven. */
  const shMove = (from: string | null, to: string | null, kobo: number) => {
    if (from) shKobo.set(from, (shKobo.get(from) ?? 0) - kobo);
    if (to && shKobo.has(to)) shKobo.set(to, (shKobo.get(to) ?? 0) + kobo);
  };

  beforeAll(async () => {
    mongod = await MongoMemoryServer.create();
    moduleRef = await Test.createTestingModule({
      imports: [
        MongooseModule.forRoot(mongod.getUri('bridgepay_transfers_test')),
        MongooseModule.forFeature([
          { name: User.name, schema: UserSchema },
          { name: Account.name, schema: AccountSchema },
          { name: Wallet.name, schema: WalletSchema },
          { name: BalanceHold.name, schema: BalanceHoldSchema },
          { name: Transaction.name, schema: TransactionSchema },
          { name: SavingsPlan.name, schema: SavingsPlanSchema },
          { name: SavingsMove.name, schema: SavingsMoveSchema },
          { name: SavingsPenaltySweep.name, schema: SavingsPenaltySweepSchema },
          { name: ConsumerFeeSweep.name, schema: ConsumerFeeSweepSchema },
          { name: ConsumerPendingCredit.name, schema: ConsumerPendingCreditSchema },
        ]),
      ],
      providers: [
        TransfersService,
        TransferSettlementService,
        ConsumerFeeSweepService,
        SavingsLedgerService,
        WalletLedgerService,
        TransferLookupService,
        FeeService,
        { provide: BeneficiariesService, useValue: { remember: jest.fn() } },
        { provide: StorageService, useValue: { getFileUrl: jest.fn() } },
        { provide: ConfigService, useValue: { get: (k: string) => config[k] } },
        { provide: NotificationService, useValue: notifications },
        { provide: SafeHavenService, useValue: safeHaven },
        { provide: SafeHavenAuditLogService, useValue: { log: jest.fn() } },
        { provide: UsersService, useValue: {} },
        { provide: TierService, useValue: {} },
        { provide: EventEmitter2, useValue: { emit: jest.fn() } },
      ],
    }).compile();
    await moduleRef.init();

    transfers = moduleRef.get(TransfersService);
    settlement = moduleRef.get(TransferSettlementService);
    sweeps = moduleRef.get(ConsumerFeeSweepService);
    ledger = moduleRef.get(SavingsLedgerService);
    walletLedger = moduleRef.get(WalletLedgerService);
    walletModel = moduleRef.get(getModelToken(Wallet.name));
    holdModel = moduleRef.get(getModelToken(BalanceHold.name));
    txModel = moduleRef.get(getModelToken(Transaction.name));
    sweepModel = moduleRef.get(getModelToken(ConsumerFeeSweep.name));
    userModel = moduleRef.get(getModelToken(User.name));
    accountModel = moduleRef.get(getModelToken(Account.name));
    planModel = moduleRef.get(getModelToken(SavingsPlan.name));
    await Promise.all([txModel.syncIndexes(), sweepModel.syncIndexes(), holdModel.syncIndexes()]);
  });

  afterAll(async () => {
    await moduleRef?.close();
    await mongod?.stop();
  });

  beforeEach(async () => {
    // Each test settles only its own transfers.
    await txModel.updateMany(
      { status: TransactionStatus.PROCESSING },
      { $set: { status: TransactionStatus.CANCELLED } },
    );
    await holdModel.updateMany(
      { status: HoldStatus.ACTIVE },
      { $set: { status: HoldStatus.RELEASED } },
    );
    jest.clearAllMocks();
    sh.getStatus.mockResolvedValue({ responseCode: '09' });
    sh.getStatement.mockResolvedValue([]);
    notifications.enqueueNotification.mockResolvedValue(undefined);
    sh.nameEnquiry.mockImplementation(({ accountNumber }: { accountNumber: string }) =>
      Promise.resolve({ sessionId: `NE-${accountNumber}`, accountName: 'Name', accountNumber }),
    );
    sh.getAccount.mockImplementation((id: string) =>
      Promise.resolve({ _id: id, accountBalance: (shKobo.get(shIds.get(id) ?? '') ?? 0) / 100 }),
    );
    // Fee sweeps go through by default (and really move the fee).
    sh.transfer.mockImplementation((p: Payload) => {
      if (p.paymentReference.startsWith('BPT-SWP-')) {
        shMove(p.debitAccountNumber, null, naira(p.amount));
        return Promise.resolve({ status: 'Completed', sessionId: `S-${p.paymentReference}` });
      }
      return Promise.reject(new Error('transfer mock not set for this test'));
    });
  });

  let accountN = 1_000_000_000;
  /** A user whose SafeHaven sub-account holds `safeHavenNaira` (wallet synced). */
  async function makeUser(safeHavenNaira: number) {
    const id = new Types.ObjectId();
    const userId = id.toString();
    await userModel.collection.insertOne({
      _id: id,
      email: `${userId}@transfers.test`,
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
      balance: 0,
    });
    const accountNumber = String(++accountN);
    await accountModel.create({
      user_id: userId,
      wallet_id: wallet._id.toString(),
      reference: `ACC-${userId}`,
      provider: 'safehaven',
      account_number: accountNumber,
      name: 'Ada Obi',
      bank: 'SafeHaven',
      safehaven_id: `SH-${userId}`,
    });
    shIds.set(`SH-${userId}`, accountNumber);
    shKobo.set(accountNumber, naira(safeHavenNaira));
    await walletLedger.syncMaster(userId);
    return { userId, accountNumber };
  }

  async function pendingTransfer(
    senderId: string,
    amountNaira: number,
    to: { type: 'bank' } | { type: 'book'; recipientId: string; accountNumber: string },
  ) {
    const isBook = to.type === 'book';
    return txModel.create({
      user_id: senderId,
      amount: naira(amountNaira),
      currency_code: 'NGN',
      description: 'Test transfer',
      reference: `BPT-DR-${new Types.ObjectId().toString()}`,
      type: isBook ? TransactionType.BOOK_TRANSFER : TransactionType.BANK_TRANSFER,
      mode: TransactionMode.DEBIT,
      status: TransactionStatus.PENDING,
      recipient_id: isBook ? to.recipientId : null,
      meta: isBook
        ? {
            amount_naira: amountNaira,
            recipient_name: 'Bola',
            account_number: to.accountNumber,
            sender_name: 'Ada Obi',
          }
        : {
            amount_naira: amountNaira,
            recipient_name: 'Chidi',
            account_number: '0123456789',
            bank_code: '058',
            sender_name: 'Ada Obi',
          },
    });
  }

  const wallet = async (userId: string) =>
    (await walletModel.findOne({ user_id: userId }).lean())!;
  /** The available balance, with the invariant checked every time. */
  const balance = async (userId: string) => {
    const w = await wallet(userId);
    expect(w.balance).toBe(w.master_balance - w.saved_kobo - w.held_kobo - w.owed_kobo);
    return w.balance;
  };
  const tx = async (id: Types.ObjectId | string) => (await txModel.findById(id).lean())!;
  const confirm = (userId: string, t: TransactionDocument) =>
    transfers.confirmTransfer(userId, t._id.toString(), { pin: PIN } as never);
  /** Pretend the recovery job runs later: a clock far enough ahead. */
  const later = (minutes: number) => new Date(Date.now() + minutes * 60_000);
  const isUserTransfer = (p: Payload) => !p.paymentReference.startsWith('BPT-SWP-');
  /**
   * The user's transfer answers with `impl`; a "Completed" answer really
   * moves the amount plus the charges it reports at SafeHaven.
   */
  const mockUserTransfer = (
    impl: (p: Payload) => Promise<Record<string, unknown>>,
  ) => {
    sh.transfer.mockImplementation(async (p: Payload) => {
      if (!isUserTransfer(p)) {
        shMove(p.debitAccountNumber, null, naira(p.amount));
        return { status: 'Completed', sessionId: `S-${p.paymentReference}` };
      }
      const answer = await impl(p);
      if (answer.status === 'Completed') {
        const charges =
          naira(Number(answer.fees ?? 0)) +
          naira(Number(answer.vat ?? 0)) +
          naira(Number(answer.stampDuty ?? 0));
        shMove(p.debitAccountNumber, p.beneficiaryAccountNumber, naira(p.amount));
        shMove(p.debitAccountNumber, null, charges);
      }
      return answer;
    });
  };

  it('holds the estimated SafeHaven charge (P0.3)', () => {
    expect(estimateSafeHavenChargeKobo(TransactionType.BANK_TRANSFER, naira(10_000))).toBe(SH_HOLD);
    expect(estimateSafeHavenChargeKobo(TransactionType.BOOK_TRANSFER, naira(10_000))).toBe(0);
  });

  // ─── P0.4: never release an unknown outcome ───────────────────────────────

  it('a timeout keeps the hold (no release); the status query completes it (capture)', async () => {
    const { userId, accountNumber } = await makeUser(20_000);
    const t = await pendingTransfer(userId, 10_000, { type: 'bank' });
    mockUserTransfer(() => Promise.reject(timeout()));

    const res = await confirm(userId, t);
    expect(res.status).toBe(TransactionStatus.PROCESSING);
    const held = naira(10_000) + BP_FEE + SH_HOLD;
    expect(await balance(userId)).toBe(naira(20_000) - held);
    let row = await tx(t._id);
    expect(row.status).toBe(TransactionStatus.PROCESSING);
    expect(row.meta.outcome_unknown).toBe(true);
    expect(row.meta.held_kobo).toBe(held);
    expect(await ledger.transfersInFlightKobo(userId)).toBe(held);
    expect((await holdModel.findOne({ reference: t.reference }).lean())?.status).toBe(HoldStatus.ACTIVE);

    // The status query has no answer yet: still held, nothing released.
    sh.getStatus.mockResolvedValueOnce({ responseCode: '09' });
    await settlement.recoverProcessing(later(5));
    expect((await tx(t._id)).status).toBe(TransactionStatus.PROCESSING);
    expect(await balance(userId)).toBe(naira(20_000) - held);

    // SafeHaven did pay (with its real charge, ₦10.75, as estimated).
    shMove(accountNumber, null, naira(10_010.75));
    sh.getStatus.mockResolvedValueOnce({ status: 'Completed', fees: 10, vat: 0.75 });
    await settlement.recoverProcessing(later(60));
    row = await tx(t._id);
    expect(row.status).toBe(TransactionStatus.COMPLETED);
    expect(row.meta.settlement).toBe('done');
    expect(row.fee.safehaven_fee).toBe(10);
    expect((await holdModel.findOne({ reference: t.reference }).lean())?.status).toBe(HoldStatus.CAPTURED);
    // Capture took amount + charge off master; the fee was owed, then swept.
    const w = await wallet(userId);
    expect(w.held_kobo).toBe(0);
    expect(w.owed_kobo).toBe(0);
    expect(w.master_balance).toBe(shKobo.get(accountNumber));
    expect(await balance(userId)).toBe(naira(20_000) - held);
    const sweep = await sweepModel.findOne({ source_reference: t.reference }).lean();
    expect(sweep?.status).toBe(ConsumerFeeSweepStatus.COMPLETED);
    expect(sweep?.amount_kobo).toBe(BP_FEE);
    expect(sweep?.ledger_settled_at).toBeTruthy();
    expect(sweep?.reference.startsWith('BPT-SWP-')).toBe(true);
  });

  it('a timeout, then the status query says Failed: the hold is released (available restored)', async () => {
    const { userId } = await makeUser(20_000);
    const t = await pendingTransfer(userId, 10_000, { type: 'bank' });
    mockUserTransfer(() => Promise.reject(timeout()));
    await confirm(userId, t);
    expect(await balance(userId)).toBe(naira(20_000) - naira(10_000) - BP_FEE - SH_HOLD);

    sh.getStatus.mockResolvedValueOnce({ status: 'Failed' });
    await settlement.recoverProcessing(later(60));
    const row = await tx(t._id);
    expect(row.status).toBe(TransactionStatus.FAILED);
    expect(row.meta.released_kobo).toBe(naira(10_000) + BP_FEE + SH_HOLD);
    expect(await balance(userId)).toBe(naira(20_000));
    // Release-once.
    expect(await settlement.failAndRelease(t._id, 'again')).toBe(false);
    await walletLedger.release(t.reference, 'again');
    expect(await balance(userId)).toBe(naira(20_000));
  });

  it('a definite refusal releases everything held', async () => {
    const { userId } = await makeUser(20_000);
    const t = await pendingTransfer(userId, 10_000, { type: 'bank' });
    mockUserTransfer(() => Promise.reject(new BadRequestException('Insufficient balance')));

    await expect(confirm(userId, t)).rejects.toBeInstanceOf(BadRequestException);
    expect(await balance(userId)).toBe(naira(20_000));
    const row = await tx(t._id);
    expect(row.status).toBe(TransactionStatus.FAILED);
    expect(row.meta.released_kobo).toBe(naira(10_000) + BP_FEE + SH_HOLD);
    expect(await sweepModel.countDocuments({ source_reference: t.reference })).toBe(0);
    expect(await ledger.unsweptFeesKobo(userId)).toBe(0);
  });

  it('a "Failed" answer releases; a later status query cannot release twice', async () => {
    const { userId } = await makeUser(20_000);
    const t = await pendingTransfer(userId, 10_000, { type: 'bank' });
    mockUserTransfer(() => Promise.resolve({ status: 'Failed', message: 'Rejected' }));
    await expect(confirm(userId, t)).rejects.toBeInstanceOf(BaseException);
    expect(await balance(userId)).toBe(naira(20_000));
    expect(await settlement.failAndRelease(t._id, 'again')).toBe(false);
    expect(await balance(userId)).toBe(naira(20_000));
  });

  it('"Pending" stays PROCESSING (held); on confirmation the unused estimate is no longer held', async () => {
    const { userId, accountNumber } = await makeUser(20_000);
    const t = await pendingTransfer(userId, 10_000, { type: 'bank' });
    mockUserTransfer((p) =>
      Promise.resolve({ status: 'Pending', sessionId: `S-${p.paymentReference}` }),
    );
    const res = await confirm(userId, t);
    expect(res.status).toBe(TransactionStatus.PROCESSING);
    expect((await tx(t._id)).meta.safehaven_session_id).toBe(`S-${t.reference}`);

    // SafeHaven charged ₦10 (no VAT): ₦0.75 of the estimate is free again.
    shMove(accountNumber, null, naira(10_010));
    sh.getStatus.mockResolvedValueOnce({ status: 'Completed', fees: 10, vat: 0 });
    await settlement.recoverProcessing(later(60));
    expect(sh.getStatus).toHaveBeenCalledWith({ sessionId: `S-${t.reference}` });
    expect((await tx(t._id)).status).toBe(TransactionStatus.COMPLETED);
    expect(await balance(userId)).toBe(naira(20_000) - naira(10_000) - BP_FEE - 1_000);
  });

  it('a transfer completed without its bookkeeping: the recovery job finishes it once', async () => {
    const { userId, accountNumber } = await makeUser(20_000);
    const t = await pendingTransfer(userId, 10_000, { type: 'bank' });
    mockUserTransfer(() => Promise.resolve({ status: 'Pending', fees: 10, vat: 0.75 }));
    await confirm(userId, t);
    shMove(accountNumber, null, naira(10_010.75));
    // Completed without the post-completion work (a crash after the flip,
    // or a row the old debit webhook completed on its own word).
    await txModel.updateOne(
      { _id: t._id },
      { status: TransactionStatus.COMPLETED, transaction_status: TransactionStatus.COMPLETED },
    );
    await settlement.finaliseConfirmed(later(5));
    await settlement.finaliseConfirmed(later(10));
    expect((await tx(t._id)).meta.settlement).toBe('done');
    expect(await sweepModel.countDocuments({ source_reference: t.reference })).toBe(1);
    expect(await balance(userId)).toBe(naira(20_000) - naira(10_000) - BP_FEE - SH_HOLD);
  });

  it('a notification failure never releases a completed transfer', async () => {
    const { userId } = await makeUser(20_000);
    const t = await pendingTransfer(userId, 10_000, { type: 'bank' });
    mockUserTransfer(() => Promise.resolve({ status: 'Completed', fees: 10, vat: 0.75 }));
    notifications.enqueueNotification.mockRejectedValue(new Error('queue down'));
    const res = await confirm(userId, t);
    expect(res.status).toBe(TransactionStatus.COMPLETED);
    expect(await balance(userId)).toBe(naira(20_000) - naira(10_000) - BP_FEE - SH_HOLD);
  });

  it('a charge above the estimate comes off available: it really left SafeHaven (P0.3)', async () => {
    const amount = 10_000;
    const exact = naira(amount) + BP_FEE + SH_HOLD;
    const { userId, accountNumber } = await makeUser(exact / 100);
    const t = await pendingTransfer(userId, amount, { type: 'bank' });
    // SafeHaven charges ₦50 more than the estimate (e.g. stamp duty).
    mockUserTransfer(() =>
      Promise.resolve({ status: 'Completed', fees: 10, vat: 0.75, stampDuty: 50 }),
    );
    const res = await confirm(userId, t);
    expect(res.status).toBe(TransactionStatus.COMPLETED);
    // SafeHaven took amount + ₦60.75 + the ₦5 fee sweep: ₦50 below zero.
    expect(shKobo.get(accountNumber)).toBe(-naira(50));
    expect(await balance(userId)).toBe(-naira(50));
    const row = await tx(t._id);
    expect(row.meta.safehaven_charge_over_estimate_kobo).toBe(naira(50));
    expect(row.fee.safehaven_stamp_duty).toBe(50);
  });

  // ─── Savings and stale wallets ────────────────────────────────────────────

  it('the worked example (plan §0): refused with the shortfall, then succeeds after moving from Flexible', async () => {
    // ₦100,000 at SafeHaven: ₦20,000 Fixed, ₦13,000 Flexible, ₦67,000 available.
    const { userId, accountNumber } = await makeUser(100_000);
    const w0 = await wallet(userId);
    for (const [type, kobo, marker] of [
      [SavingsPlanType.FIXED, naira(20_000), 'we1:out'],
      [SavingsPlanType.FLEXIBLE, naira(13_000), 'we2:out'],
    ] as const) {
      await planModel.collection.insertOne({
        user_id: userId,
        type,
        status: SavingsPlanStatus.ACTIVE,
        name: type,
        balance_kobo: kobo,
      });
      await walletLedger.savingsIn(String(w0._id), marker, kobo);
    }
    expect(await balance(userId)).toBe(naira(67_000));

    const t = await pendingTransfer(userId, 70_000, { type: 'bank' });
    mockUserTransfer(() => Promise.resolve({ status: 'Completed', fees: 10, vat: 0.75 }));
    // ₦50,001 – ₦200,000: BridgePay's fee is ₦20 (pricing sheet, 15 Dec 2026).
    const needed = naira(70_000) + naira(20) + SH_HOLD;
    const err = await confirm(userId, t).catch((e: BaseException) => e);
    expect((err as BaseException).errorCode).toBe(ErrorCodes.INSUFFICIENT_FUNDS);
    expect((err as BaseException).details).toEqual({
      available_kobo: naira(67_000),
      shortfall_kobo: needed - naira(67_000),
      flexible_saved_kobo: naira(13_000),
    });
    expect(sh.transfer).not.toHaveBeenCalled();
    expect((await tx(t._id)).status).toBe(TransactionStatus.PENDING);

    // "Move ₦3,020.75 from Flexible and send" (ledger only), then the transfer.
    const move = needed - naira(67_000);
    await planModel.collection.updateOne(
      { user_id: userId, type: SavingsPlanType.FLEXIBLE },
      { $inc: { balance_kobo: -move } },
    );
    await walletLedger.savingsOut(String(w0._id), 'we3:in', move);
    const res = await confirm(userId, t);
    expect(res.status).toBe(TransactionStatus.COMPLETED);

    // End state: SafeHaven = available + goals (+ fees still to sweep), to the kobo.
    const w = await wallet(userId);
    const goals = naira(20_000) + naira(13_000) - move;
    expect(w.saved_kobo).toBe(goals);
    expect(w.master_balance).toBe(shKobo.get(accountNumber));
    expect(w.master_balance).toBe(w.balance + goals + w.owed_kobo + w.held_kobo);
    expect(await balance(userId)).toBe(0);
  });

  it('a wallet above SafeHaven (an old desync) is corrected by the live sync and the transfer refused', async () => {
    const { userId, accountNumber } = await makeUser(10_000);
    // SafeHaven really holds only ₦1.12 (e.g. a transfer refunded here that it sent).
    shKobo.set(accountNumber, 112);
    const t = await pendingTransfer(userId, 900, { type: 'bank' });
    const err = await confirm(userId, t).catch((e: BaseException) => e);
    expect((err as BaseException).errorCode).toBe(ErrorCodes.INSUFFICIENT_FUNDS);
    expect((err as BaseException).details).toMatchObject({ available_kobo: 112 });
    expect(sh.transfer).not.toHaveBeenCalled();
    expect(await balance(userId)).toBe(112);
    expect((await tx(t._id)).status).toBe(TransactionStatus.PENDING);
  });

  it('two transfers confirmed at once when only one fits: exactly one is held and sent', async () => {
    const { userId } = await makeUser(12_000);
    const a = await pendingTransfer(userId, 10_000, { type: 'bank' });
    const b = await pendingTransfer(userId, 10_000, { type: 'bank' });
    mockUserTransfer(() => Promise.resolve({ status: 'Pending' }));
    const results = await Promise.allSettled([confirm(userId, a), confirm(userId, b)]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(sh.transfer).toHaveBeenCalledTimes(1);
    const w = await wallet(userId);
    expect(w.held_kobo).toBe(naira(10_000) + BP_FEE + SH_HOLD);
    expect(await balance(userId)).toBe(naira(12_000) - naira(10_000) - BP_FEE - SH_HOLD);
  });

  // ─── P0.5: book transfer step order ───────────────────────────────────────

  it('book transfer: the recipient is credited once (by a sync), with the BPT-CR record written first', async () => {
    const sender = await makeUser(20_000);
    const recipient = await makeUser(0);
    const t = await pendingTransfer(sender.userId, 6_000, {
      type: 'book',
      recipientId: recipient.userId,
      accountNumber: recipient.accountNumber,
    });
    mockUserTransfer(() => Promise.resolve({ status: 'Completed', fees: 0 }));
    const res = await confirm(sender.userId, t);
    expect(res.status).toBe(TransactionStatus.COMPLETED);
    expect(await balance(recipient.userId)).toBe(naira(6_000));
    expect(await balance(sender.userId)).toBe(naira(20_000) - naira(6_000) - BP_FEE);
    const credit = await txModel
      .findOne({ reference: t.reference.replace('BPT-DR-', 'BPT-CR-') })
      .lean();
    expect(credit?.status).toBe(TransactionStatus.COMPLETED);
    expect(credit?.balance).toBe(naira(6_000));

    // Finalising again (a replay) credits nobody.
    await txModel.updateOne({ _id: t._id }, { $set: { 'meta.settlement': 'open' } });
    await settlement.finalise(t._id, null);
    expect(await balance(recipient.userId)).toBe(naira(6_000));
    expect(await balance(sender.userId)).toBe(naira(20_000) - naira(6_000) - BP_FEE);
  });

  it('book transfer: a credit webhook arriving mid-transfer does not double-credit or release', async () => {
    const sender = await makeUser(20_000);
    const recipient = await makeUser(0);
    const t = await pendingTransfer(sender.userId, 6_000, {
      type: 'book',
      recipientId: recipient.userId,
      accountNumber: recipient.accountNumber,
    });
    mockUserTransfer(async (p) => {
      // The recipient's credit webhook lands before our answer: it claims
      // BPT-CR-… and syncs the recipient's wallet from SafeHaven.
      shMove(null, recipient.accountNumber, 0);
      await txModel.create({
        user_id: recipient.userId,
        amount: naira(6_000),
        currency_code: 'NGN',
        reference: p.paymentReference.replace('BPT-DR-', 'BPT-CR-'),
        type: TransactionType.BANK_TRANSFER,
        mode: TransactionMode.CREDIT,
        status: TransactionStatus.COMPLETED,
        meta: {},
      });
      return { status: 'Completed', fees: 0 };
    });
    const res = await confirm(sender.userId, t);
    expect(res.status).toBe(TransactionStatus.COMPLETED);
    await walletLedger.syncMaster(recipient.userId);
    expect(await balance(recipient.userId)).toBe(naira(6_000));
    expect(await balance(sender.userId)).toBe(naira(20_000) - naira(6_000) - BP_FEE);
  });

  it('book transfer with no definite answer: nobody is credited until SafeHaven confirms', async () => {
    const sender = await makeUser(20_000);
    const recipient = await makeUser(0);
    const t = await pendingTransfer(sender.userId, 6_000, {
      type: 'book',
      recipientId: recipient.userId,
      accountNumber: recipient.accountNumber,
    });
    mockUserTransfer(() => Promise.reject(timeout()));
    const res = await confirm(sender.userId, t);
    expect(res.status).toBe(TransactionStatus.PROCESSING);
    expect(await balance(recipient.userId)).toBe(0);
    expect(await balance(sender.userId)).toBe(naira(20_000) - naira(6_000) - BP_FEE);

    shMove(sender.accountNumber, recipient.accountNumber, naira(6_000));
    sh.getStatus.mockResolvedValueOnce({ status: 'Completed', fees: 0 });
    await settlement.recoverProcessing(later(60));
    expect(sh.getStatus).toHaveBeenCalledWith({ paymentReference: t.reference });
    expect(await balance(recipient.userId)).toBe(naira(6_000));
    expect((await tx(t._id)).status).toBe(TransactionStatus.COMPLETED);
    expect(await balance(sender.userId)).toBe(naira(20_000) - naira(6_000) - BP_FEE);
  });

  // ─── Lost answers on live SafeHaven (12 Nov 2026) ────────────────────────
  // Live TQS can't find a transfer by our reference, only by SafeHaven's
  // session id; the statement line carries it, with our reference in the narration.

  it('lost answer: finds the transfer on the statement, asks by its session id, completes it', async () => {
    const sender = await makeUser(20_000);
    const t = await pendingTransfer(sender.userId, 1_000, { type: 'bank' });
    mockUserTransfer(() => Promise.reject(timeout()));
    expect((await confirm(sender.userId, t)).status).toBe(TransactionStatus.PROCESSING);

    const session = '090286261112093000000000000001';
    sh.getStatement.mockResolvedValue([
      { _id: 'L1', type: 'Debit', amount: 1_000, paymentReference: session, narration: `NIP Outward Transfer|Rent|${t.reference}|ADA OBI` },
    ]);
    sh.getStatus.mockImplementation((key: Record<string, string>) =>
      key.sessionId === session
        ? Promise.resolve({ status: 'Completed', fees: 10, vat: 0.75 })
        : Promise.reject(new BadRequestException('Unable to locate record')),
    );
    await settlement.recoverProcessing(later(60));
    expect(sh.getStatus).toHaveBeenCalledWith({ sessionId: session });
    const done = await tx(t._id);
    expect(done.status).toBe(TransactionStatus.COMPLETED);
    expect(done.meta?.safehaven_session_id).toBe(session);
  });

  it('never sent: no record at SafeHaven and nothing on the statement → released after 2 hours, not before', async () => {
    const sender = await makeUser(20_000);
    const t = await pendingTransfer(sender.userId, 1_000, { type: 'bank' });
    mockUserTransfer(() => Promise.reject(timeout()));
    await confirm(sender.userId, t);
    const held = await balance(sender.userId);
    expect(held).toBeLessThan(naira(20_000));
    sh.getStatement.mockResolvedValue([
      // Someone else's line naming our reference only inside a fee-sweep narration: not ours.
      { _id: 'L2', type: 'Debit', amount: 5, paymentReference: '0902X', narration: `Internal Fund Transfer|BridgePay Fee Sweep: ${t.reference}|BPT-SWP-${t.reference}|REV` },
    ]);
    sh.getStatus.mockRejectedValue(new BadRequestException('Unable to locate record'));

    await settlement.recoverProcessing(later(60));
    expect((await tx(t._id)).status).toBe(TransactionStatus.PROCESSING); // too early to call
    await settlement.recoverProcessing(later(180));
    expect((await tx(t._id)).status).toBe(TransactionStatus.FAILED);
    expect(await balance(sender.userId)).toBe(naira(20_000));
  });

  it('statement unreadable: never released on "no record", the money stays held', async () => {
    const sender = await makeUser(20_000);
    const t = await pendingTransfer(sender.userId, 1_000, { type: 'bank' });
    mockUserTransfer(() => Promise.reject(timeout()));
    await confirm(sender.userId, t);
    sh.getStatement.mockRejectedValue(new Error('timeout of 60000ms exceeded'));
    sh.getStatus.mockRejectedValue(new BadRequestException('Unable to locate record'));
    await settlement.recoverProcessing(later(300));
    expect((await tx(t._id)).status).toBe(TransactionStatus.PROCESSING);
  });

  // ─── Interrupted requests ─────────────────────────────────────────────────

  it('held but never sent (crash): released by the recovery job', async () => {
    const { userId } = await makeUser(20_000);
    const t = await pendingTransfer(userId, 1_000, { type: 'bank' });
    await walletLedger.hold(userId, t.reference, naira(1_005), HoldKind.TRANSFER);
    await txModel.updateOne(
      { _id: t._id },
      {
        $set: {
          status: TransactionStatus.PROCESSING,
          'meta.settlement': 'open',
          'meta.debit_started_at': new Date().toISOString(),
          'meta.debited_at': new Date().toISOString(),
          'meta.held_kobo': naira(1_005),
        },
      },
    );
    expect(await balance(userId)).toBe(naira(18_995));
    await settlement.recoverProcessing(later(15));
    expect((await tx(t._id)).status).toBe(TransactionStatus.FAILED);
    expect(await balance(userId)).toBe(naira(20_000));
  });

  it('interrupted around the hold (no debited_at): released by reference, never doubled', async () => {
    const { userId } = await makeUser(20_000);
    const t = await pendingTransfer(userId, 1_000, { type: 'bank' });
    await walletLedger.hold(userId, t.reference, naira(1_005), HoldKind.TRANSFER);
    await txModel.updateOne(
      { _id: t._id },
      {
        $set: {
          status: TransactionStatus.PROCESSING,
          'meta.settlement': 'open',
          'meta.debit_started_at': new Date().toISOString(),
        },
      },
    );
    await settlement.recoverProcessing(later(15));
    expect((await tx(t._id)).status).toBe(TransactionStatus.FAILED);
    expect(await balance(userId)).toBe(naira(20_000));
  });

  // ─── P0.7: recorded fee sweeps ────────────────────────────────────────────

  it('a refused fee sweep is recorded, stays owed (locked), and is retried', async () => {
    const { userId } = await makeUser(20_000);
    const t = await pendingTransfer(userId, 10_000, { type: 'bank' });
    sh.transfer.mockImplementation((p: Payload) => {
      if (!isUserTransfer(p)) return Promise.reject(new BadRequestException('Insufficient balance'));
      shMove(p.debitAccountNumber, null, naira(p.amount) + SH_HOLD);
      return Promise.resolve({ status: 'Completed', fees: 10, vat: 0.75 });
    });
    await confirm(userId, t);

    let sweep = (await sweepModel.findOne({ source_reference: t.reference }).lean())!;
    expect(sweep.status).toBe(ConsumerFeeSweepStatus.FAILED);
    expect(sweep.next_attempt_at).not.toBeNull();
    expect(await ledger.unsweptFeesKobo(userId)).toBe(BP_FEE);
    expect(await ledger.lockedKobo(userId)).toBe(BP_FEE);
    expect((await wallet(userId)).owed_kobo).toBe(BP_FEE);
    const firstRef = sweep.reference;
    // The fee isn't in yet, so the referral programme isn't told to pay.
    type Emitted = [string, { transaction_id: string; user_id: string; bridgepay_fee_naira: number }];
    const emit = moduleRef.get<{ emit: jest.Mock<boolean, Emitted> }>(EventEmitter2).emit;
    const feeCollected = (): Emitted[] =>
      emit.mock.calls.filter(
        ([event, payload]) =>
          event === 'referral.fee.collected' &&
          payload.transaction_id === String(sweep.transaction_id),
      );
    expect(feeCollected()).toHaveLength(0);

    // Due again: the retry goes through, under a fresh reference.
    mockUserTransfer(() => Promise.resolve({ status: 'Completed' }));
    await sweepModel.updateOne({ _id: sweep._id }, { $set: { next_attempt_at: new Date(0) } });
    await sweeps.retryFailed();
    sweep = (await sweepModel.findById(sweep._id).lean())!;
    expect(sweep.status).toBe(ConsumerFeeSweepStatus.COMPLETED);
    expect(sweep.attempts).toBe(2);
    expect(sweep.reference).not.toBe(firstRef);
    expect(sweep.previous_references).toEqual([firstRef]);
    // Collected: told once, with the amount that actually arrived.
    expect(feeCollected()).toHaveLength(1);
    expect(feeCollected()[0][1]).toMatchObject({ user_id: userId, bridgepay_fee_naira: BP_FEE / 100 });
    expect(await ledger.unsweptFeesKobo(userId)).toBe(0);
    expect((await wallet(userId)).owed_kobo).toBe(0);
    expect(await balance(userId)).toBe(naira(20_000) - naira(10_000) - BP_FEE - SH_HOLD);
  });

  it('a fee sweep with no definite answer goes to review and stays owed until SafeHaven confirms', async () => {
    const { userId, accountNumber } = await makeUser(20_000);
    const t = await pendingTransfer(userId, 10_000, { type: 'bank' });
    sh.transfer.mockImplementation((p: Payload) => {
      if (!isUserTransfer(p)) return Promise.reject(timeout());
      shMove(p.debitAccountNumber, null, naira(p.amount) + SH_HOLD);
      return Promise.resolve({ status: 'Completed', fees: 10, vat: 0.75 });
    });
    await confirm(userId, t);
    let sweep = (await sweepModel.findOne({ source_reference: t.reference }).lean())!;
    expect(sweep.status).toBe(ConsumerFeeSweepStatus.NEEDS_REVIEW);
    // Never shown as the user's money meanwhile.
    expect((await wallet(userId)).owed_kobo).toBe(BP_FEE);

    // The sweep did go through; the hourly status query finds it.
    shMove(accountNumber, null, BP_FEE);
    await sweepModel.collection.updateOne(
      { _id: sweep._id },
      { $set: { updated_at: new Date(Date.now() - 2 * 60 * 60_000) } },
    );
    sh.getStatus.mockResolvedValueOnce({ status: 'Completed' });
    await sweeps.pollOpen();
    sweep = (await sweepModel.findById(sweep._id).lean())!;
    expect(sweep.status).toBe(ConsumerFeeSweepStatus.COMPLETED);
    expect((await wallet(userId)).owed_kobo).toBe(0);
    expect(await balance(userId)).toBe(naira(20_000) - naira(10_000) - BP_FEE - SH_HOLD);
  });

  it('a completed transfer missing its sweep record gets one from the backfill', async () => {
    const { userId } = await makeUser(20_000);
    const t = await pendingTransfer(userId, 10_000, { type: 'bank' });
    mockUserTransfer(() => Promise.resolve({ status: 'Completed', fees: 10, vat: 0.75 }));
    // Simulate a crash before the sweep was recorded.
    sh.transfer.mockImplementationOnce((p: Payload) => {
      shMove(p.debitAccountNumber, null, naira(p.amount) + SH_HOLD);
      return Promise.resolve({ status: 'Completed', fees: 10, vat: 0.75 });
    });
    const sweepSpy = jest
      .spyOn(sweeps, 'sweepForTransaction')
      .mockResolvedValueOnce(undefined);
    await confirm(userId, t);
    sweepSpy.mockRestore();
    await txModel.collection.updateOne(
      { _id: t._id },
      { $set: { updated_at: new Date(Date.now() - 10 * 60_000) } },
    );
    expect(await ledger.unsweptFeesKobo(userId)).toBe(BP_FEE);
    await sweeps.backfill();
    expect(
      (await sweepModel.findOne({ source_reference: t.reference }).lean())?.status,
    ).toBe(ConsumerFeeSweepStatus.COMPLETED);
    expect(await ledger.unsweptFeesKobo(userId)).toBe(0);
    expect((await wallet(userId)).owed_kobo).toBe(0);
  });
});
