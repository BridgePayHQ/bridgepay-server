import { Test } from '@nestjs/testing';
import { getModelToken } from '@nestjs/mongoose';
import { ConfigService } from '@nestjs/config';
import { Types } from 'mongoose';
import { AuthException } from '@common/exceptions/auth.exception';
import { BaseException } from '@common/exceptions/base.exception';
import { ProviderException } from '@common/exceptions/provider.exception';
import { ErrorCodes } from '@common/exceptions/error-codes.enum';
import { SafeHavenService } from '@common/http/safehaven/safehaven.service';
import { SafeHavenAuditLogService } from '../../audit/safehaven-audit-log.service';
import { BadRequestException } from '@nestjs/common';
import { WithdrawalsService } from './withdrawals.service';
import { MerchantTransferLimitsService } from './merchant-transfer-limits.service';
import { MerchantRole } from '../schemas/merchant-user.schema';
import { MerchantNotificationsService } from './merchant-notifications.service';
import { MerchantsService } from './merchants.service';
import { Merchant, MerchantStatus } from '../schemas/merchant.schema';
import { Purpose } from '../schemas/purpose.schema';
import {
  Withdrawal,
  WithdrawalKind,
  WithdrawalQuote,
  WithdrawalStatus,
} from '../schemas/withdrawal.schema';
import { MerchantFeeSweepService } from './merchant-fee-sweep.service';
import { pricingStubProvider } from '../../pricing/pricing.testing';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { ReferralService } from '../../referral/services/referral.service';

const merchantId = new Types.ObjectId();
const purposeId = new Types.ObjectId();
const settlement = {
  bank_name: 'Guaranty Trust Bank',
  bank_code: '058',
  account_number: '0123456789',
  account_name: 'GRACE CHAPEL LAGOS',
  verified: true,
};

function activeMerchant(overrides: Record<string, unknown> = {}) {
  return {
    _id: merchantId,
    status: MerchantStatus.ACTIVE,
    settlement_account: settlement,
    account_number: '9978777577',
    ...overrides,
  };
}

/** A document stub whose save() resolves to itself. */
function doc<T extends Record<string, unknown>>(fields: T) {
  const d = { ...fields, save: jest.fn() };
  d.save.mockImplementation(() => Promise.resolve(d));
  return d;
}

describe('WithdrawalsService', () => {
  const withdrawalModel = {
    findOne: jest.fn(),
    create: jest.fn(),
    find: jest.fn(),
    // Every settle is an atomic status claim; the unit stubs always win it.
    updateOne: jest.fn().mockResolvedValue({ modifiedCount: 1 }),
  };
  const quoteModel = {
    findOne: jest.fn(),
    create: jest.fn(),
    findOneAndUpdate: jest.fn(),
  };
  const purposeModel = {
    findOne: jest.fn(),
    findById: jest.fn(),
    updateOne: jest.fn(),
    findOneAndUpdate: jest.fn(() => ({
      select: () => ({
        lean: () => Promise.resolve({ status: 'active' }),
      }),
    })),
    find: jest.fn(),
  };
  // The payout lock: always free here.
  const merchantModel = {
    findOneAndUpdate: jest.fn().mockResolvedValue({}),
    updateOne: jest.fn().mockResolvedValue({}),
  };
  const config: Record<string, string | undefined> = {
    SAFEHAVEN_MOCK_ENABLED: 'true',
  };
  const configService = { get: jest.fn((key: string) => config[key]) };
  const merchantsService = { getContext: jest.fn(), verifyPasscode: jest.fn() };
  const transferLimits = {
    get: jest.fn(),
    assertWithin: jest.fn(),
    // The organisation's account tier (its KYC level at SafeHaven).
    kycLevel: jest.fn().mockResolvedValue(1),
  };
  const transfers = { nameEnquiry: jest.fn(), transfer: jest.fn() };
  const safeHavenService = { transfers: () => transfers };
  const audit = { log: jest.fn() };
  let service: WithdrawalsService;

  beforeEach(async () => {
    jest.clearAllMocks();
    config.SAFEHAVEN_MOCK_ENABLED = 'true';
    merchantsService.getContext.mockResolvedValue({
      staff: { _id: new Types.ObjectId(), role: MerchantRole.TREASURER },
      merchant: activeMerchant(),
    });
    merchantsService.verifyPasscode.mockResolvedValue(undefined);
    purposeModel.findOne.mockResolvedValue({
      _id: purposeId,
      name: 'General',
      icon: 'chart',
      color: 'purple',
      balance_kobo: 637250,
    });
    purposeModel.updateOne.mockResolvedValue({ modifiedCount: 1 });
    withdrawalModel.findOne.mockReturnValue({
      lean: jest.fn().mockResolvedValue(null),
    });
    // Like the real guarded write: an unused, unexpired quote, once.
    quoteModel.findOneAndUpdate.mockImplementation(async () => {
      const last = quoteModel.findOne.mock.results.at(-1)?.value as
        Promise<{ used?: boolean; expires_at?: Date } | null> | undefined;
      const quote = last ? await last : null;
      if (!quote || quote.used) return null;
      if (quote.expires_at && quote.expires_at <= new Date()) return null;
      quote.used = true;
      return quote;
    });
    quoteModel.create.mockImplementation((fields: Record<string, unknown>) =>
      Promise.resolve({ ...fields, _id: new Types.ObjectId() }),
    );
    withdrawalModel.create.mockImplementation(
      (fields: Record<string, unknown>) =>
        Promise.resolve(
          doc({ ...fields, _id: new Types.ObjectId(), created_at: new Date() }),
        ),
    );

    const notifications = { notify: jest.fn() };
    const moduleRef = await Test.createTestingModule({
      providers: [
        { provide: EventEmitter2, useValue: { emit: jest.fn() } },
        {
          provide: ReferralService,
          useValue: { setupMerchantReferral: jest.fn().mockResolvedValue(undefined) },
        },
        pricingStubProvider,
        WithdrawalsService,
        { provide: getModelToken(Withdrawal.name), useValue: withdrawalModel },
        { provide: getModelToken(WithdrawalQuote.name), useValue: quoteModel },
        { provide: getModelToken(Purpose.name), useValue: purposeModel },
        { provide: getModelToken(Merchant.name), useValue: merchantModel },
        { provide: ConfigService, useValue: configService },
        { provide: MerchantsService, useValue: merchantsService },
        { provide: SafeHavenService, useValue: safeHavenService },
        { provide: SafeHavenAuditLogService, useValue: audit },
        { provide: MerchantNotificationsService, useValue: notifications },
        { provide: MerchantTransferLimitsService, useValue: transferLimits },
        {
          provide: MerchantFeeSweepService,
          useValue: { sweepAfterTransfer: jest.fn().mockResolvedValue(undefined) },
        },
      ],
    }).compile();
    service = moduleRef.get(WithdrawalsService);
  });

  describe('blockerFor', () => {
    it('pauses transfers and withdrawals while the organisation is under review', () => {
      const held = {
        status: MerchantStatus.UNDER_REVIEW,
        account_number: '0123456789',
        settlement_account: { verified: true },
      } as never;
      for (const kind of [WithdrawalKind.TRANSFER, WithdrawalKind.SETTLEMENT]) {
        expect(service.blockerFor(held, kind)).toContain(
          'paused while BridgePay reviews',
        );
      }
    });
  });

  describe('quote', () => {
    const input = { purpose_id: purposeId.toString(), amount_kobo: 100000 };

    it('is refused for an approver, who can only review', async () => {
      merchantsService.getContext.mockResolvedValue({
        staff: { _id: new Types.ObjectId(), role: MerchantRole.APPROVER },
        merchant: activeMerchant(),
      });
      await expect(service.quote('staff', input)).rejects.toMatchObject({
        errorCode: ErrorCodes.INSUFFICIENT_PERMISSIONS,
      });
      expect(quoteModel.create).not.toHaveBeenCalled();
    });

    it('is refused while the organisation is pending approval', async () => {
      merchantsService.getContext.mockResolvedValue({
        staff: { _id: new Types.ObjectId(), role: MerchantRole.TREASURER },
        merchant: activeMerchant({ status: MerchantStatus.PENDING_APPROVAL }),
      });
      await expect(service.quote('staff', input)).rejects.toBeInstanceOf(
        AuthException,
      );
    });

    it('is refused without a verified settlement account', async () => {
      merchantsService.getContext.mockResolvedValue({
        staff: { _id: new Types.ObjectId(), role: MerchantRole.TREASURER },
        merchant: activeMerchant({
          settlement_account: { ...settlement, verified: false },
        }),
      });
      await expect(service.quote('staff', input)).rejects.toBeInstanceOf(
        AuthException,
      );
    });

    it('prices the payout as an interbank transfer at the account tier and masks the beneficiary', async () => {
      const quote = await service.quote('staff', input);
      // Tier 1, ₦1,000: ₦10 bank fee + ₦0.75 VAT + ₦5 BridgePay fee.
      expect(quote.fee_kobo).toBe(1575);
      expect(quote.total_debit_kobo).toBe(101575);
      // Below ₦10,000: no stamp duty expected.
      expect(quote.stamp_duty_kobo).toBe(0);
      const [saved] = quoteModel.create.mock.calls[0] as [
        { fee_breakdown: Record<string, unknown> },
      ];
      expect(saved.fee_breakdown).toMatchObject({
        tier: 'tier_1',
        bank_fee_kobo: 1000,
        vat_kobo: 75,
        bridgepay_fee_kobo: 500,
      });
      expect(quote.beneficiary).toEqual({
        bank_name: 'Guaranty Trust Bank',
        account_name: 'GRACE CHAPEL LAGOS',
        account_last4: '6789',
        verified: true,
      });
    });

    it('shows the stamp duty SafeHaven is expected to take, outside the fee', async () => {
      purposeModel.findOne.mockResolvedValue({
        _id: purposeId,
        name: 'General',
        balance_kobo: 5_000_000,
      });
      const quote = await service.quote('staff', {
        ...input,
        amount_kobo: 1_000_000,
      });
      expect(quote.stamp_duty_kobo).toBe(5_000);
      expect(quote.total_debit_kobo).toBe(1_000_000 + quote.fee_kobo);
    });

    it('counts the fee when checking the available balance', async () => {
      purposeModel.findOne.mockResolvedValue({
        _id: purposeId,
        name: 'General',
        balance_kobo: 101000,
      });
      await expect(service.quote('staff', input)).rejects.toMatchObject({
        errorCode: ErrorCodes.INSUFFICIENT_FUNDS,
      });
    });

    it('enforces the ₦50 minimum', async () => {
      await expect(
        service.quote('staff', { ...input, amount_kobo: 4_999 }),
      ).rejects.toBeInstanceOf(BaseException);
    });
  });

  describe('create', () => {
    const dto = { quote_id: new Types.ObjectId().toString(), pin: '1234' };
    const freshQuote = () =>
      doc({
        _id: new Types.ObjectId(),
        merchant_id: merchantId.toString(),
        purpose_id: purposeId.toString(),
        amount_kobo: 100000,
        fee_kobo: 1500,
        total_debit_kobo: 101500,
        beneficiary: settlement,
        name_enquiry_reference: null,
        used: false,
        expires_at: new Date(Date.now() + 60_000),
      });

    it('returns the original withdrawal for a repeated idempotency key', async () => {
      const existing = {
        _id: new Types.ObjectId(),
        purpose_id: purposeId.toString(),
        amount_kobo: 100000,
        fee_kobo: 1500,
        status: WithdrawalStatus.COMPLETED,
        reference: 'BPW-EXISTING',
        beneficiary: {
          bank_name: 'GTBank',
          bank_code: '000013',
          account_number: '0123456789',
          account_name: 'GRACE CHAPEL LAGOS',
        },
        created_at: new Date(),
      };
      withdrawalModel.findOne.mockReturnValue({
        lean: jest.fn().mockResolvedValue(existing),
      });
      purposeModel.findById.mockReturnValue({
        lean: jest.fn().mockResolvedValue({ name: 'General' }),
      });

      const result = await service.create('staff', dto, 'idem-1');
      expect(result.reference).toBe('BPW-EXISTING');
      expect(result.status).toBe('completed');
      expect(merchantsService.verifyPasscode).not.toHaveBeenCalled();
      expect(withdrawalModel.create).not.toHaveBeenCalled();
    });

    it('refuses a used or expired quote', async () => {
      quoteModel.findOne.mockResolvedValue(
        doc({ ...freshQuote(), used: true }),
      );
      await expect(service.create('staff', dto, 'idem-2')).rejects.toThrow(
        'already been used',
      );

      quoteModel.findOne.mockResolvedValue(
        doc({ ...freshQuote(), expires_at: new Date(Date.now() - 1) }),
      );
      await expect(service.create('staff', dto, 'idem-3')).rejects.toThrow(
        'expired',
      );
    });

    it('never overdraws: a lost balance guard fails the record and sends nothing', async () => {
      quoteModel.findOne.mockResolvedValue(freshQuote());
      purposeModel.updateOne.mockResolvedValue({ modifiedCount: 0 });
      await expect(
        service.create('staff', dto, 'idem-4'),
      ).rejects.toMatchObject({
        errorCode: ErrorCodes.INSUFFICIENT_FUNDS,
      });
      // The record is written first (so a crash can never lose money), then
      // marked failed when the debit is refused; no transfer is attempted.
      const created = (await withdrawalModel.create.mock.results[0].value) as {
        status: string;
        failure_reason: string | null;
        debited_at: Date | null;
      };
      expect(created.status).toBe(WithdrawalStatus.FAILED);
      expect(created.failure_reason).toMatch(/Insufficient balance/);
      expect(created.debited_at ?? null).toBeNull();
      expect(transfers.transfer).not.toHaveBeenCalled();
    });

    it('debits amount + fee, marks the quote used and completes in mock mode', async () => {
      const quote = freshQuote();
      quoteModel.findOne.mockResolvedValue(quote);

      const result = await service.create('staff', dto, 'idem-5');
      expect(merchantsService.verifyPasscode).toHaveBeenCalledWith(
        'staff',
        '1234',
      );
      expect(purposeModel.updateOne).toHaveBeenCalledWith(
        { _id: purposeId, balance_kobo: { $gte: 101500 } },
        { $inc: { balance_kobo: -101500 } },
      );
      expect(quote.used).toBe(true);
      expect(result.status).toBe('completed');
      expect(result.reference).toMatch(/^BPW-/);
    });

    it('keeps SafeHaven’s actual charges from its answer for the receipt', async () => {
      config.SAFEHAVEN_MOCK_ENABLED = 'false';
      quoteModel.findOne.mockResolvedValue(freshQuote());
      transfers.nameEnquiry.mockResolvedValue({
        sessionId: 'sess',
        accountName: 'GRACE CHAPEL LAGOS',
      });
      transfers.transfer.mockResolvedValue({
        status: 'Completed',
        sessionId: 'sess-out',
        reference: 'SH-1',
        fees: 10,
        vat: 0.75,
        stampDuty: 50,
      });

      const result = await service.create('staff', dto, 'idem-charges');

      expect(result.status).toBe('completed');
      expect(result.safehaven_charges).toEqual({
        fee_kobo: 1_000,
        vat_kobo: 75,
        stamp_duty_kobo: 5_000,
      });
    });

    it('refunds the purpose and fails the withdrawal when the bank refuses the transfer', async () => {
      config.SAFEHAVEN_MOCK_ENABLED = 'false';
      quoteModel.findOne.mockResolvedValue(freshQuote());
      transfers.nameEnquiry.mockResolvedValue({
        sessionId: 'sess',
        accountName: 'GRACE CHAPEL LAGOS',
      });
      // What the SafeHaven client throws for an explicit refusal.
      transfers.transfer.mockRejectedValue(
        new BadRequestException('Invalid Account'),
      );

      await expect(
        service.create('staff', dto, 'idem-6'),
      ).rejects.toBeInstanceOf(ProviderException);
      const created = (await withdrawalModel.create.mock.results[0].value) as {
        status: string;
      };
      expect(created.status).toBe(WithdrawalStatus.FAILED);
      expect(purposeModel.findOneAndUpdate).toHaveBeenLastCalledWith(
        { _id: purposeId.toString() },
        { $inc: { balance_kobo: 101500 } },
        { new: true },
      );
      expect(audit.log).toHaveBeenCalledWith(
        expect.objectContaining({ outcome: 'failed' }),
      );
    });
  });

  describe('applyProviderStatus', () => {
    it('saves the charges a status query reports when it completes a payout', async () => {
      const withdrawal = doc({
        _id: new Types.ObjectId(),
        merchant_id: merchantId.toString(),
        amount_kobo: 100000,
        beneficiary: { bank_name: 'GTBank', account_number: '0123456789' },
        reference: 'BPW-Q',
        purpose_id: purposeId.toString(),
        status: WithdrawalStatus.PROCESSING,
        total_debit_kobo: 101500,
        safehaven_charges: null,
      });

      await service.applyProviderStatus(
        withdrawal as unknown as Parameters<typeof service.applyProviderStatus>[0],
        'Completed',
        'status query',
        {
        status: 'Completed',
        fees: 10,
        vat: 0.75,
        stampDuty: 0,
        },
      );

      expect(withdrawalModel.updateOne).toHaveBeenCalledWith(
        { _id: withdrawal._id },
        {
          $set: {
            safehaven_charges: { fee_kobo: 1_000, vat_kobo: 75, stamp_duty_kobo: 0 },
          },
        },
      );
      expect(withdrawal.status).toBe(WithdrawalStatus.COMPLETED);
    });
  });

  describe('applyTransferWebhook', () => {
    it('completes a processing payout once and ignores later events', async () => {
      const withdrawal = doc({
        _id: new Types.ObjectId(),
        merchant_id: merchantId.toString(),
        amount_kobo: 100000,
        beneficiary: { bank_name: 'GTBank', account_number: '0123456789' },
        reference: 'BPW-1',
        purpose_id: purposeId.toString(),
        status: WithdrawalStatus.PROCESSING,
        total_debit_kobo: 101500,
        completed_at: null,
      });
      withdrawalModel.findOne.mockResolvedValue(withdrawal);

      await service.applyTransferWebhook('BPW-1', 'Completed');
      expect(withdrawal.status).toBe(WithdrawalStatus.COMPLETED);
      // Settled through one atomic status claim, not a document save.
      expect(withdrawalModel.updateOne).toHaveBeenCalledTimes(1);
      const [filter, update] = withdrawalModel.updateOne.mock.calls[0] as [
        { _id: Types.ObjectId },
        { $set: { status: WithdrawalStatus } },
      ];
      expect(filter._id).toBe(withdrawal._id);
      expect(update.$set.status).toBe(WithdrawalStatus.COMPLETED);

      await service.applyTransferWebhook('BPW-1', 'Failed');
      expect(withdrawal.status).toBe(WithdrawalStatus.COMPLETED);
      expect(withdrawalModel.updateOne).toHaveBeenCalledTimes(1);
      expect(purposeModel.updateOne).not.toHaveBeenCalled();
    });

    it('refunds the purpose when the payout fails downstream', async () => {
      const withdrawal = doc({
        _id: new Types.ObjectId(),
        merchant_id: merchantId.toString(),
        amount_kobo: 100000,
        beneficiary: { bank_name: 'GTBank', account_number: '0123456789' },
        reference: 'BPW-2',
        purpose_id: purposeId.toString(),
        status: WithdrawalStatus.PROCESSING,
        total_debit_kobo: 101500,
        failure_reason: null,
      });
      withdrawalModel.findOne.mockResolvedValue(withdrawal);

      await service.applyTransferWebhook('BPW-2', 'reversed');
      expect(withdrawal.status).toBe(WithdrawalStatus.FAILED);
      expect(purposeModel.findOneAndUpdate).toHaveBeenCalledWith(
        { _id: purposeId.toString() },
        { $inc: { balance_kobo: 101500 } },
        { new: true },
      );
    });
  });
});
