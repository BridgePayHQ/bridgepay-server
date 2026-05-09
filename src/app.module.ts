import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { MongooseModule } from '@nestjs/mongoose';
import { JwtModule } from '@nestjs/jwt';
import { EventEmitterModule } from '@nestjs/event-emitter';
import configuration from './config/configuration';
import { RedisModule } from './common/redis/redis.module';
import { MailModule } from './app/modules/mail/mail.module';
import { AuthModule } from './app/auth/auth.module';
import { UsersModule } from './app/users/users.module';
import { AdminModule } from './app/admin/admin.module';
import { TransfersModule } from './app/transfers/transfers.module';
import { WebhooksModule } from './app/webhooks/webhooks.module';
import { KYCModule } from './app/master/kyc/kyc.module';
import { BullModule } from '@nestjs/bullmq';
import { NotificationsModule } from './app/notifications/notifications.module';
import { SecurityModule } from './app/security/security.module';
import { StorageModule } from './common/storage/storage.module';
import { AppController } from './app.controller';

/**
 * Root application module.
 *
 * Feature modules are added here per phase as they are ported:
 * - Phase 2: AuthModule ✅ | UsersModule, WalletsModule
 * - Phase 3: TransactionsModule, TransferModule, CardsModule, ExchangeRateModule, ServiceFeeModule, CurrenciesModule, PaymentRequestsModule, WebhookModule
 * - Phase 4: KYCModule, MasterModule, SystemConfigModule, StorageModule, HealthCheckModule, ProviderRouterModule, ProviderHealthModule
 * - Phase 5: AuditModule, AnalyticsModule, PaymentAssistantsModule
 */
@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      load: [configuration],
    }),

    EventEmitterModule.forRoot(),

    MongooseModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (configService: ConfigService) => ({
        uri: configService.get<string>('MONGO_URL'),
      }),
    }),

    BullModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService) => {
        const url = config.get<string>('REDIS_URL');
        if (url) {
          // BullMQ connection can't directly take a URL string in the connection object
          // but ioredis (which BullMQ uses) can be configured with a URL.
          // However, BullMQ expects connection options.
          // We can use a small hack to parse the URL if needed, or just use host/port.
          const redisUrl = new URL(url.startsWith('redis') ? url : `redis://${url}`);
          return {
            connection: {
              host: redisUrl.hostname,
              port: parseInt(redisUrl.port) || 6379,
              username: redisUrl.username || undefined,
              password: redisUrl.password || undefined,
            },
          };
        }
        return {
          connection: {
            host: config.get<string>('REDIS_HOST', 'localhost'),
            port: config.get<number>('REDIS_PORT', 6379),
            password: config.get<string>('REDIS_PASSWORD'),
          },
        };
      },
    }),

    JwtModule.registerAsync({
      global: true,
      inject: [ConfigService],
      useFactory: (configService: ConfigService) => ({
        secret: configService.get<string>('JWT_SECRET'),
        signOptions: {
          expiresIn: configService.get<string>('JWT_EXPIRATION', '7d'),
        },
      }),
    }),

    MailModule,
    RedisModule,
    NotificationsModule,

    // ── Phase 2 ──────────────────────────────────────────────────────────────
    AuthModule,
    UsersModule,
    AdminModule,

    // ── Phase 3 ──────────────────────────────────────────────────────────────
    TransfersModule,
    WebhooksModule,

    // ── Phase 4 ──────────────────────────────────────────────────────────────
    KYCModule,
    SecurityModule,
    StorageModule,
  ],
  controllers: [AppController],
})
export class AppModule {}
