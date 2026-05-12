import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { TransfersController } from './controllers/transfers.controller';
import { TransfersService } from './services/transfers.service';
import { User, UserSchema } from '../users/schemas/user.schema';
import { WalletsModule } from '../wallets/wallets.module';
import { Account, AccountSchema } from '../auth/schemas/account.schema';
import {
  Transaction,
  TransactionSchema,
} from '../transactions/schemas/transaction.schema';
import { UsersModule } from '../users/users.module';
import { SafeHavenModule } from '../../common/http/safehaven/safehaven.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { AuditModule } from '../audit/audit.module';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: User.name, schema: UserSchema },
      { name: Account.name, schema: AccountSchema },
      { name: Transaction.name, schema: TransactionSchema },
    ]),
    UsersModule,
    WalletsModule,
    SafeHavenModule,
    NotificationsModule,
    AuditModule,
  ],
  controllers: [TransfersController],
  providers: [TransfersService],
  exports: [TransfersService],
})
export class TransfersModule {}
