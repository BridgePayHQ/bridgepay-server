import type { ConfigService } from '@nestjs/config';

/**
 * Whether SafeHaven is mocked for the merchant module. Never in
 * production, whatever SAFEHAVEN_MOCK_ENABLED says: mocked, credits are
 * booked on a webhook's word and transfers "complete" without leaving, so a
 * flag left on by mistake would let money appear from nothing.
 */
export function isSafeHavenMocked(config: Pick<ConfigService, 'get'>): boolean {
  if (config.get<string>('NODE_ENV') === 'production') return false;
  return config.get<string>('SAFEHAVEN_MOCK_ENABLED') === 'true';
}
