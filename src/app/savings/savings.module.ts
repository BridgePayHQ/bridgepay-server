import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { SafeHavenModule } from '../../common/http/safehaven/safehaven.module';
import { Account, AccountSchema } from '../auth/schemas/account.schema';
import { Wallet, WalletSchema } from '../wallets/schemas/wallet.schema';
import {
  Transaction,
  TransactionSchema,
} from '../transactions/schemas/transaction.schema';
import {
  LedgerReconciliation,
  LedgerReconciliationSchema,
} from './schemas/ledger-reconciliation.schema';
import { SavingsController } from './controllers/savings.controller';
import { AdminSavingsController } from './controllers/admin-savings.controller';
import { SavingsAccessService } from './services/savings-access.service';
import { SavingsMovesService } from './services/savings-moves.service';
import { SavingsPlansService } from './services/savings-plans.service';
import { SavingsNotifier } from './services/savings-notifier.service';
import { SavingsAutoSaveService } from './services/savings-autosave.service';
import { SavingsMaturityService } from './services/savings-maturity.service';
import { SavingsPenaltySweepService } from './services/savings-penalty-sweep.service';
import { SavingsAdminService } from './services/savings-admin.service';
import { LedgerReconciliationService } from './services/ledger-reconciliation.service';

/**
 * Savings goals (SAVINGS_IMPLEMENTATION_PLAN.md §4). Plans are ledger
 * buckets inside the user's one SafeHaven sub-account; the plan, move and
 * penalty-sweep models come from the global SavingsLedgerModule.
 *
 * Off for users unless SAVINGS_ENABLED=true (and, if set, SAVINGS_ALLOWLIST).
 */
@Module({
  imports: [
    MongooseModule.forFeature([
      { name: Account.name, schema: AccountSchema },
      { name: Wallet.name, schema: WalletSchema },
      { name: Transaction.name, schema: TransactionSchema },
      { name: LedgerReconciliation.name, schema: LedgerReconciliationSchema },
    ]),
    SafeHavenModule,
  ],
  controllers: [SavingsController, AdminSavingsController],
  providers: [
    SavingsAccessService,
    SavingsMovesService,
    SavingsPlansService,
    SavingsNotifier,
    SavingsAutoSaveService,
    SavingsMaturityService,
    SavingsPenaltySweepService,
    SavingsAdminService,
    LedgerReconciliationService,
  ],
  exports: [SavingsPlansService, SavingsMovesService],
})
export class SavingsModule {}
