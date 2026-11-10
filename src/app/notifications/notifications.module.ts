import { Global, Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { BullModule } from '@nestjs/bullmq';
import { Notification, NotificationSchema } from './schemas/notification.schema';
import { NotificationService } from './notification.service';
import { NotificationGateway } from './notification.gateway';
import { NotificationProcessor } from './notification.processor';
import { NotificationsController } from './controllers/notification.controller';
import { NotificationMailService } from './services/notification-mail.service';
import { PushNotificationService } from './services/push-notification.service';
import { WebPushService } from './services/web-push.service';
import {
  WebPushSubscription,
  WebPushSubscriptionSchema,
} from './schemas/web-push-subscription.schema';
import { MailModule } from '../modules/mail/mail.module';
import { User, UserSchema } from '../users/schemas/user.schema';
import { Assistant, AssistantSchema } from '../assistants/schemas/assistant.schema';
import { Transaction, TransactionSchema } from '../transactions/schemas/transaction.schema';

@Global()
@Module({
  imports: [
    MongooseModule.forFeature([
      { name: Notification.name, schema: NotificationSchema },
      { name: User.name, schema: UserSchema },
      { name: Assistant.name, schema: AssistantSchema },
      { name: Transaction.name, schema: TransactionSchema },
      { name: WebPushSubscription.name, schema: WebPushSubscriptionSchema },
    ]),
    BullModule.registerQueue({
      name: 'notifications',
    }),
    MailModule,
  ],
  controllers: [NotificationsController],
  providers: [
    NotificationService,
    NotificationGateway,
    NotificationProcessor,
    NotificationMailService,
    PushNotificationService,
    WebPushService,
  ],
  exports: [NotificationService, NotificationMailService, PushNotificationService, WebPushService],
})
export class NotificationsModule {}
