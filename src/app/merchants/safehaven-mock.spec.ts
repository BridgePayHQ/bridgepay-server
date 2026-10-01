import { isSafeHavenMocked } from './safehaven-mock';

const config = (env: Record<string, string>) => ({
  get: <T>(key: string) => env[key] as T,
});

describe('isSafeHavenMocked', () => {
  it('follows SAFEHAVEN_MOCK_ENABLED outside production', () => {
    expect(isSafeHavenMocked(config({ SAFEHAVEN_MOCK_ENABLED: 'true' }))).toBe(
      true,
    );
    expect(isSafeHavenMocked(config({ SAFEHAVEN_MOCK_ENABLED: 'false' }))).toBe(
      false,
    );
  });

  it('is never on in production, whatever the flag says', () => {
    expect(
      isSafeHavenMocked(
        config({ NODE_ENV: 'production', SAFEHAVEN_MOCK_ENABLED: 'true' }),
      ),
    ).toBe(false);
  });
});
