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
import { TransfersModule } from './app/transfers/transfers.module';
import { WebhooksModule } from './app/webhooks/webhooks.module';
import { KYCModule } from './app/master/kyc/kyc.module';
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

    // ── Phase 2 ──────────────────────────────────────────────────────────────
    AuthModule,
    UsersModule,

    // ── Phase 3 ──────────────────────────────────────────────────────────────
    TransfersModule,
    WebhooksModule,

    // ── Phase 4 ──────────────────────────────────────────────────────────────
    KYCModule,
  ],
  controllers: [AppController],
})
export class AppModule {}
