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
import { Merchant, MerchantSchema } from '../merchants/schemas/merchant.schema';
import {
  Withdrawal,
  WithdrawalSchema,
} from '../merchants/schemas/withdrawal.schema';
import {
  PaymentRequest,
  PaymentRequestSchema,
} from '../payment-requests/schemas/payment-request.schema';
import {
  ReferralClick,
  ReferralClickSchema,
} from './schemas/referral-click.schema';
import { ReferralInviteService } from './services/referral-invite.service';
import { ReferralInviteController } from './controllers/referral-invite.controller';
import { AdminReferralCodesController } from './controllers/admin-referral-codes.controller';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: Referral.name, schema: ReferralSchema },
      { name: ReferralEarning.name, schema: ReferralEarningSchema },
      { name: User.name, schema: UserSchema },
      { name: Transaction.name, schema: TransactionSchema },
      { name: Account.name, schema: AccountSchema },
      // A business on either side of a referral (business app).
      { name: Merchant.name, schema: MerchantSchema },
      { name: Withdrawal.name, schema: WithdrawalSchema },
      // Payment assistance earns commission too.
      { name: PaymentRequest.name, schema: PaymentRequestSchema },
      // Referral links opened on phones (deferred deep links).
      { name: ReferralClick.name, schema: ReferralClickSchema },
    ]),
    WalletsModule,
    SafeHavenModule,
  ],
  controllers: [
    ReferralController,
    ReferralInviteController,
    AdminReferralCodesController,
  ],
  providers: [
    ReferralService,
    CommissionService,
    ReferralListener,
    ReferralInviteService,
  ],
  exports: [ReferralService, CommissionService],
})
export class ReferralModule {}
