import { Module } from '@nestjs/common';
import { APP_GUARD, APP_FILTER } from '@nestjs/core';
// import { SentryModule, SentryGlobalFilter } from '@sentry/nestjs/setup';
import { ScheduleModule } from '@nestjs/schedule';
import { ConfigModule, ConfigService } from '@nestjs/config';
import * as Joi from 'joi';
import { MongooseModule } from '@nestjs/mongoose';
import { JwtModule } from '@nestjs/jwt';
import { EventEmitterModule } from '@nestjs/event-emitter';
import { ThrottlerModule, ThrottlerGuard } from '@nestjs/throttler';
import { GlobalModelsModule } from './common/global-models.module';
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
import { ReferralModule } from './app/referral/referral.module';
import { SettingsModule } from './app/master/settings/settings.module';
import { PricingModule } from './app/pricing/pricing.module';
import { LocationsModule } from './app/locations/locations.module';
import { PaymentRequestsModule } from './app/payment-requests/payment-requests.module';
import { AssistantsModule } from './app/assistants/assistants.module';
import { MerchantsModule } from './app/merchants/merchants.module';
import { GivingModule } from './app/giving/giving.module';
import { BillsModule } from './app/bills/bills.module';
import { SavingsLedgerModule } from './app/savings/savings-ledger.module';
import { SavingsModule } from './app/savings/savings.module';
import { WalletLedgerModule } from './app/wallets/wallet-ledger.module';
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
      validationSchema: Joi.object({
        NODE_ENV: Joi.string()
          .valid('development', 'staging', 'production')
          .required(),
        MONGO_URL: Joi.string().uri().required(),
        JWT_SECRET: Joi.string().min(32).required(),
        ADMIN_SECRET: Joi.string().min(16).required(),
        // Redis: either a connection URL or individual host/port
        REDIS_URL: Joi.string().optional(),
        REDIS_HOST: Joi.string().optional(),
        REDIS_PORT: Joi.number().integer().min(1).max(65535).optional(),
      }).or('REDIS_URL', 'REDIS_HOST'),
      validationOptions: {
        allowUnknown: true,
        abortEarly: false,
      },
    }),

    // Global rate limiting — 100 requests per minute per IP by default.
    // Sensitive endpoints override this with tighter @Throttle() decorators.
    ThrottlerModule.forRoot([{
      name: 'default',
      ttl: 60_000,
      limit: 100,
    }]),

    EventEmitterModule.forRoot(),

    // SentryModule.forRoot(),

    MongooseModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (configService: ConfigService) => ({
        uri: configService.get<string>('MONGO_URL'),
      }),
    }),

    GlobalModelsModule,
    // Savings sums (plans, moves, penalty sweeps), read by the dashboard,
    // transfers and admin: global so they don't import SavingsModule.
    SavingsLedgerModule,
    // The wallet ledger (master/saved/held/owed): global, the only writer
    // of a consumer wallet's money (WALLET_BALANCE_MODEL.md).
    WalletLedgerModule,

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
      useFactory: (configService: ConfigService) => {
        const secret = configService.get<string>('JWT_SECRET');
        if (!secret || secret.length < 32) {
          throw new Error('JWT_SECRET must be set and at least 32 characters long');
        }
        return {
          secret,
          signOptions: {
            expiresIn: configService.get<string>('JWT_EXPIRATION', '15m'),
            algorithm: 'HS256',
          },
        };
      },
    }),

    MailModule,
    RedisModule,
    NotificationsModule,
    ScheduleModule.forRoot(),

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
    SettingsModule,
    PricingModule,
    LocationsModule,

    // ── Phase 5 ──────────────────────────────────────────────────────────────
    ReferralModule,
    PaymentRequestsModule,
    AssistantsModule,
    MerchantsModule,
    GivingModule,
    BillsModule,
    SavingsModule,
  ],
  controllers: [AppController],
  providers: [
    { provide: APP_GUARD, useClass: ThrottlerGuard },
    // { provide: APP_FILTER, useClass: SentryGlobalFilter },
  ],
})
export class AppModule {}
