import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron, CronExpression } from '@nestjs/schedule';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { CustomException } from '@common/exceptions/custom.exception';
import { ErrorCodes } from '@common/exceptions/error-codes.enum';
import { SafeHavenService } from '@common/http/safehaven/safehaven.service';
import { Donation, DonationDocument } from '../schemas/donation.schema';
import { Purpose, PurposeDocument } from '../schemas/purpose.schema';
import {
  PURPOSE_MOVE_SETTLED,
  PurposeMove,
  PurposeMoveDocument,
  moveMarkers,
} from '../schemas/purpose-move.schema';
import {
  Withdrawal,
  WithdrawalDocument,
  WithdrawalKind,
  WithdrawalStatus,
} from '../schemas/withdrawal.schema';
import { MerchantNotificationType } from '../schemas/merchant-notification.schema';
import { WithdrawalsService } from './withdrawals.service';
import { DonationsService } from './donations.service';
import { statusFromQuery } from '../provider-outcome';
import {
  MerchantPendingCredit,
  MerchantPendingCreditDocument,
  PendingCreditStatus,
} from '../schemas/merchant-pending-credit.schema';
import { MerchantNotificationsService } from './merchant-notifications.service';
import { isSafeHavenMocked } from '../safehaven-mock';
import { statusQueryKey } from '../status-query-key';
import { REVIEW_AFTER_MS } from '../../../common/constants/time';

/** One of our payout references, as written into a held credit. */
const OWN_REFERENCE = /BPW-[0-9A-HJKMNP-TV-Z]{26}/;

/** A gift younger than this may still be being credited; repair waits. */
const REPAIR_QUIET_MS = 5 * 60 * 1_000;

/**
 * Refund policy (agreed 29 Sep 2026):
 *  - refund only on a definitive failure from the provider, never on "unknown";
 *  - query status on an escalating schedule for up to 24 hours;
 *  - after that, park it for a person (NEEDS_REVIEW), notify, and keep the
 *    money reserved — a late success is likelier than a silent loss.
 */
export const STATUS_CHECK_BACKOFF_MINUTES = [1, 5, 15, 60] as const;
export { REVIEW_AFTER_MS };
/** A write-ordering crash window is milliseconds; anything older is a real interruption. */
export const STALE_STATE_MS = 2 * 60 * 1_000;

/** When the next status query is due, given how many have run. */
export function nextStatusCheckAt(
  checks: number,
  lastCheckAt: Date | null,
  createdAt: Date,
): Date {
  const base = lastCheckAt ?? createdAt;
  const idx = Math.min(checks, STATUS_CHECK_BACKOFF_MINUTES.length - 1);
  return new Date(base.getTime() + STATUS_CHECK_BACKOFF_MINUTES[idx] * 60_000);
}

export type ReviewAction = 'refund' | 'complete' | 'reversed';

export interface PurposeReconciliation {
  purpose_id: string;
  name: string;
  balance_kobo: number;
  expected_kobo: number;
  diff_kobo: number;
}

/**
 * Keeps the merchant ledger honest after the things unit tests can't cover:
 * process crashes between two writes and a bank that never answers.
 */
@Injectable()
export class MerchantLedgerRecoveryService {
  private readonly logger = new Logger(MerchantLedgerRecoveryService.name);

  constructor(
    @InjectModel(Withdrawal.name)
    private readonly withdrawalModel: Model<WithdrawalDocument>,
    @InjectModel(Donation.name)
    private readonly donationModel: Model<DonationDocument>,
    @InjectModel(Purpose.name)
    private readonly purposeModel: Model<PurposeDocument>,
    @InjectModel(PurposeMove.name)
    private readonly moveModel: Model<PurposeMoveDocument>,
    private readonly configService: ConfigService,
    private readonly safeHavenService: SafeHavenService,
    private readonly withdrawals: WithdrawalsService,
    private readonly donations: DonationsService,
    @InjectModel(MerchantPendingCredit.name)
    private readonly pendingCreditModel: Model<MerchantPendingCreditDocument>,
    private readonly notifications: MerchantNotificationsService,
  ) {}

  // ─── Migration ────────────────────────────────────────────────────────────

  /**
   * Gifts recorded before `credited_at` existed have no such key at all
   * (new records carry an explicit null until credited). They were credited
   * at the time, so stamp them rather than let the stale-state sweep park
   * every historical gift for review.
   */
  async onModuleInit(): Promise<void> {
    const legacy = await this.donationModel
      .find({ credited_at: { $exists: false } })
      .select('_id created_at')
      .lean();
    if (legacy.length === 0) return;
    await this.donationModel.bulkWrite(
      legacy.map((d) => ({
        updateOne: {
          filter: { _id: d._id },
          update: { $set: { credited_at: d.created_at, review_reason: null } },
        },
      })),
    );
    this.logger.log(
      `Backfilled credited_at on ${legacy.length} gift(s) recorded before the field existed`,
    );
  }

  // ─── Scheduled ────────────────────────────────────────────────────────────

  /**
   * Credits announced by a webhook but not yet seen on SafeHaven's statement
   * (DonationsService.confirmPendingCredit): look again when each is due.
   */
  @Cron(CronExpression.EVERY_MINUTE)
  async confirmPendingCredits(): Promise<void> {
    if (this.isSafeHavenMocked()) return;
    try {
      await this.donations.retryPendingCredits();
    } catch (err) {
      this.logger.error('Confirming pending merchant credits failed', err);
    }
  }

  /** Chases every payout SafeHaven hasn't given a final answer on. */
  @Cron(CronExpression.EVERY_MINUTE)
  async pollProcessingWithdrawals(): Promise<void> {
    if (this.isSafeHavenMocked()) return;
    const now = new Date();
    const open = await this.withdrawalModel.find({
      status: WithdrawalStatus.PROCESSING,
    });
    for (const w of open) {
      if (now.getTime() - w.created_at.getTime() > REVIEW_AFTER_MS) {
        await this.withdrawals.markNeedsReview(
          w,
          'No final status from SafeHaven within 24 hours',
        );
        continue;
      }
      if (
        nextStatusCheckAt(
          w.status_checks,
          w.last_status_check_at,
          w.created_at,
        ) > now
      )
        continue;
      await this.queryOne(w);
    }
  }

  /** Records that stalled between two writes: park them rather than guess. */
  @Cron(CronExpression.EVERY_5_MINUTES)
  async flagStaleStates(): Promise<void> {
    const cutoff = new Date(Date.now() - STALE_STATE_MS);

    const stalled = await this.withdrawalModel.find({
      status: WithdrawalStatus.PENDING_DEBIT,
      created_at: { $lt: cutoff },
    });
    for (const w of stalled) {
      await this.withdrawals.markNeedsReview(
        w,
        'Confirmation was interrupted before the debit was recorded; reconcile the purpose before resolving',
      );
    }

    // `$type: 'null'` — an explicit null, never a missing (pre-migration) key.
    const uncredited = await this.donationModel.updateMany(
      {
        credited_at: { $type: 'null' },
        review_reason: null,
        created_at: { $lt: cutoff },
      },
      {
        $set: {
          review_reason:
            'Credit to the purpose was not confirmed; reconcile the purpose',
        },
      },
    );
    if (uncredited.modifiedCount > 0) {
      this.logger.error(
        `${uncredited.modifiedCount} donation(s) have no confirmed credit and need review`,
      );
    }
  }

  private async queryOne(w: WithdrawalDocument): Promise<void> {
    w.status_checks += 1;
    w.last_status_check_at = new Date();
    try {
      const result = await this.safeHavenService
        .transfers()
        .getStatus(statusQueryKey(w));
      const outcome = await this.withdrawals.applyProviderStatus(
        w,
        statusFromQuery(result),
        'status query',
        result,
      );
      if (outcome === 'pending') await w.save();
    } catch (err) {
      await w.save();
      this.logger.warn(
        `Status query failed for withdrawal ${w.reference} (attempt ${w.status_checks})`,
        err,
      );
    }
  }

  // ─── Operations ───────────────────────────────────────────────────────────

  /** Everything operations needs to settle an organisation's ledger. */
  async ledger(merchantId: string) {
    const [
      purposes,
      reconciliation,
      withdrawalsInReview,
      donationsInReview,
      unconfirmedCredits,
    ] = await Promise.all([
      this.purposeModel.find({ merchant_id: merchantId }).lean(),
      this.reconcile(merchantId),
      this.withdrawalModel
        .find({
          merchant_id: merchantId,
          status: WithdrawalStatus.NEEDS_REVIEW,
        })
        .sort({ created_at: 1 })
        .lean(),
      this.donationModel
        .find({ merchant_id: merchantId, review_reason: { $ne: null } })
        .sort({ created_at: 1 })
        .lean(),
      // Webhook credits SafeHaven hasn't (yet) shown on the statement.
      this.pendingCreditModel
        .find({
          merchant_id: merchantId,
          status: {
            $in: [
              PendingCreditStatus.PENDING,
              PendingCreditStatus.UNCONFIRMED,
              PendingCreditStatus.NEEDS_REVIEW,
            ],
          },
        })
        .sort({ created_at: 1 })
        .lean(),
    ]);
    const names = new Map(purposes.map((p) => [String(p._id), p.name]));
    // Money held as "came back": which of our transfers it returns, so
    // operations can mark that transfer reversed in one step.
    const returnedRefs = unconfirmedCredits
      .map((c) => OWN_REFERENCE.exec(c.last_error ?? '')?.[0])
      .filter((r): r is string => Boolean(r));
    const returned = returnedRefs.length
      ? await this.withdrawalModel
          .find({ merchant_id: merchantId, reference: { $in: returnedRefs } })
          .select('reference status total_debit_kobo')
          .lean()
      : [];
    const byReference = new Map(returned.map((w) => [w.reference, w]));
    return {
      reconciliation,
      withdrawals_in_review: withdrawalsInReview.map((w) => ({
        id: String(w._id),
        reference: w.reference,
        purpose_name: names.get(w.purpose_id) ?? 'Purpose',
        amount_kobo: w.amount_kobo,
        fee_kobo: w.fee_kobo,
        total_debit_kobo: w.total_debit_kobo,
        debited: w.debited_at !== null,
        kind: w.kind ?? WithdrawalKind.SETTLEMENT,
        beneficiary: {
          bank_name: w.beneficiary.bank_name,
          account_name: w.beneficiary.account_name,
          account_last4: w.beneficiary.account_number.slice(-4),
        },
        review_reason: w.review_reason,
        created_at: w.created_at.toISOString(),
      })),
      donations_in_review: donationsInReview.map((d) => ({
        id: String(d._id),
        reference: d.reference,
        purpose_name: names.get(d.purpose_id) ?? 'Purpose',
        amount_kobo: d.amount_kobo,
        net_kobo: d.net_kobo,
        review_reason: d.review_reason,
        created_at: d.created_at.toISOString(),
      })),
      credits_unconfirmed: unconfirmedCredits.map((c) => ({
        id: String(c._id),
        reference: c.reference,
        claimed_amount_kobo: c.claimed_amount_kobo,
        payer_name: c.payer_name,
        // "pending": still being looked for; "unconfirmed": gave up after 24h.
        status: c.status,
        attempts: c.attempts,
        last_error: c.last_error,
        confirmed_amount_kobo: c.confirmed_amount_kobo ?? null,
        returned_transfer: (() => {
          const ref = OWN_REFERENCE.exec(c.last_error ?? '')?.[0];
          const w = ref ? byReference.get(ref) : undefined;
          return w
            ? {
                id: String(w._id),
                reference: w.reference,
                status: w.status.toLowerCase(),
                total_debit_kobo: w.total_debit_kobo,
              }
            : null;
        })(),
        created_at: c.created_at.toISOString(),
      })),
    };
  }

  /**
   * The invariant: purpose balance = Σ credited net gifts − Σ debits of
   * withdrawals that actually left the purpose + Σ moves in − Σ moves out.
   * Any difference is money the cached balance has lost or gained through an
   * interrupted write.
   *
   * A move counts once both legs are applied. One caught mid-flight counts
   * leg by leg, read from the markers it leaves on each purpose, so a move
   * in progress never shows up as a discrepancy.
   */
  async reconcile(merchantId: string): Promise<{
    ok: boolean;
    purposes: PurposeReconciliation[];
  }> {
    const [purposes, credits, debits, movedOut, movedIn] = await Promise.all([
      this.purposeModel.find({ merchant_id: merchantId }).lean(),
      this.donationModel.aggregate<{ _id: string; net_kobo: number }>([
        { $match: { merchant_id: merchantId, credited_at: { $ne: null } } },
        { $group: { _id: '$purpose_id', net_kobo: { $sum: '$net_kobo' } } },
      ]),
      this.withdrawalModel.aggregate<{ _id: string; total_kobo: number }>([
        {
          $match: {
            merchant_id: merchantId,
            $or: [
              { debited_at: { $ne: null } },
              // Records from before debited_at existed were always debited.
              {
                debited_at: null,
                status: {
                  $in: [
                    WithdrawalStatus.PROCESSING,
                    WithdrawalStatus.COMPLETED,
                  ],
                },
              },
            ],
            status: {
              $nin: [WithdrawalStatus.FAILED, WithdrawalStatus.REVERSED],
            },
          },
        },
        {
          $group: {
            _id: '$purpose_id',
            total_kobo: { $sum: '$total_debit_kobo' },
          },
        },
      ]),
      this.movedTotals(merchantId, '$from_purpose_id'),
      this.movedTotals(merchantId, '$to_purpose_id'),
    ]);
    const credit = new Map(credits.map((c) => [c._id, c.net_kobo]));
    const debit = new Map(debits.map((d) => [d._id, d.total_kobo]));

    // Moves still in flight: count only the legs that have been applied.
    const markerIds = purposes.flatMap((p) =>
      (p.pending_moves ?? []).map((marker) => marker.split(':')[0]),
    );
    const inFlight = markerIds.length
      ? await this.moveModel
          .find({
            _id: {
              $in: [...new Set(markerIds)]
                .filter((id) => Types.ObjectId.isValid(id))
                .map((id) => new Types.ObjectId(id)),
            },
            status: { $nin: PURPOSE_MOVE_SETTLED },
          })
          .lean()
      : [];
    const inFlightNet = (purposeId: string, pending: string[]): number =>
      inFlight.reduce((net, move) => {
        const markers = moveMarkers(String(move._id));
        if (move.from_purpose_id === purposeId && pending.includes(markers.out))
          net -= move.amount_kobo;
        if (move.to_purpose_id === purposeId && pending.includes(markers.in))
          net += move.amount_kobo;
        return net;
      }, 0);

    const rows = purposes.map((p) => {
      const id = String(p._id);
      const expected =
        (credit.get(id) ?? 0) -
        (debit.get(id) ?? 0) +
        (movedIn.get(id) ?? 0) -
        (movedOut.get(id) ?? 0) +
        inFlightNet(id, p.pending_moves ?? []);
      return {
        purpose_id: id,
        name: p.name,
        balance_kobo: p.balance_kobo,
        expected_kobo: expected,
        diff_kobo: p.balance_kobo - expected,
      };
    });
    return { ok: rows.every((r) => r.diff_kobo === 0), purposes: rows };
  }

  /** Settled moves summed per purpose, keyed by the side given. */
  private async movedTotals(
    merchantId: string,
    side: '$from_purpose_id' | '$to_purpose_id',
  ): Promise<Map<string, number>> {
    const rows = await this.moveModel.aggregate<{
      _id: string;
      total_kobo: number;
    }>([
      {
        $match: {
          merchant_id: merchantId,
          status: { $in: PURPOSE_MOVE_SETTLED },
        },
      },
      { $group: { _id: side, total_kobo: { $sum: '$amount_kobo' } } },
    ]);
    return new Map(rows.map((r) => [r._id, r.total_kobo]));
  }

  /** Sets each purpose balance to what the ledger says it should be. Audited. */
  async repairBalances(merchantId: string, adminId: string, reason: string) {
    // Never while money is in motion: a payout debited but not yet marked,
    // a move between pockets, a gift being credited right now. The ledger
    // can't see those yet, so "fixing" the balance would undo real money.
    const recent = new Date(Date.now() - REPAIR_QUIET_MS);
    const [debiting, moving, crediting] = await Promise.all([
      this.withdrawalModel.countDocuments({
        merchant_id: merchantId,
        status: WithdrawalStatus.PENDING_DEBIT,
      }),
      this.purposeModel.countDocuments({
        merchant_id: merchantId,
        'pending_moves.0': { $exists: true },
      }),
      this.donationModel.countDocuments({
        merchant_id: merchantId,
        credited_at: null,
        review_reason: null,
        created_at: { $gt: recent },
      }),
    ]);
    if (debiting + moving + crediting > 0) {
      throw new CustomException(
        'Money is moving in this organisation right now. Try the repair again in a few minutes.',
        409,
        ErrorCodes.RESOURCE_CONFLICT,
      );
    }

    // Reviewed gifts are settled by the repair: from here on the balance is
    // expected to include them, so they count as credited first.
    await this.donationModel.updateMany(
      { merchant_id: merchantId, review_reason: { $ne: null } },
      { $set: { review_reason: null, credited_at: new Date() } },
    );
    const before = await this.reconcile(merchantId);
    const repaired: PurposeReconciliation[] = [];
    for (const row of before.purposes) {
      if (row.diff_kobo === 0) continue;
      // Move by the difference, and only if the balance is still what was
      // reconciled: anything landing meanwhile is kept, not overwritten.
      const fixed = await this.purposeModel.updateOne(
        { _id: row.purpose_id, balance_kobo: row.balance_kobo },
        { $inc: { balance_kobo: row.expected_kobo - row.balance_kobo } },
      );
      if (fixed.modifiedCount === 0) {
        this.logger.warn(
          `Ledger repair skipped purpose ${row.purpose_id} (${row.name}): its balance changed while repairing; run the repair again`,
        );
        continue;
      }
      repaired.push(row);
      this.logger.warn(
        `Ledger repair by admin ${adminId} on purpose ${row.purpose_id} (${row.name}): ${row.balance_kobo} → ${row.expected_kobo} kobo. Reason: ${reason}`,
      );
    }
    if (repaired.length > 0) {
      this.notifications.notify({
        merchantId,
        type: MerchantNotificationType.ACCOUNT,
        title: 'Balances corrected',
        message: `BridgePay operations corrected ${repaired.length} balance${repaired.length === 1 ? '' : 's'} to match your records.`,
      });
    }
    return { repaired, after: await this.reconcile(merchantId) };
  }

  /** Operations settle a withdrawal that the bank never answered on. */
  async resolveWithdrawal(
    withdrawalId: string,
    adminId: string,
    action: ReviewAction,
    reason: string,
  ) {
    if (!Types.ObjectId.isValid(withdrawalId))
      throw new NotFoundException('Withdrawal not found');
    const withdrawal = await this.withdrawalModel.findById(withdrawalId);
    if (!withdrawal) throw new NotFoundException('Withdrawal not found');
    const note = `${action} by operations (${adminId}): ${reason}`;

    if (action === 'reversed') {
      // Money came back for a transfer the bank had completed.
      if (withdrawal.status !== WithdrawalStatus.COMPLETED) {
        throw new CustomException(
          'Only a completed transfer can be marked reversed.',
          400,
          ErrorCodes.TRANSFER_ALREADY_CONFIRMED,
        );
      }
      await this.withdrawals.reverseCompleted(withdrawal, note);
      await this.pendingCreditModel.updateMany(
        {
          merchant_id: withdrawal.merchant_id,
          status: PendingCreditStatus.NEEDS_REVIEW,
          last_error: { $regex: withdrawal.reference },
        },
        {
          $set: {
            status: PendingCreditStatus.CONFIRMED,
            confirmed_at: new Date(),
          },
        },
      );
      this.logger.warn(`Withdrawal ${withdrawal.reference} resolved — ${note}`);
      return {
        id: withdrawal._id.toString(),
        reference: withdrawal.reference,
        status: withdrawal.status.toLowerCase(),
        refunded_kobo: withdrawal.total_debit_kobo,
      };
    }

    // A refund only once a person has the case (in review), and never
    // against SafeHaven's word that the money went.
    if (action === 'refund') {
      if (withdrawal.status !== WithdrawalStatus.NEEDS_REVIEW) {
        throw new CustomException(
          'Only a transfer in review can be refunded. One still processing may yet complete.',
          400,
          ErrorCodes.TRANSFER_ALREADY_CONFIRMED,
        );
      }
      if (!this.isSafeHavenMocked()) {
        let answer: string;
        try {
          answer = statusFromQuery(
            await this.safeHavenService
              .transfers()
              .getStatus(statusQueryKey(withdrawal)),
          );
        } catch (err) {
          // "Unable to locate record" means SafeHaven never had it; anything
          // else (it can't be reached) means we don't know, so no refund.
          const notFound = /unable to locate record/i.test(
            err instanceof Error ? err.message : String(err),
          );
          if (!notFound) {
            throw new CustomException(
              'SafeHaven couldn’t be asked about this transfer just now. Try again before refunding.',
              400,
              ErrorCodes.TRANSFER_ALREADY_CONFIRMED,
            );
          }
          answer = 'not found';
        }
        // statusFromQuery gives SafeHaven's word as sent, or 'completed' for NIP 00.
        if (answer.toLowerCase() === 'completed') {
          throw new CustomException(
            'SafeHaven says this transfer was paid. Mark it completed instead of refunding.',
            400,
            ErrorCodes.TRANSFER_ALREADY_CONFIRMED,
          );
        }
      }
    }
    if (!this.withdrawals.isOpen(withdrawal)) {
      throw new CustomException(
        `This withdrawal is already ${withdrawal.status.toLowerCase()}.`,
        400,
        ErrorCodes.TRANSFER_ALREADY_CONFIRMED,
      );
    }
    if (action === 'complete') {
      await this.withdrawals.complete(withdrawal);
    } else {
      await this.withdrawals.failAndRefund(withdrawal, note);
    }
    this.logger.warn(`Withdrawal ${withdrawal.reference} resolved — ${note}`);
    return {
      id: withdrawal._id.toString(),
      reference: withdrawal.reference,
      status: withdrawal.status.toLowerCase(),
      refunded_kobo:
        action === 'refund' && withdrawal.debited_at !== null
          ? withdrawal.total_debit_kobo
          : 0,
    };
  }

  private isSafeHavenMocked(): boolean {
    return isSafeHavenMocked(this.configService);
  }
}
