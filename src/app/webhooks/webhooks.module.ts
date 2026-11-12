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
import { SafeHavenModule } from '../../common/http/safehaven/safehaven.module';
import { TransfersModule } from '../transfers/transfers.module';
import {
  ConsumerPendingCredit,
  ConsumerPendingCreditSchema,
} from './schemas/consumer-pending-credit.schema';
import { ConsumerCreditsService } from './services/consumer-credits.service';
import { AdminConsumerCreditsController } from './controllers/admin-consumer-credits.controller';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: Account.name, schema: AccountSchema },
      { name: Wallet.name, schema: WalletSchema },
      { name: Transaction.name, schema: TransactionSchema },
      { name: ConsumerPendingCredit.name, schema: ConsumerPendingCreditSchema },
    ]),
    NotificationsModule,
    AuditModule,
    MerchantsModule,
    SafeHavenModule,
    // TransferSettlementService: debit webhooks and reversal credits for
    // consumer transfers are settled there.
    TransfersModule,
  ],
  controllers: [SafeHavenWebhookController, AdminConsumerCreditsController],
  providers: [SafeHavenWebhookService, ConsumerCreditsService],
})
export class WebhooksModule {}
