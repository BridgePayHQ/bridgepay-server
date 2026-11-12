/**
 * Assistant commission payouts and cancelling while money is moving
 * (PaymentRequestsService). Models and SafeHaven are faked in memory.
 *  - a payout is claimed once (one reference): a double tap, the 24-hour
 *    auto-complete and an admin can never pay it twice;
 *  - an unanswered payout is settled by the commission job, never re-sent
 *    on a guess; a refused one frees the claim for a later attempt;
 *  - a request whose wallet payment is in flight can't be cancelled, and
 *    one cancelled anyway (older app, admin) is refunded when the payment lands.
 */
import { BadRequestException, Logger } from '@nestjs/common';
import { Types } from 'mongoose';
import { TransactionStatus } from '@common/schemas/status.schema';
import { PaymentRequestStatus } from '../schemas/payment-request.schema';
import { PaymentRequestsService } from './payment-requests.service';

type Doc = Record<string, any>;

/** Enough of MongoDB's matching for these filters. */
function matches(doc: Doc, filter: Doc): boolean {
  return Object.entries(filter).every(([k, v]) => {
    if (k === '$or') return (v as Doc[]).some((f) => matches(doc, f));
    const actual = k.split('.').reduce<any>((o, p) => (o == null ? undefined : o[p]), doc);
    if (v && typeof v === 'object' && !(v instanceof Date) && !(v instanceof Types.ObjectId)) {
      if ('$in' in v) return (v.$in as unknown[]).some((x) => String(x) === String(actual));
      if ('$lte' in v) return actual != null && new Date(actual) <= new Date(v.$lte);
      if ('$lt' in v) return actual != null && new Date(actual) < new Date(v.$lt);
      if ('$exists' in v) return (actual !== undefined) === v.$exists;
      if ('$ne' in v) return actual !== v.$ne;
    }
    if (v === null) return actual == null;
    return String(actual) === String(v);
  });
}
function apply(doc: Doc, update: Doc) {
  const set = update.$set ?? (update.$inc || update.$push || update.$unset ? {} : update);
  for (const [k, v] of Object.entries(set)) {
    const parts = k.split('.');
    let o = doc;
    for (const p of parts.slice(0, -1)) o = o[p] ??= {};
    o[parts[parts.length - 1]] = v;
  }
  for (const [k, v] of Object.entries(update.$inc ?? {})) doc[k] = (doc[k] ?? 0) + (v as number);
  for (const k of Object.keys(update.$unset ?? {})) delete doc[k];
}
function fakeModel(rows: Doc[]) {
  const one = (f: Doc) => rows.find((r) => matches(r, f)) ?? null;
  return {
    rows,
    findOne: jest.fn((f: Doc) => {
      const r = one(f);
      return Object.assign(Promise.resolve(r), { select: () => Promise.resolve(r), lean: () => Promise.resolve(r) });
    }),
    findById: jest.fn((id: unknown) => {
      const r = one({ _id: id });
      return Object.assign(Promise.resolve(r), { select: () => Promise.resolve(r), lean: () => Promise.resolve(r) });
    }),
    find: jest.fn((f: Doc) => ({ limit: () => Promise.resolve(rows.filter((r) => matches(r, f))) })),
    findOneAndUpdate: jest.fn((f: Doc, u: Doc) => {
      const r = one(f);
      if (r) apply(r, u);
      return Promise.resolve(r);
    }),
    updateOne: jest.fn((f: Doc, u: Doc) => {
      const r = one(f);
      if (r) apply(r, u);
      return Promise.resolve({ modifiedCount: r ? 1 : 0 });
    }),
    create: jest.fn((d: Doc) => {
      const r = { _id: new Types.ObjectId(), created_at: new Date(), updated_at: new Date(), ...d, meta: { ...(d.meta ?? {}) } };
      rows.push(r);
      return Promise.resolve(r);
    }),
  };
}

describe('Assistant commission and cancelling while money moves', () => {
  const HOUR = 60 * 60 * 1_000;
  const assistantId = new Types.ObjectId();
  let prs: ReturnType<typeof fakeModel>;
  let txs: ReturnType<typeof fakeModel>;
  let service: any;
  const bank = { nameEnquiry: jest.fn(), transfer: jest.fn() };
  const lookup = { lookup: jest.fn() };

  const request = (over: Doc = {}) => ({
    _id: new Types.ObjectId(),
    user_id: 'U1',
    website_name: 'Netflix',
    status: PaymentRequestStatus.AWAITING_CONFIRMATION,
    assigned_assistant_id: String(assistantId),
    commission_kobo: 25_000,
    equivalent_ngn_amount: 1_000,
    service_fee_ngn: 30,
    vat_ngn: 2.25,
    commission_reference: null,
    commission_next_attempt_at: null,
    refund_reference: null,
    ...over,
  });

  beforeEach(() => {
    jest.clearAllMocks();
    prs = fakeModel([]);
    txs = fakeModel([]);
    bank.nameEnquiry.mockResolvedValue({ sessionId: 'NE1', accountName: 'ASSISTANT' });
    service = Object.create(PaymentRequestsService.prototype);
    Object.assign(service, {
      logger: new Logger('test'),
      recoveringCommissions: false,
      recoveringRefunds: false,
      paymentRequestModel: prs,
      transactionModel: txs,
      assistantModel: fakeModel([{ _id: assistantId, account_number: '5019999999', safehaven_id: 'SH-A' }]),
      accountModel: fakeModel([{ user_id: 'U1', account_number: '5010000001' }]),
      transferLookup: lookup,
      walletLedger: { creditReceived: jest.fn().mockResolvedValue({ balance: 0 }), capture: jest.fn().mockResolvedValue({ wallet: { balance: 0 } }) },
      notificationService: { enqueueNotification: jest.fn(), emitBalanceUpdate: jest.fn() },
      configService: {
        get: (k: string) =>
          ({ NODE_ENV: 'production', SAFEHAVEN_PR_REVENUE_ACCOUNT: '0200000002', SAFEHAVEN_PR_ACCOUNT: '0100000001' } as Doc)[k],
      },
      safeHavenService: { transfers: () => bank },
      safeHavenAuditLog: { log: jest.fn() },
      formatResponse: (x: unknown) => x,
      formatUserResponse: (x: unknown) => x,
    });
  });

  it('a double tap pays the commission once', async () => {
    const pr = request();
    prs.rows.push(pr);
    let release!: () => void;
    bank.transfer.mockImplementation(
      () => new Promise((r) => { release = () => r({ status: 'Completed', sessionId: '0902C1' }); }),
    );
    const first = service.confirmCompletion('U1', String(pr._id));
    await new Promise((r) => setImmediate(r));
    const second = service.confirmCompletion('U1', String(pr._id)); // claim taken: sends nothing
    await new Promise((r) => setImmediate(r));
    release();
    await Promise.all([first, second]);
    expect(bank.transfer).toHaveBeenCalledTimes(1);
    expect(pr.status).toBe(PaymentRequestStatus.COMPLETED);
    expect(txs.rows.filter((t) => t.status === TransactionStatus.COMPLETED)).toHaveLength(1);
  });

  it('no answer (timeout): the auto-complete sends nothing more; the commission job settles it from SafeHaven', async () => {
    const pr = request({ assistant_completed_at: new Date(Date.now() - 25 * HOUR) });
    prs.rows.push(pr);
    bank.transfer.mockRejectedValue(Object.assign(new Error('timeout of 60000ms exceeded'), { code: 'ECONNABORTED' }));
    await service.confirmCompletion('U1', String(pr._id));
    expect(pr.status).toBe(PaymentRequestStatus.AWAITING_CONFIRMATION);
    expect(pr.commission_reference).toMatch(/^ASST-COM-/);
    await service.autoCompleteRequest(pr);
    expect(bank.transfer).toHaveBeenCalledTimes(1);

    const row = txs.rows[0];
    row.updated_at = new Date(Date.now() - 10 * 60_000);
    lookup.lookup.mockResolvedValue({ status: 'completed', sessionId: '0902C2', foundOnStatement: true, answer: {}, rawStatus: 'Completed', detail: '' });
    await service.recoverCommissions(new Date());
    expect(lookup.lookup).toHaveBeenCalledWith(expect.objectContaining({ accountId: 'SH-A', side: 'Credit', reference: row.reference }));
    expect(row.status).toBe(TransactionStatus.COMPLETED);
    expect(pr.status).toBe(PaymentRequestStatus.COMPLETED);
    expect(bank.transfer).toHaveBeenCalledTimes(1);
  });

  it('refused by SafeHaven: the row is failed and the claim freed, with a wait before the next attempt', async () => {
    const pr = request();
    prs.rows.push(pr);
    bank.transfer.mockRejectedValue(new BadRequestException('Insufficient balance'));
    await expect(service.confirmCompletion('U1', String(pr._id))).rejects.toThrow('Insufficient balance');
    expect(txs.rows[0].status).toBe(TransactionStatus.FAILED);
    expect(pr.commission_reference).toBeNull();
    expect(new Date(pr.commission_next_attempt_at as unknown as string).getTime()).toBeGreaterThan(Date.now());
    // Not due yet: nothing is sent.
    await service.confirmCompletion('U1', String(pr._id));
    expect(bank.transfer).toHaveBeenCalledTimes(1);
  });

  it('a dispute resolved as complete pays from the PR revenue account, through the same claim', async () => {
    const pr = request({ status: PaymentRequestStatus.DISPUTED });
    prs.rows.push(pr);
    bank.transfer.mockResolvedValue({ status: 'Completed', sessionId: '0902D1' });
    await service.adminResolveDispute(String(pr._id), 'complete', 'vendor confirmed');
    expect(bank.transfer).toHaveBeenCalledTimes(1);
    expect(bank.transfer.mock.calls[0][0].debitAccountNumber).toBe('0200000002');
    expect(pr.status).toBe(PaymentRequestStatus.COMPLETED);
  });

  it('a request whose wallet payment is in flight cannot be cancelled', async () => {
    const pr = request({ status: PaymentRequestStatus.FUNDING_INITIATED, safehaven_debit_reference: 'BPT-PR-INFLIGHT' });
    prs.rows.push(pr);
    await expect(service.cancel('U1', String(pr._id))).rejects.toThrow(/still being processed/);
    expect(pr.status).toBe(PaymentRequestStatus.FUNDING_INITIATED);
  });

  it('a payment that lands after the request was cancelled is refunded automatically', async () => {
    const pr = request({ status: PaymentRequestStatus.CANCELLED, safehaven_debit_reference: 'BPT-PR-LATE' });
    prs.rows.push(pr);
    const tx = await txs.create({ user_id: 'U1', reference: 'BPT-PR-LATE', amount: 103_225, status: TransactionStatus.PROCESSING, meta: { held_kobo: 103_225 } });
    const refunds = jest.spyOn(service, 'issueRefund').mockResolvedValue(undefined);
    await service.completeWalletFunding(pr, tx, null);
    expect(refunds).toHaveBeenCalledWith(pr, expect.stringContaining('Cancelled'));
  });
});
