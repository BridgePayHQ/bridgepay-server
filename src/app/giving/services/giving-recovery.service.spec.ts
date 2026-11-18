import { Types } from 'mongoose';
import { TransactionStatus } from '@common/schemas/status.schema';
import { GivingRecoveryService } from './giving-recovery.service';
import { TransferLookupService } from '../../wallets/services/transfer-lookup.service';

describe('GivingRecoveryService: finishing interrupted gifts', () => {
  const transactionModel = { find: jest.fn(), updateOne: jest.fn() };
  const userModel = { findById: jest.fn() };
  const donationModel = { findOne: jest.fn() };
  const ledger = { release: jest.fn(), capture: jest.fn() };
  const bank = { getStatus: jest.fn() };
  const donationsService = { record: jest.fn() };
  const notifications = { enqueueNotification: jest.fn() };
  let service: GivingRecoveryService;

  const gift = (overrides: Record<string, unknown> = {}) => ({
    _id: new Types.ObjectId(),
    reference: 'BPD-01JTESTGIFT0000000000000000',
    user_id: new Types.ObjectId().toString(),
    amount: 500_000,
    status: TransactionStatus.PROCESSING,
    created_at: new Date(Date.now() - 10 * 60 * 1_000),
    meta: {
      donation: true,
      organisation_id: new Types.ObjectId().toString(),
      purpose_id: new Types.ObjectId().toString(),
    },
    save: jest.fn().mockResolvedValue(undefined),
    ...overrides,
  });

  // The real lookup over the same fake bank; the giver's statement is empty.
  const statements = { getStatement: jest.fn() };
  const lookup = new TransferLookupService(
    { transfers: () => bank, accounts: () => statements } as never,
    { findOne: () => ({ select: () => ({ lean: () => Promise.resolve({ safehaven_id: 'SH-1' }) }) }) } as never,
  );

  beforeEach(() => {
    jest.clearAllMocks();
    statements.getStatement.mockResolvedValue([]);
    donationModel.findOne.mockReturnValue({
      lean: jest.fn().mockResolvedValue(null),
    });
    userModel.findById.mockReturnValue({
      lean: jest.fn().mockResolvedValue({ firstname: 'Ada', lastname: 'Obi' }),
    });
    transactionModel.updateOne.mockResolvedValue({ modifiedCount: 1 });
    donationsService.record.mockResolvedValue({ reference: 'DON-1' });
    ledger.capture.mockResolvedValue({ done: true, wallet: { balance: 0 } });
    service = new GivingRecoveryService(
      transactionModel as never,
      userModel as never,
      donationModel as never,
      { get: jest.fn() } as never,
      ledger as never,
      { transfers: () => bank } as never,
      donationsService as never,
      notifications as never,
      lookup,
    );
  });

  it('asks SafeHaven by our reference when the session id was never saved', async () => {
    const tx = gift();
    bank.getStatus.mockResolvedValue({ responseCode: '00' });

    await service.recoverOne(tx as never);

    expect(bank.getStatus).toHaveBeenCalledWith({
      paymentReference: tx.reference,
    });
    // "00" with no status word means done: recorded for the organisation.
    expect(donationsService.record).toHaveBeenCalledWith(
      expect.objectContaining({ providerReference: tx.reference }),
    );
    // Completed: the donor's hold is captured, never released.
    expect(ledger.capture).toHaveBeenCalledWith(tx.reference, { takenKobo: 500_000 });
    expect(ledger.release).not.toHaveBeenCalled();
  });

  it('asks by session id when it has one', async () => {
    const tx = gift({
      meta: { ...gift().meta, provider_session_id: 'sess-9' },
    });
    bank.getStatus.mockResolvedValue({ status: 'Pending' });

    await service.recoverOne(tx as never);

    expect(bank.getStatus).toHaveBeenCalledWith({ sessionId: 'sess-9' });
    expect(donationsService.record).not.toHaveBeenCalled();
    expect(ledger.release).not.toHaveBeenCalled();
    expect(ledger.capture).not.toHaveBeenCalled();
  });

  it('releases the hold only when SafeHaven says the transfer failed', async () => {
    const tx = gift();
    bank.getStatus.mockResolvedValue({ status: 'Reversed' });

    await service.recoverOne(tx as never);

    expect(ledger.release).toHaveBeenCalledWith(tx.reference, expect.any(String));
    expect(ledger.capture).not.toHaveBeenCalled();
    expect(donationsService.record).not.toHaveBeenCalled();
  });

  it('still hands the gift to a person after 24 hours when SafeHaven can’t answer', async () => {
    const tx = gift({ created_at: new Date(Date.now() - 25 * 60 * 60 * 1_000) });
    // The statement can't be read, so "no record" proves nothing.
    statements.getStatement.mockRejectedValue(new Error('timeout of 60000ms exceeded'));
    bank.getStatus.mockRejectedValue(new Error('Unable to locate record'));

    await service.recoverOne(tx as never);

    // Still held: a gift in review keeps its hold.
    expect(ledger.release).not.toHaveBeenCalled();
    expect(tx.meta).toEqual(expect.objectContaining({ needs_review: true }));
    expect(notifications.enqueueNotification).toHaveBeenCalled();
  });

  it('gives the money back when SafeHaven has no record and the statement shows no debit (never sent)', async () => {
    const tx = gift({ created_at: new Date(Date.now() - 3 * 60 * 60 * 1_000) });
    statements.getStatement.mockResolvedValue([
      { _id: 'L1', type: 'Debit', amount: 100, narration: 'Internal Fund Transfer|Gift|BPD-SOMEONE-ELSE|X' },
    ]);
    bank.getStatus.mockRejectedValue(new Error('Unable to locate record'));

    await service.recoverOne(tx as never);

    expect(ledger.release).toHaveBeenCalled();
  });

  it('finds the transfer on the statement and asks SafeHaven by its session id', async () => {
    const tx = gift();
    statements.getStatement.mockResolvedValue([
      { _id: 'L1', type: 'Debit', amount: 100, paymentReference: '090286261112000000000000000001', narration: `Internal Fund Transfer|Gift|${tx.reference}|Org` },
    ]);
    bank.getStatus.mockResolvedValue({ status: 'Completed' });

    await service.recoverOne(tx as never);

    expect(bank.getStatus).toHaveBeenCalledWith({ sessionId: '090286261112000000000000000001' });
    expect(tx.meta).toEqual(expect.objectContaining({ provider_session_id: '090286261112000000000000000001' }));
  });

  it('books a gift SafeHaven first answered "Pending" only once the status query says Completed', async () => {
    const tx = gift({
      created_at: new Date(Date.now() - 2 * 60 * 1_000),
      meta: {
        ...gift().meta,
        provider_session_id: 'sess-p',
        awaiting_bank: true,
        organisation_name: 'Grace Chapel',
      },
    });

    // Still pending at the bank: nothing booked.
    bank.getStatus.mockResolvedValueOnce({ status: 'Pending' });
    await service.recoverOne(tx as never);
    expect(donationsService.record).not.toHaveBeenCalled();
    expect(transactionModel.updateOne).not.toHaveBeenCalled();

    // Completed: booked for the organisation once, gift completed, donor told.
    (tx as { meta: Record<string, unknown> }).meta = {
      ...tx.meta,
      last_status_check_at: new Date(0).toISOString(),
    };
    bank.getStatus.mockResolvedValueOnce({ status: 'Completed' });
    await service.recoverOne(tx as never);
    expect(donationsService.record).toHaveBeenCalledTimes(1);
    expect(transactionModel.updateOne).toHaveBeenCalledWith(
      { _id: tx._id, status: TransactionStatus.PROCESSING },
      {
        $set: expect.objectContaining({
          status: TransactionStatus.COMPLETED,
        }) as unknown,
      },
    );
    expect(notifications.enqueueNotification).toHaveBeenCalledWith(
      expect.objectContaining({ title: 'Gift sent' }),
    );
    expect(ledger.capture).toHaveBeenCalledTimes(1);
    expect(ledger.release).not.toHaveBeenCalled();
  });

  it('picks up a "Pending" gift without waiting out the interruption window', async () => {
    transactionModel.find.mockResolvedValue([]);
    await service.recoverStuckGifts();
    expect(transactionModel.find).toHaveBeenCalledWith(
      expect.objectContaining({
        $or: expect.arrayContaining([
          { 'meta.awaiting_bank': true },
        ]) as unknown,
      }),
    );
  });

  it('never trusts the mock switch in production: it still asks SafeHaven', async () => {
    const config: Record<string, string> = {
      NODE_ENV: 'production',
      SAFEHAVEN_MOCK_ENABLED: 'true',
    };
    const prod = new GivingRecoveryService(
      transactionModel as never,
      userModel as never,
      donationModel as never,
      { get: (k: string) => config[k] } as never,
      ledger as never,
      { transfers: () => bank } as never,
      donationsService as never,
      notifications as never,
      lookup,
    );
    bank.getStatus.mockResolvedValue({ status: 'Pending' });

    await prod.recoverOne(gift() as never);

    expect(bank.getStatus).toHaveBeenCalled();
    expect(donationsService.record).not.toHaveBeenCalled();
  });
});
