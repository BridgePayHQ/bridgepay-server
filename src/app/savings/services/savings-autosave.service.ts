import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { UserStatus } from '@common/enums/status.enum';
import { User, UserDocument } from '../../users/schemas/user.schema';
import {
  SavingsPlan,
  SavingsPlanDocument,
  SavingsPlanStatus,
  SavingsPlanType,
} from '../schemas/savings-plan.schema';
import {
  SavingsMoveFailure,
  SavingsMoveInitiator,
  SavingsMoveKind,
  SavingsMoveStatus,
} from '../schemas/savings-move.schema';
import {
  AUTO_SAVE_MAX_SKIPS,
  lagosDate,
  nextAutoSaveRun,
} from '../savings-config';
import { SavingsAccessService } from './savings-access.service';
import { SavingsMovesService } from './savings-moves.service';
import { SavingsNotifier } from './savings-notifier.service';

const BATCH = 500;

/**
 * Auto-save (plan §4.5, D5). Runs on the consent the user gave with their
 * PIN when they turned it on. Each period runs once: the move's key is
 * `auto:<planId>:<runDate>`, so a second job run (or a second server)
 * finds the same move. Short wallet: skip and notify; pause after
 * AUTO_SAVE_MAX_SKIPS skips in a row.
 */
@Injectable()
export class SavingsAutoSaveService {
  private readonly logger = new Logger(SavingsAutoSaveService.name);

  constructor(
    @InjectModel(SavingsPlan.name)
    private readonly planModel: Model<SavingsPlanDocument>,
    @InjectModel(User.name) private readonly userModel: Model<UserDocument>,
    private readonly moves: SavingsMovesService,
    private readonly access: SavingsAccessService,
    private readonly notifier: SavingsNotifier,
  ) {}

  @Cron('0 */15 * * * *')
  async runDue(now: Date = new Date()): Promise<number> {
    const due = await this.planModel
      .find({
        status: SavingsPlanStatus.ACTIVE,
        'auto_save.enabled': true,
        'auto_save.next_run_at': { $lte: now },
      })
      .limit(BATCH);
    for (const plan of due) {
      try {
        await this.runOne(plan, now);
      } catch (err) {
        this.logger.error(
          `Auto-save failed for plan ${plan._id.toString()}`,
          err,
        );
      }
    }
    return due.length;
  }

  async runOne(plan: SavingsPlanDocument, now: Date): Promise<void> {
    const auto = plan.auto_save;
    const runAt = auto.next_run_at;
    if (!auto.enabled || !runAt || !auto.frequency) return;
    const planId = plan._id.toString();
    // Missed periods (downtime) don't pile up: the next run is after now.
    const nextRun = nextAutoSaveRun(
      auto.frequency,
      auto.day,
      now > runAt ? now : runAt,
    );

    const blocked =
      (plan.type === SavingsPlanType.FIXED &&
        !!plan.maturity_at &&
        plan.maturity_at <= now) ||
      !this.access.isOpenFor(plan.user_id) ||
      !(await this.userModel.exists({
        _id: plan.user_id,
        status: UserStatus.ACTIVE,
      }));

    let outcome: 'saved' | 'skipped' | 'none' = 'none';
    let amountKobo = auto.amount_kobo;
    if (!blocked) {
      const move = await this.moves.start({
        userId: plan.user_id,
        plan,
        kind: SavingsMoveKind.AUTO_SAVE,
        amountKobo: auto.amount_kobo,
        idempotencyKey: `auto:${planId}:${lagosDate(runAt)}`,
        initiatedBy: SavingsMoveInitiator.CRON,
      });
      amountKobo = move.amount_kobo;
      if (move.status === SavingsMoveStatus.COMPLETED) outcome = 'saved';
      else if (move.failure_reason === SavingsMoveFailure.INSUFFICIENT_WALLET) {
        outcome = 'skipped';
      }
    }

    // Advance once: only the actor that moves next_run_at off this run
    // counts the skip and notifies.
    const skips = outcome === 'skipped' ? auto.skipped_in_a_row + 1 : 0;
    const pause = skips >= AUTO_SAVE_MAX_SKIPS;
    const set: Record<string, unknown> = {
      'auto_save.next_run_at': nextRun,
      'auto_save.last_run_at': now,
    };
    if (outcome !== 'none') set['auto_save.skipped_in_a_row'] = skips;
    if (pause) set['auto_save.enabled'] = false;
    const advanced = await this.planModel.updateOne(
      {
        _id: plan._id,
        'auto_save.enabled': true,
        'auto_save.next_run_at': runAt,
      },
      { $set: set },
    );
    if (advanced.modifiedCount === 0) return;

    const amount = this.notifier.naira(amountKobo);
    if (outcome === 'saved') {
      await this.notifier.notify(
        plan.user_id,
        planId,
        'Auto-save done',
        `${amount} was saved to your ${plan.name} goal.`,
      );
    } else if (outcome === 'skipped') {
      await this.notifier.notify(
        plan.user_id,
        planId,
        pause ? 'Auto-save paused' : 'Auto-save skipped',
        pause
          ? `Auto-save for your ${plan.name} goal was skipped ${skips} times in a row because your balance was too low, so we've paused it. Turn it back on any time.`
          : `We couldn't save ${amount} to your ${plan.name} goal because your available balance was too low.`,
      );
    }
  }
}
