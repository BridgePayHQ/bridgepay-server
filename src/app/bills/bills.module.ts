import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { SafeHavenModule } from '../../common/http/safehaven/safehaven.module';
import { AuditModule } from '../audit/audit.module';
import { Account, AccountSchema } from '../auth/schemas/account.schema';
import { KYCModule } from '../master/kyc/kyc.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { SettingsModule } from '../master/settings/settings.module';
import {
  Transaction,
  TransactionSchema,
} from '../transactions/schemas/transaction.schema';
import { User, UserSchema } from '../users/schemas/user.schema';
import { BillsController } from './controllers/bills.controller';
import { AdminBillsController } from './controllers/admin-bills.controller';
import { BillSettlementService } from './services/bill-settlement.service';
import { BillsService } from './services/bills.service';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: User.name, schema: UserSchema },
      { name: Account.name, schema: AccountSchema },
      { name: Transaction.name, schema: TransactionSchema },
    ]),
    KYCModule,
    SafeHavenModule,
    AuditModule,
    NotificationsModule,
    SettingsModule,
  ],
  controllers: [BillsController, AdminBillsController],
  providers: [BillsService, BillSettlementService],
})
export class BillsModule {}
