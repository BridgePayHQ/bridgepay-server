import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { SafeHavenModule } from '../../common/http/safehaven/safehaven.module';
import { AuditModule } from '../audit/audit.module';
import { WalletsModule } from '../wallets/wallets.module';
import { KYCModule } from '../master/kyc/kyc.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { MerchantsModule } from '../merchants/merchants.module';
import { User, UserSchema } from '../users/schemas/user.schema';
import { Account, AccountSchema } from '../auth/schemas/account.schema';
import {
  Transaction,
  TransactionSchema,
} from '../transactions/schemas/transaction.schema';
import { Merchant, MerchantSchema } from '../merchants/schemas/merchant.schema';
import { Purpose, PurposeSchema } from '../merchants/schemas/purpose.schema';
import { Donation, DonationSchema } from '../merchants/schemas/donation.schema';
import { GivingService } from './services/giving.service';
import { GivingRecoveryService } from './services/giving-recovery.service';
import { GivingController } from './controllers/giving.controller';

/**
 * The consumer side of giving: organisation search and gifts. Lives apart
 * from the merchants module because it acts on the donor's wallet and
 * transactions; it reaches the organisation's ledger through
 * MerchantsModule's DonationsService.
 */
@Module({
  imports: [
    MongooseModule.forFeature([
      { name: User.name, schema: UserSchema },
      { name: Account.name, schema: AccountSchema },
      { name: Transaction.name, schema: TransactionSchema },
      { name: Merchant.name, schema: MerchantSchema },
      { name: Purpose.name, schema: PurposeSchema },
      { name: Donation.name, schema: DonationSchema },
    ]),
    WalletsModule,
    KYCModule,
    SafeHavenModule,
    AuditModule,
    NotificationsModule,
    MerchantsModule,
  ],
  controllers: [GivingController],
  providers: [GivingService, GivingRecoveryService],
})
export class GivingModule {}
