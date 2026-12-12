import { HttpStatus, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { InjectModel } from '@nestjs/mongoose';
import { FilterQuery, Model } from 'mongoose';
import { ulid } from 'ulid';
import { CustomException } from '@common/exceptions/custom.exception';
import { ErrorCodes } from '@common/exceptions/error-codes.enum';
import { TransactionStatus } from '@common/schemas/status.schema';
import { koboToNaira } from '@common/utils/money.util';
import { Wallet, WalletDocument } from '../../wallets/schemas/wallet.schema';
import {
  Transaction,
  TransactionDocument,
  TransactionMode,
  TransactionType,
} from '../../transactions/schemas/transaction.schema';
import { NotificationService } from '../../notifications/notification.service';
import { WalletLedgerService } from '../../wallets/services/wallet-ledger.service';
import {
  SavingsPlan,
  SavingsPlanDocument,
  SavingsPlanStatus,
  SavingsPlanType,
} from '../schemas/savings-plan.schema';
import {
  INTO_PLAN_KINDS,
  SavingsMove,
  SavingsMoveDocument,
  SavingsMoveFailure,
  SavingsMoveInitiator,
  SavingsMoveKind,
  SavingsMoveStatus,
  savingsMoveMarkers,
} from '../schemas/savings-move.schema';
import { EMERGENCY_BREAK_ENABLED } from '../savings-config';

/** How long one actor may hold a move while applying its legs. */
const MOVE_LEASE_MS = 60 * 1_000;
/** A move still open after this long was interrupted; the job finishes it. */
export const SAVINGS_MOVE_RESUME_AFTER_MS = 60_000;

export interface StartMoveInput {
  userId: string;
  plan: SavingsPlanDocument;
  kind: SavingsMoveKind;
  amountKobo: number;
  penaltyKobo?: number;
  idempotencyKey: string;
  initiatedBy: SavingsMoveInitiator;
  closePlan?: boolean;
}

/**
 * Moving money between a user's wallet and their savings plans.
 *
 * Copies merchants' PurposeMovesService. There are no multi-document
 * transactions, so a move is a record plus steps that are each one atomic,
 * guarded update which leaves a marker and does nothing if its marker is
 * already there:
 *
 * Into a plan (DEPOSIT, AUTO_SAVE):
 *   0. write the move as PENDING, take the lease;
 *   1. hold the plan (marker only; it must be ACTIVE), so it can't close;
 *   2. wallet leg: available → saved_kobo, only if available covers it
 *      (WalletLedgerService.savingsIn, the same guard a transfer's hold
 *      uses, so a deposit racing a transfer can't both pass);
 *   3. credit the plan.
 * Out of a plan (WITHDRAWAL, BREAK, MATURITY_PAYOUT):
 *   1. debit the plan, only if it has the money and the rules allow it
 *      (a Locked goal's early withdrawal, kind BREAK, is checked against
 *      the 50% limit and marked used in the same update);
 *   2. wallet leg: saved_kobo −= amount; for a break owed_kobo += penalty
 *      (savingsOut), so available rises by amount − penalty.
 * No money moves at SafeHaven: master is untouched. saved_kobo always
 * equals Σ plan balances once a move's markers are cleared.
 * Then: mark APPLIED, write the one Transaction row (reference = the move's
 * BPV- reference, unique), clear the markers, mark COMPLETED.
 *
 * The request, a retry with the same idempotency key and the recovery job
 * can all run `apply` on the same move, in any order, and the balances
 * change exactly once.
 */
@Injectable()
export class SavingsMovesService {
  private readonly logger = new Logger(SavingsMovesService.name);

  constructor(
    @InjectModel(SavingsMove.name)
    private readonly moveModel: Model<SavingsMoveDocument>,
    @InjectModel(SavingsPlan.name)
    private readonly planModel: Model<SavingsPlanDocument>,
    @InjectModel(Wallet.name)
    private readonly walletModel: Model<WalletDocument>,
    @InjectModel(Transaction.name)
    private readonly transactionModel: Model<TransactionDocument>,
    private readonly notificationService: NotificationService,
    private readonly ledger: WalletLedgerService,
  ) {}

  /**
   * Records and applies a move. The same idempotency key is the same move:
   * a retry finishes the original instead of starting a second one.
   * Returns the move with its final status (COMPLETED or FAILED).
   */
  async start(input: StartMoveInput): Promise<SavingsMoveDocument> {
    const existing = await this.moveModel.findOne({
      user_id: input.userId,
      idempotency_key: input.idempotencyKey,
    });
    if (existing) {
      if (existing.plan_id !== input.plan._id.toString()) {
        throw new CustomException(
          'This idempotency key was already used for another goal.',
          HttpStatus.CONFLICT,
          ErrorCodes.IDEMPOTENCY_KEY_REUSED,
        );
      }
      await this.apply(existing);
      return existing;
    }

    // Money into a goal comes out of available, so read SafeHaven first
    // (also fills in a wallet that predates the ledger model). A failed
    // read keeps the stored master; the guarded wallet leg still applies.
    const wallet = INTO_PLAN_KINDS.includes(input.kind)
      ? (
          await this.ledger.syncMaster(input.userId, {
            reason: 'savings deposit',
            // Auto-save runs many plans at once: spare SafeHaven's rate limit.
            minIntervalMs:
              input.initiatedBy === SavingsMoveInitiator.CRON ? 60_000 : undefined,
          })
        ).wallet
      : await this.walletModel
          .findOne({ user_id: input.userId, currency_code: 'NGN' })
          .select('_id')
          .lean();
    if (!wallet) throw new NotFoundException('Wallet not found');

    let move: SavingsMoveDocument;
    try {
      move = await this.moveModel.create({
        user_id: input.userId,
        plan_id: input.plan._id.toString(),
        wallet_id: wallet._id.toString(),
        kind: input.kind,
        amount_kobo: input.amountKobo,
        penalty_kobo: input.penaltyKobo ?? 0,
        status: SavingsMoveStatus.PENDING,
        reference: `BPV-${ulid()}`,
        idempotency_key: input.idempotencyKey,
        initiated_by: input.initiatedBy,
        plan_name: input.plan.name,
        plan_type: input.plan.type,
        close_plan: input.closePlan ?? false,
      });
    } catch (err) {
      // Two requests with the same key raced; the unique index picked one.
      const winner = await this.moveModel.findOne({
        user_id: input.userId,
        idempotency_key: input.idempotencyKey,
      });
      if (!winner) throw err;
      move = winner;
    }
    await this.apply(move);
    return move;
  }

  /** Finishes moves a crashed or restarted process left open. */
  @Cron(CronExpression.EVERY_MINUTE)
  async resumeInterrupted(now: Date = new Date()): Promise<number> {
    const open = await this.moveModel
      .find({
        status: { $in: [SavingsMoveStatus.PENDING, SavingsMoveStatus.APPLIED] },
        created_at: {
          $lt: new Date(now.getTime() - SAVINGS_MOVE_RESUME_AFTER_MS),
        },
      })
      .limit(200);
    for (const move of open) {
      try {
        await this.apply(move);
        this.logger.warn(
          `Savings move ${move.reference} was interrupted and has been ${move.status === SavingsMoveStatus.FAILED ? 'closed as failed' : 'completed'}`,
        );
      } catch (err) {
        this.logger.error(`Could not resume savings move ${move.reference}`, err);
      }
    }
    return open.length;
  }

  /**
   * Closes a plan that is empty and has nothing in flight. One guarded
   * write, so a close racing a deposit can never close a plan with money.
   */
  async closeIfEmpty(planId: string, userId: string): Promise<boolean> {
    const res = await this.planModel.updateOne(
      {
        _id: planId,
        user_id: userId,
        balance_kobo: 0,
        'pending_moves.0': { $exists: false },
        status: {
          $in: [
            SavingsPlanStatus.ACTIVE,
            SavingsPlanStatus.MATURED,
            SavingsPlanStatus.BROKEN,
          ],
        },
      },
      {
        $set: {
          status: SavingsPlanStatus.CLOSED,
          closed_at: new Date(),
          'auto_save.enabled': false,
          break_quote: null,
        },
      },
    );
    return res.modifiedCount === 1;
  }

  // ─── Applying a move ──────────────────────────────────────────────────────

  /**
   * Idempotent: runs the steps that have not run and leaves the rest alone.
   * Updates the passed document to where the move ended up.
   */
  async apply(move: SavingsMoveDocument): Promise<void> {
    await this.refresh(move);
    if (
      move.status === SavingsMoveStatus.COMPLETED ||
      move.status === SavingsMoveStatus.FAILED
    ) {
      return;
    }

    if (move.status === SavingsMoveStatus.PENDING) {
      // Only one actor applies the legs at a time.
      const now = new Date();
      const leased = await this.moveModel.findOneAndUpdate(
        {
          _id: move._id,
          status: SavingsMoveStatus.PENDING,
          $or: [
            { lease_until: null },
            { lease_until: { $exists: false } },
            { lease_until: { $lt: now } },
          ],
        },
        { $set: { lease_until: new Date(now.getTime() + MOVE_LEASE_MS) } },
        { new: true },
      );
      if (!leased) return this.awaitOtherActor(move);

      const ok = INTO_PLAN_KINDS.includes(move.kind)
        ? await this.applyIntoPlan(move)
        : await this.applyOutOfPlan(move);
      if (!ok) return;

      // FAILED is accepted too: if another actor closed the record while
      // this one was applying the legs, the legs win and the record says so.
      await this.moveModel.updateOne(
        {
          _id: move._id,
          status: { $in: [SavingsMoveStatus.PENDING, SavingsMoveStatus.FAILED] },
        },
        {
          $set: {
            status: SavingsMoveStatus.APPLIED,
            failure_reason: null,
            wallet_balance_after: move.wallet_balance_after,
          },
        },
      );
      move.status = SavingsMoveStatus.APPLIED;
      move.failure_reason = null;
    }

    // Both legs are in the balances.
    await this.writeTransaction(move);
    await this.clearMarkers(move);
    if (move.close_plan) await this.closeIfEmpty(move.plan_id, move.user_id);

    const completedAt = new Date();
    const done = await this.moveModel.updateOne(
      { _id: move._id, status: SavingsMoveStatus.APPLIED },
      {
        $set: { status: SavingsMoveStatus.COMPLETED, completed_at: completedAt },
      },
    );
    move.status = SavingsMoveStatus.COMPLETED;
    move.completed_at = completedAt;
    if (done.modifiedCount === 1) await this.emitUpdates(move);
  }

  /** Wallet → plan. Returns false if the move failed (nothing moved). */
  private async applyIntoPlan(move: SavingsMoveDocument): Promise<boolean> {
    const markers = savingsMoveMarkers(move._id.toString());

    // 1. Hold the plan: it must still be ACTIVE, and can't close from now on.
    const held = await this.planModel.updateOne(
      {
        _id: move.plan_id,
        user_id: move.user_id,
        status: SavingsPlanStatus.ACTIVE,
        pending_moves: { $ne: markers.hold },
      },
      { $push: { pending_moves: markers.hold } },
    );
    if (
      held.modifiedCount === 0 &&
      !(await this.planHasMarker(move.plan_id, markers.hold))
    ) {
      await this.fail(move, SavingsMoveFailure.PLAN_NOT_OPEN);
      return false;
    }

    // 2. Wallet leg: available → saved, guarded by the available balance.
    const debited = await this.ledger.savingsIn(
      move.wallet_id,
      markers.out,
      move.amount_kobo,
    );
    if (debited) {
      move.wallet_balance_after = debited.balance;
    } else if (!(await this.walletHasMarker(move.wallet_id, markers.out))) {
      // The money is not there. Nothing moved; release the hold.
      await this.clearMarkers(move);
      await this.fail(move, SavingsMoveFailure.INSUFFICIENT_WALLET);
      return false;
    }

    // 3. Credit the plan (held, so it is still open).
    await this.planModel.updateOne(
      { _id: move.plan_id, pending_moves: { $ne: markers.in } },
      {
        $inc: { balance_kobo: move.amount_kobo },
        $push: { pending_moves: markers.in },
      },
    );
    return true;
  }

  /** Plan → wallet. Returns false if the move failed (nothing moved). */
  private async applyOutOfPlan(move: SavingsMoveDocument): Promise<boolean> {
    const markers = savingsMoveMarkers(move._id.toString());
    const base: FilterQuery<SavingsPlanDocument> = {
      _id: move.plan_id,
      user_id: move.user_id,
      pending_moves: { $ne: markers.out },
    };
    let filter: FilterQuery<SavingsPlanDocument>;
    const update: Record<string, unknown> = {
      $inc: { balance_kobo: -move.amount_kobo },
      $push: { pending_moves: markers.out },
    };

    switch (move.kind) {
      case SavingsMoveKind.WITHDRAWAL:
        filter = {
          ...base,
          balance_kobo: { $gte: move.amount_kobo },
          $or: [
            { type: SavingsPlanType.FLEXIBLE, status: SavingsPlanStatus.ACTIVE },
            { status: SavingsPlanStatus.MATURED },
          ],
        };
        break;
      case SavingsMoveKind.BREAK:
        // A Locked goal's one early withdrawal: not used before, at most 50%
        // of the balance right now (balance ≥ 2 × amount), nothing else in
        // flight. Checked and marked used in this one update, so two taps
        // or two devices can't both take it. The goal stays ACTIVE and locked.
        filter = {
          ...base,
          type: SavingsPlanType.FIXED,
          status: SavingsPlanStatus.ACTIVE,
          // TEMPORARY emergency break: up to 100%, any number of times.
          ...(EMERGENCY_BREAK_ENABLED
            ? { balance_kobo: { $gte: move.amount_kobo } }
            : { early_withdrawn_at: null, balance_kobo: { $gte: move.amount_kobo * 2 } }),
          'pending_moves.0': { $exists: false },
        };
        update.$set = {
          early_withdrawn_at: new Date(),
          early_withdrawn_kobo: move.amount_kobo,
          break_quote: null,
        };
        break;
      case SavingsMoveKind.MATURITY_PAYOUT:
        filter = {
          ...base,
          status: SavingsPlanStatus.MATURED,
          balance_kobo: move.amount_kobo,
          'pending_moves.0': { $exists: false },
        };
        break;
      default:
        throw new Error(`Not a move out of a plan: ${move.kind}`);
    }

    // 1. Debit the plan.
    const debited = await this.planModel.updateOne(filter, update);
    if (
      debited.modifiedCount === 0 &&
      !(await this.planHasMarker(move.plan_id, markers.out))
    ) {
      await this.fail(move, await this.whyPlanDebitFailed(move));
      return false;
    }

    // 2. Wallet leg: saved −= amount (a break's penalty becomes owed).
    const credited = await this.ledger.savingsOut(
      move.wallet_id,
      markers.in,
      move.amount_kobo,
      move.penalty_kobo ?? 0,
    );
    if (credited) move.wallet_balance_after = credited.balance;
    return true;
  }

  private async whyPlanDebitFailed(
    move: SavingsMoveDocument,
  ): Promise<SavingsMoveFailure> {
    const plan = await this.planModel
      .findById(move.plan_id)
      .select('balance_kobo status type early_withdrawn_at')
      .lean();
    if (!plan) return SavingsMoveFailure.PLAN_NOT_OPEN;
    if (move.kind === SavingsMoveKind.BREAK) {
      return plan.status === SavingsPlanStatus.ACTIVE &&
        (EMERGENCY_BREAK_ENABLED // TEMPORARY emergency break
          ? plan.balance_kobo < move.amount_kobo
          : plan.early_withdrawn_at || plan.balance_kobo < move.amount_kobo * 2)
        ? SavingsMoveFailure.EARLY_WITHDRAWAL_NOT_ALLOWED
        : SavingsMoveFailure.PLAN_NOT_OPEN;
    }
    if (move.kind === SavingsMoveKind.WITHDRAWAL) {
      return plan.balance_kobo < move.amount_kobo
        ? SavingsMoveFailure.INSUFFICIENT_PLAN
        : SavingsMoveFailure.PLAN_NOT_OPEN;
    }
    return plan.balance_kobo !== move.amount_kobo
      ? SavingsMoveFailure.BALANCE_CHANGED
      : SavingsMoveFailure.PLAN_NOT_OPEN;
  }

  /**
   * The move's one row in the transactions table, seen from the wallet.
   * Written once: the reference is unique, so a replay hits the duplicate
   * key and leaves the first row alone.
   */
  private async writeTransaction(move: SavingsMoveDocument): Promise<void> {
    if (await this.transactionModel.exists({ reference: move.reference })) {
      return;
    }
    const into = INTO_PLAN_KINDS.includes(move.kind);
    const penaltyKobo = move.penalty_kobo ?? 0;
    let balance = move.wallet_balance_after;
    if (balance == null) {
      const wallet = await this.walletModel
        .findById(move.wallet_id)
        .select('balance')
        .lean();
      balance = wallet?.balance ?? null;
    }

    const type =
      move.kind === SavingsMoveKind.BREAK
        ? TransactionType.SAVINGS_BREAK
        : into
          ? TransactionType.SAVINGS_DEPOSIT
          : TransactionType.SAVINGS_WITHDRAWAL;

    try {
      await this.transactionModel.create({
        user_id: move.user_id,
        amount: move.amount_kobo,
        fee: {
          bridgepay_fee: 0,
          vat: 0,
          safehaven_fee: 0,
          safehaven_vat: 0,
          safehaven_stamp_duty: 0,
          // The penalty, so the row shows the net the wallet received.
          total_bridgepay: koboToNaira(penaltyKobo),
        },
        balance,
        currency_code: 'NGN',
        description: this.describe(move),
        reference: move.reference,
        type,
        mode: into ? TransactionMode.DEBIT : TransactionMode.CREDIT,
        status: TransactionStatus.COMPLETED,
        meta: {
          channel: 'Savings',
          savings_plan_id: move.plan_id,
          plan_name: move.plan_name,
          plan_type: move.plan_type,
          move_reference: move.reference,
          move_kind: move.kind,
          ...(move.kind === SavingsMoveKind.AUTO_SAVE && { auto_save: true }),
          ...(move.kind === SavingsMoveKind.MATURITY_PAYOUT && {
            matured: true,
          }),
          ...(move.kind === SavingsMoveKind.BREAK && {
            penalty_kobo: penaltyKobo,
          }),
          ...(move.close_plan && { plan_closed: true }),
        },
      });
    } catch (err) {
      if ((err as { code?: number }).code === 11000) return; // already written
      throw err;
    }
  }

  private describe(move: SavingsMoveDocument): string {
    const goal = `${move.plan_name} goal`;
    switch (move.kind) {
      case SavingsMoveKind.DEPOSIT:
        return `Moved to ${goal}`;
      case SavingsMoveKind.AUTO_SAVE:
        return `Auto-save to ${goal}`;
      case SavingsMoveKind.MATURITY_PAYOUT:
        return `${goal} matured`;
      case SavingsMoveKind.BREAK:
        return `Early withdrawal from ${goal}`;
      case SavingsMoveKind.WITHDRAWAL:
        return move.close_plan ? `${goal} closed` : `Withdrawn from ${goal}`;
    }
  }

  /** Real-time refresh for the apps (plan §4.6 "Socket"). */
  private async emitUpdates(move: SavingsMoveDocument): Promise<void> {
    try {
      const [wallet, plan] = await Promise.all([
        this.walletModel.findById(move.wallet_id).select('balance').lean(),
        this.planModel.findById(move.plan_id).select('balance_kobo status').lean(),
      ]);
      if (wallet) {
        this.notificationService.emitBalanceUpdate(move.user_id, wallet.balance);
      }
      this.notificationService.emitSocketEvent(move.user_id, 'savings_update', {
        plan_id: move.plan_id,
        kind: move.kind,
        reference: move.reference,
        plan_balance_kobo: plan?.balance_kobo ?? 0,
        plan_status: plan?.status ?? null,
        wallet_balance_kobo: wallet?.balance ?? null,
      });
    } catch (err) {
      this.logger.warn(
        `Could not emit savings updates for ${move.reference}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  /**
   * Another actor holds the lease: wait for where it ends up rather than
   * applying the legs again. Still going after a few seconds: say so, and
   * the recovery job finishes it.
   */
  private async awaitOtherActor(move: SavingsMoveDocument): Promise<void> {
    for (let i = 0; i < 20; i++) {
      await new Promise((resolve) => setTimeout(resolve, 150));
      await this.refresh(move);
      if (move.status !== SavingsMoveStatus.PENDING) {
        if (move.status === SavingsMoveStatus.APPLIED) return this.apply(move);
        return;
      }
    }
    throw new CustomException(
      'This savings move is still being processed. Check your goal in a moment.',
      HttpStatus.CONFLICT,
      ErrorCodes.RESOURCE_CONFLICT,
    );
  }

  private async refresh(move: SavingsMoveDocument): Promise<void> {
    const current = await this.moveModel
      .findById(move._id)
      .select('status failure_reason wallet_balance_after completed_at')
      .lean();
    if (!current) return;
    move.status = current.status;
    move.failure_reason = current.failure_reason;
    move.completed_at = current.completed_at;
    if (current.wallet_balance_after != null) {
      move.wallet_balance_after = current.wallet_balance_after;
    }
  }

  private async fail(
    move: SavingsMoveDocument,
    reason: SavingsMoveFailure,
  ): Promise<void> {
    await this.moveModel.updateOne(
      { _id: move._id, status: SavingsMoveStatus.PENDING },
      { $set: { status: SavingsMoveStatus.FAILED, failure_reason: reason } },
    );
    move.status = SavingsMoveStatus.FAILED;
    move.failure_reason = reason;
  }

  private async planHasMarker(planId: string, marker: string): Promise<boolean> {
    return Boolean(
      await this.planModel.exists({ _id: planId, pending_moves: marker }),
    );
  }

  private async walletHasMarker(
    walletId: string,
    marker: string,
  ): Promise<boolean> {
    return Boolean(
      await this.walletModel.exists({
        _id: walletId,
        pending_savings_moves: marker,
      }),
    );
  }

  private async clearMarkers(move: SavingsMoveDocument): Promise<void> {
    const m = savingsMoveMarkers(move._id.toString());
    const all = [m.hold, m.out, m.in];
    await Promise.all([
      this.planModel.updateOne(
        { _id: move.plan_id },
        { $pull: { pending_moves: { $in: all } } },
      ),
      this.walletModel.updateOne(
        { _id: move.wallet_id },
        { $pull: { pending_savings_moves: { $in: all } } },
      ),
    ]);
  }
}
