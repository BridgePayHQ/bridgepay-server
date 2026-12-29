import { Types } from 'mongoose';
import { MerchantStatus } from '../schemas/merchant.schema';
import { AdminMerchantsService } from './admin-merchants.service';

describe('AdminMerchantsService.approve', () => {
  const id = new Types.ObjectId().toString();
  const nameEnquiry = jest.fn();
  const notify = jest.fn();
  let merchant: Record<string, unknown> & { save: jest.Mock };
  let service: AdminMerchantsService;

  beforeEach(() => {
    jest.clearAllMocks();
    merchant = {
      _id: new Types.ObjectId(id),
      name: 'Provarex Innovation',
      status: MerchantStatus.PENDING_APPROVAL,
      account_name: 'PROVAREX INNOVATION LIMITED',
      settlement_account: null,
      save: jest.fn().mockResolvedValue(undefined),
    };
    service = new AdminMerchantsService(
      { findById: jest.fn().mockResolvedValue(merchant) } as never,
      {} as never,
      {} as never,
      {} as never,
      { get: jest.fn() } as never,
      { transfers: () => ({ nameEnquiry }) } as never,
      { notify } as never,
      {} as never,
      {} as never, // fee sweep records
      {} as never, // link payments
    );
  });

  it('activates without a settlement account', async () => {
    await service.approve(id, 'admin-1', {});

    expect(merchant.status).toBe(MerchantStatus.ACTIVE);
    expect(merchant.approved_at).toBeInstanceOf(Date);
    expect(merchant.settlement_account).toBeNull();
    expect(nameEnquiry).not.toHaveBeenCalled();
    expect(merchant.save).toHaveBeenCalled();
    expect(notify).toHaveBeenCalledWith(
      expect.objectContaining({ title: 'Organisation approved' }),
    );
  });

  it('refuses half a settlement account', async () => {
    await expect(
      service.approve(id, 'admin-1', { account_number: '0123456789' }),
    ).rejects.toThrow(/together, or none of them/);
    expect(merchant.status).toBe(MerchantStatus.PENDING_APPROVAL);
    expect(merchant.save).not.toHaveBeenCalled();
  });

  it('still verifies and stores a settlement account when one is given', async () => {
    nameEnquiry.mockResolvedValue({ accountName: 'PROVAREX INNOVATION' });

    await service.approve(id, 'admin-1', {
      bank_code: '058',
      bank_name: 'Guaranty Trust Bank',
      account_number: '0123456789',
    });

    expect(merchant.status).toBe(MerchantStatus.ACTIVE);
    expect(merchant.settlement_account).toEqual(
      expect.objectContaining({
        account_name: 'PROVAREX INNOVATION',
        verified: true,
      }),
    );
  });

  it('refuses an account that is not in the CAC name', async () => {
    nameEnquiry.mockResolvedValue({ accountName: 'JOHN DOE' });

    await expect(
      service.approve(id, 'admin-1', {
        bank_code: '058',
        bank_name: 'Guaranty Trust Bank',
        account_number: '0123456789',
      }),
    ).rejects.toThrow(/not the organisation’s CAC name/);
    expect(merchant.status).toBe(MerchantStatus.PENDING_APPROVAL);
    expect(merchant.save).not.toHaveBeenCalled();
  });

  it('refuses a settlement account before the CAC name is known', async () => {
    merchant.account_name = null;
    nameEnquiry.mockResolvedValue({ accountName: 'PROVAREX INNOVATION' });

    await expect(
      service.approve(id, 'admin-1', {
        bank_code: '058',
        bank_name: 'Guaranty Trust Bank',
        account_number: '0123456789',
      }),
    ).rejects.toThrow(/CAC name is unknown/);
  });
});
