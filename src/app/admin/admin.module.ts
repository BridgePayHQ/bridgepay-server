import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { AdminController } from './controllers/admin.controller';
import { AdminService } from './services/admin.service';
import { Admin, AdminSchema } from './schemas/admin.schema';
import { User, UserSchema } from '../users/schemas/user.schema';
import { Transaction, TransactionSchema } from '../transactions/schemas/transaction.schema';
import { MailModule } from '@app/modules/mail/mail.module';
import { AuthModule } from '@app/auth/auth.module';

import { UsersModule } from '../users/users.module';
import { Wallet, WalletSchema } from '../wallets/schemas/wallet.schema';
import { Account, AccountSchema } from '../auth/schemas/account.schema';
import { Address, AddressSchema } from '@common/schemas/address.schema';
import { NextOfKin, NextOfKinSchema } from '@common/schemas/next-of-kin.schema';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: Admin.name, schema: AdminSchema },
      { name: User.name, schema: UserSchema },
      { name: Transaction.name, schema: TransactionSchema },
      { name: Wallet.name, schema: WalletSchema },
      { name: Account.name, schema: AccountSchema },
      { name: Address.name, schema: AddressSchema },
      { name: NextOfKin.name, schema: NextOfKinSchema },
    ]),
    MailModule,
    AuthModule,
    UsersModule,
  ],
  controllers: [AdminController],
  providers: [AdminService],
  exports: [AdminService],
})
export class AdminModule {}
