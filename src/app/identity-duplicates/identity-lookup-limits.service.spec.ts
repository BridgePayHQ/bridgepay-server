import { HttpStatus } from '@nestjs/common';
import { ErrorCodes } from '@common/exceptions/error-codes.enum';
import { IdentityLookupLimitsService, type LookupAttempt } from './identity-lookup-limits.service';

/** In-memory stand-in for the Redis counters CacheService exposes. */
function fakeCache() {
  const values = new Map<string, number | string>();
  const ttls = new Map<string, number>();
  return {
    values,
    get: jest.fn((k: string) => Promise.resolve(values.has(k) ? String(values.get(k)) : null)),
    set: jest.fn((k: string, v: string, _mode?: string, ttl?: number, nx?: string) => {
      if (nx === 'NX' && values.has(k)) return Promise.resolve(null);
      values.set(k, v);
      if (ttl) ttls.set(k, ttl);
      return Promise.resolve('OK');
    }),
    del: jest.fn((k: string) => {
      values.delete(k);
      return Promise.resolve();
    }),
    incrementInWindow: jest.fn((k: string, ttl: number) => {
      const next = Number(values.get(k) ?? 0) + 1;
      values.set(k, next);
      if (!ttls.has(k)) ttls.set(k, ttl);
      return Promise.resolve(next);
    }),
    decrement: jest.fn((k: string) => {
      const next = Number(values.get(k) ?? 0) - 1;
      if (next <= 0) values.delete(k);
      else values.set(k, next);
      return Promise.resolve();
    }),
    counts: jest.fn((keys: string[]) => Promise.resolve(keys.map((k) => Number(values.get(k) ?? 0) || 0))),
    secondsLeft: jest.fn((k: string) => Promise.resolve(ttls.get(k) ?? 0)),
  };
}

/** Registration sessions with just the counters the service touches. */
function fakeSessions() {
  const docs = new Map<string, { identity_lookups?: number; identity_otp_failures?: number }>();
  const lean = <T>(v: T) => ({ lean: () => Promise.resolve(v) });
  return {
    docs,
    findOneAndUpdate: jest.fn(
      (
        filter: { _id: string; $or?: unknown },
        update: { $inc: Record<string, number> },
      ) => {
        const doc = docs.get(filter._id) ?? {};
        const [field, by] = Object.entries(update.$inc)[0] as ['identity_lookups' | 'identity_otp_failures', number];
        if (filter.$or && (doc.identity_lookups ?? 0) >= 3) return lean(null);
        doc[field] = (doc[field] ?? 0) + by;
        docs.set(filter._id, doc);
        return lean({ ...doc });
      },
    ),
    updateOne: jest.fn((filter: { _id: string }, update: { $inc: Record<string, number> }) => {
      const doc = docs.get(filter._id) ?? {};
      doc.identity_lookups = Math.max(0, (doc.identity_lookups ?? 0) + (update.$inc.identity_lookups ?? 0));
      docs.set(filter._id, doc);
      return Promise.resolve({ matchedCount: 1 });
    }),
  };
}

function setup(env: Record<string, string> = {}) {
  const cache = fakeCache();
  const sessions = fakeSessions();
  const mail = { sendMail: jest.fn().mockResolvedValue({}) };
  const config = {
    get: (k: string) =>
      ({ JWT_SECRET: 'test-secret', NODE_ENV: 'production', IDENTITY_ALERT_EMAILS: 'ops@example.com', ...env })[k],
  };
  const service = new IdentityLookupLimitsService(
    sessions as never,
    cache as never,
    config as never,
    mail as never,
  );
  return { service, cache, sessions, mail };
}

const attempt = (over: Partial<LookupAttempt> = {}): LookupAttempt => ({
  kind: 'personal',
  email: 'ada@example.com',
  identityNumber: '22212345678',
  ip: '102.89.1.1',
  ...over,
});

type LimitError = {
  getStatus(): number;
  getResponse(): { code: number; message: string; details: { reason: string; support?: { mailto: string } } };
};

async function refusal(p: Promise<unknown>): Promise<LimitError> {
  return p.then(
    () => {
      throw new Error('expected a refusal');
    },
    (e: unknown) => e as LimitError,
  );
}

const noCooldown = { IDENTITY_LOOKUP_COOLDOWN_SECONDS: '0' };

describe('IdentityLookupLimitsService', () => {
  it('allows the first lookup and counts it against email, number, IP and the day', async () => {
    const { service, cache } = setup();
    const ticket = await service.reserve(attempt());
    expect(ticket.keys).toHaveLength(4);
    expect(cache.incrementInWindow).toHaveBeenCalledTimes(4);
    // Numbers and emails are hashed, never stored as typed.
    expect([...cache.values.keys()].join(' ')).not.toMatch(/22212345678|ada@example\.com|102\.89/);
  });

  it('makes them wait between lookups for one email', async () => {
    const { service } = setup();
    await service.reserve(attempt());
    const err = await refusal(service.reserve(attempt()));
    expect(err.getStatus()).toBe(HttpStatus.TOO_MANY_REQUESTS);
    expect(err.getResponse().code).toBe(ErrorCodes.IDENTITY_LOOKUP_LIMIT);
    expect(err.getResponse().details.reason).toBe('cooldown');
  });

  it('stops an email after 3 lookups in a day, with a support email ready', async () => {
    const { service } = setup(noCooldown);
    for (const n of ['22200000001', '22200000002', '22200000003']) {
      await service.reserve(attempt({ identityNumber: n }));
    }
    const err = await refusal(service.reserve(attempt({ identityNumber: '22200000004' })));
    expect(err.getResponse().details.reason).toBe('email');
    expect(err.getResponse().details.support?.mailto).toContain('mailto:support@bridgepay.com.ng');
  });

  it('stops one BVN/NIN after 3 lookups in a day, whatever the email', async () => {
    const { service } = setup(noCooldown);
    for (const email of ['a@x.com', 'b@x.com', 'c@x.com']) {
      await service.reserve(attempt({ email, ip: null }));
    }
    const err = await refusal(service.reserve(attempt({ email: 'd@x.com', ip: null })));
    expect(err.getResponse().details.reason).toBe('number');
  });

  it('stops one IP at its daily limit', async () => {
    const { service } = setup({ ...noCooldown, IDENTITY_LOOKUPS_PER_IP: '2' });
    await service.reserve(attempt({ email: 'a@x.com', identityNumber: '1' }));
    await service.reserve(attempt({ email: 'b@x.com', identityNumber: '2' }));
    const err = await refusal(service.reserve(attempt({ email: 'c@x.com', identityNumber: '3' })));
    expect(err.getResponse().details.reason).toBe('ip');
  });

  it('stops everyone at the daily cap, warns operations at 80% and again when reached', async () => {
    const { service, mail } = setup({ ...noCooldown, IDENTITY_LOOKUPS_DAILY_CAP: '5' });
    for (let i = 0; i < 5; i += 1) {
      await service.reserve(attempt({ email: `u${i}@x.com`, identityNumber: `n${i}`, ip: `ip${i}` }));
    }
    const err = await refusal(service.reserve(attempt({ email: 'late@x.com', identityNumber: 'late', ip: 'late' })));
    expect(err.getResponse().details.reason).toBe('daily_cap');
    await new Promise((r) => setImmediate(r));
    const subjects = mail.sendMail.mock.calls.map(([m]: [{ subject: string }]) => m.subject);
    expect(subjects).toEqual([
      expect.stringContaining('at 4 of'),
      expect.stringContaining('daily cap of 5 reached'),
    ]);
  });

  it('a refused lookup is not counted', async () => {
    const { service, cache } = setup();
    await service.reserve(attempt());
    cache.incrementInWindow.mockClear();
    await refusal(service.reserve(attempt()));
    expect(cache.incrementInWindow).not.toHaveBeenCalled();
  });

  it('gives a lookup back when SafeHaven did not charge', async () => {
    const { service, cache } = setup(noCooldown);
    const ticket = await service.reserve(attempt());
    await service.release(ticket);
    expect(await cache.counts(ticket.keys)).toEqual([0, 0, 0, 0]);
  });

  it('lets lookups through when Redis is down (the session cap still applies)', async () => {
    const { service, cache } = setup();
    cache.get.mockRejectedValue(new Error('down'));
    await expect(service.reserve(attempt())).resolves.toEqual({ keys: [] });
  });

  describe('sessions', () => {
    const session = (id = 's1') => ({ _id: id }) as never;

    it('caps lookups per session even with Redis down', async () => {
      const { service, cache } = setup();
      cache.get.mockRejectedValue(new Error('down'));
      const s = session();
      for (let i = 0; i < 3; i += 1) await service.reserveForSession(s, attempt());
      const err = await refusal(service.reserveForSession(s, attempt()));
      expect(err.getResponse().details.reason).toBe('email');
    });

    it('does not use up a session lookup when a shared limit refuses', async () => {
      const { service, sessions } = setup();
      const s = session();
      await service.reserveForSession(s, attempt());
      await refusal(service.reserveForSession(s, attempt())); // cooldown
      expect(sessions.docs.get('s1')?.identity_lookups).toBe(1);
    });

    it('after 5 wrong codes asks for a new lookup', async () => {
      const { service } = setup();
      const s = { _id: 's2', identity_otp_failures: 0 } as never;
      for (let i = 0; i < 4; i += 1) expect(await service.recordCodeFailure(s)).toBeNull();
      const last = (await service.recordCodeFailure(s)) as unknown as LimitError;
      expect(last.getResponse().details.reason).toBe('otp_attempts');
      expect(() => service.assertCodeAttemptsLeft(s)).toThrow();
    });
  });
});
