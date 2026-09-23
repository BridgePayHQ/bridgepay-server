import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { UsersController } from './controllers/users.controller';
import { UsersService } from './services/users.service';
import { AccountPurgeService } from './services/account-purge.service';
import { User, UserSchema } from './schemas/user.schema';
import { Wallet, WalletSchema } from '../wallets/schemas/wallet.schema';
import { Account, AccountSchema } from '../auth/schemas/account.schema';
import { Address, AddressSchema } from '@common/schemas/address.schema';
import { NextOfKin, NextOfKinSchema } from '@common/schemas/next-of-kin.schema';
import {
  Transaction,
  TransactionSchema,
} from '../transactions/schemas/transaction.schema';
import { AuthModule } from '../auth/auth.module';
import { SafeHavenModule } from '../../common/http/safehaven/safehaven.module';
import { AuditModule } from '../audit/audit.module';
import { SettingsModule } from '../master/settings/settings.module';

import { forwardRef } from '@nestjs/common';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: User.name, schema: UserSchema },
      { name: Wallet.name, schema: WalletSchema },
      { name: Account.name, schema: AccountSchema },
      { name: Transaction.name, schema: TransactionSchema },
      { name: Address.name, schema: AddressSchema },
      { name: NextOfKin.name, schema: NextOfKinSchema },
    ]),
    forwardRef(() => AuthModule),
    SafeHavenModule,
    AuditModule,
    SettingsModule,
  ],
  controllers: [UsersController],
  providers: [UsersService, AccountPurgeService],
  exports: [UsersService],
})
export class UsersModule {}
