import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { Tier, TierSchema } from './schemas/tier.schema';
import { KYCDocument, KYCDocumentSchema } from './schemas/kyc-document.schema';
import { TierService } from './services/tier.service';
import { KYCService } from './services/kyc.service';
import { KYCListener } from './listeners/kyc.listener';
import { TierLadderRecheckMigration } from './services/tier-ladder-recheck.migration';
import { KYCController } from './controllers/kyc.controller';
import { AdminKYCController } from './controllers/admin-kyc.controller';
import { AdminTierController } from './controllers/admin-tier.controller';
import { User, UserSchema } from '../../users/schemas/user.schema';
import { Transaction, TransactionSchema } from '../../transactions/schemas/transaction.schema';
import { Address, AddressSchema } from '@common/schemas/address.schema';

import { UsersModule } from '../../users/users.module';
import { NotificationsModule } from '../../notifications/notifications.module';

import { forwardRef } from '@nestjs/common';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: Tier.name, schema: TierSchema },
      { name: KYCDocument.name, schema: KYCDocumentSchema },
      { name: User.name, schema: UserSchema },
      { name: Transaction.name, schema: TransactionSchema },
      { name: Address.name, schema: AddressSchema },
    ]),
    forwardRef(() => UsersModule),
    NotificationsModule,
  ],
  controllers: [KYCController, AdminKYCController, AdminTierController],
  providers: [TierService, KYCService, KYCListener, TierLadderRecheckMigration],
  exports: [TierService, KYCService],
})
export class KYCModule {}
