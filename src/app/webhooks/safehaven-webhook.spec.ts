import { InternalServerErrorException } from '@nestjs/common';
import { SafeHavenWebhookController } from './safehaven-webhook.controller';
import {
  SafeHavenWebhookPayload,
  SafeHavenWebhookService,
} from './safehaven-webhook.service';

const ACCOUNT = { user_id: 'user-1', account_number: '0123456789', safehaven_id: 'sh-acc-1' };

function makeService(overrides: {
  accountFindOne?: jest.Mock;
  transactionFindOne?: jest.Mock;
  applyTransferWebhook?: jest.Mock;
} = {}) {
  const accountModel = {
    findOne: overrides.accountFindOne ?? jest.fn().mockResolvedValue(ACCOUNT),
    find: jest.fn(() => ({ select: () => ({ lean: () => Promise.resolve([]) }) })),
  };
  const transactionModel = {
    findOne: overrides.transactionFindOne ?? jest.fn().mockResolvedValue(null),
    find: jest.fn(() => ({ sort: () => ({ limit: () => Promise.resolve([]) }) })),
    create: jest.fn(),
    findByIdAndUpdate: jest.fn(),
    updateOne: jest.fn(),
  };
  const notifications = { enqueueNotification: jest.fn(), emitBalanceUpdate: jest.fn() };
  const cache = {
    set: jest.fn().mockResolvedValue('OK'),
    del: jest.fn().mockResolvedValue(undefined),
  };
  const settlement = {
    rememberSessionId: jest.fn(),
    applyTransferWebhook: overrides.applyTransferWebhook ?? jest.fn().mockResolvedValue(false),
  };
  const ledger = {
    syncMaster: jest.fn().mockResolvedValue({ wallet: { balance: 0 }, fetched: true }),
    capture: jest.fn(),
    debitObserved: jest.fn(),
  };
  const withdrawals = { applyTransferWebhook: jest.fn() };
  const service = new SafeHavenWebhookService(
    accountModel as never,
    transactionModel as never,
    notifications as never,
    { log: jest.fn() } as never,
    cache as never,
    { handleCreditWebhook: jest.fn().mockResolvedValue(false) } as never,
    withdrawals as never,
    { receive: jest.fn() } as never,
    settlement as never,
    ledger as never,
    { handleWebhook: jest.fn().mockResolvedValue(false) } as never,
  );
  return { service, transactionModel, notifications, cache, settlement, withdrawals, ledger };
}

/** SafeHaven's documented outward.transfer shape: the final result, our reference. */
const outward = (paymentReference: string, status = 'Completed'): SafeHavenWebhookPayload => ({
  eventType: 'outward.transfer',
  type: 'transfer.outward',
  data: {
    _id: 'sh-tx-1',
    account: ACCOUNT.safehaven_id,
    type: 'Outwards',
    status,
    responseCode: '00',
    amount: 5000,
    sessionId: '090286251113121500123456789014',
    paymentReference,
    debitAccountNumber: ACCOUNT.account_number,
  },
});

describe('SafeHavenWebhookService: outward.transfer', () => {
  it('settles our consumer transfer through the status-checked settlement path', async () => {
    const ref = 'BPT-DR-01JABCDEFGHJKMNPQRSTVWXYZ0';
    const { service, settlement } = makeService({
      applyTransferWebhook: jest.fn().mockResolvedValue(true),
    });
    await service.handleWebhook(outward(ref));
    expect(settlement.applyTransferWebhook).toHaveBeenCalledWith(ref, 'completed');
    expect(settlement.rememberSessionId).toHaveBeenCalledWith(ref, '090286251113121500123456789014');
  });

  it('settles a merchant payout (BPW-) like its account.debit would', async () => {
    const { service, withdrawals } = makeService();
    await service.handleWebhook(outward('BPW-01JABCDEFGHJKMNPQRSTVWXYZ0', 'Reversed'));
    expect(withdrawals.applyTransferWebhook).toHaveBeenCalledWith(
      'BPW-01JABCDEFGHJKMNPQRSTVWXYZ0',
      'reversed',
    );
  });

  it('never books an outside debit: the earlier account.debit already did', async () => {
    const { service, transactionModel, notifications, ledger } = makeService();
    await service.handleWebhook(outward('SOMEONE-ELSES-REF-1'));
    expect(transactionModel.create).not.toHaveBeenCalled();
    expect(notifications.enqueueNotification).not.toHaveBeenCalled();
    expect(ledger.debitObserved).not.toHaveBeenCalled();
    expect(ledger.syncMaster).toHaveBeenCalled();
  });

  it('uses its own replay key, apart from the account.debit of the same transfer', async () => {
    const { service, cache } = makeService();
    await service.handleWebhook(outward('SOMEONE-ELSES-REF-1'));
    expect(cache.set).toHaveBeenCalledWith(
      'webhook:sh:outward:SOMEONE-ELSES-REF-1:completed',
      '1', 'EX', 86_400, 'NX',
    );
  });
});

describe('SafeHavenWebhookService: replay lock', () => {
  const credit: SafeHavenWebhookPayload = {
    eventType: 'account.credit',
    type: 'transfer',
    data: {
      _id: 'sh-cr-1',
      account: ACCOUNT.safehaven_id,
      type: 'Inwards',
      status: 'Completed',
      responseCode: '00',
      amount: 1000,
      paymentReference: '100033261005164021958568653551',
      sessionId: '100033261005164021958568653551',
    },
  };

  it('is released when processing fails, so the retry is not skipped as a replay', async () => {
    const { service, cache } = makeService({
      accountFindOne: jest.fn().mockRejectedValue(new Error('mongo down')),
    });
    await expect(service.handleWebhook(credit)).rejects.toThrow('mongo down');
    expect(cache.del).toHaveBeenCalledWith(
      'webhook:sh:credit:100033261005164021958568653551',
    );
  });

  it('is kept when processing succeeds', async () => {
    const { service, cache } = makeService({
      accountFindOne: jest.fn().mockResolvedValue(null),
    });
    await service.handleWebhook(credit);
    expect(cache.del).not.toHaveBeenCalled();
  });
});

describe('SafeHavenWebhookController', () => {
  const payload = { eventType: 'account.credit', type: 'transfer', data: { amount: 1 } };
  const make = (add: jest.Mock, handle: jest.Mock) =>
    new SafeHavenWebhookController(
      { handleWebhook: handle } as never,
      { get: () => undefined } as never,
      { add } as never,
    );

  it('answers once the event is queued, without processing it in the request', async () => {
    const add = jest.fn().mockResolvedValue({ id: '1' });
    const handle = jest.fn();
    await expect(make(add, handle).handleSafeHaven({}, payload)).resolves.toBeNull();
    expect(add).toHaveBeenCalledWith('process', expect.objectContaining({ eventType: 'account.credit' }), expect.objectContaining({ attempts: 6 }));
    expect(handle).not.toHaveBeenCalled();
  });

  it('processes it in the request when the queue is unavailable', async () => {
    const add = jest.fn().mockRejectedValue(new Error('redis down'));
    const handle = jest.fn().mockResolvedValue(undefined);
    await expect(make(add, handle).handleSafeHaven({}, payload)).resolves.toBeNull();
    expect(handle).toHaveBeenCalled();
  });

  it('answers 500 when it can be neither queued nor processed, so it can be resent', async () => {
    const add = jest.fn().mockRejectedValue(new Error('redis down'));
    const handle = jest.fn().mockRejectedValue(new Error('mongo down'));
    await expect(make(add, handle).handleSafeHaven({}, payload)).rejects.toBeInstanceOf(
      InternalServerErrorException,
    );
  });
});
