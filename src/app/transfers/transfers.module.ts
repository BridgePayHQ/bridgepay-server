import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { TransfersController } from './controllers/transfers.controller';
import { AdminTransfersController } from './controllers/admin-transfers.controller';
import { TransfersService } from './services/transfers.service';
import { FeeService } from './services/fee.service';
import { BankSuggestionsService } from './services/bank-suggestions.service';
import { TransferSettlementService } from './services/transfer-settlement.service';
import { ConsumerFeeSweepService } from './services/consumer-fee-sweep.service';
import { User, UserSchema } from '../users/schemas/user.schema';
import { WalletsModule } from '../wallets/wallets.module';
import { Account, AccountSchema } from '../auth/schemas/account.schema';
import {
  Transaction,
  TransactionSchema,
} from '../transactions/schemas/transaction.schema';
import {
  ConsumerFeeSweep,
  ConsumerFeeSweepSchema,
} from './schemas/consumer-fee-sweep.schema';
import { UsersModule } from '../users/users.module';
import { SafeHavenModule } from '../../common/http/safehaven/safehaven.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { AuditModule } from '../audit/audit.module';
import { KYCModule } from '../master/kyc/kyc.module';
import { BeneficiariesModule } from '../beneficiaries/beneficiaries.module';

import { TransactionCleanupService } from './services/transaction-cleanup.service';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: User.name, schema: UserSchema },
      { name: Account.name, schema: AccountSchema },
      { name: Transaction.name, schema: TransactionSchema },
      { name: ConsumerFeeSweep.name, schema: ConsumerFeeSweepSchema },
    ]),
    UsersModule,
    WalletsModule,
    SafeHavenModule,
    NotificationsModule,
    AuditModule,
    KYCModule,
    BeneficiariesModule,
  ],
  controllers: [TransfersController, AdminTransfersController],
  providers: [
    TransfersService,
    FeeService,
    TransactionCleanupService,
    BankSuggestionsService,
    TransferSettlementService,
    ConsumerFeeSweepService,
  ],
  exports: [TransfersService, TransferSettlementService],
})
export class TransfersModule {
  constructor(private readonly transactionCleanupService: TransactionCleanupService) {}
}
