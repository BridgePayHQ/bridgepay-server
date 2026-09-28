import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { Account, AccountSchema } from '../auth/schemas/account.schema';
import { Wallet, WalletSchema } from '../wallets/schemas/wallet.schema';
import {
  Transaction,
  TransactionSchema,
} from '../transactions/schemas/transaction.schema';
import { SafeHavenWebhookController } from './safehaven-webhook.controller';
import { SafeHavenWebhookService } from './safehaven-webhook.service';
import { NotificationsModule } from '../notifications/notifications.module';
import { AuditModule } from '../audit/audit.module';
import { MerchantsModule } from '../merchants/merchants.module';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: Account.name, schema: AccountSchema },
      { name: Wallet.name, schema: WalletSchema },
      { name: Transaction.name, schema: TransactionSchema },
    ]),
    NotificationsModule,
    AuditModule,
    MerchantsModule,
  ],
  controllers: [SafeHavenWebhookController],
  providers: [SafeHavenWebhookService],
})
export class WebhooksModule {}
