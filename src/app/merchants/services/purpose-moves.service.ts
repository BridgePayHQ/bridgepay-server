import {
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { ulid } from 'ulid';
import { CustomException } from '@common/exceptions/custom.exception';
import { ValidationException } from '@common/exceptions/validation.exception';
import { ErrorCodes } from '@common/exceptions/error-codes.enum';
import { PayLinkHoldService } from './pay-link-hold.service';
import {
  MerchantDocument,
  MerchantStatus,
  OrganisationType,
} from '../schemas/merchant.schema';
import {
  Purpose,
  PurposeDocument,
  PurposeStatus,
} from '../schemas/purpose.schema';
import {
  PurposeMove,
  PurposeMoveDocument,
  PurposeMoveStatus,
  moveMarkers,
} from '../schemas/purpose-move.schema';
import { MovePurposeMoneyDto } from '../dtos/purposes.dto';
import { assertRole, CAN_MOVE_MONEY } from '../merchant-roles';
import { MerchantsService } from './merchants.service';

/** How long one actor may hold a move while applying its legs. */
const MOVE_LEASE_MS = 60 * 1_000;

/** A move still open after this long was interrupted; the job finishes it. */
export const MOVE_RESUME_AFTER_MS = 60_000;

const NO_MONEY = 'Insufficient balance in the source';
const NO_DESTINATION = 'The destination no longer exists';

/**
 * Moving money between a business's pockets.
 *
 * There is no multi-document transaction to lean on, so a move is a record
 * plus steps that are each safe to replay. Every step is one atomic update
 * that both does its work and leaves a marker in the purpose's
 * `pending_moves`, and does nothing if its marker is already there:
 *
 *   0. write the move as PENDING;
 *   1. hold the destination (marker only), so it cannot be deleted mid-move;
 *   2. debit the source, only if it has the money;
 *   3. credit the destination;
 *   4. mark the move APPLIED, clear the markers, mark it COMPLETED.
 *
 * The request, a retry with the same idempotency key and the recovery job
 * can therefore all run `apply` on the same move, in any order and at the
 * same time, and the balances change exactly once. A process that dies
 * between any two steps leaves a move the job completes: money is never
 * lost and never doubled.
 */
@Injectable()
export class PurposeMovesService {
  private readonly logger = new Logger(PurposeMovesService.name);

  constructor(
    @InjectModel(PurposeMove.name)
    private readonly moveModel: Model<PurposeMoveDocument>,
    @InjectModel(Purpose.name)
    private readonly purposeModel: Model<PurposeDocument>,
    private readonly merchantsService: MerchantsService,
    /** Moving held payment link money would carry it past the 24-hour hold. */
    @Optional()
    private readonly payLinkHold?: PayLinkHoldService,
  ) {}

  async move(
    staffId: string,
    dto: MovePurposeMoneyDto,
    idempotencyKey: string,
  ) {
    const { merchant, staff } = await this.merchantsService.getContext(staffId);
    assertRole(staff, CAN_MOVE_MONEY, 'move money between pockets');
    this.assertCanMove(merchant);
    const merchantId = merchant._id.toString();

    // The same key is the same request: finish it if it was interrupted.
    const existing = await this.moveModel.findOne({
      merchant_id: merchantId,
      idempotency_key: idempotencyKey,
    });
    if (existing) return this.settle(existing);

    if (dto.from_purpose_id === dto.to_purpose_id) {
      throw new ValidationException('Choose two different pockets.', {
        to_purpose_id: ['This is the pocket the money is already in.'],
      });
    }
    const [from, to] = await Promise.all([
      this.findActive(merchantId, dto.from_purpose_id),
      this.findActive(merchantId, dto.to_purpose_id),
    ]);
    // A friendly early answer; the guarded debit below is what decides.
    if (dto.amount_kobo > from.balance_kobo) {
      throw this.insufficient(from.name, from.balance_kobo);
    }
    await this.payLinkHold?.assertAvailable(
      merchantId,
      from,
      dto.amount_kobo,
      'move',
    );

    let move: PurposeMoveDocument;
    try {
      move = await this.moveModel.create({
        merchant_id: merchantId,
        from_purpose_id: from._id.toString(),
        to_purpose_id: to._id.toString(),
        amount_kobo: dto.amount_kobo,
        initiated_by: staffId,
        status: PurposeMoveStatus.PENDING,
        reference: `BPM-${ulid()}`,
        idempotency_key: idempotencyKey,
      });
    } catch (err) {
      // Two requests with the same key raced; the unique index picked one.
      const winner = await this.moveModel.findOne({
        merchant_id: merchantId,
        idempotency_key: idempotencyKey,
      });
      if (!winner) throw err;
      return this.settle(winner);
    }
    return this.settle(move);
  }

  /** Finishes moves a crashed or restarted process left open. */
  @Cron(CronExpression.EVERY_MINUTE)
  async resumeInterrupted(now: Date = new Date()): Promise<number> {
    const open = await this.moveModel.find({
      status: {
        $in: [PurposeMoveStatus.PENDING, PurposeMoveStatus.APPLIED],
      },
      created_at: { $lt: new Date(now.getTime() - MOVE_RESUME_AFTER_MS) },
    });
    for (const move of open) {
      try {
        await this.apply(move);
        this.logger.warn(
          `Move ${move.reference} was interrupted and has been ${move.status === PurposeMoveStatus.FAILED ? 'closed as failed' : 'completed'}`,
        );
      } catch (err) {
        this.logger.error(`Could not resume move ${move.reference}`, err);
      }
    }
    return open.length;
  }

  // ─── Applying a move ──────────────────────────────────────────────────────

  /** Applies whatever is left of the move and answers the caller. */
  private async settle(move: PurposeMoveDocument) {
    await this.apply(move);
    const [from, to] = await Promise.all([
      this.purposeModel.findById(move.from_purpose_id).lean(),
      this.purposeModel.findById(move.to_purpose_id).lean(),
    ]);
    if (move.status === PurposeMoveStatus.FAILED) {
      if (move.failure_reason === NO_DESTINATION) {
        throw new NotFoundException('Pocket not found');
      }
      throw this.insufficient(from?.name ?? 'That pocket', from?.balance_kobo);
    }
    return {
      id: move._id.toString(),
      reference: move.reference,
      status: 'completed' as const,
      amount_kobo: move.amount_kobo,
      from: {
        id: move.from_purpose_id,
        name: from?.name ?? 'Pocket',
        balance_kobo: from?.balance_kobo ?? 0,
      },
      to: {
        id: move.to_purpose_id,
        name: to?.name ?? 'Pocket',
        balance_kobo: to?.balance_kobo ?? 0,
      },
      created_at: move.created_at.toISOString(),
    };
  }

  /**
   * Idempotent: runs the steps that have not run and leaves the rest alone.
   * Updates `move.status` to where the move ended up.
   */
  private async apply(move: PurposeMoveDocument): Promise<void> {
    const markers = moveMarkers(move._id.toString());
    const current = await this.moveModel
      .findById(move._id)
      .select('status failure_reason')
      .lean();
    if (current) {
      move.status = current.status;
      move.failure_reason = current.failure_reason;
    }
    if (
      move.status === PurposeMoveStatus.COMPLETED ||
      move.status === PurposeMoveStatus.FAILED
    ) {
      return;
    }

    if (move.status === PurposeMoveStatus.PENDING) {
      // Only one actor applies the legs: the request, its retry and the
      // recovery job race for the lease, and the others wait for its result.
      const now = new Date();
      const leased = await this.moveModel.findOneAndUpdate(
        {
          _id: move._id,
          status: PurposeMoveStatus.PENDING,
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

      // 1. Hold the destination so it cannot be deleted while money is on
      //    its way (deleting needs an empty `pending_moves`).
      const held = await this.purposeModel.updateOne(
        {
          _id: move.to_purpose_id,
          status: PurposeStatus.ACTIVE,
          pending_moves: { $ne: markers.hold },
        },
        { $push: { pending_moves: markers.hold } },
      );
      if (
        held.modifiedCount === 0 &&
        !(await this.hasMarker(move.to_purpose_id, markers.hold))
      ) {
        return this.fail(move, NO_DESTINATION);
      }

      // 2. Debit the source, guarded by its balance.
      const debit = await this.purposeModel.updateOne(
        {
          _id: move.from_purpose_id,
          balance_kobo: { $gte: move.amount_kobo },
          pending_moves: { $ne: markers.out },
        },
        {
          $inc: { balance_kobo: -move.amount_kobo },
          $push: { pending_moves: markers.out },
        },
      );
      if (
        debit.modifiedCount === 0 &&
        !(await this.hasMarker(move.from_purpose_id, markers.out))
      ) {
        // The money is not there. Nothing has moved; release the hold.
        await this.clearMarkers(move);
        return this.fail(move, NO_MONEY);
      }

      // 3. Credit the destination.
      await this.purposeModel.updateOne(
        { _id: move.to_purpose_id, pending_moves: { $ne: markers.in } },
        {
          $inc: { balance_kobo: move.amount_kobo },
          $push: { pending_moves: markers.in },
        },
      );
      // FAILED is accepted too: if another actor closed the record while this
      // one was applying the legs, the legs win and the record must say so.
      await this.moveModel.updateOne(
        {
          _id: move._id,
          status: {
            $in: [PurposeMoveStatus.PENDING, PurposeMoveStatus.FAILED],
          },
        },
        { $set: { status: PurposeMoveStatus.APPLIED, failure_reason: null } },
      );
      move.status = PurposeMoveStatus.APPLIED;
      move.failure_reason = null;
    }

    // 4. Both legs are in the balances: the markers have done their job.
    await this.clearMarkers(move);
    const completedAt = new Date();
    await this.moveModel.updateOne(
      { _id: move._id, status: PurposeMoveStatus.APPLIED },
      {
        $set: {
          status: PurposeMoveStatus.COMPLETED,
          completed_at: completedAt,
        },
      },
    );
    move.status = PurposeMoveStatus.COMPLETED;
    move.completed_at = completedAt;
  }

  /**
   * Another actor holds the lease and is applying the legs: wait for where
   * it ends up rather than applying them again. Still going after a few
   * seconds: say so, and the recovery job finishes it.
   */
  private async awaitOtherActor(move: PurposeMoveDocument): Promise<void> {
    for (let i = 0; i < 20; i++) {
      await new Promise((resolve) => setTimeout(resolve, 150));
      const current = await this.moveModel
        .findById(move._id)
        .select('status failure_reason completed_at')
        .lean();
      if (current && current.status !== PurposeMoveStatus.PENDING) {
        move.status = current.status;
        move.failure_reason = current.failure_reason;
        if (current.status === PurposeMoveStatus.APPLIED)
          return this.apply(move);
        return;
      }
    }
    throw new CustomException(
      'This move is still being processed. Check your pockets in a moment.',
      HttpStatus.CONFLICT,
      ErrorCodes.RESOURCE_CONFLICT,
    );
  }

  private async fail(move: PurposeMoveDocument, reason: string): Promise<void> {
    await this.moveModel.updateOne(
      { _id: move._id, status: PurposeMoveStatus.PENDING },
      { $set: { status: PurposeMoveStatus.FAILED, failure_reason: reason } },
    );
    move.status = PurposeMoveStatus.FAILED;
    move.failure_reason = reason;
  }

  private async hasMarker(purposeId: string, marker: string): Promise<boolean> {
    return Boolean(
      await this.purposeModel.exists({ _id: purposeId, pending_moves: marker }),
    );
  }

  private async clearMarkers(move: PurposeMoveDocument): Promise<void> {
    const markers = moveMarkers(move._id.toString());
    await this.purposeModel.updateMany(
      { _id: { $in: [move.from_purpose_id, move.to_purpose_id] } },
      {
        $pull: {
          pending_moves: { $in: [markers.hold, markers.out, markers.in] },
        },
      },
    );
  }

  // ─── Helpers ──────────────────────────────────────────────────────────────

  /**
   * Pockets are a business tool. A non-profit's purposes hold money donors
   * gave for a stated purpose, so it is not moved between them here.
   */
  private assertCanMove(merchant: MerchantDocument): void {
    let reason: string | null = null;
    if (merchant.type !== OrganisationType.BUSINESS) {
      reason = 'Moving money between pockets is available to businesses only.';
    } else if (
      merchant.status !== MerchantStatus.ACTIVE &&
      merchant.status !== MerchantStatus.PENDING_APPROVAL &&
      // Moving between its own pockets sends nothing out, so a compliance
      // hold doesn't stop it.
      merchant.status !== MerchantStatus.UNDER_REVIEW
    ) {
      reason =
        'This organisation’s account is not active. Please contact support.';
    }
    if (reason) {
      throw new CustomException(
        reason,
        HttpStatus.FORBIDDEN,
        ErrorCodes.INSUFFICIENT_PERMISSIONS,
      );
    }
  }

  private insufficient(name: string, balanceKobo?: number): CustomException {
    return new CustomException(
      balanceKobo === undefined
        ? `${name} does not have enough for this move.`
        : `${name} has ₦${(balanceKobo / 100).toLocaleString('en-NG')} in it, which is not enough for this move.`,
      HttpStatus.BAD_REQUEST,
      ErrorCodes.INSUFFICIENT_FUNDS,
    );
  }

  private async findActive(
    merchantId: string,
    purposeId: string,
  ): Promise<PurposeDocument> {
    const purpose = Types.ObjectId.isValid(purposeId)
      ? await this.purposeModel.findOne({
          _id: purposeId,
          merchant_id: merchantId,
          status: PurposeStatus.ACTIVE,
        })
      : null;
    if (!purpose) throw new NotFoundException('Pocket not found');
    return purpose;
  }
}
