import { HttpStatus, Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { CustomException } from '@common/exceptions/custom.exception';
import { ErrorCodes } from '@common/exceptions/error-codes.enum';
import { formatKobo } from '@common/utils/money.util';
import { Wallet, WalletDocument } from '../../wallets/schemas/wallet.schema';
import {
  BalanceHold,
  BalanceHoldDocument,
} from '../../wallets/schemas/balance-hold.schema';
import { expectedOwed, OwedBreakdown } from '../../wallets/ledger-sums';
import {
  Transaction,
  TransactionDocument,
} from '../../transactions/schemas/transaction.schema';
import {
  OPEN_PLAN_STATUSES,
  SavingsPlan,
  SavingsPlanDocument,
  SavingsPlanType,
} from '../schemas/savings-plan.schema';
import {
  SAVINGS_MOVE_SETTLED,
  SavingsMove,
  SavingsMoveDocument,
  SavingsMoveKind,
} from '../schemas/savings-move.schema';
import {
  PENALTY_SWEEP_TAKEN,
  PenaltySweepStatus,
  SavingsPenaltySweep,
  SavingsPenaltySweepDocument,
} from '../schemas/savings-penalty-sweep.schema';
import {
  ConsumerFeeSweep,
  ConsumerFeeSweepDocument,
} from '../../transfers/schemas/consumer-fee-sweep.schema';
import {
  ConsumerPendingCredit,
  ConsumerPendingCreditDocument,
  pendingCreditsKobo,
} from '../../webhooks/schemas/consumer-pending-credit.schema';

export interface SavedBreakdown {
  flexible_kobo: number;
  fixed_kobo: number;
  total_saved_kobo: number;
  active_plans: number;
}

/**
 * Everything in a user's SafeHaven sub-account besides the available
 * balance, by part, read from the wallet's components (WalletLedgerService
 * keeps them; WALLET_BALANCE_MODEL.md):
 *   master (SafeHaven) = available + saved + held + owed
 */
export interface OutsideWallet {
  /** wallet.saved_kobo: Σ goal balances. */
  saved_kobo: number;
  /** The penalty part of owed, from the records. */
  unswept_penalties_kobo: number;
  /** The fee part of owed, from the records. */
  unswept_fees_kobo: number;
  /** wallet.held_kobo: outgoing payments SafeHaven hasn't confirmed. */
  in_flight_kobo: number;
  /** saved + owed (wallet components). */
  locked_kobo: number;
  /**
   * Credits held until SafeHaven's statement shows them (P0.6), as the
   * webhooks claimed them. Only their history row waits: the money (if
   * real) is already in master by the sync.
   */
  pending_credits_kobo: number;
}

/**
 * Read-only sums for savings and every place that shows or checks what is
 * locked (dashboard, admin, reconciliation, penalty sweep). Re-based on the
 * wallet components, so there is one source of truth; the record-based
 * sums remain for reconciliation, which checks the components against
 * them. Lives in a global module so those services can use it without
 * importing the savings feature module.
 */
@Injectable()
export class SavingsLedgerService {
  constructor(
    @InjectModel(SavingsPlan.name)
    private readonly planModel: Model<SavingsPlanDocument>,
    @InjectModel(SavingsMove.name)
    private readonly moveModel: Model<SavingsMoveDocument>,
    @InjectModel(SavingsPenaltySweep.name)
    private readonly sweepModel: Model<SavingsPenaltySweepDocument>,
    @InjectModel(Wallet.name)
    private readonly walletModel: Model<WalletDocument>,
    @InjectModel(Transaction.name)
    private readonly transactionModel: Model<TransactionDocument>,
    @InjectModel(ConsumerFeeSweep.name)
    private readonly feeSweepModel: Model<ConsumerFeeSweepDocument>,
    @InjectModel(ConsumerPendingCredit.name)
    private readonly pendingCreditModel: Model<ConsumerPendingCreditDocument>,
    @InjectModel(BalanceHold.name)
    private readonly holdModel: Model<BalanceHoldDocument>,
  ) {}

  private wallet(userId: string) {
    return this.walletModel
      .findOne({ user_id: userId, currency_code: 'NGN' })
      .select('balance saved_kobo held_kobo owed_kobo master_balance ledger_initialised_at')
      .lean();
  }

  /**
   * Outgoing payments held but not yet confirmed by SafeHaven: the
   * wallet's held_kobo (Σ active holds).
   */
  async transfersInFlightKobo(userId: string): Promise<number> {
    return (await this.wallet(userId))?.held_kobo ?? 0;
  }

  /**
   * INSUFFICIENT_FUNDS with what the apps need to offer "Move ₦X from
   * Flexible and send" (plan §0, §4.4). Savings are never used
   * automatically; the user must move money out first.
   */
  async insufficientFunds(
    userId: string,
    neededKobo: number,
    message?: string,
  ): Promise<CustomException> {
    const [wallet, saved] = await Promise.all([
      this.walletModel
        .findOne({ user_id: userId, currency_code: 'NGN' })
        .select('balance')
        .lean(),
      this.savedBreakdown(userId),
    ]);
    const availableKobo = Math.max(0, wallet?.balance ?? 0);
    const shortfallKobo = Math.max(0, neededKobo - availableKobo);
    return new CustomException(
      message ??
        `Your available balance is ₦${formatKobo(availableKobo)}, which is not enough for this.`,
      HttpStatus.BAD_REQUEST,
      ErrorCodes.INSUFFICIENT_FUNDS,
      {
        available_kobo: availableKobo,
        shortfall_kobo: shortfallKobo,
        flexible_saved_kobo: saved.flexible_kobo,
      },
    );
  }

  /** Σ plan balances by type. Every status: a non-open plan is always empty. */
  async savedBreakdown(userId: string): Promise<SavedBreakdown> {
    const rows = await this.planModel.aggregate<{
      _id: SavingsPlanType;
      total: number;
      open: number;
    }>([
      { $match: { user_id: userId } },
      {
        $group: {
          _id: '$type',
          total: { $sum: '$balance_kobo' },
          open: {
            $sum: { $cond: [{ $in: ['$status', OPEN_PLAN_STATUSES] }, 1, 0] },
          },
        },
      },
    ]);
    const flexible = rows.find((r) => r._id === SavingsPlanType.FLEXIBLE);
    const fixed = rows.find((r) => r._id === SavingsPlanType.FIXED);
    const flexibleKobo = flexible?.total ?? 0;
    const fixedKobo = fixed?.total ?? 0;
    return {
      flexible_kobo: flexibleKobo,
      fixed_kobo: fixedKobo,
      total_saved_kobo: flexibleKobo + fixedKobo,
      active_plans: (flexible?.open ?? 0) + (fixed?.open ?? 0),
    };
  }

  async savedKobo(userId: string): Promise<number> {
    return (await this.savedBreakdown(userId)).total_saved_kobo;
  }

  /** Break penalties the user owes BridgePay, ever (moves in the balances). */
  async penaltiesOwedKobo(userId: string): Promise<number> {
    const [row] = await this.moveModel.aggregate<{ total: number }>([
      {
        $match: {
          user_id: userId,
          kind: SavingsMoveKind.BREAK,
          status: { $in: SAVINGS_MOVE_SETTLED },
        },
      },
      { $group: { _id: null, total: { $sum: '$penalty_kobo' } } },
    ]);
    return row?.total ?? 0;
  }

  /**
   * Penalties already swept, or possibly swept (pending / under review):
   * what the penalty sweep must not take again.
   */
  async penaltiesSweptKobo(userId: string): Promise<number> {
    const [row] = await this.sweepModel.aggregate<{ total: number }>([
      { $match: { user_id: userId, status: { $in: PENALTY_SWEEP_TAKEN } } },
      { $group: { _id: null, total: { $sum: '$amount_kobo' } } },
    ]);
    return row?.total ?? 0;
  }

  /**
   * What the wallet's owed_kobo should be, from the records (fees on
   * settled transfers + break penalties − sweeps settled in the ledger).
   */
  expectedOwed(userId: string): Promise<OwedBreakdown> {
    return expectedOwed(
      {
        transaction: this.transactionModel,
        feeSweep: this.feeSweepModel,
        move: this.moveModel,
        penaltySweep: this.sweepModel,
        hold: this.holdModel,
      },
      userId,
    );
  }

  /** Penalties still sitting in the user's SafeHaven sub-account (records). */
  async unsweptPenaltiesKobo(userId: string): Promise<number> {
    return (await this.expectedOwed(userId)).penalties_kobo;
  }

  /**
   * BridgePay fees on completed consumer transfers still sitting in the
   * user's SafeHaven sub-account (records, P0.7): fees on transfers swept
   * by ConsumerFeeSweepService (meta.fee_sweep_tracked) less sweeps settled
   * in the ledger. Older transfers were swept with no record and are not
   * counted.
   */
  async unsweptFeesKobo(userId: string): Promise<number> {
    return (await this.expectedOwed(userId)).fees_kobo;
  }

  /**
   * Money in the user's SafeHaven sub-account that is not theirs to spend
   * and not in flight: savings plus BridgePay's unswept fees and penalties
   * (wallet saved_kobo + owed_kobo).
   */
  async lockedKobo(userId: string): Promise<number> {
    const w = await this.wallet(userId);
    return (w?.saved_kobo ?? 0) + (w?.owed_kobo ?? 0);
  }

  /** Credits held for statement confirmation (see OutsideWallet). */
  pendingCreditsKobo(userId: string): Promise<number> {
    return pendingCreditsKobo(this.pendingCreditModel, userId);
  }

  /**
   * The parts besides the available balance, read together: the wallet
   * components, with owed split into fees and penalties from the records.
   */
  async outsideWallet(userId: string): Promise<OutsideWallet> {
    const [w, owed, pending] = await Promise.all([
      this.wallet(userId),
      this.expectedOwed(userId),
      this.pendingCreditsKobo(userId),
    ]);
    const saved = w?.saved_kobo ?? 0;
    return {
      saved_kobo: saved,
      unswept_penalties_kobo: owed.penalties_kobo,
      unswept_fees_kobo: owed.fees_kobo,
      in_flight_kobo: w?.held_kobo ?? 0,
      locked_kobo: saved + (w?.owed_kobo ?? 0),
      pending_credits_kobo: pending,
    };
  }

  /** True while a move is between its two legs for this user. */
  async hasMoveInFlight(userId: string): Promise<boolean> {
    return Boolean(
      await this.planModel.exists({
        user_id: userId,
        'pending_moves.0': { $exists: true },
      }),
    );
  }

  /** Admin: penalties BridgePay actually received (completed sweeps only). */
  async collectedPenaltiesKobo(): Promise<number> {
    const [row] = await this.sweepModel.aggregate<{ total: number }>([
      { $match: { status: PenaltySweepStatus.COMPLETED } },
      { $group: { _id: null, total: { $sum: '$amount_kobo' } } },
    ]);
    return row?.total ?? 0;
  }
}
