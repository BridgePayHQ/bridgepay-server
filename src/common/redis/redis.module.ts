import { Global, Module, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Redis from 'ioredis';

import { REDIS_CLIENT } from './redis.constants';
import { CacheService } from './cache.service';

@Global()
@Module({
  providers: [
    {
      provide: REDIS_CLIENT,
      useFactory: (config: ConfigService): Redis => {
        const logger = new Logger('RedisModule');

        const url = config.get<string>('REDIS_URL');
        const host = config.get<string>('REDIS_HOST');
        const port = config.get<number>('REDIS_PORT');
        const password = config.get<string>('REDIS_PASSWORD');
        const username = config.get<string>('REDIS_USERNAME');

        const baseOptions = {
          maxRetriesPerRequest: 10,
          connectTimeout: 15000, // 15 seconds
          keepAlive: 10000,
          retryStrategy: (times: number) => {
            const delay = Math.min(times * 200, 5000);
            return delay;
          },
          enableReadyCheck: true,
        };

        let client: Redis;

        if (url) {
          // Ensure protocol prefix for ioredis
          const formattedUrl =
            url.startsWith('redis://') || url.startsWith('rediss://')
              ? url
              : `redis://${url}`;

          logger.log(`Connecting to Redis via URL...`);
          client = new Redis(formattedUrl, baseOptions);
        } else {
          logger.log(
            `Connecting to Redis via parameters (${host || 'localhost'}:${port || 6379})...`,
          );
          client = new Redis({
            ...baseOptions,
            host: host || 'localhost',
            port: port || 6379,
            password: password || undefined,
            username: username || undefined,
          });
        }

        client.on('connect', () => logger.log('Redis connected'));
        client.on('ready', () =>
          logger.log('Redis ready and accepting commands'),
        );
        client.on('error', (err) => logger.error('Redis error:', err));
        client.on('reconnecting', () => logger.warn('Redis reconnecting...'));

        return client;
      },
      inject: [ConfigService],
    },
    CacheService,
  ],
  exports: [REDIS_CLIENT, CacheService],
})
export class RedisModule {}
