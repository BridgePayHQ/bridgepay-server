/**
 * Referral commissions leave BridgePay's revenue account, so:
 *  - one transfer is paid for at most once, however calls overlap;
 *  - a refusal leaves nothing behind, no answer leaves a record that blocks
 *    a second payment;
 *  - nothing is paid until the transfer's fee has been collected;
 *  - payment assistance (a completed payment request) earns it too.
 */
import { DEFAULT_SCHEDULE } from '../pricing/pricing-schedule';
import { BadRequestException } from '@nestjs/common';
import { ProviderException } from '@common/exceptions/provider.exception';
import { CommissionService } from './services/commission.service';
import { ReferralListener } from './listeners/referral.listener';
import {
  ReferralStatus,
  ReferrerTier,
  type ReferralDocument,
} from './schemas/referral.schema';
import { CommissionPayoutStatus } from './schemas/referral-earning.schema';
import { TierLevel } from '../master/kyc/schemas/tier.schema';
import { TransactionType } from '../transactions/schemas/transaction.schema';
import { PaymentRequestStatus } from '../payment-requests/schemas/payment-request.schema';

type Args = ConstructorParameters<typeof CommissionService>;

describe('referral commission payout', () => {
  const earnings = new Map<string, { _id: string; payout_status?: string }>();
  const earningModel = {
    create: jest.fn(
      (doc: { transaction_id: string; payout_status: string }) => {
        if (earnings.has(doc.transaction_id)) {
          return Promise.reject(
            Object.assign(new Error('duplicate'), { code: 11000 }),
          );
        }
        const saved = { _id: doc.transaction_id, ...doc };
        earnings.set(doc.transaction_id, saved);
        return Promise.resolve(saved);
      },
    ),
    deleteOne: jest.fn(({ _id }: { _id: string }) => {
      earnings.delete(_id);
      return Promise.resolve({});
    }),
    updateOne: jest.fn(
      (
        { _id }: { _id: string },
        { $set }: { $set: { payout_status: string } },
      ) => {
        earnings.get(_id)!.payout_status = $set.payout_status;
        return Promise.resolve({});
      },
    ),
  };
  const lean = (value: unknown) => ({ lean: () => Promise.resolve(value) });
  const accountModel = {
    findOne: jest.fn(() => lean({ account_number: '0111111111' })),
  };
  // The referee: Tier 2, so their interbank transfers earn a commission.
  let refereeTier = TierLevel.TIER_2;
  let txType = TransactionType.BANK_TRANSFER;
  const userModel = {
    findById: jest.fn(() => ({
      select: () =>
        lean({ firstname: 'Ada', lastname: 'Obi', tier: refereeTier }),
    })),
  };
  const transactionModel = {
    create: jest.fn(),
    findById: jest.fn(() => ({ select: () => lean({ type: txType }) })),
  };
  const referralModel = { findByIdAndUpdate: jest.fn() };
  const walletService = { incrementTotalCommissionEarned: jest.fn() };
  const ledger = { creditReceived: jest.fn() };
  const transfers = { nameEnquiry: jest.fn(), transfer: jest.fn() };
  const config = {
    get: jest.fn((key: string) =>
      key === 'SAFEHAVEN_REVENUE_ACCOUNT'
        ? '0100000001'
        : key === 'SAFEHAVEN_PR_REVENUE_ACCOUNT'
          ? '0100000002'
          : undefined,
    ),
  };
  // A payment request by the referee (payment assistance).
  let prDoc: { user_id: string; status: string } | null = {
    user_id: 'referee',
    status: PaymentRequestStatus.COMPLETED,
  };
  const paymentRequestModel = {
    findById: jest.fn(() => ({ select: () => lean(prDoc) })),
  };
  const notifications = { emitBalanceUpdate: jest.fn() };

  const service = new CommissionService(
    referralModel as unknown as Args[0],
    earningModel as unknown as Args[1],
    accountModel as unknown as Args[2],
    transactionModel as unknown as Args[3],
    userModel as unknown as Args[4],
    walletService as unknown as Args[5],
    ledger as unknown as Args[6],
    { transfers: () => transfers } as unknown as Args[7],
    config as unknown as Args[8],
    notifications as unknown as Args[9],
    {} as unknown as Args[10], // merchant model (a business referrer)
    {} as unknown as Args[11], // withdrawal model (a business referee)
    paymentRequestModel as unknown as Args[12],
  );

  const referral = {
    _id: 'ref-1',
    referrer_id: 'referrer',
    referee_id: 'referee',
    referrer_tier: ReferrerTier.INDIVIDUAL,
    status: ReferralStatus.ACTIVE,
    activated_at: new Date(Date.now() - 1_000),
    step_down_at: new Date(Date.now() + 1e10),
    expires_at: new Date(Date.now() + 2e10),
  } as unknown as ReferralDocument;

  // A ₦10 fee: 10% is ₦1.
  const pay = (transactionId = 'tx-1') =>
    service.processTransactionCommission(referral, transactionId, 10, 500_000);

  beforeEach(() => {
    jest.clearAllMocks();
    earnings.clear();
    refereeTier = TierLevel.TIER_2;
    txType = TransactionType.BANK_TRANSFER;
    prDoc = { user_id: 'referee', status: PaymentRequestStatus.COMPLETED };
    transfers.nameEnquiry.mockResolvedValue({
      sessionId: 'sess',
      accountName: 'ADA OBI',
    });
    transfers.transfer.mockResolvedValue({ status: 'Completed' });
    ledger.creditReceived.mockResolvedValue({ balance: 100 });
  });

  it('pays 10% of the fee from the revenue account and marks the earning paid', async () => {
    await pay();

    expect(transfers.transfer).toHaveBeenCalledTimes(1);
    expect(transfers.transfer).toHaveBeenCalledWith(
      expect.objectContaining({
        debitAccountNumber: '0100000001',
        beneficiaryAccountNumber: '0111111111',
        amount: 1,
        paymentReference: 'BPT-COM-tx-1',
      }),
    );
    expect(earnings.get('tx-1')!.payout_status).toBe(
      CommissionPayoutStatus.PAID,
    );
  });

  it('pays nothing while the referred user is Tier 1', async () => {
    refereeTier = TierLevel.TIER_1;
    await pay();
    expect(transfers.transfer).not.toHaveBeenCalled();
    expect(earnings.size).toBe(0);
  });

  it('pays only on interbank transfers, not book transfers, gifts or bills', async () => {
    txType = TransactionType.BOOK_TRANSFER;
    await pay();
    expect(transfers.transfer).not.toHaveBeenCalled();
  });

  it('pays one transfer once, even when two calls overlap', async () => {
    await Promise.all([pay(), pay(), pay()]);
    await pay();

    expect(transfers.transfer).toHaveBeenCalledTimes(1);
  });

  it('a refusal moves no money and leaves no earning', async () => {
    transfers.transfer.mockRejectedValue(
      new BadRequestException('Insufficient funds.'),
    );

    await pay();

    expect(earnings.has('tx-1')).toBe(false);
    expect(ledger.creditReceived).not.toHaveBeenCalled();
  });

  it('no definite answer keeps the claim, so it can never be paid a second time', async () => {
    transfers.transfer.mockRejectedValue(new ProviderException('Timeout'));

    await pay();
    expect(earnings.get('tx-1')!.payout_status).toBe(
      CommissionPayoutStatus.UNCONFIRMED,
    );
    expect(ledger.creditReceived).not.toHaveBeenCalled();

    transfers.transfer.mockResolvedValue({ status: 'Completed' });
    await pay();
    expect(transfers.transfer).toHaveBeenCalledTimes(1);
  });

  describe('payment assistance', () => {
    const PR_ID = '507f1f77bcf86cd799439011';
    // A ₦20 service fee: 10% is ₦2.
    const payPr = () =>
      service.processTransactionCommission(
        referral,
        PR_ID,
        20,
        1_000_000,
        'payment_request',
      );

    it('pays 10% of the service fee from the payment-request revenue account', async () => {
      await payPr();

      expect(transfers.transfer).toHaveBeenCalledWith(
        expect.objectContaining({
          debitAccountNumber: '0100000002',
          beneficiaryAccountNumber: '0111111111',
          amount: 2,
          paymentReference: `BPT-COM-${PR_ID}`,
        }),
      );
      expect(earningModel.create).toHaveBeenCalledWith(
        expect.objectContaining({ source: 'payment_request', transaction_id: PR_ID }),
      );
    });

    it('pays nothing for a Tier 1 customer', async () => {
      refereeTier = TierLevel.TIER_1;
      await payPr();
      expect(transfers.transfer).not.toHaveBeenCalled();
    });

    it('pays nothing until the request is completed, or for someone else\'s request', async () => {
      prDoc = { user_id: 'referee', status: PaymentRequestStatus.DISPUTED };
      await payPr();
      prDoc = { user_id: 'someone-else', status: PaymentRequestStatus.COMPLETED };
      await payPr();
      expect(transfers.transfer).not.toHaveBeenCalled();
    });

    it('pays one request once', async () => {
      await Promise.all([payPr(), payPr()]);
      await payPr();
      expect(transfers.transfer).toHaveBeenCalledTimes(1);
    });
  });

  describe('when it is paid', () => {
    const commission = { processTransactionCommission: jest.fn() };
    const found = {
      status: ReferralStatus.ACTIVE,
      step_down_at: new Date(Date.now() + 1e10),
      expires_at: new Date(Date.now() + 2e10),
      save: jest.fn(),
    };
    type ListenerArgs = ConstructorParameters<typeof ReferralListener>;
    const listener = new ReferralListener(
      {
        findOne: jest.fn(() => Promise.resolve(found)),
      } as unknown as ListenerArgs[0],
      {} as ListenerArgs[1],
      commission as unknown as ListenerArgs[2],
      { current: () => ({ version: 1, schedule: DEFAULT_SCHEDULE }) } as unknown as ListenerArgs[3],
    );
    const payload = {
      user_id: 'referee',
      transaction_id: 'tx-9',
      bridgepay_fee_naira: 10,
      amount_kobo: 500_000,
    };

    it('not when the transfer completes, only once its fee is collected', async () => {
      await listener.handleTransactionCompleted(payload);
      expect(commission.processTransactionCommission).not.toHaveBeenCalled();

      await listener.handleFeeCollected(payload);
      expect(commission.processTransactionCommission).toHaveBeenCalledWith(
        found,
        'tx-9',
        10,
        500_000,
        'transfer',
      );
    });

    it('on payment assistance, as soon as the request is completed', async () => {
      await listener.handlePaymentRequestCompleted({
        ...payload,
        transaction_id: 'pr-1',
        bridgepay_fee_naira: 20,
      });
      expect(commission.processTransactionCommission).toHaveBeenCalledWith(
        found,
        'pr-1',
        20,
        500_000,
        'payment_request',
      );
    });
  });
});
