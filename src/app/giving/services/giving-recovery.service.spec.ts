import { Types } from 'mongoose';
import { TransactionStatus } from '@common/schemas/status.schema';
import { GivingRecoveryService } from './giving-recovery.service';

describe('GivingRecoveryService: finishing interrupted gifts', () => {
  const transactionModel = { find: jest.fn(), updateOne: jest.fn() };
  const userModel = { findById: jest.fn() };
  const donationModel = { findOne: jest.fn() };
  const walletService = { atomicCredit: jest.fn() };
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

  beforeEach(() => {
    jest.clearAllMocks();
    donationModel.findOne.mockReturnValue({
      lean: jest.fn().mockResolvedValue(null),
    });
    userModel.findById.mockReturnValue({
      lean: jest.fn().mockResolvedValue({ firstname: 'Ada', lastname: 'Obi' }),
    });
    transactionModel.updateOne.mockResolvedValue({ modifiedCount: 1 });
    donationsService.record.mockResolvedValue({ reference: 'DON-1' });
    service = new GivingRecoveryService(
      transactionModel as never,
      userModel as never,
      donationModel as never,
      { get: jest.fn() } as never,
      walletService as never,
      { transfers: () => bank } as never,
      donationsService as never,
      notifications as never,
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
    expect(walletService.atomicCredit).not.toHaveBeenCalled();
  });

  it('asks by session id when it has one', async () => {
    const tx = gift({
      meta: { ...gift().meta, provider_session_id: 'sess-9' },
    });
    bank.getStatus.mockResolvedValue({ status: 'Pending' });

    await service.recoverOne(tx as never);

    expect(bank.getStatus).toHaveBeenCalledWith({ sessionId: 'sess-9' });
    expect(donationsService.record).not.toHaveBeenCalled();
    expect(walletService.atomicCredit).not.toHaveBeenCalled();
  });

  it('refunds only when SafeHaven says the transfer failed', async () => {
    const tx = gift();
    bank.getStatus.mockResolvedValue({ status: 'Reversed' });

    await service.recoverOne(tx as never);

    expect(walletService.atomicCredit).toHaveBeenCalledWith(tx.user_id, 500_000);
    expect(donationsService.record).not.toHaveBeenCalled();
  });

  it('still hands the gift to a person after 24 hours when SafeHaven can’t answer', async () => {
    const tx = gift({ created_at: new Date(Date.now() - 25 * 60 * 60 * 1_000) });
    bank.getStatus.mockRejectedValue(new Error('Unable to locate record'));

    await service.recoverOne(tx as never);

    expect(walletService.atomicCredit).not.toHaveBeenCalled();
    expect(tx.meta).toEqual(expect.objectContaining({ needs_review: true }));
    expect(notifications.enqueueNotification).toHaveBeenCalled();
  });
});
