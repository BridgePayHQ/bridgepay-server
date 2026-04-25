import { SetMetadata } from '@nestjs/common';

export const IDEMPOTENT_KEY = 'idempotent';

export interface IdempotentOptions {
  /** Cache TTL in seconds (default: 86400 = 24 hours) */
  ttl?: number;
  /** If true, requests without X-Idempotency-Key header are rejected with 400 */
  required?: boolean;
}

/**
 * Mark a route as idempotent-protected.
 *
 * When applied, the IdempotencyInterceptor will:
 * 1. Check for the `X-Idempotency-Key` header
 * 2. Acquire a Redis lock to prevent concurrent duplicates
 * 3. Return cached responses for duplicate keys (with payload fingerprint validation)
 *
 * @example
 *   @Idempotent({ required: true, ttl: 86400 })
 *   @Post('initiate')
 *   async initiateTransfer(@Body() dto: InitiateTransferDto) { ... }
 */
export const Idempotent = (options: IdempotentOptions = {}) =>
  SetMetadata(IDEMPOTENT_KEY, { ttl: 86400, required: false, ...options });
