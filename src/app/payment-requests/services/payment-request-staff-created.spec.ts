/**
 * Payment requests staff create for a customer (PaymentRequestsService):
 *  - staff create it PENDING for an active customer, marked as theirs, and
 *    the customer is asked to approve it (nothing is debited yet);
 *  - the customer sees `created_by_staff`, never which staff member;
 *  - staff mark it completed once they've checked with the customer, which
 *    pays the commission once; customer-created requests stay the customer's
 *    to confirm.
 */
import { Logger, NotFoundException } from '@nestjs/common';
import { Types } from 'mongoose';
import { UserStatus } from '@common/enums/status.enum';
import { PaymentRequestStatus } from '../schemas/payment-request.schema';
import { PaymentRequestsService } from './payment-requests.service';

type Doc = Record<string, any>;

function matches(doc: Doc, filter: Doc): boolean {
  return Object.entries(filter).every(([k, v]) => {
    if (k === '$or') return (v as Doc[]).some((f) => matches(doc, f));
    const actual = doc[k];
    if (v && typeof v === 'object' && !(v instanceof Date) && !(v instanceof Types.ObjectId)) {
      if ('$lte' in v) return actual != null && new Date(actual) <= new Date(v.$lte);
      if ('$ne' in v) return actual !== v.$ne;
    }
    if (v === null) return actual == null;
    return String(actual) === String(v);
  });
}

function fakeModel(rows: Doc[]) {
  const one = (f: Doc) => rows.find((r) => matches(r, f)) ?? null;
  const chain = (r: Doc | null) =>
    Object.assign(Promise.resolve(r), {
      select: () => Object.assign(Promise.resolve(r), { lean: () => Promise.resolve(r) }),
      lean: () => Promise.resolve(r),
    });
  return {
    rows,
    findOne: jest.fn((f: Doc) => chain(one(f))),
    findById: jest.fn((id: unknown) => chain(one({ _id: id }))),
    findOneAndUpdate: jest.fn((f: Doc, u: Doc) => {
      const r = one(f);
      if (r) Object.assign(r, u.$set ?? u);
      if (r && u.$inc) for (const [k, n] of Object.entries(u.$inc as Doc)) r[k] = (r[k] ?? 0) + n;
      return Promise.resolve(r);
    }),
    updateOne: jest.fn((f: Doc, u: Doc) => {
      const r = one(f);
      if (r) Object.assign(r, u.$set ?? u);
      return Promise.resolve({ modifiedCount: r ? 1 : 0 });
    }),
    create: jest.fn((d: Doc) => {
      const r = { _id: new Types.ObjectId(), created_at: new Date(), ...d, meta: { ...(d.meta ?? {}) } };
      rows.push(r);
      return Promise.resolve(r);
    }),
  };
}

describe('Payment requests staff create for a customer', () => {
  const customerId = new Types.ObjectId();
  const assistantId = new Types.ObjectId();
  let prs: ReturnType<typeof fakeModel>;
  let users: ReturnType<typeof fakeModel>;
  let notify: jest.Mock;
  let service: any;
  const bank = { nameEnquiry: jest.fn(), transfer: jest.fn() };

  const dto = {
    user_id: String(customerId),
    target_amount: 20,
    target_currency: 'USD',
    website_name: 'Coursera',
    website_url: 'https://coursera.org',
    is_checkout_session: true,
  };

  beforeEach(() => {
    jest.clearAllMocks();
    prs = fakeModel([]);
    users = fakeModel([{ _id: customerId, status: UserStatus.ACTIVE, firstname: 'Ada' }]);
    notify = jest.fn();
    bank.nameEnquiry.mockResolvedValue({ sessionId: 'NE1', accountName: 'ASSISTANT' });
    bank.transfer.mockResolvedValue({ status: 'Completed', sessionId: '0902S1' });
    service = Object.create(PaymentRequestsService.prototype);
    Object.assign(service, {
      logger: new Logger('test'),
      paymentRequestModel: prs,
      userModel: users,
      transactionModel: fakeModel([]),
      assistantModel: fakeModel([{ _id: assistantId, account_number: '5019999999', safehaven_id: 'SH-A' }]),
      settingsService: { getManualRates: jest.fn().mockResolvedValue({ value: { USD: 1_500 } }) },
      pricing: { current: () => ({ schedule: { payment_assistant: { tiers: [], vat_bps: 750 } } }) },
      calculateServiceFee: () => 2,
      walletLedger: { creditReceived: jest.fn().mockResolvedValue({ balance: 0 }) },
      notificationService: { enqueueNotification: notify, emitBalanceUpdate: jest.fn() },
      configService: {
        get: (k: string) => ({ NODE_ENV: 'production', SAFEHAVEN_PR_REVENUE_ACCOUNT: '0200000002' } as Doc)[k],
      },
      safeHavenService: { transfers: () => bank },
      safeHavenAuditLog: { log: jest.fn() },
      formatResponse: (x: Doc) => ({ ...x }),
    });
  });

  it('creates a PENDING request marked as staff-created and asks the customer to approve it', async () => {
    const view = await service.adminCreate('ADMIN1', dto, 'key-1');

    expect(prs.rows).toHaveLength(1);
    expect(prs.rows[0]).toMatchObject({
      user_id: String(customerId),
      status: PaymentRequestStatus.PENDING,
      created_by_admin_id: 'ADMIN1',
      equivalent_ngn_amount: 30_000,
    });
    // The customer is told staff made it; which staff member stays internal.
    expect(view.created_by_staff).toBe(true);
    expect(view).not.toHaveProperty('created_by_admin_id');
    expect(notify).toHaveBeenCalledWith(
      expect.objectContaining({
        receiver_id: String(customerId),
        reference_type: 'payment_request',
        title: 'Approve Your Payment Request',
      }),
    );
  });

  it('refuses a customer whose account is not active, or who does not exist', async () => {
    users.rows[0].status = UserStatus.SUSPENDED;
    await expect(service.adminCreate('ADMIN1', dto, 'key-2')).rejects.toThrow(/not active/);
    await expect(
      service.adminCreate('ADMIN1', { ...dto, user_id: String(new Types.ObjectId()) }, 'key-3'),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(prs.rows).toHaveLength(0);
    expect(notify).not.toHaveBeenCalled();
  });

  it('a customer-created request reads as not staff-created', async () => {
    await service.create(String(customerId), dto, 'key-4');
    expect(prs.rows[0].created_by_admin_id).toBeNull();
    const view = service.formatUserResponse(prs.rows[0]);
    expect(view.created_by_staff).toBe(false);
  });

  const awaiting = (over: Doc = {}): Doc => ({
    _id: new Types.ObjectId(),
    user_id: String(customerId),
    website_name: 'Coursera',
    status: PaymentRequestStatus.AWAITING_CONFIRMATION,
    assigned_assistant_id: String(assistantId),
    commission_kobo: 25_000,
    equivalent_ngn_amount: 30_000,
    service_fee_ngn: 3_000,
    vat_ngn: 225,
    commission_reference: null,
    commission_next_attempt_at: null,
    created_by_admin_id: 'ADMIN1',
    ...over,
  });

  it('staff mark it completed: the commission is paid once and the customer is told', async () => {
    const pr = awaiting();
    prs.rows.push(pr);

    await service.adminConfirm('ADMIN2', String(pr._id));
    await expect(service.adminConfirm('ADMIN2', String(pr._id))).rejects.toThrow(/not awaiting confirmation/);

    expect(bank.transfer).toHaveBeenCalledTimes(1);
    expect(pr.status).toBe(PaymentRequestStatus.COMPLETED);
    expect(pr.admin_confirmed_by).toBe('ADMIN2');
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({ title: 'Payment Completed' }));
  });

  it('a request the customer created is theirs to confirm, not staff', async () => {
    const pr = awaiting({ created_by_admin_id: null });
    prs.rows.push(pr);
    await expect(service.adminConfirm('ADMIN2', String(pr._id))).rejects.toThrow(/customer confirms/);
    expect(bank.transfer).not.toHaveBeenCalled();
    expect(pr.status).toBe(PaymentRequestStatus.AWAITING_CONFIRMATION);
  });
});
