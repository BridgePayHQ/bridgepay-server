import { Global, Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { SafeHavenModule } from '../../common/http/safehaven/safehaven.module';
import { Wallet, WalletSchema } from './schemas/wallet.schema';
import { BalanceHold, BalanceHoldSchema } from './schemas/balance-hold.schema';
import { WalletLedgerService } from './services/wallet-ledger.service';
import { TransferLookupService } from './services/transfer-lookup.service';
import { AdminWalletController } from './controllers/admin-wallet.controller';
import { Account, AccountSchema } from '../auth/schemas/account.schema';
import {
  Transaction,
  TransactionSchema,
} from '../transactions/schemas/transaction.schema';
import { SavingsPlan, SavingsPlanSchema } from '../savings/schemas/savings-plan.schema';
import { SavingsMove, SavingsMoveSchema } from '../savings/schemas/savings-move.schema';
import {
  SavingsPenaltySweep,
  SavingsPenaltySweepSchema,
} from '../savings/schemas/savings-penalty-sweep.schema';
import {
  ConsumerFeeSweep,
  ConsumerFeeSweepSchema,
} from '../transfers/schemas/consumer-fee-sweep.schema';

/**
 * The wallet ledger (WALLET_BALANCE_MODEL.md): the one service allowed to
 * write a consumer wallet's money. Global, because transfers, gifts,
 * payment requests, webhooks, savings, referral and admin all move money
 * through it.
 */
@Global()
@Module({
  imports: [
    MongooseModule.forFeature([
      { name: Wallet.name, schema: WalletSchema },
      { name: BalanceHold.name, schema: BalanceHoldSchema },
      { name: Account.name, schema: AccountSchema },
      { name: Transaction.name, schema: TransactionSchema },
      { name: SavingsPlan.name, schema: SavingsPlanSchema },
      { name: SavingsMove.name, schema: SavingsMoveSchema },
      { name: SavingsPenaltySweep.name, schema: SavingsPenaltySweepSchema },
      { name: ConsumerFeeSweep.name, schema: ConsumerFeeSweepSchema },
    ]),
    SafeHavenModule,
  ],
  controllers: [AdminWalletController],
  providers: [WalletLedgerService, TransferLookupService],
  exports: [WalletLedgerService, TransferLookupService],
})
export class WalletLedgerModule {}
