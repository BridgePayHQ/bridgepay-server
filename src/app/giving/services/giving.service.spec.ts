import { Test } from '@nestjs/testing';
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
import { WalletService } from '../../wallets/services/wallet.service';
import { DonationsService } from '../../merchants/services/donations.service';
import {
  Merchant,
  MerchantStatus,
  OrganisationType,
} from '../../merchants/schemas/merchant.schema';
import { Purpose } from '../../merchants/schemas/purpose.schema';
import { TransactionStatus } from '@common/schemas/status.schema';
import { GivingService } from './giving.service';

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
  const userModel = { findById: jest.fn() };
  const walletService = { atomicDebit: jest.fn(), atomicCredit: jest.fn() };
  const accountModel = { findOne: jest.fn() };
  const tierService = {
    checkTransactionLimit: jest.fn(),
    checkDailyVolume: jest.fn(),
  };
  const bank = { nameEnquiry: jest.fn(), transfer: jest.fn() };
  const donationsService = { record: jest.fn() };
  let service: GivingService;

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
        GivingService,
        { provide: getModelToken(User.name), useValue: userModel },
        { provide: getModelToken(Account.name), useValue: accountModel },
        {
          provide: getModelToken(Transaction.name),
          useValue: transactionModel,
        },
        { provide: getModelToken(Merchant.name), useValue: merchantModel },
        { provide: getModelToken(Purpose.name), useValue: purposeModel },
        { provide: ConfigService, useValue: { get: jest.fn() } },
        { provide: WalletService, useValue: walletService },
        { provide: TierService, useValue: tierService },
        { provide: SafeHavenService, useValue: { transfers: () => bank } },
        { provide: SafeHavenAuditLogService, useValue: { log: jest.fn() } },
        { provide: NotificationService, useValue: {} },
        { provide: DonationsService, useValue: donationsService },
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

    expect(walletService.atomicDebit).not.toHaveBeenCalled();
    expect(transactionModel.create).not.toHaveBeenCalled();
  });

  describe('when the bank call fails after the donor was debited', () => {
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
      walletService.atomicDebit.mockResolvedValue({ balance: 1_000_000 });
      bank.nameEnquiry.mockResolvedValue({
        sessionId: 'sess-1',
        accountName: 'GRACE CHAPEL LAGOS',
      });
    });

    it('gives the money back when the bank refuses the transfer', async () => {
      bank.transfer.mockRejectedValue(
        new BadRequestException('Invalid Account'),
      );

      await expect(give()).rejects.toThrow(/couldn’t send this gift/);

      expect(walletService.atomicCredit).toHaveBeenCalledWith(userId, 500_000);
      expect(statusWrites()).toEqual([
        expect.objectContaining({ status: TransactionStatus.FAILED }),
      ]);
      expect(donationsService.record).not.toHaveBeenCalled();
    });

    it('holds the money when the bank gives no answer, because it may have been paid', async () => {
      bank.transfer.mockRejectedValue(new Error('socket hang up'));

      await expect(give()).rejects.toThrow(/couldn’t confirm with the bank/);

      // Not refunded, not failed: the gift stays PROCESSING for the recovery job.
      expect(walletService.atomicCredit).not.toHaveBeenCalled();
      expect(statusWrites()).toEqual([]);
      expect(donationsService.record).not.toHaveBeenCalled();
    });

    it('never refunds once the bank has accepted, even if saving afterwards fails', async () => {
      bank.transfer.mockResolvedValue({
        status: 'Completed',
        reference: 'SH-REF-1',
        sessionId: 'sess-transfer-1',
      });
      // The database goes away right after the bank took the money.
      transactionModel.updateOne.mockRejectedValueOnce(new Error('mongo down'));
      donationsService.record.mockRejectedValueOnce(new Error('mongo down'));

      await expect(give()).rejects.toThrow('mongo down');

      // Held as PROCESSING for the recovery job: no refund, no FAILED.
      expect(walletService.atomicCredit).not.toHaveBeenCalled();
      expect(statusWrites()).toEqual([]);
    });

    it('gives the money back when the failure came before any transfer was requested', async () => {
      bank.nameEnquiry.mockRejectedValue(new Error('socket hang up'));

      await expect(give()).rejects.toThrow(/couldn’t send this gift/);

      expect(bank.transfer).not.toHaveBeenCalled();
      expect(walletService.atomicCredit).toHaveBeenCalledWith(userId, 500_000);
    });
  });
});
