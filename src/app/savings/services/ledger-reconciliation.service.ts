import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { Cron } from '@nestjs/schedule';
import { FilterQuery, Model } from 'mongoose';
import type { PaginateModel } from 'mongoose';
import { SafeHavenService } from '@common/http/safehaven/safehaven.service';
import { nairaToKobo } from '@common/utils/money.util';
import { Account, AccountDocument } from '../../auth/schemas/account.schema';
import { Wallet, WalletDocument } from '../../wallets/schemas/wallet.schema';
import {
  BalanceHold,
  BalanceHoldDocument,
} from '../../wallets/schemas/balance-hold.schema';
import { openHoldsKobo, plansKobo } from '../../wallets/ledger-sums';
import { WalletLedgerService } from '../../wallets/services/wallet-ledger.service';
import { isSafeHavenMocked } from '../../merchants/safehaven-mock';
import { SavingsPlan, SavingsPlanDocument } from '../schemas/savings-plan.schema';
import {
  LedgerReconciliation,
  LedgerReconciliationDocument,
  ReconciliationStatus,
} from '../schemas/ledger-reconciliation.schema';
import { lagosDate } from '../savings-config';
import { SavingsLedgerService } from './savings-ledger.service';

/** Pause between SafeHaven account reads, so the job stays well under rate limits. */
const READ_GAP_MS = 250;

/**
 * Daily per-user check of the wallet ledger (P0.9, WALLET_BALANCE_MODEL.md),
 * with an ops alert on any difference:
 *   - master_balance vs SafeHaven's live balance (a difference means a
 *     missed webhook; it is corrected by a sync and still reported);
 *   - saved_kobo vs Σ goal balances;
 *   - held_kobo vs Σ open balance holds;
 *   - owed_kobo vs unswept fees + penalties from the sweep records.
 * An available balance below zero (SafeHaven holds less than savings +
 * holds + owed) is reported too.
 *
 * Always on, except when SafeHaven is mocked (local dev and tests).
 */
@Injectable()
export class LedgerReconciliationService {
  private readonly logger = new Logger(LedgerReconciliationService.name);
  private running = false;

  constructor(
    @InjectModel(LedgerReconciliation.name)
    private readonly reconModel: PaginateModel<LedgerReconciliationDocument>,
    @InjectModel(Account.name)
    private readonly accountModel: Model<AccountDocument>,
    @InjectModel(Wallet.name)
    private readonly walletModel: Model<WalletDocument>,
    @InjectModel(SavingsPlan.name)
    private readonly planModel: Model<SavingsPlanDocument>,
    @InjectModel(BalanceHold.name)
    private readonly holdModel: Model<BalanceHoldDocument>,
    private readonly ledger: SavingsLedgerService,
    private readonly walletLedger: WalletLedgerService,
    private readonly configService: ConfigService,
    private readonly safeHavenService: SafeHavenService,
  ) {}

  @Cron('0 0 3 * * *', { timeZone: 'Africa/Lagos' })
  async runDaily(): Promise<void> {
    if (!this.isEnabled() || this.running) return;
    this.running = true;
    const runDate = lagosDate(new Date());
    let checked = 0;
    let mismatches = 0;
    try {
      const cursor = this.accountModel
        .find({ safehaven_id: { $ne: null } })
        .select('user_id')
        .lean()
        .cursor();
      for await (const account of cursor) {
        const result = await this.reconcileUser(account.user_id, runDate);
        checked++;
        if (result.status === ReconciliationStatus.MISMATCH) mismatches++;
        await new Promise((r) => setTimeout(r, READ_GAP_MS));
      }
    } finally {
      this.running = false;
    }
    const line = `Ledger reconciliation ${runDate}: ${checked} users checked, ${mismatches} mismatches`;
    if (mismatches > 0) this.logger.error(line);
    else this.logger.log(line);
  }

  /** Checks one user now and stores the result (also used by the admin endpoint). */
  async reconcileUser(
    userId: string,
    runDate = `adhoc-${new Date().toISOString()}`,
  ): Promise<LedgerReconciliation> {
    const account = await this.accountModel.findOne({ user_id: userId }).lean();
    let wallet = await this.walletModel
      .findOne({ user_id: userId, currency_code: 'NGN' })
      .lean();
    const base = {
      user_id: userId,
      run_date: runDate,
      wallet_kobo: wallet?.balance ?? 0,
    };
    if (!account?.safehaven_id || !wallet) {
      return this.store({ ...base, status: ReconciliationStatus.SKIPPED, note: 'No SafeHaven account or wallet' });
    }
    if (
      (wallet.pending_savings_moves ?? []).length > 0 ||
      (await this.ledger.hasMoveInFlight(userId))
    ) {
      return this.store({ ...base, status: ReconciliationStatus.SKIPPED, note: 'A savings move was in flight' });
    }
    if (!wallet.ledger_initialised_at) {
      // Fills in the components from SafeHaven and the records.
      await this.walletLedger.syncMaster(userId, { reason: 'reconciliation' });
      wallet = await this.walletModel.findById(wallet._id).lean();
      if (!wallet?.ledger_initialised_at) {
        return this.store({ ...base, status: ReconciliationStatus.SKIPPED, note: 'Wallet not on the ledger model yet' });
      }
    }

    let safehavenKobo: number;
    try {
      const live = await this.safeHavenService
        .accounts()
        .getAccount(account.safehaven_id);
      if (live.accountBalance === undefined || live.accountBalance === null) {
        throw new Error('SafeHaven returned no accountBalance');
      }
      safehavenKobo = nairaToKobo(live.accountBalance);
    } catch (err) {
      return this.store({
        ...base,
        status: ReconciliationStatus.ERROR,
        note: err instanceof Error ? err.message : String(err),
      });
    }

    const [plans, holds, owed, pending] = await Promise.all([
      plansKobo(this.planModel, userId),
      openHoldsKobo(this.holdModel, userId),
      this.ledger.expectedOwed(userId),
      this.ledger.pendingCreditsKobo(userId),
    ]);
    const master = wallet.master_balance ?? 0;
    const saved = wallet.saved_kobo ?? 0;
    const held = wallet.held_kobo ?? 0;
    const owedKobo = wallet.owed_kobo ?? 0;
    const difference = safehavenKobo - master;
    const problems: string[] = [];
    if (difference !== 0) problems.push(`master ${master} vs SafeHaven ${safehavenKobo}`);
    if (saved !== plans) problems.push(`saved ${saved} vs goals ${plans}`);
    if (held !== holds) problems.push(`held ${held} vs open holds ${holds}`);
    if (owedKobo !== owed.total_kobo) problems.push(`owed ${owedKobo} vs unswept ${owed.total_kobo}`);
    if (wallet.balance < 0) problems.push(`available ${wallet.balance} below zero`);

    let corrected = false;
    if (difference !== 0) {
      const synced = await this.walletLedger.syncMaster(userId, { reason: 'reconciliation' });
      corrected = synced.ok && synced.fetched;
    }
    const status = problems.length
      ? ReconciliationStatus.MISMATCH
      : ReconciliationStatus.MATCH;
    if (status === ReconciliationStatus.MISMATCH) {
      this.logger.error(
        `Ledger mismatch for user ${userId}: ${problems.join('; ')}${corrected ? ' (master corrected by a sync)' : ''}`,
      );
    }
    return this.store({
      ...base,
      status,
      safehaven_kobo: safehavenKobo,
      master_kobo: master,
      saved_kobo: saved,
      plans_kobo: plans,
      held_kobo: held,
      holds_kobo: holds,
      in_flight_kobo: held,
      owed_kobo: owedKobo,
      expected_owed_kobo: owed.total_kobo,
      unswept_penalties_kobo: owed.penalties_kobo,
      unswept_fees_kobo: owed.fees_kobo,
      pending_credits_kobo: pending,
      difference_kobo: difference,
      master_corrected: corrected,
      note: problems.length ? problems.join('; ') : null,
    });
  }

  async list(query: { status?: ReconciliationStatus; page?: number; limit?: number }) {
    const filter: FilterQuery<LedgerReconciliationDocument> = {};
    if (query.status) filter.status = query.status;
    return this.reconModel.paginate(filter, {
      page: query.page ?? 1,
      limit: query.limit ?? 20,
      sort: { created_at: -1 },
      lean: true,
    });
  }

  private async store(
    row: Partial<LedgerReconciliation> & { user_id: string; run_date: string },
  ): Promise<LedgerReconciliation> {
    return (await this.reconModel
      .findOneAndUpdate(
        { user_id: row.user_id, run_date: row.run_date },
        { $set: row },
        { upsert: true, new: true },
      )
      .lean()) as LedgerReconciliation;
  }

  private isEnabled(): boolean {
    return !isSafeHavenMocked(this.configService);
  }
}
