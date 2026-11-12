/**
 * The refund job (PaymentRequestsService.recoverRefunds): a payment-request
 * refund still on its way is completed from SafeHaven, or sent again once
 * SafeHaven has definitely not paid it, never on a guess. Models and
 * SafeHaven are faked; no database.
 */
import { Logger } from '@nestjs/common';
import { Types } from 'mongoose';
import { TransactionStatus } from '@common/schemas/status.schema';
import { PaymentRequestsService, nextRefundAttemptAt } from './payment-requests.service';

describe('Payment-request refunds finish on their own', () => {
  const HOUR = 60 * 60 * 1_000;
  const now = new Date('2026-11-12T12:00:00Z');
  const prId = new Types.ObjectId();
  let rows: Record<string, any>[];
  let pr: Record<string, any>;
  let service: any;
  const lookup = { lookup: jest.fn() };
  const bank = { nameEnquiry: jest.fn(), transfer: jest.fn() };
  const ledger = { creditReceived: jest.fn() };
  const notify = { enqueueNotification: jest.fn(), emitBalanceUpdate: jest.fn() };

  const matches = (row: Record<string, any>, filter: Record<string, any>) =>
    Object.entries(filter).every(([k, v]) => {
      if (k === '_id') return String(row._id) === String(v);
      if (k === 'updated_at' || k === 'meta.payment_request_id') return true;
      return row[k] === v;
    });
  const apply = (row: Record<string, any>, update: Record<string, any>) => {
    for (const [k, v] of Object.entries(update.$set ?? {})) {
      if (k.startsWith('meta.')) row.meta[k.slice(5)] = v;
      else row[k] = v;
    }
    for (const [k, v] of Object.entries(update.$push ?? {})) {
      const key = k.slice(5);
      row.meta[key] = [...(row.meta[key] ?? []), v];
    }
  };
  const txModel = {
    find: jest.fn((f: Record<string, any>) => ({ limit: () => Promise.resolve(rows.filter((r) => matches(r, f))) })),
    updateOne: jest.fn((f: Record<string, any>, u: Record<string, any>) => {
      const row = rows.find((r) => matches(r, f));
      if (row) apply(row, u);
      return Promise.resolve({ modifiedCount: row ? 1 : 0 });
    }),
    findOneAndUpdate: jest.fn((f: Record<string, any>, u: Record<string, any>) => {
      const row = rows.find((r) => matches(r, f));
      if (row) apply(row, u);
      return Promise.resolve(row ?? null);
    }),
  };
  const prModel = {
    findById: jest.fn(() => Promise.resolve(pr)),
    updateOne: jest.fn((f: Record<string, any>, u: Record<string, any>) => {
      const ok = pr.refund_reference === f.refund_reference;
      if (ok) pr.refund_reference = u.$set.refund_reference;
      return Promise.resolve({ modifiedCount: ok ? 1 : 0 });
    }),
  };

  const refund = (meta: Record<string, any> = {}) => ({
    _id: new Types.ObjectId(),
    user_id: 'U1',
    amount: 104_000,
    reference: 'BPT-REF-01OLD0000000000000000000',
    type: 'refund',
    mode: 'CREDIT',
    status: TransactionStatus.PROCESSING,
    created_at: new Date(now.getTime() - 3 * HOUR),
    meta: { payment_request_id: String(prId), sent_at: new Date(now.getTime() - 3 * HOUR).toISOString(), attempts: 1, ...meta },
  });

  beforeEach(() => {
    jest.clearAllMocks();
    pr = { _id: prId, user_id: 'U1', website_name: 'Netflix', refund_reference: 'BPT-REF-01OLD0000000000000000000' };
    ledger.creditReceived.mockResolvedValue({ balance: 104_000 });
    bank.nameEnquiry.mockResolvedValue({ sessionId: 'NE1', accountName: 'ADA OBI' });
    service = Object.create(PaymentRequestsService.prototype);
    Object.assign(service, {
      logger: new Logger('test'),
      recoveringRefunds: false,
      transactionModel: txModel,
      paymentRequestModel: prModel,
      transferLookup: lookup,
      walletLedger: ledger,
      notificationService: notify,
      configService: { get: (k: string) => ({ NODE_ENV: 'production', SAFEHAVEN_PR_ACCOUNT: '0100000001' } as Record<string, string>)[k] },
      accountModel: { findOne: () => Promise.resolve({ account_number: '5010000001' }) },
      safeHavenService: { transfers: () => bank },
      safeHavenAuditLog: { log: jest.fn() },
    });
  });

  it('completes a refund SafeHaven paid (found on the user statement), and tells the user once', async () => {
    rows = [refund()];
    lookup.lookup.mockResolvedValue({ status: 'completed', sessionId: '0902AAA', foundOnStatement: true, answer: {}, rawStatus: 'Completed', detail: '' });
    await service.recoverRefunds(now);
    await service.recoverRefunds(now);
    expect(rows[0].status).toBe(TransactionStatus.COMPLETED);
    expect(rows[0].meta.provider_session_id).toBe('0902AAA');
    expect(lookup.lookup).toHaveBeenCalledWith(expect.objectContaining({ side: 'Credit', reference: 'BPT-REF-01OLD0000000000000000000' }));
    expect(ledger.creditReceived).toHaveBeenCalledTimes(1);
    expect(bank.transfer).not.toHaveBeenCalled();
  });

  it('never re-sends while SafeHaven might still pay it', async () => {
    rows = [refund()];
    lookup.lookup.mockResolvedValue({ status: 'pending', sessionId: null, foundOnStatement: false, answer: null, rawStatus: 'unknown', detail: 'timeout' });
    await service.recoverRefunds(now);
    expect(bank.transfer).not.toHaveBeenCalled();
    expect(rows[0].status).toBe(TransactionStatus.PROCESSING);
  });

  it('never sent (no record, not on the statement after 2 hours): sends it again under a new reference', async () => {
    rows = [refund()];
    lookup.lookup.mockResolvedValue({ status: 'not_found', sessionId: null, foundOnStatement: false, answer: null, rawStatus: 'not found', detail: '' });
    bank.transfer.mockResolvedValue({ status: 'Completed', sessionId: '0902NEW' });
    await service.recoverRefunds(now);
    expect(bank.transfer).toHaveBeenCalledTimes(1);
    const sent = bank.transfer.mock.calls[0][0];
    expect(sent.paymentReference).not.toBe('BPT-REF-01OLD0000000000000000000');
    expect(pr.refund_reference).toBe(sent.paymentReference);
    expect(rows[0].reference).toBe(sent.paymentReference);
    expect(rows[0].meta.previous_references).toEqual(['BPT-REF-01OLD0000000000000000000']);
    expect(rows[0].status).toBe(TransactionStatus.COMPLETED);
  });

  it('refused by SafeHaven (e.g. the payment-request account is short): retried when due, with a growing wait', async () => {
    rows = [refund({ next_attempt_at: new Date(now.getTime() + 5 * 60_000).toISOString() })];
    await service.recoverRefunds(now);
    expect(bank.transfer).not.toHaveBeenCalled(); // not due yet
    rows[0].meta.next_attempt_at = new Date(now.getTime() - 1).toISOString();
    bank.transfer.mockRejectedValue(new (require('@nestjs/common').BadRequestException)('Insufficient balance'));
    await service.recoverRefunds(now);
    expect(bank.transfer).toHaveBeenCalledTimes(1);
    expect(rows[0].status).toBe(TransactionStatus.PROCESSING);
    expect(new Date(rows[0].meta.next_attempt_at).getTime()).toBeGreaterThan(Date.now());
    expect(nextRefundAttemptAt(1, now).getTime() - now.getTime()).toBe(10 * 60_000);
    expect(nextRefundAttemptAt(10, now).getTime() - now.getTime()).toBe(6 * HOUR);
  });

  it('flags a refund not back after 24 hours for operations, and keeps trying', async () => {
    rows = [refund({ attempts: 3 })];
    rows[0].created_at = new Date(now.getTime() - 25 * HOUR);
    lookup.lookup.mockResolvedValue({ status: 'pending', sessionId: null, foundOnStatement: false, answer: null, rawStatus: 'unknown', detail: '' });
    await service.recoverRefunds(now);
    expect(rows[0].meta.needs_review).toBe(true);
    expect(rows[0].status).toBe(TransactionStatus.PROCESSING);
  });
});
