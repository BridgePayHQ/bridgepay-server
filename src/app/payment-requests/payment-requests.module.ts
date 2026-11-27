import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { UserPaymentRequestsController } from './controllers/payment-requests.controller';
import { AssistantPaymentRequestsController } from './controllers/assistant-payment-requests.controller';
import { AdminPaymentRequestsController } from './controllers/admin-payment-requests.controller';
import { PaymentRequestsService } from './services/payment-requests.service';
import { PaymentRequestAutoCloseService } from './services/payment-request-autoclose.service';
import {
  PaymentRequest,
  PaymentRequestSchema,
} from './schemas/payment-request.schema';
import { Account, AccountSchema } from '../auth/schemas/account.schema';
import { User, UserSchema } from '../users/schemas/user.schema';
import {
  Transaction,
  TransactionSchema,
} from '../transactions/schemas/transaction.schema';
import { Assistant, AssistantSchema } from '../assistants/schemas/assistant.schema';
import { AssistantInvite, AssistantInviteSchema } from '../assistants/schemas/assistant-invite.schema';
import { AssistantCard, AssistantCardSchema } from '../assistants/schemas/assistant-card.schema';
import { WalletsModule } from '../wallets/wallets.module';
import { SafeHavenModule } from '../../common/http/safehaven/safehaven.module';
import { SettingsModule } from '../master/settings/settings.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { AuditModule } from '../audit/audit.module';
import { PaymentRequestEventsService } from './services/payment-request-events.service';
import { PaymentRequestQueueAlertsService } from './services/payment-request-queue-alerts.service';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: PaymentRequest.name, schema: PaymentRequestSchema },
      { name: Account.name, schema: AccountSchema },
      { name: User.name, schema: UserSchema },
      { name: Transaction.name, schema: TransactionSchema },
      { name: Assistant.name, schema: AssistantSchema },
      { name: AssistantInvite.name, schema: AssistantInviteSchema },
      { name: AssistantCard.name, schema: AssistantCardSchema },
    ]),
    WalletsModule,
    SafeHavenModule,
    SettingsModule,
    NotificationsModule,
    AuditModule,
  ],
  controllers: [
    AssistantPaymentRequestsController,
    UserPaymentRequestsController,
    AdminPaymentRequestsController,
  ],
  providers: [
    PaymentRequestsService,
    PaymentRequestAutoCloseService,
    PaymentRequestEventsService,
    PaymentRequestQueueAlertsService,
  ],
  exports: [PaymentRequestsService],
})
export class PaymentRequestsModule {}
