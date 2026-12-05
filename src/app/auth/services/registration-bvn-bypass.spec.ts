import type { ConfigService } from '@nestjs/config';
import { RegistrationService } from './registration.service';

/** The sign-up service with only its settings filled in. */
function bypassEnabled(env: Record<string, string>): boolean {
  const config = {
    get: (key: string) => env[key],
  } as unknown as ConfigService;
  const deps = new Array<unknown>(15).fill(undefined);
  deps[8] = config;
  const service = new (RegistrationService as unknown as new (
    ...args: unknown[]
  ) => RegistrationService)(...deps);
  return (
    service as unknown as { isBvnBypassEnabled(): boolean }
  ).isBvnBypassEnabled();
}

describe('customer sign-up: BVN bypass', () => {
  const on = { SAFEHAVEN_MOCK_ENABLED: 'true', BVN_BYPASS: 'true' };

  it('is on for local work when both settings are on', () => {
    expect(bypassEnabled({ ...on, NODE_ENV: 'development' })).toBe(true);
    expect(bypassEnabled(on)).toBe(true);
  });

  it('is never on in production, whatever the settings say', () => {
    expect(bypassEnabled({ ...on, NODE_ENV: 'production' })).toBe(false);
  });

  it('needs both settings', () => {
    expect(bypassEnabled({ SAFEHAVEN_MOCK_ENABLED: 'true' })).toBe(false);
    expect(bypassEnabled({ BVN_BYPASS: 'true' })).toBe(false);
    expect(bypassEnabled({})).toBe(false);
  });
});
