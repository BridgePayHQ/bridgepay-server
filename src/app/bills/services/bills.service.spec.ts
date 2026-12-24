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
import { sweepAmountKobo } from '../../transfers/services/consumer-fee-sweep.service';
import {
  commissionFromTerms,
  cashbackPercent,
  customerShareFor,
  DEFAULT_BILL_COMMISSION_SPLIT,
  isPlaceholderSplit,
  expectedCommission,
  readSplit,
  splitFromSchedule,
  splitCommission,
} from '../bill-commission';

import type { PricingSchedule } from '../../pricing/pricing-schedule';
import { DEFAULT_SCHEDULE } from '../../pricing/pricing-schedule';

/**
 * The Bills section of the fee schedule, from a value shaped like the old
 * `bill_commission_split` setting, so each test can say what is in force.
 */
function billsPricing() {
  let value: Record<string, unknown> = { enabled: false };
  const bills = (): PricingSchedule['bills'] => {
    const share = typeof value.customer_share === 'number' ? value.customer_share : 0.5;
    const overrides = (value.overrides ?? {}) as Record<string, number>;
    const expected = (value.expected_rates ?? {}) as Record<string, number>;
    const bps = (n: number) => Math.round(n * 10_000);
    return {
      status: 'active',
      cashback_enabled: value.enabled === true,
      default_customer_share_bps: bps(share),
      categories: Object.fromEntries(
        (['airtime', 'data', 'cable', 'electricity'] as const).map((c) => [
          c,
          {
            expected_commission_bps: Math.round((expected[c] ?? 0) * 100),
            customer_share_bps: bps(overrides[c] ?? share),
          },
        ]),
      ) as PricingSchedule['bills']['categories'],
      provider_overrides: Object.fromEntries(
        Object.entries(overrides)
          .filter(([k]) => k.includes(':'))
          .map(([k, v]) => [k, bps(v)]),
      ),
    };
  };
  return {
    settings: {
      getSettingByKey: {
        mockResolvedValue: (v: { value: Record<string, unknown> }) => {
          value = v.value;
        },
      },
    },
    pricing: { current: () => ({ version: 1, schedule: { bills: bills() } }) },
  };
}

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
    ).toBe('reversed');
  });

  it('reads a refund as reversed', () => {
    expect(readVasOutcome({ status: 'reversed' }, false)).toBe('reversed');
    expect(
      readVasOutcome({ transactionStatus: 'Reversed', paymentStatus: 'DEBITED' }, true),
    ).toBe('reversed');
    expect(
      readVasOutcome({ transactionStatus: 'failed', paymentStatus: 'REVERSED' }, false),
    ).toBe('reversed');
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
  const { settings, pricing } = billsPricing();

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
    pricing as unknown as Args[11],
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
    settings.getSettingByKey.mockResolvedValue({
      value: { enabled: true, customer_share: 0.5, overrides: { 'airtime:mtn': 0.4 } },
    });
  });

  it('quotes the cashback and BridgePay share from SafeHaven\'s published commission', async () => {
    vas.services.mockResolvedValue([{ _id: 'svc-airtime', identifier: 'AIRTIME', name: 'Airtime' }]);
    vas.categories.mockResolvedValue([
      {
        _id: CATEGORY_ID,
        name: 'MTN',
        identifier: 'MTN',
        providerCommission: { flatAmount: 0, percentageAmount: 3.5, minCap: null, maxCap: null },
      },
    ]);

    // ₦100 MTN airtime: 3.5% = ₦3.50, 40% of it back to the customer.
    await expect(service.quote(BillType.AIRTIME, CATEGORY_ID, 10_000)).resolves.toEqual({
      amount_kobo: 10_000,
      fee_kobo: 0,
      cashback_kobo: 140,
      net_cost_kobo: 9_860,
      estimated: true,
    });
    // The provider list the app gets never carries the terms.
    expect(JSON.stringify(await service.categories(BillType.AIRTIME))).not.toContain('percentageAmount');
  });

  it('quotes nothing while the split is off', async () => {
    settings.getSettingByKey.mockResolvedValue({ value: { enabled: false, customer_share: 0.5 } });
    vas.services.mockResolvedValue([{ _id: 'svc-airtime', identifier: 'AIRTIME', name: 'Airtime' }]);
    vas.categories.mockResolvedValue([
      { _id: CATEGORY_ID, name: 'MTN', identifier: 'MTN', providerCommission: { percentageAmount: 3.5 } },
    ]);

    await expect(service.quote(BillType.AIRTIME, CATEGORY_ID, 10_000)).resolves.toMatchObject({
      cashback_kobo: 0,
      net_cost_kobo: 10_000,
    });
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

  it('tells plans that share a bundle code apart by price', async () => {
    vas.categories.mockResolvedValue([{ _id: CATEGORY_ID, name: 'MTN', identifier: 'MTN' }]);
    // As SafeHaven lists MTN: one code, several plans.
    vas.products.mockResolvedValue([
      { validity: '160GB@N30,000 60days', bundleCode: '9', amount: 30_000, isAmountFixed: true },
      { validity: '5GB@N1,500 7days', bundleCode: '9', amount: 1_500, isAmountFixed: true },
    ]);
    vas.payData.mockResolvedValue({ id: 'vas-1', status: 'successful' });

    await pay({
      type: BillType.DATA,
      customer_number: '08012345678',
      bundle_code: '9',
      amount_kobo: 150_000,
    });

    expect(vas.payData).toHaveBeenCalledWith(
      expect.objectContaining({ bundleCode: '9', amount: 1_500 }),
    );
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

  it("names data plans from SafeHaven's validity text and bundle code", async () => {
    vas.categories.mockResolvedValue([{ _id: CATEGORY_ID, name: 'MTN', identifier: 'MTN' }]);
    // As the SafeHaven sandbox returns them: no name, no duration.
    vas.products.mockResolvedValue([
      { validity: '2.5GB@N600 2days', bundleCode: '20', amount: 600, isAmountFixed: true },
      { validity: 'N100K Talk+4.5GB@N20,000 30days', bundleCode: '24', amount: 20000, isAmountFixed: true },
      { validity: '40MB@N50 1day', bundleCode: '49.99', amount: 50, isAmountFixed: true },
      // Some prices come without the N.
      { validity: '20GB+2GB YT nite@5500 30days', bundleCode: '9', amount: 5500, isAmountFixed: true },
      { validity: '30 Days', bundleCode: 'Glo 2.5GB/30Days', amount: '1000.00', isAmountFixed: true },
      { validity: '1 Day', bundleCode: 'MTN DIRECT GIFTING 2.5GB Daily Plan', amount: '750.00', isAmountFixed: true },
    ]);

    const plans = await service.products(BillType.DATA, CATEGORY_ID);

    expect(plans).toEqual([
      { name: '2.5GB', duration: '2 days', bundle_code: '20', amount_kobo: 60_000 },
      { name: 'N100K Talk+4.5GB', duration: '30 days', bundle_code: '24', amount_kobo: 2_000_000 },
      { name: '40MB', duration: '1 day', bundle_code: '49.99', amount_kobo: 5_000 },
      { name: '20GB+2GB YT nite', duration: '30 days', bundle_code: '9', amount_kobo: 550_000 },
      { name: 'Glo 2.5GB/30Days', duration: '30 days', bundle_code: 'Glo 2.5GB/30Days', amount_kobo: 100_000 },
      {
        name: 'MTN DIRECT GIFTING 2.5GB Daily Plan',
        duration: '1 day',
        bundle_code: 'MTN DIRECT GIFTING 2.5GB Daily Plan',
        amount_kobo: 75_000,
      },
    ]);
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
  const transactionModel = { find: jest.fn(), findOne: jest.fn(), updateOne: jest.fn() };
  const config = { get: jest.fn() };
  const ledger = {
    capture: jest.fn(),
    release: jest.fn(),
    syncMaster: jest.fn(),
    cancelOwedFee: jest.fn(),
  };
  const vas = { transaction: jest.fn(), transactions: jest.fn() };
  const notifications = { enqueueNotification: jest.fn(), emitBalanceUpdate: jest.fn() };
  const { settings, pricing } = billsPricing();
  const events = { emit: jest.fn() };
  const service = new BillSettlementService(
    transactionModel as unknown as SettlementArgs[0],
    config as unknown as SettlementArgs[1],
    ledger as unknown as SettlementArgs[2],
    { vas: () => vas } as unknown as SettlementArgs[3],
    notifications as unknown as SettlementArgs[4],
    pricing as unknown as SettlementArgs[5],
    events as unknown as SettlementArgs[6],
  );
  // No waiting between the two reads of SafeHaven's list.
  Object.assign(service, { amountsRetryMs: 0 });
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
    ledger.syncMaster.mockResolvedValue({ wallet: { balance: 700 } });
    settings.getSettingByKey.mockResolvedValue({ value: { enabled: false } });
    vas.transactions.mockResolvedValue([]);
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
    expect(ledger.capture).toHaveBeenCalledWith('BPB-1', { takenKobo: 500_000, owedKobo: 0 });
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

  it('marks a refunded bill REVERSED, releases it and tells the app', async () => {
    vas.transaction.mockResolvedValue({ transactionStatus: 'Reversed', paymentStatus: 'DEBITED' });

    await service.recoverOne(bill(), now);

    const [filter, update] = transactionModel.updateOne.mock.calls.at(-1) as [
      Record<string, unknown>,
      { $set: Record<string, unknown> },
    ];
    expect(filter.status).toBe(TransactionStatus.PROCESSING);
    expect(update.$set.status).toBe(TransactionStatus.REVERSED);
    expect(ledger.release).toHaveBeenCalledTimes(1);
    expect(notifications.emitBalanceUpdate).toHaveBeenCalledWith('user-1', 700);
    expect(JSON.stringify(notifications.enqueueNotification.mock.calls)).toContain('reversed');
  });

  describe('a refund credit for a bill', () => {
    const credit = (confirmed: boolean) => ({
      transaction_id: 'tx-1',
      reference: 'CR-1',
      amount_kobo: 485_000,
      confirmed,
    });
    const stored = (status: TransactionStatus, meta: Record<string, unknown> = {}) => ({
      ...bill(5 * 60_000, meta),
      status,
    });

    it('reverses a processing bill once the refund is on the statement', async () => {
      vas.transaction.mockResolvedValue({ transactionStatus: 'pending' });
      transactionModel.findOne
        .mockReturnValueOnce(lean(stored(TransactionStatus.PROCESSING)))
        .mockReturnValueOnce(lean(stored(TransactionStatus.PROCESSING)))
        .mockReturnValueOnce(lean(stored(TransactionStatus.REVERSED)));

      expect(await service.onReversalCredit(credit(true))).toBe(true);
      const [, update] = transactionModel.updateOne.mock.calls.at(-1) as [
        unknown,
        { $set: Record<string, unknown> },
      ];
      expect(update.$set).toMatchObject({
        status: TransactionStatus.REVERSED,
        'meta.reversal_reference': 'CR-1',
        'meta.reversed_kobo': 485_000,
      });
      expect(ledger.release).toHaveBeenCalledTimes(1);
    });

    it('leaves a processing bill held while the refund is unconfirmed', async () => {
      vas.transaction.mockResolvedValue({ transactionStatus: 'pending' });
      transactionModel.findOne.mockReturnValue(lean(stored(TransactionStatus.PROCESSING)));

      expect(await service.onReversalCredit(credit(false))).toBe(false);
      expect(ledger.release).not.toHaveBeenCalled();
      expect(transactionModel.updateOne).not.toHaveBeenCalled();
    });

    const reversedCompleted = async (fee: 'cancelled' | 'collected') => {
      ledger.cancelOwedFee.mockResolvedValueOnce(fee);
      transactionModel.findOne
        .mockReturnValueOnce(
          lean(
            stored(TransactionStatus.COMPLETED, {
              bill_bridgepay_share_kobo: 500,
              fee_sweep_tracked: true,
            }),
          ),
        )
        .mockReturnValueOnce(lean(stored(TransactionStatus.REVERSED)));
      expect(await service.onReversalCredit(credit(true))).toBe(true);
      expect(ledger.cancelOwedFee).toHaveBeenCalledWith(expect.anything(), 500);
      expect(vas.transaction).not.toHaveBeenCalled();
      expect(ledger.release).not.toHaveBeenCalled();
      return transactionModel.updateOne.mock.calls.map(
        (c) =>
          c as [Record<string, unknown>, { $set: Record<string, unknown> }],
      );
    };

    it("reverses a completed bill; BridgePay's owed share is cancelled, not flagged", async () => {
      const calls = await reversedCompleted('cancelled');
      const flip = calls.find(
        ([f]) => f.status === TransactionStatus.COMPLETED,
      )!;
      expect(flip[1].$set.status).toBe(TransactionStatus.REVERSED);
      expect(
        calls.some(([, u]) => u.$set?.['meta.needs_review'] === true),
      ).toBe(false);
    });

    it('reverses a completed bill whose share was already collected: due back, flagged', async () => {
      const calls = await reversedCompleted('collected');
      expect(calls.at(-1)?.[1].$set).toMatchObject({
        'meta.fee_refund_due_kobo': 500,
        'meta.needs_review': true,
      });
    });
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
    // Only the list carries the amounts; ours is found by our reference.
    vas.transactions.mockResolvedValue([
      { externalReference: 'BPB-OTHER', transactionAmount: 500, debitedAmount: 400 },
      {
        externalReference: 'BPB-1',
        transactionStatus: 'successful',
        transactionAmount: 10000,
        debitedAmount: 9870,
        transactionFee: 0,
      },
    ]);

    await service.complete(bill(), { status: 'successful' });

    expect(vas.transactions).toHaveBeenCalled();
    const recorded = transactionModel.updateOne.mock.calls
      .map((c) => (c as [unknown, { $set: Record<string, unknown> }])[1].$set)
      .find((set) => 'meta.provider_commission_kobo' in set);
    expect(recorded).toMatchObject({
      'meta.provider_amounts': { transaction_amount: 10000, debited_amount: 9870, transaction_fee: 0 },
      // 1.3% of ₦5,000.
      'meta.provider_debited_kobo': 493_500,
      'meta.provider_commission_kobo': 6_500,
    });
    // Split off: no BridgePay share, no sweep; the ledger takes what left.
    expect(recorded).not.toHaveProperty('meta.fee_sweep_tracked');
    expect(ledger.capture).toHaveBeenCalledWith('BPB-1', { takenKobo: 493_500, owedKobo: 0 });
  });

  it('shares the actual commission when the split is on, and marks BridgePay\'s share for the fee sweep', async () => {
    settings.getSettingByKey.mockResolvedValue({
      value: { enabled: true, customer_share: 0.5, overrides: { 'airtime:mtn': 0.4 } },
    });
    vas.transactions.mockResolvedValue([{ externalReference: 'BPB-1', transactionAmount: 100, debitedAmount: 96.5 }]);

    // ₦100 MTN airtime; SafeHaven took ₦96.50, so the commission is ₦3.50.
    await service.complete(
      { ...bill(0, { bill_type: 'airtime', provider_identifier: 'MTN' }), amount: 10_000 },
      { status: 'successful' },
    );

    // Cashback ₦1.40 stays with the customer; BridgePay's ₦2.10 is owed.
    expect(ledger.capture).toHaveBeenCalledWith('BPB-1', { takenKobo: 9_650, owedKobo: 210 });
    const set = transactionModel.updateOne.mock.calls
      .map((c) => (c as [unknown, { $set: Record<string, unknown> }])[1].$set)
      .find((u) => 'meta.bill_cashback_kobo' in u);
    expect(set).toMatchObject({
      'meta.bill_cashback_kobo': 140,
      'meta.bill_bridgepay_share_kobo': 210,
      'meta.fee_sweep_tracked': true,
      // ₦100 less the ₦1.40 cashback.
      previous_balance: 100 + 9_860,
    });
    expect(JSON.stringify(notifications.enqueueNotification.mock.calls)).toContain('1.40 cashback');
    // Never shown to the customer as a fee.
    expect(Object.keys(set ?? {}).some((k) => k.startsWith('fee_kobo'))).toBe(false);
  });

  it('takes nothing for BridgePay when SafeHaven debited the full amount', async () => {
    settings.getSettingByKey.mockResolvedValue({ value: { enabled: true, customer_share: 0.5 } });
    vas.transactions.mockResolvedValue([{ externalReference: 'BPB-1', transactionAmount: 100, debitedAmount: 100 }]);

    await service.complete(bill(), { status: 'successful' });

    expect(ledger.capture).toHaveBeenCalledWith('BPB-1', { takenKobo: 500_000, owedKobo: 0 });
  });

  it("never fails a completed bill when SafeHaven's record can't be read", async () => {
    vas.transactions.mockRejectedValue(new Error('timeout'));

    await expect(service.complete(bill(), { status: 'successful' })).resolves.toBeUndefined();
    expect(ledger.capture).toHaveBeenCalled();
  });

  it("looks twice when SafeHaven's list doesn't have the payment yet, matching by SafeHaven's id too", async () => {
    settings.getSettingByKey.mockResolvedValue({ value: { enabled: true, customer_share: 0.5 } });
    vas.transactions
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ _id: 'sh-1', transactionAmount: 50, debitedAmount: 48.5 }]);

    // ₦50; SafeHaven took ₦48.50: ₦0.75 each.
    await service.complete({ ...bill(), amount: 5_000 }, { status: 'successful', id: 'sh-1' });

    expect(vas.transactions).toHaveBeenCalledTimes(2);
    expect(ledger.capture).toHaveBeenCalledWith('BPB-1', { takenKobo: 4_850, owedKobo: 75 });
  });

  it("records no cashback or share when SafeHaven's list never shows the amounts", async () => {
    settings.getSettingByKey.mockResolvedValue({ value: { enabled: true, customer_share: 0.5 } });
    // As the single-payment lookup answers: a record with no amounts.
    vas.transactions.mockResolvedValue([{ externalReference: 'BPB-1', amount: 50 }]);

    await service.complete(bill(), { status: 'successful' });

    expect(ledger.capture).toHaveBeenCalledWith('BPB-1', { takenKobo: 500_000, owedKobo: 0 });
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

describe('bill commission split', () => {
  it('reads the setting safely', () => {
    // Unreadable: off, so no money moves on a guess.
    expect(readSplit(null)).toEqual({
      enabled: false,
      customer_share: 0.5,
      overrides: {},
      expected_rates: {},
    });
    expect(
      readSplit({
        enabled: true,
        customer_share: 7,
        overrides: { 'Airtime:MTN': -1, bad: 'x' },
        expected_rates: { Airtime: 3, data: -1, cable: 99 },
      }),
    ).toEqual({
      enabled: true,
      customer_share: 1,
      overrides: { 'airtime:mtn': 0 },
      expected_rates: { airtime: 3, cable: 50 },
    });
  });

  it('uses the most specific share', () => {
    const split = readSplit({ customer_share: 0.5, overrides: { airtime: 0.3, 'airtime:mtn': 0.2 } });
    expect(customerShareFor(split, 'airtime', 'MTN')).toBe(0.2);
    expect(customerShareFor(split, 'airtime', 'GLO')).toBe(0.3);
    expect(customerShareFor(split, 'data', 'MTN')).toBe(0.5);
  });

  it('never gives away more than the commission', () => {
    expect(splitCommission(351, 0.5)).toEqual({ cashbackKobo: 175, bridgepayKobo: 176 });
    expect(splitCommission(0, 0.9)).toEqual({ cashbackKobo: 0, bridgepayKobo: 0 });
    expect(splitCommission(100, 1)).toEqual({ cashbackKobo: 100, bridgepayKobo: 0 });
  });

  it('follows the pricing sheet (15 Dec 2026)', () => {
    const sheet = splitFromSchedule(DEFAULT_SCHEDULE.bills);
    expect(sheet.enabled).toBe(true);
    const split = (type: string, faceKobo: number, commissionKobo: number) =>
      splitCommission(commissionKobo, customerShareFor(sheet, type, 'MTN'));
    // ₦50 of airtime, 3% (₦1.50): 1.5% back, 1.5% BridgePay.
    expect(split('airtime', 5_000, 150)).toEqual({ cashbackKobo: 75, bridgepayKobo: 75 });
    // ₦1,000 of data: ₦30 = ₦15 + ₦15.
    expect(split('data', 100_000, 3_000)).toEqual({ cashbackKobo: 1_500, bridgepayKobo: 1_500 });
    // ₦10,000 of cable TV, 1.5% (₦150): 0.7% (₦70) back, 0.8% (₦80) BridgePay.
    expect(split('cable', 1_000_000, 15_000)).toEqual({ cashbackKobo: 7_000, bridgepayKobo: 8_000 });
    // ₦10,000 of electricity at 1.3% (₦130): half each.
    expect(split('electricity', 1_000_000, 13_000)).toEqual({ cashbackKobo: 6_500, bridgepayKobo: 6_500 });
    // The confirm screen's estimate when SafeHaven publishes no terms.
    expect(expectedCommission(sheet, 'airtime', 5_000)).toBe(150);
    expect(expectedCommission(sheet, 'electricity', 1_000_000)).toBe(8_000);
  });

  it('tells the app the cashback percent, and spots the old placeholder setting', () => {
    const sheet = splitFromSchedule(DEFAULT_SCHEDULE.bills);
    // Airtime 3% × 1/2 = 1.5%; cable 1.5% × 7/15 = 0.7%.
    expect(cashbackPercent(sheet, 'airtime', 'MTN', null)).toBe(1.5);
    expect(cashbackPercent(sheet, 'cable', 'DSTV', null)).toBe(0.7);
    // SafeHaven's published rate wins over the sheet's.
    expect(cashbackPercent(sheet, 'airtime', 'MTN', { percentageAmount: 3.5 })).toBe(1.75);
    // Coming soon, or cashback off: none.
    expect(
      cashbackPercent(
        splitFromSchedule({ ...DEFAULT_SCHEDULE.bills, status: 'coming_soon' }),
        'airtime',
        'MTN',
        null,
      ),
    ).toBe(0);
    expect(cashbackPercent(readSplit({ enabled: false }), 'airtime', 'MTN', null)).toBe(0);

    // As MongoDB held it (Mongoose drops the empty overrides), and as shipped.
    expect(isPlaceholderSplit({ enabled: false, customer_share: 0.5 })).toBe(true);
    expect(isPlaceholderSplit({ enabled: false, customer_share: 0.5, overrides: {} })).toBe(true);
    expect(isPlaceholderSplit({ enabled: false, customer_share: 0.4 })).toBe(false);
    expect(isPlaceholderSplit({ enabled: false, customer_share: 0.5, overrides: { airtime: 0.3 } })).toBe(false);
    expect(isPlaceholderSplit(DEFAULT_BILL_COMMISSION_SPLIT)).toBe(false);
  });

  it("works out SafeHaven's commission terms", () => {
    expect(commissionFromTerms(10_000, { percentageAmount: 3.5 })).toBe(350);
    expect(commissionFromTerms(10_000, { percentageAmount: 1, flatAmount: 2 })).toBe(300);
    expect(commissionFromTerms(10_000, { percentageAmount: 3.5, maxCap: 2 })).toBe(200);
    expect(commissionFromTerms(10_000, { percentageAmount: 90 })).toBe(5_000);
    expect(commissionFromTerms(10_000, null)).toBe(0);
  });
});

describe('fee sweep amount', () => {
  it("sweeps a transfer's fee, or a bill's BridgePay commission share", () => {
    expect(sweepAmountKobo({ fee_kobo: { total_bridgepay: 1_075 } })).toBe(1_075);
    expect(sweepAmountKobo({ fee_kobo: { total_bridgepay: 0 }, meta: { bill_bridgepay_share_kobo: 210 } })).toBe(210);
    expect(sweepAmountKobo({})).toBe(0);
  });
});

