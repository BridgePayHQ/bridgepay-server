import { Global, Module, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Redis, { RedisOptions } from 'ioredis';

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

        const baseOptions: RedisOptions = {
          maxRetriesPerRequest: 10,
          connectTimeout: 15000, // 15 seconds
          keepAlive: 10000,
          family: 0, // 0 means both IPv4 and IPv6
          retryStrategy: (times: number) => {
            const delay = Math.min(times * 200, 5000);
            return delay;
          },
          enableReadyCheck: true,
        };

        let client: Redis;

        // Priority: Use parameters if HOST is provided, otherwise use URL
        if (host) {
          logger.log(
            `Connecting to Redis via params (${host}:${port || 6379})...`,
          );
          client = new Redis({
            ...baseOptions,
            host: host,
            port: port || 6379,
            password: password || undefined,
            username: username || undefined,
          });
        } else if (url) {
          // Ensure protocol prefix for ioredis
          const formattedUrl =
            url.startsWith('redis://') || url.startsWith('rediss://')
              ? url
              : `redis://${url}`;

          // Mask password for logging
          const logUrl = formattedUrl.replace(
            /(redis|rediss):\/\/(.*:)?(.*)@/,
            '$1://***:***@',
          );
          logger.log(`Connecting to Redis via URL: ${logUrl}`);
          client = new Redis(formattedUrl, baseOptions);
        } else {
          logger.log('Connecting to default Redis (localhost:6379)...');
          client = new Redis({
            ...baseOptions,
            host: 'localhost',
            port: 6379,
          });
        }

        client.on('connect', () =>
          logger.log('Redis TCP connection established'),
        );
        client.on('ready', () =>
          logger.log('Redis ready and accepting commands'),
        );
        client.on('error', (err: Error & { code?: string }) => {
          logger.error(`Redis error [${err.code || 'UNKNOWN'}]:`, err.message);
          if (err.stack) {
            // Log only a snippet of the stack to avoid noise, but keep important parts
            const snippet = err.stack.split('\n').slice(0, 3).join('\n');
            logger.debug(`Redis stack trace: ${snippet}`);
          }
        });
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
