import { Test } from '@nestjs/testing';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { ConfigService } from '@nestjs/config';
import { getModelToken } from '@nestjs/mongoose';
import { NotFoundException } from '@nestjs/common';
import { Types } from 'mongoose';
import * as bcrypt from 'bcrypt';
import { BadRequestException } from '@nestjs/common';
import { SafeHavenService } from '@common/http/safehaven/safehaven.service';
import { SafeHavenAuditLogService } from '../../audit/safehaven-audit-log.service';
import { Account } from '../../auth/schemas/account.schema';
import { TierService } from '../../master/kyc/services/tier.service';
import { NotificationService } from '../../notifications/notification.service';
import { Transaction } from '../../transactions/schemas/transaction.schema';
import { User } from '../../users/schemas/user.schema';
import { WalletLedgerService } from '../../wallets/services/wallet-ledger.service';
import { DonationsService } from '../../merchants/services/donations.service';
import {
  Merchant,
  MerchantStatus,
  OrganisationType,
} from '../../merchants/schemas/merchant.schema';
import { Purpose } from '../../merchants/schemas/purpose.schema';
import { TransactionStatus } from '@common/schemas/status.schema';
import { GivingService } from './giving.service';
import { SavingsLedgerService } from '../../savings/services/savings-ledger.service';
import { pricingStubProvider } from '../../pricing/pricing.testing';

const organisationId = new Types.ObjectId();

function organisation(overrides: Record<string, unknown> = {}) {
  return {
    _id: organisationId,
    name: 'Grace Chapel Lagos',
    type: OrganisationType.NON_PROFIT,
    type_detail: 'Church',
    status: MerchantStatus.ACTIVE,
    account_number: '9978777577',
    logo_url: null,
    address: { city: 'Ikeja', state: 'Lagos' },
    ...overrides,
  };
}

describe('GivingService: who donors can find and give to', () => {
  const merchantModel = { paginate: jest.fn(), findById: jest.fn() };
  const purposeModel = { find: jest.fn(), findOne: jest.fn() };
  const transactionModel = {
    findOne: jest.fn(),
    create: jest.fn(),
    updateOne: jest.fn(),
  };
  const userModel = {
    findById: jest.fn(),
    // The PIN attempt counter.
    findOneAndUpdate: jest.fn(() => ({
      lean: jest.fn().mockResolvedValue({ transaction_pin_attempts: 1 }),
    })),
    updateOne: jest.fn(),
  };
  /** The wallet ledger: live sync + guarded hold, then capture or release. */
  const ledger = { reserve: jest.fn(), release: jest.fn(), capture: jest.fn() };
  const accountModel = { findOne: jest.fn() };
  const tierService = {
    checkTransactionLimit: jest.fn(),
    checkDailyVolume: jest.fn(),
  };
  const bank = { nameEnquiry: jest.fn(), transfer: jest.fn() };
  const donationsService = { record: jest.fn() };
  let service: GivingService;

  const notificationService = { enqueueNotification: jest.fn() };

  beforeEach(async () => {
    jest.clearAllMocks();
    merchantModel.paginate.mockResolvedValue({ docs: [], totalDocs: 0 });
    transactionModel.findOne.mockReturnValue({
      lean: jest.fn().mockResolvedValue(null),
    });
    userModel.findById.mockReturnValue({
      select: jest.fn().mockResolvedValue({ transaction_pin: 'hash' }),
    });
    const moduleRef = await Test.createTestingModule({
      providers: [
        pricingStubProvider,
        GivingService,
        { provide: EventEmitter2, useValue: { emit: jest.fn() } },
        { provide: getModelToken(User.name), useValue: userModel },
        { provide: getModelToken(Account.name), useValue: accountModel },
        {
          provide: getModelToken(Transaction.name),
          useValue: transactionModel,
        },
        { provide: getModelToken(Merchant.name), useValue: merchantModel },
        { provide: getModelToken(Purpose.name), useValue: purposeModel },
        { provide: ConfigService, useValue: { get: jest.fn() } },
        { provide: WalletLedgerService, useValue: ledger },
        { provide: TierService, useValue: tierService },
        { provide: SafeHavenService, useValue: { transfers: () => bank } },
        { provide: SafeHavenAuditLogService, useValue: { log: jest.fn() } },
        { provide: NotificationService, useValue: notificationService },
        { provide: DonationsService, useValue: donationsService },
        {
          provide: SavingsLedgerService,
          useValue: { insufficientFunds: jest.fn().mockResolvedValue(new Error('INSUFFICIENT_FUNDS')) },
        },
      ],
    }).compile();
    service = moduleRef.get(GivingService);
  });

  it('searches approved non-profits only, so a business is never listed', async () => {
    await service.searchOrganisations({ search: 'retail', page: 1, limit: 20 });

    expect(merchantModel.paginate).toHaveBeenCalledWith(
      expect.objectContaining({
        status: MerchantStatus.ACTIVE,
        type: OrganisationType.NON_PROFIT,
      }),
      expect.anything(),
    );
  });

  it('shows a non-profit with the label donors read', async () => {
    merchantModel.findById.mockResolvedValue(organisation());
    purposeModel.find.mockReturnValue({
      sort: () => ({ lean: () => Promise.resolve([]) }),
    });

    const view = await service.getOrganisation(organisationId.toString());

    expect(view).toMatchObject({
      name: 'Grace Chapel Lagos',
      type_label: 'Church',
    });
  });

  it('answers "not found" for a business opened by its id', async () => {
    merchantModel.findById.mockResolvedValue(
      organisation({ type: OrganisationType.BUSINESS, type_detail: 'Retail' }),
    );

    await expect(
      service.getOrganisation(organisationId.toString()),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(purposeModel.find).not.toHaveBeenCalled();
  });

  it('refuses a gift to a business before any money moves', async () => {
    merchantModel.findById.mockResolvedValue(
      organisation({ type: OrganisationType.BUSINESS, type_detail: 'Retail' }),
    );

    await expect(
      service.give(
        new Types.ObjectId().toString(),
        {
          organisation_id: organisationId.toString(),
          purpose_id: new Types.ObjectId().toString(),
          amount_kobo: 500_000,
          pin: '1234',
        },
        'idem-12345678',
      ),
    ).rejects.toBeInstanceOf(NotFoundException);

    expect(ledger.reserve).not.toHaveBeenCalled();
    expect(transactionModel.create).not.toHaveBeenCalled();
  });

  describe('when the bank call fails after the donor’s money was held', () => {
    const userId = new Types.ObjectId().toString();
    const purposeId = new Types.ObjectId();
    const txId = new Types.ObjectId();
    const gift = {
      organisation_id: organisationId.toString(),
      purpose_id: purposeId.toString(),
      amount_kobo: 500_000,
      pin: '1234',
    };
    const give = () => service.give(userId, gift, 'idem-12345678');
    const statusWrites = () =>
      transactionModel.updateOne.mock.calls
        .map(([, update]) => (update as { $set?: { status?: string } }).$set)
        .filter((set) => set?.status);

    beforeEach(async () => {
      userModel.findById.mockReturnValue({
        select: jest.fn().mockResolvedValue({
          transaction_pin: await bcrypt.hash('1234', 4),
          tier: 1,
          firstname: 'Ada',
          lastname: 'Obi',
          email: 'ada@example.com',
        }),
      });
      merchantModel.findById.mockResolvedValue(organisation());
      purposeModel.findOne.mockResolvedValue({
        _id: purposeId,
        name: 'General',
      });
      tierService.checkTransactionLimit.mockResolvedValue({ allowed: true });
      tierService.checkDailyVolume.mockResolvedValue({ allowed: true });
      accountModel.findOne.mockResolvedValue({ account_number: '0100000001' });
      transactionModel.create.mockResolvedValue({ _id: txId, meta: {} });
      ledger.reserve.mockResolvedValue({ held: true, wallet: { balance: 1_000_000 } });
      ledger.capture.mockResolvedValue({ done: true, wallet: { balance: 500_000 } });
      bank.nameEnquiry.mockResolvedValue({
        sessionId: 'sess-1',
        accountName: 'GRACE CHAPEL LAGOS',
      });
    });

    it('releases the hold when the bank refuses the transfer', async () => {
      bank.transfer.mockRejectedValue(
        new BadRequestException('Invalid Account'),
      );

      await expect(give()).rejects.toThrow(/couldn’t send this gift/);

      expect(ledger.release).toHaveBeenCalledWith(expect.stringMatching(/^BPD-/), expect.any(String));
      expect(ledger.capture).not.toHaveBeenCalled();
      expect(statusWrites()).toEqual([
        expect.objectContaining({ status: TransactionStatus.FAILED }),
      ]);
      expect(donationsService.record).not.toHaveBeenCalled();
    });

    it('holds the money when the bank gives no answer, because it may have been paid', async () => {
      bank.transfer.mockRejectedValue(new Error('socket hang up'));

      await expect(give()).rejects.toThrow(/couldn’t confirm with the bank/);

      // Not released, not failed: the gift stays PROCESSING (held) for the recovery job.
      expect(ledger.release).not.toHaveBeenCalled();
      expect(ledger.capture).not.toHaveBeenCalled();
      expect(statusWrites()).toEqual([]);
      expect(donationsService.record).not.toHaveBeenCalled();
    });

    it('never releases once the bank has accepted, even if saving afterwards fails', async () => {
      bank.transfer.mockResolvedValue({
        status: 'Completed',
        reference: 'SH-REF-1',
        sessionId: 'sess-transfer-1',
      });
      // The database goes away right after the bank took the money.
      transactionModel.updateOne.mockRejectedValueOnce(new Error('mongo down'));
      donationsService.record.mockRejectedValueOnce(new Error('mongo down'));

      await expect(give()).rejects.toThrow('mongo down');

      // PROCESSING for the recovery job: never released, never FAILED.
      expect(ledger.release).not.toHaveBeenCalled();
      expect(statusWrites()).toEqual([]);
    });

    it('does not book a gift SafeHaven answered "Pending": it waits for the status query', async () => {
      bank.transfer.mockResolvedValue({
        status: 'Pending',
        reference: 'SH-REF-2',
        sessionId: 'sess-transfer-2',
      });
      transactionModel.create.mockResolvedValue({
        _id: txId,
        meta: {},
        save: jest.fn(),
        toObject: () => ({
          _id: txId,
          reference: 'BPD-X',
          amount: 500_000,
          meta: {},
        }),
      });

      const view = await give();

      expect(view.status).toBe('processing');
      // Not booked for the organisation, not captured, not released.
      expect(donationsService.record).not.toHaveBeenCalled();
      expect(ledger.release).not.toHaveBeenCalled();
      expect(ledger.capture).not.toHaveBeenCalled();
      expect(statusWrites()).toEqual([]);
      // Flagged so the recovery job settles it by status query.
      expect(transactionModel.updateOne).toHaveBeenCalledWith(
        { _id: txId },
        {
          $set: expect.objectContaining({
            'meta.awaiting_bank': true,
            'meta.provider_status': 'Pending',
            'meta.provider_session_id': 'sess-transfer-2',
          }) as unknown,
        },
      );
    });

    it('releases the hold when the failure came before any transfer was requested', async () => {
      bank.nameEnquiry.mockRejectedValue(new Error('socket hang up'));

      await expect(give()).rejects.toThrow(/couldn’t send this gift/);

      expect(bank.transfer).not.toHaveBeenCalled();
      expect(ledger.release).toHaveBeenCalledWith(expect.stringMatching(/^BPD-/), expect.any(String));
    });

    it('charges the donor 1% on top, and books the whole gift for the organisation', async () => {
      bank.transfer.mockResolvedValue({
        status: 'Completed',
        sessionId: 'sess-ok',
        reference: 'SH-OK',
      });
      transactionModel.create.mockResolvedValue({
        _id: txId,
        meta: {},
        save: jest.fn().mockResolvedValue(undefined),
        toObject: () => ({ _id: txId, meta: {}, amount: 500_000 }),
      });
      donationsService.record.mockResolvedValue({ reference: 'BPD-GIFT' });

      await give();

      // ₦5,000 gift: ₦50 fee (1%), held with it; the fee stays owed to BridgePay.
      expect(ledger.reserve).toHaveBeenCalledWith(
        userId,
        expect.stringMatching(/^BPD-/),
        505_000,
        expect.anything(),
        { takenKobo: 500_000, owedKobo: 5_000 },
      );
      const [created] = transactionModel.create.mock.calls[0] as [
        {
          amount: number;
          fee: { bridgepay_fee: number; total_bridgepay: number };
          meta: { fee_sweep_tracked?: boolean };
        },
      ];
      expect(created.amount).toBe(500_000);
      expect(created.fee).toMatchObject({ bridgepay_fee: 50, total_bridgepay: 50 });
      expect(created.meta.fee_sweep_tracked).toBe(true);
      expect(ledger.capture).toHaveBeenCalledWith(
        expect.stringMatching(/^BPD-/),
        expect.objectContaining({ takenKobo: 500_000, owedKobo: 5_000 }),
      );
      expect(donationsService.record).toHaveBeenCalledWith(
        expect.objectContaining({ amountKobo: 500_000 }),
      );
    });

    it('caps the donor’s fee at ₦500', () => {
      expect(service.giftFee(10_000_000)).toEqual({
        amount_kobo: 10_000_000,
        fee_kobo: 50_000,
        total_kobo: 10_050_000,
        pricing_version: 1,
      });
    });

    it('refuses with the shortfall when the hold is refused (nothing sent)', async () => {
      ledger.reserve.mockResolvedValue({ held: false, wallet: { balance: 100 }, reason: 'insufficient' });
      await expect(give()).rejects.toThrow('INSUFFICIENT_FUNDS');
      expect(bank.transfer).not.toHaveBeenCalled();
      expect(statusWrites()).toEqual([
        expect.objectContaining({ status: TransactionStatus.FAILED }),
      ]);
    });
  });
});
