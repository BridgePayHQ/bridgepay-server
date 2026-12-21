import { HttpStatus } from '@nestjs/common';
import { ErrorCodes } from '@common/exceptions/error-codes.enum';
import { IdentityDuplicatesService, phoneKey, SUPPORT_EMAIL } from './identity-duplicates.service';

type ModelStub = { exists: jest.Mock; aggregate: jest.Mock };

function setup() {
  const store = new Map<string, string>();
  const cache = {
    get: jest.fn((k: string) => Promise.resolve(store.get(k) ?? null)),
    set: jest.fn((k: string, v: string) => {
      store.set(k, v);
      return Promise.resolve('OK');
    }),
    del: jest.fn((k: string) => {
      store.delete(k);
      return Promise.resolve(1);
    }),
  };
  const model = (): ModelStub => ({
    exists: jest.fn().mockResolvedValue(null),
    aggregate: jest.fn().mockResolvedValue([]),
  });
  const users = model();
  const merchants = model();
  const assistants = model();
  const config = { get: (k: string) => (k === 'JWT_SECRET' ? 'test-secret' : undefined) };
  const service = new IdentityDuplicatesService(
    users as never,
    merchants as never,
    assistants as never,
    cache as never,
    config as never,
  );
  return { service, users, merchants, assistants, cache, store };
}

const attempt = { email: 'second@example.com', identityType: 'bvn', identityNumber: '22212345678' };

describe('IdentityDuplicatesService', () => {
  it('lets a new BVN through and never caches "not taken"', async () => {
    const { service, users, cache } = setup();
    await expect(service.assertIdentityNumberFree('personal', attempt)).resolves.toBeUndefined();
    expect(users.exists).toHaveBeenCalledWith({ identity_number: '22212345678', purged_at: null });
    expect(cache.set).not.toHaveBeenCalled();
  });

  it('blocks a BVN that already has a personal account, with a prefilled support email', async () => {
    const { service, users } = setup();
    users.exists.mockResolvedValue({ _id: 'u1' });

    const error = await service.assertIdentityNumberFree('personal', attempt).catch((e: unknown) => e);

    type Support = { email: string; body: string; mailto: string };
    const err = error as {
      getStatus(): number;
      getResponse(): { code: number; details: { support: Support } };
    };
    expect(err.getStatus()).toBe(HttpStatus.CONFLICT);
    const response = err.getResponse();
    expect(response.code).toBe(ErrorCodes.IDENTITY_ALREADY_REGISTERED);
    const support = response.details.support;
    expect(support.email).toBe(SUPPORT_EMAIL);
    expect(support.body).toContain('second@example.com');
    expect(support.body).not.toContain('22212345678');
    expect(support.mailto.startsWith(`mailto:${SUPPORT_EMAIL}?subject=`)).toBe(true);
    expect(decodeURIComponent(support.mailto)).toContain('second@example.com');
  });

  it('answers the next attempt from Redis without the database, keyed by a hash not the number', async () => {
    const { service, users, store } = setup();
    users.exists.mockResolvedValueOnce({ _id: 'u1' });
    await expect(service.assertIdentityNumberFree('personal', attempt)).rejects.toBeDefined();

    users.exists.mockClear();
    await expect(service.assertIdentityNumberFree('personal', attempt)).rejects.toBeDefined();
    expect(users.exists).not.toHaveBeenCalled();
    expect([...store.keys()].some((k) => k.includes('22212345678'))).toBe(false);
  });

  it('treats personal, business and assistant as separate: one of each is fine', async () => {
    const { service, users, merchants } = setup();
    users.exists.mockResolvedValue({ _id: 'u1' });
    await expect(service.assertIdentityNumberFree('personal', attempt)).rejects.toBeDefined();
    await expect(service.assertIdentityNumberFree('business', attempt)).resolves.toBeUndefined();
    expect(merchants.exists).toHaveBeenCalled();
  });

  it('falls back to the database when Redis is down', async () => {
    const { service, users, cache } = setup();
    cache.get.mockRejectedValue(new Error('down'));
    cache.set.mockRejectedValue(new Error('down'));
    users.exists.mockResolvedValue({ _id: 'u1' });
    await expect(service.assertIdentityNumberFree('personal', attempt)).rejects.toBeDefined();
  });

  it('forget clears the remembered number so a purged account no longer blocks', async () => {
    const { service, store } = setup();
    await service.remember('business', '22212345678');
    expect(store.size).toBe(1);
    await service.forget('business', '22212345678');
    expect(store.size).toBe(0);
  });

  it('blocks a second ID whose phone already has an account, however the phone is written', async () => {
    const { service, users } = setup();
    users.exists.mockResolvedValue({ _id: 'u1' });
    const error = await service
      .assertPhoneFree('personal', { ...attempt, phone: '+234 803 123 4567' })
      .catch((e: unknown) => e as { getResponse(): { details: { reason: string } } });
    expect(error?.getResponse().details.reason).toBe('phone');
    expect(users.exists).toHaveBeenCalledWith({
      'phone.phone_number': { $in: ['8031234567', '08031234567', '2348031234567', '+2348031234567'] },
      purged_at: null,
    });
  });

  it('skips the phone check when the identity record has no usable phone', async () => {
    const { service, users } = setup();
    await service.assertPhoneFree('personal', { ...attempt, phone: '' });
    expect(users.exists).not.toHaveBeenCalled();
  });

  it('phoneKey keeps the last ten digits', () => {
    expect(phoneKey('08031234567')).toBe('8031234567');
    expect(phoneKey('2348031234567')).toBe('8031234567');
    expect(phoneKey('123')).toBeNull();
  });

  it('report masks numbers and phones', async () => {
    const { service, users } = setup();
    const member = { id: 'u1', email: 'a@x.com', name: 'Ada Obi', status: null, created_at: new Date() };
    users.aggregate
      .mockResolvedValueOnce([{ _id: '22212345678', count: 2, members: [member, member] }])
      .mockResolvedValueOnce([{ _id: '8031234567', count: 2, members: [member, member] }])
      .mockResolvedValueOnce([
        { _id: { first: 'ada', last: 'obi', dob: new Date('1990-05-01') }, count: 2, members: [member, member] },
      ]);
    const report = await service.report('personal');
    expect(report.same_identity_number[0].match).not.toContain('22212345678');
    expect(report.same_phone[0].match).toBe('0803****567');
    expect(report.same_name_and_dob[0].match).toBe('Ada Obi · born 1990-05-01');
  });
});
