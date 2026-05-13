import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { Tier, TierSchema } from './schemas/tier.schema';
import { KYCDocument, KYCDocumentSchema } from './schemas/kyc-document.schema';
import { TierService } from './services/tier.service';
import { KYCService } from './services/kyc.service';
import { KYCController } from './controllers/kyc.controller';
import { AdminKYCController } from './controllers/admin-kyc.controller';
import { AdminTierController } from './controllers/admin-tier.controller';
import { User, UserSchema } from '../../users/schemas/user.schema';
import { Transaction, TransactionSchema } from '../../transactions/schemas/transaction.schema';

import { UsersModule } from '../../users/users.module';
import { NotificationsModule } from '../../notifications/notifications.module';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: Tier.name, schema: TierSchema },
      { name: KYCDocument.name, schema: KYCDocumentSchema },
      { name: User.name, schema: UserSchema },
      { name: Transaction.name, schema: TransactionSchema },
    ]),
    UsersModule,
    NotificationsModule,
  ],
  controllers: [KYCController, AdminKYCController, AdminTierController],
  providers: [TierService, KYCService],
  exports: [TierService, KYCService],
})
export class KYCModule {}
