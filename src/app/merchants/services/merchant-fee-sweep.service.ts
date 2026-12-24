import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { Cron, CronExpression } from '@nestjs/schedule';
import { Model } from 'mongoose';
import { ulid } from 'ulid';
import { SafeHavenService } from '@common/http/safehaven/safehaven.service';
import {
  Merchant,
  MerchantDocument,
  MerchantStatus,
} from '../schemas/merchant.schema';
import { Purpose, PurposeDocument } from '../schemas/purpose.schema';
import { Donation, DonationDocument } from '../schemas/donation.schema';
import {
  Withdrawal,
  WithdrawalDocument,
  WithdrawalStatus,
} from '../schemas/withdrawal.schema';
import {
  FeeSweepStatus,
  MerchantFeeSweep,
  MerchantFeeSweepDocument,
} from '../schemas/merchant-fee-sweep.schema';
import {
  MERCHANT_FEE_EARNED_EVENT,
  MIN_SWEEP_KOBO,
  bridgepayShareOfFee,
  sweepableKobo,
  type MerchantFeeEarnedPayload,
} from '../fee-sweep';
import { classifyProviderFailure, statusFromQuery } from '../provider-outcome';
import { isSafeHavenMocked } from '../safehaven-mock';
import { statusQueryKey } from '../status-query-key';
import { EventEmitter2, OnEvent } from '@nestjs/event-emitter';
import {
  ReferralEvents,
  type MerchantFeesCollectedPayload,
} from '../../referral/events/referral.events';
import { REVIEW_AFTER_MS } from '../../../common/constants/time';
import {
  COLLECTION_TIME_ZONE,
  NIGHTLY_COLLECTION_CRON,
  REVENUE_COLLECT_NOW_EVENT,
  lastNightlyRun,
} from '../../../common/constants/fee-collection';

/** Sweeps that took, or may have taken, money: they count as swept. */
const TAKEN = [
  FeeSweepStatus.PENDING,
  FeeSweepStatus.PROCESSING,
  FeeSweepStatus.COMPLETED,
  FeeSweepStatus.NEEDS_REVIEW,
];
/** A sweep still open blocks the next one for that organisation. */
const OPEN = [FeeSweepStatus.PENDING, FeeSweepStatus.PROCESSING];
/** How long one organisation's sweep may hold its lock. */
const SWEEP_LOCK_MS = 10 * 60 * 1_000;
/** Transfers that have left a purpose but maybe not the account yet. */
const IN_FLIGHT = [WithdrawalStatus.PROCESSING, WithdrawalStatus.NEEDS_REVIEW];

export type SweepOutcome =
  | { swept: false; reason: string; amount_kobo?: number }
  | {
      swept: true;
      amount_kobo: number;
      status: FeeSweepStatus;
      reference: string;
    };

/**
 * Moves BridgePay's earned fees out of each organisation's SafeHaven
 * sub-account into BridgePay's revenue account (SAFEHAVEN_REVENUE_ACCOUNT)
 * once a night, at 1:00 am Lagos time, with the customers' fees. Until then
 * a fee stays in the sub-account, held. A refused sweep is retried hourly
 * the same day; an unclear one goes to review. Always on when
 * SAFEHAVEN_REVENUE_ACCOUNT is set; never with SafeHaven mocked. See
 * fee-sweep.ts for how much is taken: never more than BridgePay earned,
 * never more than is spare.
 */
@Injectable()
export class MerchantFeeSweepService {
  private readonly logger = new Logger(MerchantFeeSweepService.name);
  /** One backfill at a time in this process; the per-merchant lock guards the rest. */
  private backfilling = false;

  constructor(
    private readonly eventEmitter: EventEmitter2,
    @InjectModel(Merchant.name)
    private readonly merchantModel: Model<MerchantDocument>,
    @InjectModel(Purpose.name)
    private readonly purposeModel: Model<PurposeDocument>,
    @InjectModel(Donation.name)
    private readonly donationModel: Model<DonationDocument>,
    @InjectModel(Withdrawal.name)
    private readonly withdrawalModel: Model<WithdrawalDocument>,
    @InjectModel(MerchantFeeSweep.name)
    private readonly sweepModel: Model<MerchantFeeSweepDocument>,
    private readonly configService: ConfigService,
    private readonly safeHavenService: SafeHavenService,
  ) {}

  // ─── Scheduled ────────────────────────────────────────────────────────────

  /**
   * The nightly collection, at 1:00 am Lagos time (with the customers'
   * fees, FeeCollectionService): each organisation still owing BridgePay
   * fees is swept once, everything owed so far in one move. Organisations
   * owing nothing are passed over without asking SafeHaven for their
   * balance. The per-organisation lock in sweepOne keeps this, a retry and
   * an operator's "collect now" from ever sizing the same fees twice.
   */
  @Cron(NIGHTLY_COLLECTION_CRON, { timeZone: COLLECTION_TIME_ZONE })
  async nightly(): Promise<void> {
    await this.sweepAll();
  }

  /**
   * A refused sweep is tried again later the same day: hourly, only the
   * organisations whose latest sweep since the last nightly run failed.
   */
  @Cron(CronExpression.EVERY_HOUR)
  async retryFailedToday(now = new Date()): Promise<void> {
    if (this.backfilling || !this.revenueAccount()) return;
    const since = lastNightlyRun(now);
    const failed = await this.sweepModel.aggregate<{
      _id: string;
      status: FeeSweepStatus;
    }>([
      { $match: { created_at: { $gte: since } } },
      { $sort: { created_at: -1 } },
      { $group: { _id: '$merchant_id', status: { $first: '$status' } } },
      { $match: { status: FeeSweepStatus.FAILED } },
    ]);
    for (const row of failed) {
      try {
        await this.sweepOne(String(row._id));
      } catch (err) {
        this.logger.error(
          `Fee sweep retry failed for merchant ${String(row._id)}`,
          err,
        );
      }
    }
  }

  /** An operator's "Collect now" for everyone: the organisations too. */
  @OnEvent(REVENUE_COLLECT_NOW_EVENT, { async: true })
  async onCollectNow(): Promise<void> {
    await this.sweepAll();
  }

  /** Every organisation owing fees, swept now (nightly, or "collect now"). */
  async sweepAll(): Promise<void> {
    if (this.backfilling) return;
    const revenueAccount = this.revenueAccount();
    if (!revenueAccount) return;
    this.backfilling = true;
    try {
      const merchants = await this.merchantModel
        .find({
          // BridgePay's fees on transfers already sent are still collected
          // while an organisation is under review.
          status: {
            $in: [MerchantStatus.ACTIVE, MerchantStatus.UNDER_REVIEW],
          },
          safehaven_id: { $ne: null },
          account_number: { $ne: null },
        })
        .select('_id')
        .lean();
      for (const m of merchants) {
        try {
          await this.sweepOne(m._id.toString());
        } catch (err) {
          this.logger.error(
            `Fee sweep failed for merchant ${m._id.toString()}`,
            err,
          );
        }
      }
    } finally {
      this.backfilling = false;
    }
  }

  /** Chases sweeps SafeHaven hasn't given a final answer on. */
  @Cron(CronExpression.EVERY_10_MINUTES)
  async pollProcessing(): Promise<void> {
    if (!this.isEnabled()) return;
    // A sweep left PENDING (a crash after asking the bank, before the
    // answer was saved) is never chased otherwise, and blocks every later
    // sweep: a person checks it with SafeHaven.
    const stale = await this.sweepModel.find({
      status: FeeSweepStatus.PENDING,
      created_at: { $lt: new Date(Date.now() - SWEEP_LOCK_MS * 3) },
    });
    for (const sweep of stale) {
      await this.settle(
        sweep,
        FeeSweepStatus.NEEDS_REVIEW,
        'Left pending: check with SafeHaven whether it was sent',
      );
    }
    const open = await this.sweepModel.find({
      status: FeeSweepStatus.PROCESSING,
    });
    for (const sweep of open) {
      if (Date.now() - sweep.created_at.getTime() > REVIEW_AFTER_MS) {
        await this.settle(
          sweep,
          FeeSweepStatus.NEEDS_REVIEW,
          'No final status from SafeHaven within 24 hours',
        );
        continue;
      }
      try {
        const answer = await this.safeHavenService
          .transfers()
          .getStatus(statusQueryKey(sweep));
        await this.applyStatus(sweep, statusFromQuery(answer));
      } catch (err) {
        this.logger.warn(
          `Status query failed for fee sweep ${sweep.reference}: ${err instanceof Error ? err.message : String(err)}`,
        );
      } finally {
        await this.sweepModel.updateOne(
          { _id: sweep._id },
          { $inc: { status_checks: 1 } },
        );
      }
    }
  }

  /**
   * A transfer or payout just completed. BridgePay's fee on it stays in the
   * organisation's sub-account (held, never spendable) until the nightly
   * collection at 1:00 am moves it. Kept so callers need not change.
   */
  sweepAfterTransfer(withdrawal: {
    merchant_id: string;
    reference: string;
    fee_kobo: number;
    fee_breakdown?: { bridgepay_fee_kobo?: number } | null;
  }): Promise<void> {
    if (bridgepayShareOfFee(withdrawal) > 0) {
      this.logger.debug(
        `Fee on ${withdrawal.reference} for merchant ${withdrawal.merchant_id} waits for the nightly collection`,
      );
    }
    return Promise.resolve();
  }

  /** A gift carrying a BridgePay fee was credited: collected at 1:00 am too. */
  @OnEvent(MERCHANT_FEE_EARNED_EVENT, { async: true })
  onFeeEarned(payload: MerchantFeeEarnedPayload): void {
    if (!payload?.merchant_id) return;
    this.logger.debug(
      `Fee on ${payload.source_reference ?? payload.merchant_id} waits for the nightly collection`,
    );
  }

  // ─── One organisation ─────────────────────────────────────────────────────

  /**
   * Sizes and sends one organisation's sweep, if there is one to send. One
   * at a time per organisation: an instant sweep, the 10-minute backfill, an
   * operator's "sweep now" and a second click all race for the same lock,
   * and only the holder sizes and sends (two would size the same fees and
   * take them twice).
   */
  async sweepOne(
    merchantId: string,
    options: { minimumKobo?: number; sourceReference?: string | null } = {},
  ): Promise<SweepOutcome> {
    const revenueAccount = this.revenueAccount();
    if (!revenueAccount) return { swept: false, reason: 'sweeping is off' };

    const now = new Date();
    const locked = await this.merchantModel.findOneAndUpdate(
      {
        _id: merchantId,
        $or: [
          { fee_sweep_lock_until: null },
          { fee_sweep_lock_until: { $exists: false } },
          { fee_sweep_lock_until: { $lt: now } },
        ],
      },
      {
        $set: { fee_sweep_lock_until: new Date(now.getTime() + SWEEP_LOCK_MS) },
      },
      { new: true },
    );
    if (!locked) return { swept: false, reason: 'a sweep is already running' };
    try {
      return await this.sweepLocked(merchantId, revenueAccount, options);
    } finally {
      await this.merchantModel.updateOne(
        { _id: merchantId },
        { $set: { fee_sweep_lock_until: null } },
      );
    }
  }

  private async sweepLocked(
    merchantId: string,
    revenueAccount: string,
    options: { minimumKobo?: number; sourceReference?: string | null },
  ): Promise<SweepOutcome> {
    const merchant = await this.merchantModel.findById(merchantId);
    if (!merchant?.safehaven_id || !merchant.account_number) {
      return { swept: false, reason: 'no SafeHaven account' };
    }
    if (
      await this.sweepModel.exists({
        merchant_id: merchantId,
        status: { $in: OPEN },
      })
    ) {
      return { swept: false, reason: 'a sweep is still open' };
    }
    // Mid-move, one pocket is debited and the other not yet credited: the
    // purpose total is briefly low and the spare money looks larger.
    if (
      await this.purposeModel.exists({
        merchant_id: merchantId,
        'pending_moves.0': { $exists: true },
      })
    ) {
      return { swept: false, reason: 'money is moving between pockets' };
    }

    // Owing nothing: no need to ask SafeHaven for the balance (the backfill
    // passes over every organisation every 10 minutes).
    const [earnedKobo, sweptKobo] = await Promise.all([
      this.earned(merchantId),
      this.swept(merchantId),
    ]);
    const owedKobo = earnedKobo - sweptKobo;
    if (owedKobo <= 0 || owedKobo < (options.minimumKobo ?? MIN_SWEEP_KOBO)) {
      return {
        swept: false,
        reason: 'nothing to sweep',
        amount_kobo: Math.max(0, owedKobo),
      };
    }

    const [account, purposesKobo, inFlightKobo] = await Promise.all([
      this.safeHavenService.accounts().getAccount(merchant.safehaven_id),
      this.sumPurposes(merchantId),
      this.sumInFlight(merchantId),
    ]);
    const amountKobo = sweepableKobo({
      accountBalanceKobo: Math.round((account.accountBalance ?? 0) * 100),
      purposesKobo,
      inFlightKobo,
      earnedKobo,
      sweptKobo,
    });
    if (
      amountKobo <= 0 ||
      amountKobo < (options.minimumKobo ?? MIN_SWEEP_KOBO)
    ) {
      return {
        swept: false,
        reason: 'nothing to sweep',
        amount_kobo: amountKobo,
      };
    }

    // Record first: money never moves without a record of it.
    const sweep = await this.sweepModel.create({
      merchant_id: merchantId,
      reference: `BPS-${ulid()}`,
      amount_kobo: amountKobo,
      earned_kobo: earnedKobo,
      status: FeeSweepStatus.PENDING,
      source_reference: options.sourceReference ?? null,
    });

    let requested = false;
    try {
      const bankCode =
        this.configService.get<string>('SAFEHAVEN_BANK_CODE') ?? '';
      const enquiry = await this.safeHavenService.transfers().nameEnquiry({
        bankCode,
        accountNumber: revenueAccount,
      });
      requested = true;
      const response = await this.safeHavenService.transfers().transfer({
        nameEnquiryReference: enquiry.sessionId,
        debitAccountNumber: merchant.account_number,
        beneficiaryBankCode: bankCode,
        beneficiaryAccountNumber: revenueAccount,
        beneficiaryAccountName: enquiry.accountName,
        amount: amountKobo / 100,
        // On the revenue account's statement: which transfer it came from.
        narration: options.sourceReference
          ? `BridgePay fee for ${options.sourceReference}`
          : `BridgePay fees ${sweep.reference}`,
        paymentReference: sweep.reference,
        saveBeneficiary: false,
      });
      await this.sweepModel.updateOne(
        { _id: sweep._id },
        {
          $set: {
            status: FeeSweepStatus.PROCESSING,
            provider_session_id: response.sessionId ?? null,
          },
        },
      );
      sweep.status = FeeSweepStatus.PROCESSING;
      await this.applyStatus(sweep, response.status ?? 'pending');
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      // The name enquiry failing, or a definite refusal: nothing moved.
      const nothingMoved =
        !requested || classifyProviderFailure(err) !== 'unknown';
      await this.settle(
        sweep,
        nothingMoved ? FeeSweepStatus.FAILED : FeeSweepStatus.NEEDS_REVIEW,
        reason,
      );
      if (!nothingMoved) {
        this.logger.error(
          `Fee sweep ${sweep.reference} for merchant ${merchantId} got no definite answer (${reason}); held for review`,
        );
      }
    }
    const final = await this.sweepModel.findById(sweep._id).lean();
    return {
      swept: true,
      amount_kobo: amountKobo,
      status: final?.status ?? FeeSweepStatus.PENDING,
      reference: sweep.reference,
    };
  }

  /** For the admin ledger: recent sweeps and what is still to sweep. */
  async summary(merchantId: string) {
    const [sweeps, earnedKobo, sweptKobo] = await Promise.all([
      this.sweepModel
        .find({ merchant_id: merchantId })
        .sort({ created_at: -1 })
        .limit(10)
        .lean(),
      this.earned(merchantId),
      this.swept(merchantId),
    ]);
    return {
      fees_earned_kobo: earnedKobo,
      fees_swept_kobo: sweptKobo,
      fees_unswept_kobo: Math.max(0, earnedKobo - sweptKobo),
      fee_sweeps: sweeps.map((s) => ({
        id: String(s._id),
        reference: s.reference,
        amount_kobo: s.amount_kobo,
        status: s.status,
        failure_reason: s.failure_reason,
        created_at: s.created_at.toISOString(),
      })),
    };
  }

  // ─── Ledger sums ──────────────────────────────────────────────────────────

  private async sumPurposes(merchantId: string): Promise<number> {
    const [row] = await this.purposeModel.aggregate<{ total: number }>([
      { $match: { merchant_id: merchantId } },
      { $group: { _id: null, total: { $sum: '$balance_kobo' } } },
    ]);
    return row?.total ?? 0;
  }

  private async sumInFlight(merchantId: string): Promise<number> {
    const [row] = await this.withdrawalModel.aggregate<{ total: number }>([
      {
        $match: {
          merchant_id: merchantId,
          status: { $in: IN_FLIGHT },
          debited_at: { $ne: null },
        },
      },
      { $group: { _id: null, total: { $sum: '$total_debit_kobo' } } },
    ]);
    return row?.total ?? 0;
  }

  /** Gift fees on credited gifts, plus BridgePay's part of completed transfer fees. */
  async earned(merchantId: string): Promise<number> {
    const [gifts, payouts] = await Promise.all([
      this.donationModel.aggregate<{ total: number }>([
        { $match: { merchant_id: merchantId, credited_at: { $ne: null } } },
        {
          $group: {
            _id: null,
            // A fee the bank charged (BridgePay takes nothing from money
            // received) is not BridgePay's; older gifts' fees all were.
            total: {
              $sum: {
                $cond: [
                  { $eq: ['$fee_breakdown.charged_by_bank', true] },
                  { $ifNull: ['$fee_breakdown.bridgepay_fee_kobo', 0] },
                  '$fee_kobo',
                ],
              },
            },
          },
        },
      ]),
      this.withdrawalModel
        .find({ merchant_id: merchantId, status: WithdrawalStatus.COMPLETED })
        .select('fee_kobo fee_breakdown')
        .lean(),
    ]);
    const transferFees = payouts.reduce(
      (sum, w) => sum + bridgepayShareOfFee(w),
      0,
    );
    return (gifts[0]?.total ?? 0) + transferFees;
  }

  private async swept(merchantId: string): Promise<number> {
    const [row] = await this.sweepModel.aggregate<{ total: number }>([
      { $match: { merchant_id: merchantId, status: { $in: TAKEN } } },
      { $group: { _id: null, total: { $sum: '$amount_kobo' } } },
    ]);
    return row?.total ?? 0;
  }

  // ─── Helpers ──────────────────────────────────────────────────────────────

  private async applyStatus(
    sweep: MerchantFeeSweepDocument,
    status: string,
  ): Promise<void> {
    const s = status.toLowerCase();
    if (s === 'completed') {
      await this.settle(sweep, FeeSweepStatus.COMPLETED, null);
    } else if (['failed', 'reversed', 'canceled', 'cancelled'].includes(s)) {
      await this.settle(
        sweep,
        FeeSweepStatus.FAILED,
        `SafeHaven reported ${status}`,
      );
    }
  }

  /** Moves an open sweep to a final (or review) state, once. */
  private async settle(
    sweep: MerchantFeeSweepDocument,
    status: FeeSweepStatus,
    reason: string | null,
  ): Promise<void> {
    const result = await this.sweepModel.updateOne(
      { _id: sweep._id, status: { $in: OPEN } },
      {
        $set: {
          status,
          failure_reason: reason,
          ...(status === FeeSweepStatus.COMPLETED && {
            completed_at: new Date(),
          }),
        },
      },
    );
    if (status === FeeSweepStatus.COMPLETED && result.modifiedCount === 1) {
      void this.announceCollected(sweep);
    }
    if (status === FeeSweepStatus.COMPLETED) {
      this.logger.log(
        `Swept ${sweep.amount_kobo} kobo of fees from merchant ${sweep.merchant_id} (${sweep.reference})`,
      );
    }
  }

  /**
   * Fees are now in the revenue account. If the sweeps so far cover every fee
   * the organisation had earned when this one was sized, its transfers up to
   * then can earn its referrer a commission (ReferralListener).
   */
  private async announceCollected(
    sweep: MerchantFeeSweepDocument,
  ): Promise<void> {
    try {
      const swept = await this.swept(sweep.merchant_id);
      if (swept < sweep.earned_kobo) return;
      this.eventEmitter.emit(ReferralEvents.MERCHANT_FEES_COLLECTED, {
        merchant_id: sweep.merchant_id,
        covered_until: sweep.created_at,
      } satisfies MerchantFeesCollectedPayload);
    } catch (err) {
      this.logger.error(
        `Could not announce collected fees for ${sweep.reference}`,
        err,
      );
    }
  }

  /**
   * Always on, except with SafeHaven mocked (local runs and tests that
   * mock it): a mocked transfer would "complete" without money moving.
   */
  private isEnabled(): boolean {
    return !isSafeHavenMocked(this.configService);
  }

  /** The revenue account, or null when mocked or SAFEHAVEN_REVENUE_ACCOUNT is not set. */
  private revenueAccount(): string | null {
    if (!this.isEnabled()) return null;
    const account = this.configService
      .get<string>('SAFEHAVEN_REVENUE_ACCOUNT')
      ?.trim();
    if (!account) {
      this.logger.warn(
        'SAFEHAVEN_REVENUE_ACCOUNT is not set; organisation fees are not swept',
      );
      return null;
    }
    return account;
  }
}
