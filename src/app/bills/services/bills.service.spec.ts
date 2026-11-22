import { BadRequestException, HttpStatus } from '@nestjs/common';
import * as bcrypt from 'bcrypt';
import { Types } from 'mongoose';
import { UserStatus } from '@common/enums/status.enum';
import { CustomException } from '@common/exceptions/custom.exception';
import { ErrorCodes } from '@common/exceptions/error-codes.enum';
import { ProviderException } from '@common/exceptions/provider.exception';
import { TransactionStatus } from '@common/schemas/status.schema';
import { BillType, readVasOutcome } from '../bills.util';
import { PayBillDto } from '../dtos/bills.dto';
import {
  BillSettlementService,
  BillTransaction,
  providerAmounts,
} from './bill-settlement.service';
import { BillsService } from './bills.service';

type Args = ConstructorParameters<typeof BillsService>;
type SettlementArgs = ConstructorParameters<typeof BillSettlementService>;

const CATEGORY_ID = '64b000000000000000000002';
const lean = <T>(value: T) => ({ lean: jest.fn().mockResolvedValue(value) });

describe('readVasOutcome', () => {
  it('completes on success', () => {
    expect(readVasOutcome({ status: 'successful' }, false)).toBe('completed');
  });

  it('waits for the token on prepaid electricity', () => {
    expect(readVasOutcome({ status: 'successful' }, true)).toBe('pending');
    expect(readVasOutcome({ status: 'successful', utilityToken: '1234' }, true)).toBe('completed');
  });

  it('never treats a failure as safe while the money may be gone', () => {
    expect(readVasOutcome({ status: 'failed' }, false)).toBe('pending');
    expect(
      readVasOutcome({ transactionStatus: 'failed', paymentStatus: 'DEBITED' }, false),
    ).toBe('pending');
  });

  it('accepts a failure once the money is known to be safe', () => {
    expect(
      readVasOutcome({ transactionStatus: 'failed', paymentStatus: 'NOT_DEBITED' }, false),
    ).toBe('failed');
    expect(
      readVasOutcome(
        { transactionStatus: 'failed', paymentStatus: 'DEBITED', reversalPaymentReference: 'r1' },
        false,
      ),
    ).toBe('failed');
  });

  it('keeps unknown statuses pending', () => {
    expect(readVasOutcome({ status: 'queued' }, false)).toBe('pending');
    expect(readVasOutcome({}, false)).toBe('pending');
  });
});

describe('BillsService.pay', () => {
  const userId = new Types.ObjectId().toString();
  const txId = new Types.ObjectId();
  let storedTx: Record<string, unknown>;

  const select = jest.fn();
  const userModel = {
    findById: jest.fn(() => ({ select })),
    findOneAndUpdate: jest.fn(() => lean({ transaction_pin_attempts: 1 })),
    updateOne: jest.fn(),
  };
  const accountModel = { findOne: jest.fn() };
  const transactionModel = {
    findOne: jest.fn(),
    findById: jest.fn(() => ({ lean: () => Promise.resolve(storedTx) })),
    create: jest.fn(),
    updateOne: jest.fn(),
  };
  const config = { get: jest.fn() };
  const cache = { wrap: jest.fn((_key: string, cb: () => Promise<unknown>) => cb()) };
  const ledger = { reserve: jest.fn() };
  const tiers = { checkTransactionLimit: jest.fn(), checkDailyVolume: jest.fn() };
  const vas = {
    services: jest.fn(),
    categories: jest.fn(),
    products: jest.fn(),
    verify: jest.fn(),
    payUtility: jest.fn(),
    payAirtime: jest.fn(),
    payData: jest.fn(),
    payCable: jest.fn(),
  };
  const audit = { log: jest.fn() };
  const savings = { insufficientFunds: jest.fn() };
  const settlement = { apply: jest.fn(), fail: jest.fn() };

  const service = new BillsService(
    userModel as unknown as Args[0],
    accountModel as unknown as Args[1],
    transactionModel as unknown as Args[2],
    config as unknown as Args[3],
    cache as unknown as Args[4],
    ledger as unknown as Args[5],
    tiers as unknown as Args[6],
    { vas: () => vas } as unknown as Args[7],
    audit as unknown as Args[8],
    savings as unknown as Args[9],
    settlement as unknown as Args[10],
  );

  const electricity: PayBillDto = {
    type: BillType.ELECTRICITY,
    category_id: CATEGORY_ID,
    customer_number: '45123456789',
    amount_kobo: 500_000,
    pin: '1234',
  };
  const pay = (dto: Partial<PayBillDto> = {}) =>
    service.pay(userId, { ...electricity, ...dto }, 'idem-12345678');
  const failure = (dto: Partial<PayBillDto> = {}) =>
    pay(dto).then(
      () => {
        throw new Error('expected the payment to be refused');
      },
      (err: CustomException) => err,
    );

  beforeEach(async () => {
    jest.clearAllMocks();
    select.mockResolvedValue({
      status: UserStatus.ACTIVE,
      tier: 1,
      transaction_pin: await bcrypt.hash('1234', 4),
    });
    transactionModel.findOne.mockReturnValue(lean(null));
    transactionModel.create.mockImplementation((doc: Record<string, unknown>) => {
      storedTx = { _id: txId, created_at: new Date(), ...doc };
      return Promise.resolve(storedTx);
    });
    accountModel.findOne.mockResolvedValue({ account_number: '0100000001' });
    vas.services.mockResolvedValue([
      { _id: 'svc-utility', identifier: 'UTILITY', name: 'Utility' },
      { _id: 'svc-data', identifier: 'DATA', name: 'Data' },
    ]);
    vas.categories.mockResolvedValue([
      { _id: CATEGORY_ID, name: 'IKEDC', identifier: 'IKEJA' },
    ]);
    vas.verify.mockResolvedValue({
      name: 'ADA OBI',
      vendType: 'PREPAID',
      minVendAmount: 500,
      maxVendAmount: 100_000,
    });
    vas.payUtility.mockResolvedValue({ id: 'vas-1', status: 'successful', utilityToken: '1234' });
    tiers.checkTransactionLimit.mockResolvedValue({ allowed: true });
    tiers.checkDailyVolume.mockResolvedValue({ allowed: true });
    ledger.reserve.mockResolvedValue({ held: true });
  });

  it('holds the money, then pays with our reference and the debit account', async () => {
    await pay();

    expect(ledger.reserve).toHaveBeenCalledWith(
      userId,
      expect.stringMatching(/^BPB-/),
      500_000,
      'bill',
    );
    expect(vas.payUtility).toHaveBeenCalledWith({
      serviceCategoryId: CATEGORY_ID,
      amount: 5_000,
      debitAccountNumber: '0100000001',
      externalReference: storedTx.reference,
      meterNumber: '45123456789',
      vendType: 'PREPAID',
    });
    expect(ledger.reserve.mock.invocationCallOrder[0]).toBeLessThan(
      vas.payUtility.mock.invocationCallOrder[0],
    );
    expect(settlement.apply).toHaveBeenCalledTimes(1);
  });

  it('returns the first result for a repeated key without paying again', async () => {
    transactionModel.findOne.mockReturnValue(
      lean({
        _id: txId,
        reference: 'BPB-1',
        amount: 500_000,
        status: TransactionStatus.COMPLETED,
        meta: { bill_type: BillType.ELECTRICITY },
      }),
    );

    const view = await pay();

    expect(view.reference).toBe('BPB-1');
    expect(vas.payUtility).not.toHaveBeenCalled();
    expect(ledger.reserve).not.toHaveBeenCalled();
  });

  it('checks the PIN before anything reaches SafeHaven', async () => {
    userModel.findOneAndUpdate.mockReturnValueOnce(lean({ transaction_pin_attempts: 1 }));

    const err = await failure({ pin: '0000' });

    expect(err.errorCode).toBe(ErrorCodes.INVALID_CREDENTIALS);
    expect(vas.verify).not.toHaveBeenCalled();
    expect(ledger.reserve).not.toHaveBeenCalled();
  });

  it('enforces the limits the meter check returns', async () => {
    expect((await failure({ amount_kobo: 10_000 })).message).toContain('minimum');
    expect((await failure({ amount_kobo: 20_000_000 })).message).toContain('maximum');
    expect(ledger.reserve).not.toHaveBeenCalled();
  });

  it('refuses part-naira amounts', async () => {
    expect((await failure({ amount_kobo: 500_050 })).getStatus()).toBe(HttpStatus.BAD_REQUEST);
  });

  it('takes a plan price from SafeHaven, not from the app', async () => {
    vas.categories.mockResolvedValue([{ _id: CATEGORY_ID, name: 'MTN', identifier: 'MTN' }]);
    vas.products.mockResolvedValue([
      { name: '1GB', bundleCode: 'b1', amount: 1_000, isAmountFixed: true },
    ]);

    const err = await failure({
      type: BillType.DATA,
      customer_number: '08012345678',
      bundle_code: 'b1',
      amount_kobo: 10_000,
    });

    expect(err.message).toContain('price');
    expect(vas.payData).not.toHaveBeenCalled();
  });

  it('never lists a plan without a name: duration, then bundle code', async () => {
    vas.categories.mockResolvedValue([{ _id: CATEGORY_ID, name: 'AIRTEL', identifier: 'AIRTEL' }]);
    vas.products.mockResolvedValue([
      { name: '1.5GB', bundleCode: 'a1', amount: 500, duration: '30 days', isAmountFixed: true },
      { name: '  ', bundleCode: 'a2', amount: 500, duration: '7 days', isAmountFixed: true },
      { name: '', bundleCode: 'AIR-500-1D', amount: 500, isAmountFixed: true },
    ]);

    const plans = await service.products(BillType.DATA, CATEGORY_ID);

    expect(plans.map((p) => p.name)).toEqual(['1.5GB', '7 days', 'AIR-500-1D']);
    expect(plans.map((p) => p.duration)).toEqual(['30 days', '7 days', null]);
  });

  it('releases the money when SafeHaven clearly refuses', async () => {
    vas.payUtility.mockRejectedValue(new BadRequestException('Insufficient funds.'));

    const err = await failure();

    expect(err.errorCode).toBe(ErrorCodes.PROVIDER_ERROR);
    expect(settlement.fail).toHaveBeenCalledTimes(1);
  });

  it('keeps the money held when SafeHaven gives no clear answer', async () => {
    vas.payUtility.mockRejectedValue(
      new ProviderException('Timeout', ErrorCodes.PROVIDER_ERROR, 'safehaven', '/vas/pay/utility', {
        originalError: 'timeout of 60000ms exceeded',
      }),
    );

    const view = await pay();

    expect(view.status).toBe(TransactionStatus.PROCESSING.toLowerCase());
    expect(settlement.fail).not.toHaveBeenCalled();
    expect(transactionModel.updateOne).toHaveBeenCalledWith(
      { _id: txId },
      { $set: { 'meta.awaiting_provider': true } },
    );
  });

  it('fails cleanly when the wallet is short', async () => {
    ledger.reserve.mockResolvedValue({ held: false });
    savings.insufficientFunds.mockResolvedValue(
      new CustomException('Insufficient', 400, ErrorCodes.INSUFFICIENT_FUNDS),
    );

    expect((await failure()).errorCode).toBe(ErrorCodes.INSUFFICIENT_FUNDS);
    expect(vas.payUtility).not.toHaveBeenCalled();
  });
});

describe('BillSettlementService', () => {
  const transactionModel = { find: jest.fn(), updateOne: jest.fn() };
  const config = { get: jest.fn() };
  const ledger = { capture: jest.fn(), release: jest.fn() };
  const vas = { transaction: jest.fn() };
  const notifications = { enqueueNotification: jest.fn() };
  const service = new BillSettlementService(
    transactionModel as unknown as SettlementArgs[0],
    config as unknown as SettlementArgs[1],
    ledger as unknown as SettlementArgs[2],
    { vas: () => vas } as unknown as SettlementArgs[3],
    notifications as unknown as SettlementArgs[4],
  );
  const now = new Date('2026-11-18T12:00:00Z');
  const bill = (ageMs = 5 * 60_000, meta: Record<string, unknown> = {}): BillTransaction => ({
    _id: new Types.ObjectId(),
    user_id: 'user-1',
    amount: 500_000,
    reference: 'BPB-1',
    created_at: new Date(now.getTime() - ageMs),
    meta: { bill: true, bill_label: 'Electricity', recipient_name: 'IKEDC', ...meta },
  });

  beforeEach(() => {
    jest.clearAllMocks();
    transactionModel.updateOne.mockResolvedValue({ modifiedCount: 1 });
    ledger.capture.mockResolvedValue({ wallet: { balance: 100 } });
  });

  it('captures once and stores the token', async () => {
    await service.complete(bill(), { status: 'successful', utilityToken: 'T1' });

    const [, update] = transactionModel.updateOne.mock.calls[0] as [
      unknown,
      { $set: Record<string, unknown> },
    ];
    expect(update.$set).toMatchObject({
      status: TransactionStatus.COMPLETED,
      'meta.utility_token': 'T1',
    });
    expect(ledger.capture).toHaveBeenCalledWith('BPB-1', { takenKobo: 500_000 });
    expect(JSON.stringify(notifications.enqueueNotification.mock.calls)).not.toContain('T1');
  });

  it('does nothing when another run already settled it', async () => {
    transactionModel.updateOne.mockResolvedValue({ modifiedCount: 0 });

    await service.complete(bill(), { status: 'successful' });

    expect(ledger.capture).not.toHaveBeenCalled();
    expect(notifications.enqueueNotification).not.toHaveBeenCalled();
  });

  it('keeps holding when SafeHaven cannot find the payment', async () => {
    vas.transaction.mockRejectedValue(new BadRequestException('Transaction not found.'));

    await service.recoverOne(bill(), now);

    expect(ledger.release).not.toHaveBeenCalled();
    expect(ledger.capture).not.toHaveBeenCalled();
  });

  it('refunds only on a failure with the money confirmed safe', async () => {
    vas.transaction.mockResolvedValue({
      transactionStatus: 'failed',
      paymentStatus: 'DEBITED',
      reversalPaymentReference: 'rev-1',
    });

    await service.recoverOne(bill(), now);

    expect(ledger.release).toHaveBeenCalledTimes(1);
  });

  it('sends an unresolved bill to review after 24 hours, still held', async () => {
    vas.transaction.mockResolvedValue({ transactionStatus: 'pending' });

    await service.recoverOne(bill(25 * 60 * 60_000), now);

    const [, update] = transactionModel.updateOne.mock.calls.at(-1) as [
      unknown,
      { $set: Record<string, unknown> },
    ];
    expect(update.$set['meta.needs_review']).toBe(true);
    expect(ledger.release).not.toHaveBeenCalled();
  });

  it("records what SafeHaven really debited and the commission left over", async () => {
    // SafeHaven's own docs example: 10000 face value, 9870 debited.
    vas.transaction.mockResolvedValue({
      transactionStatus: 'successful',
      transactionAmount: 10000,
      debitedAmount: 9870,
      transactionFee: 0,
    });

    await service.complete(bill(), { status: 'successful' });

    expect(vas.transaction).toHaveBeenCalledWith('BPB-1');
    const recorded = transactionModel.updateOne.mock.calls
      .map((c) => (c as [unknown, { $set: Record<string, unknown> }])[1].$set)
      .find((set) => 'meta.provider_commission_kobo' in set);
    expect(recorded).toEqual({
      'meta.provider_amounts': { transaction_amount: 10000, debited_amount: 9870, transaction_fee: 0 },
      // 1.3% of ₦5,000.
      'meta.provider_debited_kobo': 493_500,
      'meta.provider_commission_kobo': 6_500,
    });
  });

  it("never fails a completed bill when SafeHaven's record can't be read", async () => {
    vas.transaction.mockRejectedValue(new Error('timeout'));

    await expect(service.complete(bill(), { status: 'successful' })).resolves.toBeUndefined();
    expect(ledger.capture).toHaveBeenCalled();
  });
});

describe('providerAmounts', () => {
  it('works in any unit, since only the ratio is used', () => {
    expect(providerAmounts(10_000, { transactionAmount: 100, debitedAmount: 96.5 })).toMatchObject({
      debitedKobo: 9_650,
      commissionKobo: 350,
    });
    expect(providerAmounts(10_000, { transactionAmount: 10000, debitedAmount: 9650 })).toMatchObject({
      commissionKobo: 350,
    });
  });

  it('records no commission when the full amount was debited', () => {
    expect(providerAmounts(5_000, { transactionAmount: 50, debitedAmount: 50 })).toMatchObject({
      debitedKobo: 5_000,
      commissionKobo: 0,
    });
  });

  it("ignores figures that don't make sense", () => {
    expect(providerAmounts(5_000, {})).toBeNull();
    expect(providerAmounts(5_000, { transactionAmount: 0, debitedAmount: 0 })).toBeNull();
    // More debited than the face value, or over half "commission": not a commission.
    expect(providerAmounts(5_000, { transactionAmount: 50, debitedAmount: 60 })?.commissionKobo).toBe(0);
    expect(providerAmounts(5_000, { transactionAmount: 50, debitedAmount: 10 })?.commissionKobo).toBe(0);
  });
});

