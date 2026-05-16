import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { Referral, ReferralSchema } from './schemas/referral.schema';
import {
  ReferralEarning,
  ReferralEarningSchema,
} from './schemas/referral-earning.schema';
import { User, UserSchema } from '../users/schemas/user.schema';
import {
  Transaction,
  TransactionSchema,
} from '../transactions/schemas/transaction.schema';
import { Account, AccountSchema } from '../auth/schemas/account.schema';
import { WalletsModule } from '../wallets/wallets.module';
import { SafeHavenModule } from '@common/http/safehaven/safehaven.module';
import { ReferralService } from './services/referral.service';
import { CommissionService } from './services/commission.service';
import { ReferralListener } from './listeners/referral.listener';
import { ReferralController } from './controllers/referral.controller';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: Referral.name, schema: ReferralSchema },
      { name: ReferralEarning.name, schema: ReferralEarningSchema },
      { name: User.name, schema: UserSchema },
      { name: Transaction.name, schema: TransactionSchema },
      { name: Account.name, schema: AccountSchema },
    ]),
    WalletsModule,
    SafeHavenModule,
  ],
  controllers: [ReferralController],
  providers: [ReferralService, CommissionService, ReferralListener],
  exports: [ReferralService],
})
export class ReferralModule {}
