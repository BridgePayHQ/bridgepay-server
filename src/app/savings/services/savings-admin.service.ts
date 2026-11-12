import { HttpStatus, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { CustomException } from '@common/exceptions/custom.exception';
import { ErrorCodes } from '@common/exceptions/error-codes.enum';
import { Wallet, WalletDocument } from '../../wallets/schemas/wallet.schema';
import { SavingsPlan, SavingsPlanDocument } from '../schemas/savings-plan.schema';
import {
  SavingsMove,
  SavingsMoveDocument,
  SavingsMoveFailure,
  SavingsMoveStatus,
  savingsMoveMarkers,
} from '../schemas/savings-move.schema';
import { ResolveSavingsMoveDto } from '../dtos/savings.dto';
import { SavingsLedgerService } from './savings-ledger.service';
import { SavingsMovesService } from './savings-moves.service';
import { SavingsPlansService } from './savings-plans.service';

/** Operations views and tools for savings (plan §4.4 "Admin"). */
@Injectable()
export class SavingsAdminService {
  private readonly logger = new Logger(SavingsAdminService.name);

  constructor(
    @InjectModel(SavingsPlan.name)
    private readonly planModel: Model<SavingsPlanDocument>,
    @InjectModel(SavingsMove.name)
    private readonly moveModel: Model<SavingsMoveDocument>,
    @InjectModel(Wallet.name)
    private readonly walletModel: Model<WalletDocument>,
    private readonly ledger: SavingsLedgerService,
    private readonly moves: SavingsMovesService,
    private readonly plans: SavingsPlansService,
  ) {}

  /**
   * The wallet's components (master, saved, held, owed, available), the
   * savings breakdown, every plan and recent moves for one user.
   */
  async userSavings(userId: string) {
    const [wallet, saved, owed, plans, recent] = await Promise.all([
      this.walletModel.findOne({ user_id: userId, currency_code: 'NGN' }).lean(),
      this.ledger.savedBreakdown(userId),
      this.ledger.expectedOwed(userId),
      this.planModel.find({ user_id: userId }).sort({ created_at: -1 }).lean(),
      this.moveModel
        .find({ user_id: userId })
        .sort({ created_at: -1 })
        .limit(50)
        .lean(),
    ]);
    const now = new Date();
    return {
      available_kobo: wallet?.balance ?? 0,
      master_kobo: wallet?.master_balance ?? 0,
      master_synced_at: wallet?.master_synced_at ?? null,
      saved_kobo: wallet?.saved_kobo ?? 0,
      held_kobo: wallet?.held_kobo ?? 0,
      owed_kobo: wallet?.owed_kobo ?? 0,
      ledger_initialised: Boolean(wallet?.ledger_initialised_at),
      ...saved,
      unswept_penalties_kobo: owed.penalties_kobo,
      unswept_fees_kobo: owed.fees_kobo,
      plans: plans.map((p) => this.plans.toView(p, now)),
      recent_moves: recent.map((m) => this.plans.moveView(m)),
    };
  }

  /**
   * Settles a stuck move by hand. `resume` finishes the remaining steps
   * (always safe: the steps are replayable). `fail` closes a move whose
   * legs never ran; refused if any leg left a marker.
   */
  async resolveMove(adminId: string, moveId: string, dto: ResolveSavingsMoveDto) {
    const move = Types.ObjectId.isValid(moveId)
      ? await this.moveModel.findById(moveId)
      : null;
    if (!move) throw new NotFoundException('Savings move not found');
    if (
      move.status === SavingsMoveStatus.COMPLETED ||
      move.status === SavingsMoveStatus.FAILED
    ) {
      throw new CustomException(
        `This move is already ${move.status.toLowerCase()}.`,
        HttpStatus.BAD_REQUEST,
        ErrorCodes.INVALID_TRANSACTION,
      );
    }

    const resolution = { by: adminId, note: dto.note, at: new Date(), action: dto.action };
    if (dto.action === 'resume') {
      await this.moveModel.updateOne(
        { _id: move._id },
        { $set: { lease_until: null, resolution } },
      );
      await this.moves.apply(move);
    } else {
      const m = savingsMoveMarkers(move._id.toString());
      const markers = [m.hold, m.out, m.in];
      const legRan =
        move.status !== SavingsMoveStatus.PENDING ||
        (await this.planModel.exists({ _id: move.plan_id, pending_moves: { $in: [m.out, m.in] } })) ||
        (await this.walletModel.exists({ _id: move.wallet_id, pending_savings_moves: { $in: markers } }));
      if (legRan) {
        throw new CustomException(
          'Money already moved for this move; resume it instead.',
          HttpStatus.BAD_REQUEST,
          ErrorCodes.INVALID_TRANSACTION,
        );
      }
      await this.planModel.updateOne(
        { _id: move.plan_id },
        { $pull: { pending_moves: { $in: markers } } },
      );
      await this.moveModel.updateOne(
        { _id: move._id, status: SavingsMoveStatus.PENDING },
        {
          $set: {
            status: SavingsMoveStatus.FAILED,
            failure_reason: SavingsMoveFailure.RESOLVED_BY_OPS,
            resolution,
          },
        },
      );
    }
    this.logger.warn(
      `Savings move ${move.reference} resolved by admin ${adminId} (${dto.action}): ${dto.note}`,
    );
    const final = await this.moveModel.findById(move._id).lean();
    return final ? { ...this.plans.moveView(final), resolution: final.resolution } : null;
  }
}
