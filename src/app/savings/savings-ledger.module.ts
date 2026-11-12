import { Global, Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { SavingsPlan, SavingsPlanSchema } from './schemas/savings-plan.schema';
import { SavingsMove, SavingsMoveSchema } from './schemas/savings-move.schema';
import {
  SavingsPenaltySweep,
  SavingsPenaltySweepSchema,
} from './schemas/savings-penalty-sweep.schema';
import { SavingsLedgerService } from './services/savings-ledger.service';
import {
  ConsumerFeeSweep,
  ConsumerFeeSweepSchema,
} from '../transfers/schemas/consumer-fee-sweep.schema';
import {
  ConsumerPendingCredit,
  ConsumerPendingCreditSchema,
} from '../webhooks/schemas/consumer-pending-credit.schema';
import { Wallet, WalletSchema } from '../wallets/schemas/wallet.schema';
import { BalanceHold, BalanceHoldSchema } from '../wallets/schemas/balance-hold.schema';
import {
  Transaction,
  TransactionSchema,
} from '../transactions/schemas/transaction.schema';

/**
 * The savings models and read-only sums, global so the dashboard, transfers,
 * admin and reconciliation can see savings without importing SavingsModule
 * (which depends on several of them).
 */
@Global()
@Module({
  imports: [
    MongooseModule.forFeature([
      { name: SavingsPlan.name, schema: SavingsPlanSchema },
      { name: SavingsMove.name, schema: SavingsMoveSchema },
      { name: SavingsPenaltySweep.name, schema: SavingsPenaltySweepSchema },
      { name: Wallet.name, schema: WalletSchema },
      { name: Transaction.name, schema: TransactionSchema },
      // Consumer transfer fee sweeps (P0.7): unswept fees are locked money.
      { name: ConsumerFeeSweep.name, schema: ConsumerFeeSweepSchema },
      // Consumer credits held for statement confirmation (P0.6).
      { name: ConsumerPendingCredit.name, schema: ConsumerPendingCreditSchema },
      // Balance holds: which transfer fees are still covered by a hold.
      { name: BalanceHold.name, schema: BalanceHoldSchema },
    ]),
  ],
  providers: [SavingsLedgerService],
  exports: [MongooseModule, SavingsLedgerService],
})
export class SavingsLedgerModule {}
