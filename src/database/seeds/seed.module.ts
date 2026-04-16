import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { CommandModule } from 'nestjs-command';
import { SeedCommand } from './seed.command';

/**
 * SeedModule — grows incrementally as feature schemas are ported per phase.
 *
 * Phase 2: Add UserSchema, WalletSchema → DataSeeder
 * Phase 3: Add ExchangeRateSchema, ServiceFeeSchema → ExchangeRateSeeder, ServiceFeeSeeder
 * Phase 4: Add SystemConfigSchema → ConfigurationSeeder
 */
@Module({
  imports: [ConfigModule, CommandModule],
  providers: [SeedCommand],
  exports: [SeedCommand],
})
export class SeedModule {}
