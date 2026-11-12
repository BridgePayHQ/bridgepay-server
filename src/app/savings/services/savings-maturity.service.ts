import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import {
  SavingsPlan,
  SavingsPlanDocument,
  SavingsPlanStatus,
  SavingsPlanType,
} from '../schemas/savings-plan.schema';
import {
  SavingsMoveInitiator,
  SavingsMoveKind,
  SavingsMoveStatus,
} from '../schemas/savings-move.schema';
import { SavingsMovesService } from './savings-moves.service';
import { SavingsNotifier } from './savings-notifier.service';
import { SavingsPlansService } from './savings-plans.service';

const BATCH = 500;

/**
 * Maturity (plan §4.5, D4): a Locked goal past its date becomes MATURED and
 * its money moves to the wallet automatically. Always runs, even with the
 * kill switch on: users are never locked out of their money.
 */
@Injectable()
export class SavingsMaturityService {
  private readonly logger = new Logger(SavingsMaturityService.name);

  constructor(
    @InjectModel(SavingsPlan.name)
    private readonly planModel: Model<SavingsPlanDocument>,
    private readonly plans: SavingsPlansService,
    private readonly moves: SavingsMovesService,
    private readonly notifier: SavingsNotifier,
  ) {}

  @Cron(CronExpression.EVERY_HOUR)
  async runDue(now: Date = new Date()): Promise<number> {
    const due = await this.planModel
      .find({
        type: SavingsPlanType.FIXED,
        $or: [
          { status: SavingsPlanStatus.ACTIVE, maturity_at: { $lte: now } },
          // Matured earlier, payout not done yet (a move was in flight).
          { status: SavingsPlanStatus.MATURED, balance_kobo: { $gt: 0 } },
        ],
      })
      .limit(BATCH);
    for (const plan of due) {
      try {
        await this.payOut(plan);
      } catch (err) {
        this.logger.error(
          `Maturity payout failed for plan ${plan._id.toString()}`,
          err,
        );
      }
    }
    return due.length;
  }

  async payOut(found: SavingsPlanDocument): Promise<void> {
    const plan = await this.plans.matureIfDue(found);
    if (plan.status !== SavingsPlanStatus.MATURED || plan.balance_kobo <= 0) {
      return;
    }
    // Takes the whole balance, so wait until nothing else is moving.
    if (plan.pending_moves.length > 0) return;

    const planId = plan._id.toString();
    const move = await this.moves.start({
      userId: plan.user_id,
      plan,
      kind: SavingsMoveKind.MATURITY_PAYOUT,
      amountKobo: plan.balance_kobo,
      // Per balance: if a deposit landed and the first try failed, the
      // retry for the new balance is a new move.
      idempotencyKey: `maturity:${planId}:${plan.balance_kobo}`,
      initiatedBy: SavingsMoveInitiator.CRON,
    });
    if (move.status !== SavingsMoveStatus.COMPLETED) return;

    this.logger.log(
      `Savings plan ${planId} matured; paid ${move.amount_kobo} kobo to the wallet`,
    );
    await this.notifier.notify(
      plan.user_id,
      planId,
      'Goal matured',
      `Your ${plan.name} goal has matured. ${this.notifier.naira(move.amount_kobo)} is now in your available balance.`,
    );
  }
}
