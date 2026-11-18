import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { Cron, CronExpression } from '@nestjs/schedule';
import { Model } from 'mongoose';
import { ulid } from 'ulid';
import { SafeHavenService } from '@common/http/safehaven/safehaven.service';
import { Account, AccountDocument } from '../../auth/schemas/account.schema';
import { Wallet, WalletDocument } from '../../wallets/schemas/wallet.schema';
import { classifyProviderFailure } from '../../merchants/provider-outcome';
import { isSafeHavenMocked } from '../../merchants/safehaven-mock';
import {
  SAVINGS_MOVE_SETTLED,
  SavingsMove,
  SavingsMoveDocument,
  SavingsMoveKind,
} from '../schemas/savings-move.schema';
import {
  PenaltySweepStatus,
  SavingsPenaltySweep,
  SavingsPenaltySweepDocument,
} from '../schemas/savings-penalty-sweep.schema';
import { SavingsLedgerService } from './savings-ledger.service';
import { WalletLedgerService } from '../../wallets/services/wallet-ledger.service';
import {
  NOT_FOUND_RELEASE_AFTER_MS,
  TransferLookupService,
} from '../../wallets/services/transfer-lookup.service';

/** A sweep in review is asked about again this often, until SafeHaven answers. */
const REVIEW_RECHECK_MS = 60 * 60 * 1_000;

const OPEN = [PenaltySweepStatus.PENDING, PenaltySweepStatus.PROCESSING];
/** Not worth a transfer below ₦50; it waits for the next run. */
export const MIN_PENALTY_SWEEP_KOBO = 5_000;
/** A pending sweep older than this was interrupted mid-request. */
const STALE_PENDING_MS = 30 * 60 * 1_000;
/** A processing sweep with no answer after this goes to review. */
const REVIEW_AFTER_MS = 24 * 60 * 60 * 1_000;

/**
 * Moves early-break penalties out of each user's SafeHaven sub-account into
 * BridgePay's revenue account, once a day (plan §4.5, D9). Copies
 * MerchantFeeSweepService: record first, then the transfer, then the status
 * query; anything unclear goes to review (not swept again meanwhile).
 *
 * A penalty is in the wallet's owed_kobo from the break until its sweep
 * COMPLETES; then WalletLedgerService.settleSweep takes it off owed and
 * master together (once). Takes min(owed, backed), after a live sync:
 *   owed   = penalties ever owed − sweeps that took (or may have taken) money
 *   backed = owed_kobo + min(0, available): the part of owed SafeHaven
 *            actually holds beyond the user's savings and holds
 * so the user's own money is never taken.
 *
 * Off unless SAVINGS_PENALTY_SWEEP_ENABLED is "true".
 */
@Injectable()
export class SavingsPenaltySweepService {
  private readonly logger = new Logger(SavingsPenaltySweepService.name);

  constructor(
    @InjectModel(SavingsPenaltySweep.name)
    private readonly sweepModel: Model<SavingsPenaltySweepDocument>,
    @InjectModel(SavingsMove.name)
    private readonly moveModel: Model<SavingsMoveDocument>,
    @InjectModel(Account.name)
    private readonly accountModel: Model<AccountDocument>,
    @InjectModel(Wallet.name)
    private readonly walletModel: Model<WalletDocument>,
    private readonly ledger: SavingsLedgerService,
    private readonly configService: ConfigService,
    private readonly safeHavenService: SafeHavenService,
    private readonly walletLedger: WalletLedgerService,
    private readonly transferLookup: TransferLookupService,
  ) {}

  /** 02:30 Lagos, after the merchant fee sweep. */
  @Cron('0 30 2 * * *', { timeZone: 'Africa/Lagos' })
  async sweepAll(): Promise<void> {
    if (!this.revenueAccount()) return;
    const userIds = await this.moveModel.distinct('user_id', {
      kind: SavingsMoveKind.BREAK,
      status: { $in: SAVINGS_MOVE_SETTLED },
      penalty_kobo: { $gt: 0 },
    });
    for (const userId of userIds) {
      try {
        await this.sweepOne(userId);
      } catch (err) {
        this.logger.error(`Penalty sweep failed for user ${userId}`, err);
      }
    }
  }

  /** Chases sweeps SafeHaven hasn't given a final answer on. */
  @Cron(CronExpression.EVERY_10_MINUTES)
  async pollProcessing(): Promise<void> {
    if (!this.isEnabled()) return;
    // Completed sweeps not yet taken off owed/master (a crash after completion).
    const done = await this.sweepModel
      .find({ status: PenaltySweepStatus.COMPLETED, ledger_settled_at: null })
      .select('_id')
      .limit(200)
      .lean();
    for (const sweep of done) {
      await this.walletLedger
        .settleSweep('penalty', String(sweep._id))
        .catch((err) => this.logger.error(`Settling penalty sweep ${String(sweep._id)} failed`, err));
    }
    const stale = await this.sweepModel.find({
      status: PenaltySweepStatus.PENDING,
      created_at: { $lt: new Date(Date.now() - STALE_PENDING_MS) },
    });
    for (const sweep of stale) {
      await this.settle(
        sweep,
        PenaltySweepStatus.NEEDS_REVIEW,
        'Left pending: check with SafeHaven whether it was sent',
      );
    }
    // In review: the penalty still counts as owed, so keep asking SafeHaven.
    const open = await this.sweepModel.find({
      $or: [
        { status: PenaltySweepStatus.PROCESSING },
        {
          status: PenaltySweepStatus.NEEDS_REVIEW,
          updated_at: { $lt: new Date(Date.now() - REVIEW_RECHECK_MS) },
        },
      ],
    });
    for (const sweep of open) {
      if (
        sweep.status === PenaltySweepStatus.PROCESSING &&
        Date.now() - sweep.created_at.getTime() > REVIEW_AFTER_MS
      ) {
        await this.settle(
          sweep,
          PenaltySweepStatus.NEEDS_REVIEW,
          'No final status from SafeHaven within 24 hours',
        );
        continue;
      }
      try {
        const found = await this.transferLookup.lookup({
          reference: sweep.reference,
          sessionId: sweep.provider_session_id,
          userId: sweep.user_id,
          side: 'Debit',
          at: sweep.created_at,
        });
        if (found.sessionId && found.sessionId !== sweep.provider_session_id) {
          await this.sweepModel.updateOne({ _id: sweep._id }, { $set: { provider_session_id: found.sessionId } });
        }
        if (found.status === 'not_found') {
          // Never left the account: failed, so the next daily run sweeps the penalty again.
          if (Date.now() - sweep.created_at.getTime() >= NOT_FOUND_RELEASE_AFTER_MS) {
            await this.settle(sweep, PenaltySweepStatus.FAILED, found.detail);
          }
        } else {
          await this.applyStatus(sweep, found.status);
        }
      } catch (err) {
        this.logger.warn(
          `Status query failed for penalty sweep ${sweep.reference}: ${err instanceof Error ? err.message : String(err)}`,
        );
      } finally {
        await this.sweepModel.updateOne(
          { _id: sweep._id },
          { $inc: { status_checks: 1 } },
        );
      }
    }
  }

  async sweepOne(
    userId: string,
  ): Promise<{ swept: boolean; reason?: string; amount_kobo?: number }> {
    const revenueAccount = this.revenueAccount();
    if (!revenueAccount) return { swept: false, reason: 'sweeping is off' };

    const account = await this.accountModel.findOne({ user_id: userId });
    if (!account?.safehaven_id || !account.account_number) {
      return { swept: false, reason: 'no SafeHaven account' };
    }
    if (await this.sweepModel.exists({ user_id: userId, status: { $in: OPEN } })) {
      return { swept: false, reason: 'a sweep is still open' };
    }
    const wallet = await this.walletModel
      .findOne({ user_id: userId, currency_code: 'NGN' })
      .lean();
    // Mid-move, one side is debited and the other not yet credited.
    if (
      !wallet ||
      (wallet.pending_savings_moves ?? []).length > 0 ||
      (await this.ledger.hasMoveInFlight(userId))
    ) {
      return { swept: false, reason: 'money is moving in savings' };
    }

    const synced = await this.walletLedger.syncMaster(userId, { reason: 'penalty sweep' });
    if (!synced.ok || !synced.fetched || !synced.wallet?.ledger_initialised_at) {
      return { swept: false, reason: 'SafeHaven balance unavailable' };
    }
    const w = synced.wallet;
    const [owedKobo, sweptKobo] = await Promise.all([
      this.ledger.penaltiesOwedKobo(userId),
      this.ledger.penaltiesSweptKobo(userId),
    ]);
    const owed = owedKobo - sweptKobo;
    const backed = (w.owed_kobo ?? 0) + Math.min(0, w.balance);
    const amountKobo = Math.max(0, Math.min(owed, backed));
    if (amountKobo < MIN_PENALTY_SWEEP_KOBO) {
      return { swept: false, reason: 'below the minimum', amount_kobo: amountKobo };
    }

    // Record first: money never moves without a record of it. The unique
    // open_for_user index stops a second server sweeping the same user.
    let sweep: SavingsPenaltySweepDocument;
    try {
      sweep = await this.sweepModel.create({
        user_id: userId,
        reference: `BPT-SVP-${ulid()}`,
        amount_kobo: amountKobo,
        owed_kobo: owedKobo,
        status: PenaltySweepStatus.PENDING,
        open_for_user: userId,
      });
    } catch {
      return { swept: false, reason: 'a sweep is already running' };
    }

    let requested = false;
    try {
      const bankCode =
        this.configService.get<string>('SAFEHAVEN_BANK_CODE') ?? '999240';
      const enquiry = await this.safeHavenService.transfers().nameEnquiry({
        bankCode,
        accountNumber: revenueAccount,
      });
      requested = true;
      const response = await this.safeHavenService.transfers().transfer({
        nameEnquiryReference: enquiry.sessionId,
        debitAccountNumber: account.account_number,
        beneficiaryBankCode: bankCode,
        beneficiaryAccountNumber: revenueAccount,
        beneficiaryAccountName: enquiry.accountName,
        amount: amountKobo / 100,
        narration: `BridgePay savings fee ${sweep.reference}`,
        paymentReference: sweep.reference,
        saveBeneficiary: false,
      });
      await this.sweepModel.updateOne(
        { _id: sweep._id },
        {
          $set: {
            status: PenaltySweepStatus.PROCESSING,
            provider_session_id: response.sessionId ?? null,
          },
        },
      );
      sweep.status = PenaltySweepStatus.PROCESSING;
      await this.applyStatus(sweep, response.status ?? 'pending');
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      const nothingMoved =
        !requested || classifyProviderFailure(err) !== 'unknown';
      await this.settle(
        sweep,
        nothingMoved ? PenaltySweepStatus.FAILED : PenaltySweepStatus.NEEDS_REVIEW,
        reason,
      );
    }
    return { swept: true, amount_kobo: amountKobo };
  }


  private async applyStatus(
    sweep: SavingsPenaltySweepDocument,
    status: string,
  ): Promise<void> {
    const s = status.toLowerCase();
    if (s === 'completed') {
      await this.settle(sweep, PenaltySweepStatus.COMPLETED, null);
    } else if (['failed', 'reversed', 'canceled', 'cancelled'].includes(s)) {
      await this.settle(sweep, PenaltySweepStatus.FAILED, `SafeHaven reported ${status}`);
    }
  }

  private async settle(
    sweep: SavingsPenaltySweepDocument,
    status: PenaltySweepStatus,
    reason: string | null,
  ): Promise<void> {
    const stillOpen = OPEN.includes(status);
    // A sweep in review can still be settled on SafeHaven's answer.
    const from =
      status === PenaltySweepStatus.NEEDS_REVIEW ? OPEN : [...OPEN, PenaltySweepStatus.NEEDS_REVIEW];
    const res = await this.sweepModel.updateOne(
      { _id: sweep._id, status: { $in: from } },
      {
        $set: {
          status,
          failure_reason: reason,
          ...(status === PenaltySweepStatus.COMPLETED && { completed_at: new Date() }),
        },
        ...(!stillOpen && { $unset: { open_for_user: 1 } }),
      },
    );
    if (res.modifiedCount === 1 && status === PenaltySweepStatus.COMPLETED) {
      // The penalty left SafeHaven: off owed and master together, once.
      try {
        await this.walletLedger.settleSweep('penalty', String(sweep._id));
      } catch (err) {
        this.logger.error(
          `Penalty sweep ${sweep.reference} completed but the ledger wasn't updated; the next run retries`,
          err,
        );
      }
    }
    if (status === PenaltySweepStatus.NEEDS_REVIEW) {
      this.logger.error(
        `Penalty sweep ${sweep.reference} for user ${sweep.user_id} needs review: ${reason}`,
      );
    }
  }

  private isEnabled(): boolean {
    return (
      this.configService.get<string>('SAVINGS_PENALTY_SWEEP_ENABLED') === 'true' &&
      !isSafeHavenMocked(this.configService)
    );
  }

  private revenueAccount(): string | null {
    if (!this.isEnabled()) return null;
    const account = this.configService.get<string>('SAFEHAVEN_REVENUE_ACCOUNT');
    if (!account) {
      this.logger.warn(
        'SAVINGS_PENALTY_SWEEP_ENABLED is on but SAFEHAVEN_REVENUE_ACCOUNT is not set; nothing swept',
      );
      return null;
    }
    return account;
  }
}
