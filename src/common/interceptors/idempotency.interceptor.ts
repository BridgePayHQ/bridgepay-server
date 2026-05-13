import {
  CallHandler,
  ConflictException,
  ExecutionContext,
  Inject,
  Injectable,
  Logger,
  NestInterceptor,
  UnprocessableEntityException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Observable, of, throwError } from 'rxjs';
import { catchError, map } from 'rxjs/operators';
import { createHash } from 'crypto';
import Redis from 'ioredis';
import { Request } from 'express';

import { REDIS_CLIENT } from '../redis/redis.constants';
import {
  IDEMPOTENT_KEY,
  IdempotentOptions,
} from '../decorators/idempotent.decorator';
import { CustomException } from '../exceptions/custom.exception';
import { ErrorCodes } from '../exceptions/error-codes.enum';

interface CachedResponse {
  fingerprint: string;
  statusCode: number;
  body: unknown;
}

interface IdempotentRequest extends Request {
  user?: { id: string };
  idempotencyKey?: string;
}

/**
 * Idempotency interceptor.
 *
 * When a route is decorated with @Idempotent(), this interceptor:
 * 1. Reads the X-Idempotency-Key header
 * 2. Acquires a Redis lock to prevent concurrent duplicate processing
 * 3. Returns cached responses for known keys (with payload fingerprint validation)
 * 4. Stores responses for new keys with configurable TTL
 */
@Injectable()
export class IdempotencyInterceptor implements NestInterceptor {
  private readonly logger = new Logger(IdempotencyInterceptor.name);

  constructor(
    private readonly reflector: Reflector,
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
  ) {}

  async intercept<T>(
    context: ExecutionContext,
    next: CallHandler<T>,
  ): Promise<Observable<T>> {
    // 1. Check if route has @Idempotent() metadata
    const options = this.reflector.get<IdempotentOptions | undefined>(
      IDEMPOTENT_KEY,
      context.getHandler(),
    );

    if (!options) {
      return next.handle();
    }

    const req = context.switchToHttp().getRequest<IdempotentRequest>();

    const idempotencyKey = req.headers['x-idempotency-key'] as
      | string
      | undefined;

    // 2. Key missing / invalid check
    if (!idempotencyKey) {
      if (options.required) {
        throw new CustomException(
          'X-Idempotency-Key header is required for this request',
          400,
          ErrorCodes.IDEMPOTENCY_KEY_MISSING,
        );
      }
      return next.handle();
    }

    // Reject keys that are too long (prevents Redis key bloat / DoS) or empty
    if (idempotencyKey.length < 8 || idempotencyKey.length > 128) {
      throw new CustomException(
        'X-Idempotency-Key must be between 8 and 128 characters',
        400,
        ErrorCodes.IDEMPOTENCY_KEY_MISSING,
      );
    }

    const userId = req.user?.id ?? 'anon';
    // Hash the raw key so it is never stored in plaintext in Redis key names.
    const keyHash = createHash('sha256').update(`${userId}:${idempotencyKey}`).digest('hex');
    const lockKey = `idem:lock:${keyHash}`;
    const cacheKey = `idem:res:${keyHash}`;
    const fingerprint = this.hashPayload(req.body);

    // 3. Acquire lock (SET NX PX 30000)
    const lockAcquired = await this.redis.set(lockKey, '1', 'PX', 30_000, 'NX');

    if (!lockAcquired) {
      throw new ConflictException({
        statusCode: 409,
        errorCode: ErrorCodes.IDEMPOTENCY_CONFLICT,
        message:
          'A request with this idempotency key is already being processed. Please wait and retry.',
      });
    }

    try {
      // 4. Check cache
      const cached = await this.redis.get(cacheKey);

      if (cached) {
        const parsed = JSON.parse(cached) as CachedResponse;

        // 5. Payload fingerprint validation
        if (parsed.fingerprint !== fingerprint) {
          throw new UnprocessableEntityException({
            statusCode: 422,
            errorCode: ErrorCodes.IDEMPOTENCY_KEY_REUSED,
            message:
              'This idempotency key has already been used with a different request payload. Please generate a new key.',
          });
        }

        this.logger.log(
          `Idempotency cache hit: key_hash=${keyHash.slice(0, 16)}…, user=${userId}`,
        );

        // Release lock early — response is already stored
        await this.redis.del(lockKey);

        return of(parsed.body as T);
      }

      // 6. Cache miss — execute handler, cache response, release lock
      return next.handle().pipe(
        map((data) => {
          // Fire-and-forget: store response + release lock
          const toCache: CachedResponse = {
            fingerprint,
            statusCode: 200,
            body: data,
          };

          this.redis
            .set(cacheKey, JSON.stringify(toCache), 'EX', options.ttl!)
            .then(() => this.redis.del(lockKey))
            .catch((err) =>
              this.logger.error('Failed to cache idempotency response', err),
            );

          // Attach the key to req so services can store it for audit
          req.idempotencyKey = idempotencyKey;

          return data;
        }),
        catchError((err: unknown) => {
          // Release lock on error so the client can retry
          this.redis
            .del(lockKey)
            .catch((e: unknown) =>
              this.logger.error('Failed to release idempotency lock', e),
            );
          return throwError(() => err);
        }),
      );
    } catch (error) {
      // Release lock on any synchronous error
      await this.redis.del(lockKey).catch(() => {});
      throw error;
    }
  }

  private hashPayload(body: unknown): string {
    const raw = JSON.stringify(body ?? {});
    return createHash('sha256').update(raw).digest('hex');
  }
}
