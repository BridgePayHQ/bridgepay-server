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

  /**
   * Counts within a fixed window: the first hit starts a window of
   * `ttlSeconds`, later hits add to it. Returns the count after this hit.
   */
  async incrementInWindow(key: string, ttlSeconds: number): Promise<number> {
    // SET NX starts the window only if none is running (works on any Redis
    // version, unlike EXPIRE NX); INCR keeps the expiry.
    const results = await this.redis
      .multi()
      .set(key, '0', 'EX', ttlSeconds, 'NX')
      .incr(key)
      .exec();
    const [err, count] = results?.[1] ?? [new Error('Redis returned no result'), 0];
    if (err) throw err;
    return Number(count);
  }

  /** Takes one off a counter (never below zero). */
  async decrement(key: string): Promise<void> {
    const left = await this.redis.decr(key);
    if (left <= 0) await this.redis.del(key);
  }

  /** Several counters at once; a missing key reads as 0. */
  async counts(keys: string[]): Promise<number[]> {
    if (keys.length === 0) return [];
    const values = await this.redis.mget(...keys);
    return values.map((v) => Number(v ?? 0) || 0);
  }

  /** Seconds until a key expires; 0 when it has no expiry or is gone. */
  async secondsLeft(key: string): Promise<number> {
    return Math.max(0, await this.redis.ttl(key));
  }
}
