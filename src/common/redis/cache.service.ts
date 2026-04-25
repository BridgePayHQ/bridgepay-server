import { Inject, Injectable, Logger } from '@nestjs/common';
import Redis from 'ioredis';

import { REDIS_CLIENT } from './redis.constants';

/**
 * General-purpose cache service wrapping ioredis.
 * API mirrors quickliapp's CacheManager but as a NestJS injectable.
 */
@Injectable()
export class CacheService {
  private readonly logger = new Logger(CacheService.name);

  constructor(@Inject(REDIS_CLIENT) private readonly redis: Redis) {}

  /**
   * Cache-aside wrapper.
   * Returns the cached value if it exists; otherwise calls `cb`,
   * stores the result, and returns it.
   */
  async wrap<T>(key: string, cb: () => Promise<T>, ttl = 3600): Promise<T> {
    try {
      const cached = await this.redis.get(key);
      if (cached) {
        return JSON.parse(cached) as T;
      }

      const result = await cb();

      if (result !== null && result !== undefined) {
        await this.redis.set(key, JSON.stringify(result), 'EX', ttl);
      }

      return result;
    } catch (error) {
      this.logger.error(`CacheService error (key: ${key}):`, error);
      return cb();
    }
  }

  async get(key: string): Promise<string | null> {
    return this.redis.get(key);
  }

  /**
   * Set value in cache.
   * Supports optional expiry mode and NX/XX flags.
   *
   * @example
   *   cache.set('key', 'value')                     // plain set
   *   cache.set('key', 'value', 'EX', 600)          // set with TTL
   *   cache.set('key', 'value', 'PX', 30000, 'NX')  // set with TTL + NX
   */
  async set(
    key: string,
    value: string,
    expiryMode?: 'EX' | 'PX',
    time?: number,
    setMode?: 'NX' | 'XX',
  ): Promise<string | null> {
    if (expiryMode && time !== undefined && setMode) {
      return this.redis.call(
        'SET',
        key,
        value,
        expiryMode,
        String(time),
        setMode,
      ) as Promise<string | null>;
    }
    if (expiryMode && time !== undefined) {
      return this.redis.call(
        'SET',
        key,
        value,
        expiryMode,
        String(time),
      ) as Promise<string | null>;
    }
    return this.redis.set(key, value);
  }

  async del(key: string): Promise<void> {
    await this.redis.del(key);
  }
}
