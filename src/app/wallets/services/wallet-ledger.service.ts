import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { Cron, CronExpression } from '@nestjs/schedule';
import { Model, Types } from 'mongoose';
import { SafeHavenService } from '@common/http/safehaven/safehaven.service';
import type { AccountRecord } from '@common/http/safehaven/resources/accounts/accounts.resource';
import { CustomException } from '@common/exceptions/custom.exception';
import { ErrorCodes } from '@common/exceptions/error-codes.enum';
import { TransactionStatus } from '@common/schemas/status.schema';
import { nairaToKobo } from '@common/utils/money.util';
import { Wallet, WalletDocument } from '../schemas/wallet.schema';
import {
  BalanceHold,
  BalanceHoldDocument,
  HoldKind,
  HoldStatus,
} from '../schemas/balance-hold.schema';
import { Account, AccountDocument } from '../../auth/schemas/account.schema';
import {
  Transaction,
  TransactionDocument,
} from '../../transactions/schemas/transaction.schema';
import { SavingsPlan, SavingsPlanDocument } from '../../savings/schemas/savings-plan.schema';
import { SavingsMove, SavingsMoveDocument } from '../../savings/schemas/savings-move.schema';
import {
  SavingsPenaltySweep,
  SavingsPenaltySweepDocument,
} from '../../savings/schemas/savings-penalty-sweep.schema';
import {
  ConsumerFeeSweep,
  ConsumerFeeSweepDocument,
} from '../../transfers/schemas/consumer-fee-sweep.schema';
import { FeeSweepStatus } from '../../merchants/schemas/merchant-fee-sweep.schema';
import { isSafeHavenMocked } from '../../merchants/safehaven-mock';
import { expectedOwed, legacyHeld, plansKobo } from '../ledger-sums';

/** A wallet as read back from the database (plain object). */
export type WalletLean = Wallet & { _id: Types.ObjectId };

/** The components of one wallet, for the API, admin and tests. */
export interface WalletComponents {
  wallet_id: string;
  user_id: string;
  master_kobo: number;
  saved_kobo: number;
  held_kobo: number;
  owed_kobo: number;
  /** master − saved − held − owed (may be negative: an ops alert). */
  available_kobo: number;
  master_synced_at: Date | null;
  master_version: number;
  initialised: boolean;
}

export interface SyncOptions {
  /** Skip the SafeHaven read if master was synced less than this long ago. */
  minIntervalMs?: number;
  /** For the logs: what asked for the sync. */
  reason?: string;
}

export interface SyncResult {
  /** True when master is now SafeHaven's figure (or there is nothing to read). */
  ok: boolean;
  /** True when SafeHaven was actually read. */
  fetched: boolean;
  wallet: WalletLean | null;
  account?: AccountRecord;
  error?: string;
}

export interface HoldResult {
  held: boolean;
  wallet: WalletLean | null;
  hold: BalanceHoldDocument | null;
  reason?: 'insufficient' | 'not_initialised' | 'no_wallet' | 'settled';
}

export interface SettleResult {
  /** The hold reached the asked-for final state (now or by an earlier call). */
  done: boolean;
  wallet: WalletLean | null;
  hold: BalanceHoldDocument | null;
}

/** Sync retries when a local change keeps moving master_version. */
const SYNC_ATTEMPTS = 3;
/** Markers kept in wallet.ledger_ops. */
const LEDGER_OPS_KEPT = 200;
/** A spend may go ahead on a stored master this fresh when SafeHaven can't be read. */
const SPEND_STALE_OK_MS = 10 * 60 * 1_000;
/** A pending hold this old was interrupted (hold() runs in milliseconds). */
const PENDING_STALE_MS = 30 * 1_000;
/** An active hold whose payment settled this long ago without capture/release. */
const ACTIVE_RECOVER_AFTER_MS = 10 * 60 * 1_000;
/** Background sync: users with transactions this recently, at most this many per run. */
const ACTIVE_USER_DAYS = 14;
const CRON_SYNC_MAX_USERS = 2_000;
const CRON_SYNC_MIN_INTERVAL_MS = 10 * 60 * 1_000;
const CRON_READ_GAP_MS = 250;

// ─── Update pipeline pieces ─────────────────────────────────────────────────

const num = (field: string) => ({ $ifNull: [`$${field}`, 0] });
const arr = (field: string) => ({ $ifNull: [`$${field}`, []] });
const plus = (field: string, delta: number) => ({ $add: [num(field), delta] });
/** available = master − saved − held − owed. The only formula for `balance`. */
export const AVAILABLE_EXPR = {
  $subtract: [
    num('master_balance'),
    { $add: [num('saved_kobo'), num('held_kobo'), num('owed_kobo')] },
  ],
};
const RECOMPUTE = { $set: { balance: AVAILABLE_EXPR, updated_at: '$$NOW' } };
const pushTo = (field: string, value: string) => ({
  $concatArrays: [arr(field), [{ $literal: value }]],
});
const pullFrom = (field: string, value: string) => ({
  $filter: { input: arr(field), cond: { $ne: ['$$this', { $literal: value }] } },
});
const pushOp = (marker: string) => ({
  $slice: [pushTo('ledger_ops', marker), -LEDGER_OPS_KEPT],
});
/** Never below zero when taking money off owed (a sweep larger than owed). */
const minusOwed = (amount: number) => ({ $max: [0, plus('owed_kobo', -amount)] });
const NO_TIMESTAMPS = { new: true, timestamps: false } as const;

/**
 * The only writer of a consumer wallet's money (WALLET_BALANCE_MODEL.md):
 *
 *   balance (available) = master_balance − saved_kobo − held_kobo − owed_kobo
 *
 * master_balance is a copy of SafeHaven's balance (syncMaster), lowered
 * locally only when SafeHaven confirms money left (capture, sweeps). Every
 * write recomputes `balance` from the components in the same atomic update
 * (MongoDB update pipelines), so the two can never disagree.
 *
 * Spending is: syncMaster (live) → hold (guarded: available ≥ amount) →
 * send to SafeHaven → capture (confirmed) or release (definitely failed).
 * There is no "refund": a released hold gives the money back because it
 * never left master.
 */
@Injectable()
export class WalletLedgerService {
  private readonly logger = new Logger(WalletLedgerService.name);
  private recovering = false;
  private syncing = false;

  constructor(
    @InjectModel(Wallet.name)
    private readonly walletModel: Model<WalletDocument>,
    @InjectModel(BalanceHold.name)
    private readonly holdModel: Model<BalanceHoldDocument>,
    @InjectModel(Account.name)
    private readonly accountModel: Model<AccountDocument>,
    @InjectModel(Transaction.name)
    private readonly transactionModel: Model<TransactionDocument>,
    @InjectModel(SavingsPlan.name)
    private readonly planModel: Model<SavingsPlanDocument>,
    @InjectModel(SavingsMove.name)
    private readonly moveModel: Model<SavingsMoveDocument>,
    @InjectModel(ConsumerFeeSweep.name)
    private readonly feeSweepModel: Model<ConsumerFeeSweepDocument>,
    @InjectModel(SavingsPenaltySweep.name)
    private readonly penaltySweepModel: Model<SavingsPenaltySweepDocument>,
    private readonly safeHavenService: SafeHavenService,
    private readonly configService: ConfigService,
  ) {}

  // ─── Reading ──────────────────────────────────────────────────────────────

  findWallet(userId: string): Promise<WalletLean | null> {
    return this.walletModel
      .findOne({ user_id: userId, currency_code: 'NGN' })
      .lean<WalletLean>()
      .exec();
  }

  toComponents(w: WalletLean): WalletComponents {
    const master = w.master_balance ?? 0;
    const saved = w.saved_kobo ?? 0;
    const held = w.held_kobo ?? 0;
    const owed = w.owed_kobo ?? 0;
    const initialised = Boolean(w.ledger_initialised_at);
    return {
      wallet_id: String(w._id),
      user_id: w.user_id,
      master_kobo: master,
      saved_kobo: saved,
      held_kobo: held,
      owed_kobo: owed,
      available_kobo: initialised ? master - saved - held - owed : w.balance,
      master_synced_at: w.master_synced_at ?? null,
      master_version: w.master_version ?? 0,
      initialised,
    };
  }

  async components(userId: string): Promise<WalletComponents | null> {
    const w = await this.findWallet(userId);
    return w ? this.toComponents(w) : null;
  }

  mocked(): boolean {
    return isSafeHavenMocked(this.configService);
  }

  // ─── 1. syncMaster ────────────────────────────────────────────────────────

  /**
   * Sets master_balance to SafeHaven's balance for the user's sub-account
   * (live getAccount), guarded by the master_version read before the fetch:
   * if a local change (capture, sweep) moved it meanwhile, the read may be
   * stale, so it is fetched again (a few times). Never computes master from
   * our own credits and debits. Mocked SafeHaven: nothing is read (the
   * mocked flows apply their own deltas). The first sync of a wallet fills
   * in every component (`initialise`). Never throws for a SafeHaven error:
   * `ok: false` says the stored master was kept.
   */
  async syncMaster(userId: string, opts: SyncOptions = {}): Promise<SyncResult> {
    const wallet = await this.findWallet(userId);
    if (!wallet) return { ok: false, fetched: false, wallet: null, error: 'no wallet' };
    if (!wallet.ledger_initialised_at) return this.initialise(userId, wallet);
    if (this.mocked()) return { ok: true, fetched: false, wallet };
    if (
      opts.minIntervalMs &&
      wallet.master_synced_at &&
      Date.now() - new Date(wallet.master_synced_at).getTime() < opts.minIntervalMs
    ) {
      return { ok: true, fetched: false, wallet };
    }
    const safehavenId = await this.safehavenIdFor(userId);
    if (!safehavenId) return { ok: true, fetched: false, wallet };

    let current: WalletLean | null = wallet;
    for (let attempt = 0; attempt < SYNC_ATTEMPTS && current; attempt++) {
      const version = current.master_version ?? 0;
      let account: AccountRecord;
      let masterKobo: number;
      try {
        ({ account, masterKobo } = await this.readSafeHaven(safehavenId));
      } catch (err) {
        const error = err instanceof Error ? err.message : String(err);
        this.logger.warn(
          `Master sync for user ${userId} (${opts.reason ?? 'sync'}) could not read SafeHaven: ${error}`,
        );
        return { ok: false, fetched: false, wallet: current, error };
      }
      const updated = await this.walletModel
        .findOneAndUpdate(
          { _id: current._id, master_version: version },
          [
            {
              $set: {
                master_balance: masterKobo,
                master_synced_at: '$$NOW',
                master_version: version + 1,
                ...this.accountSnapshot(account),
              },
            },
            RECOMPUTE,
          ],
          NO_TIMESTAMPS,
        )
        .lean<WalletLean>();
      if (updated) {
        if (updated.master_balance !== current.master_balance) {
          this.logger.log(
            `Master for user ${userId} ${current.master_balance} → ${masterKobo} kobo (${opts.reason ?? 'sync'}); available ${updated.balance}`,
          );
        }
        this.alertIfNegative(updated, opts.reason ?? 'sync');
        return { ok: true, fetched: true, wallet: updated, account };
      }
      // A local change landed between our read and our write: read again.
      current = await this.findWallet(userId);
    }
    this.logger.warn(
      `Master sync for user ${userId} gave up: master kept changing while SafeHaven was read`,
    );
    return { ok: false, fetched: true, wallet: current, error: 'master kept changing' };
  }

  /**
   * The live check before a spend: a fresh syncMaster. If SafeHaven can't
   * be read, a master synced in the last 10 minutes is used (SafeHaven
   * itself still refuses a transfer the account can't fund); otherwise the
   * spend is refused, so nobody spends on a stale number.
   */
  async syncForSpend(userId: string): Promise<WalletLean> {
    const result = await this.syncMaster(userId, { reason: 'spend' });
    const w = result.wallet;
    if (w?.ledger_initialised_at) {
      if (result.ok) return w;
      const synced = w.master_synced_at ? new Date(w.master_synced_at).getTime() : 0;
      if (Date.now() - synced <= SPEND_STALE_OK_MS) {
        this.logger.warn(
          `Spend for user ${userId} uses master synced ${Math.round((Date.now() - synced) / 1000)}s ago (${result.error})`,
        );
        return w;
      }
    }
    throw new CustomException(
      'We couldn’t confirm your balance with the bank just now. Please try again in a moment.',
      HttpStatus.SERVICE_UNAVAILABLE,
      ErrorCodes.PROVIDER_UNAVAILABLE,
    );
  }

  /** Makes sure the wallet's components are filled in (first sync). */
  async ensureInitialised(userId: string): Promise<WalletLean | null> {
    const w = await this.findWallet(userId);
    if (!w || w.ledger_initialised_at) return w;
    return (await this.initialise(userId, w)).wallet;
  }

  /**
   * First fill of a wallet that predates this model (the migration script
   * does the same in bulk, after review). master from SafeHaven (mocked:
   * the old balance plus everything outside it, so local data keeps its
   * money), saved = Σ goals, held = the old model's PROCESSING debits (each
   * becomes a hold record), owed = unswept fees and penalties. Guarded on
   * the old balance, so a concurrent old-style write makes it try later.
   * Waits while a savings move is between its legs.
   */
  private async initialise(userId: string, wallet: WalletLean): Promise<SyncResult> {
    if (
      (wallet.pending_savings_moves ?? []).length > 0 ||
      (await this.planModel.exists({ user_id: userId, 'pending_moves.0': { $exists: true } }))
    ) {
      return { ok: false, fetched: false, wallet, error: 'a savings move is in flight' };
    }
    const mocked = this.mocked();
    let account: AccountRecord | undefined;
    let masterKobo: number | null = null;
    if (!mocked) {
      const safehavenId = await this.safehavenIdFor(userId);
      if (!safehavenId) {
        masterKobo = 0; // no sub-account: SafeHaven holds nothing for this user
      } else {
        try {
          ({ account, masterKobo } = await this.readSafeHaven(safehavenId));
        } catch (err) {
          const error = err instanceof Error ? err.message : String(err);
          this.logger.warn(`Wallet for user ${userId} not initialised: SafeHaven unreadable (${error})`);
          return { ok: false, fetched: false, wallet, error };
        }
      }
    }

    // Completed sweeps are already out of SafeHaven's balance.
    const now = new Date();
    await Promise.all([
      this.feeSweepModel.updateMany(
        { user_id: userId, status: FeeSweepStatus.COMPLETED, ledger_settled_at: null },
        { $set: { ledger_settled_at: now } },
      ),
      this.penaltySweepModel.updateMany(
        { user_id: userId, status: FeeSweepStatus.COMPLETED, ledger_settled_at: null },
        { $set: { ledger_settled_at: now } },
      ),
    ]);
    const [savedKobo, held, owed] = await Promise.all([
      plansKobo(this.planModel, userId),
      legacyHeld(this.transactionModel, userId),
      expectedOwed(
        {
          transaction: this.transactionModel,
          feeSweep: this.feeSweepModel,
          move: this.moveModel,
          penaltySweep: this.penaltySweepModel,
        },
        userId,
      ),
    ]);
    const heldKobo = held.reduce((s, h) => s + h.amount_kobo, 0);
    if (masterKobo === null) {
      masterKobo = wallet.balance + savedKobo + heldKobo + owed.total_kobo;
    }

    for (const h of held) {
      await this.holdModel.updateOne(
        { reference: h.reference },
        {
          $setOnInsert: {
            user_id: userId,
            wallet_id: String(wallet._id),
            reference: h.reference,
            amount_kobo: h.amount_kobo,
            kind: HoldKind.LEGACY,
            status: HoldStatus.PENDING,
            planned_taken_kobo: h.amount_kobo,
            planned_owed_kobo: 0,
          },
        },
        { upsert: true },
      );
    }
    const refs = held.map((h) => h.reference);
    const updated = await this.walletModel
      .findOneAndUpdate(
        {
          _id: wallet._id,
          ledger_initialised_at: null,
          balance: wallet.balance,
          'pending_savings_moves.0': { $exists: false },
        },
        [
          {
            $set: {
              master_balance: masterKobo,
              master_synced_at: mocked ? null : '$$NOW',
              master_version: { $add: [num('master_version'), 1] },
              saved_kobo: savedKobo,
              held_kobo: heldKobo,
              owed_kobo: owed.total_kobo,
              active_holds: { $literal: refs },
              ledger_ops: { $literal: [] },
              ledger_initialised_at: '$$NOW',
              ...(account ? this.accountSnapshot(account) : {}),
            },
          },
          RECOMPUTE,
        ],
        NO_TIMESTAMPS,
      )
      .lean<WalletLean>();
    if (!updated) {
      const fresh = await this.findWallet(userId);
      const done = Boolean(fresh?.ledger_initialised_at);
      return { ok: done, fetched: Boolean(account), wallet: fresh, error: done ? undefined : 'wallet changed; try again' };
    }
    if (refs.length) {
      await this.holdModel.updateMany(
        { reference: { $in: refs }, status: HoldStatus.PENDING },
        { $set: { status: HoldStatus.ACTIVE } },
      );
    }
    const line = `Wallet for user ${userId} initialised: old balance ${wallet.balance} → available ${updated.balance} kobo (master ${masterKobo}${mocked ? ' (mocked)' : ''}, saved ${savedKobo}, held ${heldKobo}, owed ${owed.total_kobo})`;
    if (updated.balance !== wallet.balance) this.logger.warn(line);
    else this.logger.log(line);
    this.alertIfNegative(updated, 'initialise');
    return { ok: true, fetched: Boolean(account), wallet: updated, account };
  }

  // ─── 2–4. hold / release / capture ────────────────────────────────────────

  /**
   * Reserves `amountKobo` of the available balance for one outgoing payment,
   * in one guarded update ({ available ≥ amount } → held += amount), so two
   * spends racing can never both pass when only one fits. The same reference
   * is never held twice: the hold record (unique reference) is written
   * first, and the wallet side is the reference in `active_holds`. Call
   * syncForSpend first (`reserve` does both).
   */
  async hold(
    userId: string,
    reference: string,
    amountKobo: number,
    kind: HoldKind,
    plan: { takenKobo?: number; owedKobo?: number } = {},
  ): Promise<HoldResult> {
    if (!Number.isInteger(amountKobo) || amountKobo <= 0) {
      throw new Error(`hold ${reference}: amount must be a positive whole number of kobo`);
    }
    const wallet = await this.findWallet(userId);
    if (!wallet) return { held: false, wallet: null, hold: null, reason: 'no_wallet' };
    if (!wallet.ledger_initialised_at) {
      return { held: false, wallet, hold: null, reason: 'not_initialised' };
    }

    let doc = await this.holdModel.findOne({ reference });
    if (doc && doc.user_id !== userId) {
      throw new Error(`hold ${reference} belongs to another user`);
    }
    if (!doc) {
      try {
        doc = await this.holdModel.create({
          user_id: userId,
          wallet_id: String(wallet._id),
          reference,
          amount_kobo: amountKobo,
          kind,
          status: HoldStatus.PENDING,
          planned_taken_kobo: plan.takenKobo ?? amountKobo,
          planned_owed_kobo: plan.owedKobo ?? 0,
        });
      } catch (err) {
        if ((err as { code?: number })?.code !== 11000) throw err;
        doc = await this.holdModel.findOne({ reference });
        if (!doc) throw err;
      }
    } else if (doc.status === HoldStatus.REJECTED) {
      // Refused earlier for want of money: may be tried again (e.g. after a top-up).
      doc = await this.holdModel.findOneAndUpdate(
        { _id: doc._id, status: HoldStatus.REJECTED },
        {
          $set: {
            status: HoldStatus.PENDING,
            amount_kobo: amountKobo,
            planned_taken_kobo: plan.takenKobo ?? amountKobo,
            planned_owed_kobo: plan.owedKobo ?? 0,
            reason: null,
          },
        },
        { new: true },
      );
      if (!doc) return this.hold(userId, reference, amountKobo, kind, plan);
    }
    if (doc.status !== HoldStatus.PENDING) {
      // A replay: this payment was already held (and maybe settled).
      return {
        held: doc.status === HoldStatus.ACTIVE,
        wallet,
        hold: doc,
        reason: doc.status === HoldStatus.ACTIVE ? undefined : 'settled',
      };
    }

    const amount = doc.amount_kobo;
    let updated = await this.walletModel
      .findOneAndUpdate(
        {
          _id: wallet._id,
          ledger_initialised_at: { $ne: null },
          active_holds: { $ne: reference },
          $expr: { $gte: [AVAILABLE_EXPR, amount] },
        },
        [
          {
            $set: {
              held_kobo: plus('held_kobo', amount),
              active_holds: pushTo('active_holds', reference),
            },
          },
          RECOMPUTE,
        ],
        NO_TIMESTAMPS,
      )
      .lean<WalletLean>();
    if (!updated) {
      updated = await this.walletModel
        .findOne({ _id: wallet._id, active_holds: reference })
        .lean<WalletLean>();
      if (!updated) {
        await this.holdModel.updateOne(
          { _id: doc._id, status: HoldStatus.PENDING },
          { $set: { status: HoldStatus.REJECTED, reason: 'insufficient available balance' } },
        );
        return {
          held: false,
          wallet: await this.findWallet(userId),
          hold: doc,
          reason: 'insufficient',
        };
      }
    }
    const active = await this.holdModel.findOneAndUpdate(
      { _id: doc._id, status: HoldStatus.PENDING },
      { $set: { status: HoldStatus.ACTIVE } },
      { new: true },
    );
    return { held: true, wallet: updated, hold: active ?? doc };
  }

  /** The spend flow's first two steps: live sync, then the guarded hold. */
  async reserve(
    userId: string,
    reference: string,
    amountKobo: number,
    kind: HoldKind,
    plan: { takenKobo?: number; owedKobo?: number } = {},
  ): Promise<HoldResult> {
    await this.syncForSpend(userId);
    return this.hold(userId, reference, amountKobo, kind, plan);
  }

  /**
   * The payment definitely failed: held −= amount. The user has the money
   * back because it never left master; there is no refund credit. Once per
   * hold (release-once): only an ACTIVE hold can be released, and the
   * wallet step needs the reference still in `active_holds`.
   */
  async release(reference: string, reason: string): Promise<SettleResult> {
    let doc = await this.holdModel.findOneAndUpdate(
      { reference, status: HoldStatus.ACTIVE },
      { $set: { status: HoldStatus.RELEASING, reason } },
      { new: true },
    );
    if (!doc) {
      doc = await this.holdModel.findOne({ reference });
      if (doc?.status === HoldStatus.PENDING && (await this.resolvePending(doc, true))) {
        return this.release(reference, reason);
      }
      if (!doc || doc.status !== HoldStatus.RELEASING) {
        return {
          done: doc?.status === HoldStatus.RELEASED,
          wallet: doc ? await this.findWallet(doc.user_id) : null,
          hold: doc,
        };
      }
    }
    const amount = doc.amount_kobo;
    const updated = await this.walletModel
      .findOneAndUpdate(
        { _id: doc.wallet_id, active_holds: reference },
        [
          {
            $set: {
              held_kobo: plus('held_kobo', -amount),
              active_holds: pullFrom('active_holds', reference),
            },
          },
          RECOMPUTE,
        ],
        NO_TIMESTAMPS,
      )
      .lean<WalletLean>();
    const final = await this.holdModel.findOneAndUpdate(
      { _id: doc._id, status: HoldStatus.RELEASING },
      { $set: { status: HoldStatus.RELEASED, settled_at: new Date() } },
      { new: true },
    );
    if (updated) {
      this.logger.log(`Hold ${reference} released (${reason}): ${amount} kobo available again`);
    }
    return {
      done: true,
      wallet: updated ?? (await this.findWallet(doc.user_id)),
      hold: final ?? doc,
    };
  }

  /**
   * SafeHaven confirmed the money left. One atomic update: held −= the hold,
   * master −= what SafeHaven actually took (amount plus its charges; more
   * than held lowers available, possibly below zero, which is alerted),
   * owed += BridgePay's fee (it stays in the sub-account until swept),
   * master_version bumped (so a sync that read SafeHaven before this can't
   * overwrite it). Then a sync trues master up against SafeHaven. Once per
   * hold, like release.
   */
  async capture(
    reference: string,
    amounts: { takenKobo?: number; owedKobo?: number } = {},
    opts: { sync?: boolean } = {},
  ): Promise<SettleResult> {
    let doc = await this.holdModel.findOne({ reference, status: HoldStatus.ACTIVE });
    if (doc) {
      doc = await this.holdModel.findOneAndUpdate(
        { _id: doc._id, status: HoldStatus.ACTIVE },
        {
          $set: {
            status: HoldStatus.CAPTURING,
            captured_taken_kobo: amounts.takenKobo ?? doc.planned_taken_kobo,
            captured_owed_kobo: amounts.owedKobo ?? doc.planned_owed_kobo,
          },
        },
        { new: true },
      );
    }
    if (!doc) {
      doc = await this.holdModel.findOne({ reference });
      if (doc?.status === HoldStatus.PENDING && (await this.resolvePending(doc, true))) {
        return this.capture(reference, amounts, opts);
      }
      if (!doc || doc.status !== HoldStatus.CAPTURING) {
        return {
          done: doc?.status === HoldStatus.CAPTURED,
          wallet: doc ? await this.findWallet(doc.user_id) : null,
          hold: doc,
        };
      }
    }
    const taken = doc.captured_taken_kobo ?? doc.planned_taken_kobo;
    const owed = doc.captured_owed_kobo ?? doc.planned_owed_kobo;
    const updated = await this.walletModel
      .findOneAndUpdate(
        { _id: doc.wallet_id, active_holds: reference },
        [
          {
            $set: {
              held_kobo: plus('held_kobo', -doc.amount_kobo),
              master_balance: plus('master_balance', -taken),
              owed_kobo: plus('owed_kobo', owed),
              master_version: plus('master_version', 1),
              active_holds: pullFrom('active_holds', reference),
            },
          },
          RECOMPUTE,
        ],
        NO_TIMESTAMPS,
      )
      .lean<WalletLean>();
    const final = await this.holdModel.findOneAndUpdate(
      { _id: doc._id, status: HoldStatus.CAPTURING },
      { $set: { status: HoldStatus.CAPTURED, settled_at: new Date() } },
      { new: true },
    );
    if (updated) {
      this.logger.log(
        `Hold ${reference} captured: ${taken} kobo left SafeHaven, ${owed} kobo owed to BridgePay; available ${updated.balance}`,
      );
      this.alertIfNegative(updated, `capture ${reference}`);
    }
    let wallet = updated ?? (await this.findWallet(doc.user_id));
    if (opts.sync !== false && !this.mocked()) {
      const synced = await this.syncMaster(doc.user_id, { reason: `after capture ${reference}` });
      if (synced.wallet) wallet = synced.wallet;
    }
    return { done: true, wallet, hold: final ?? doc };
  }

  /** The hold record for a payment, if any. */
  findHold(reference: string) {
    return this.holdModel.findOne({ reference }).lean();
  }

  /**
   * A PENDING hold (hold() interrupted between its writes): ACTIVE if the
   * wallet took it, REJECTED if not. Young ones are left alone (hold() may
   * still be running) unless `force`.
   */
  private async resolvePending(
    doc: BalanceHoldDocument,
    force = false,
    now = new Date(),
  ): Promise<boolean> {
    const young = now.getTime() - doc.updated_at.getTime() < PENDING_STALE_MS;
    if (!force && young) return false;
    const wallet = await this.walletModel
      .findById(doc.wallet_id)
      .select('active_holds ledger_initialised_at')
      .lean();
    if (!wallet?.ledger_initialised_at) return false;
    const took = (wallet.active_holds ?? []).includes(doc.reference);
    if (!took && young) {
      return false; // hold() may still be about to write the wallet
    }
    const res = await this.holdModel.updateOne(
      { _id: doc._id, status: HoldStatus.PENDING },
      {
        $set: took
          ? { status: HoldStatus.ACTIVE }
          : { status: HoldStatus.REJECTED, reason: 'interrupted before the wallet was held' },
      },
    );
    return took && res.modifiedCount === 1;
  }

  // ─── 5. Owed money: sweeps ────────────────────────────────────────────────

  /**
   * A fee or penalty sweep COMPLETED: owed −= amount and master −= amount
   * in one update (the money left SafeHaven to BridgePay's revenue
   * account), once per sweep, then a sync.
   */
  async settleSweep(
    kind: 'fee' | 'penalty',
    sweepId: string,
  ): Promise<boolean> {
    const model: Model<ConsumerFeeSweepDocument | SavingsPenaltySweepDocument> =
      kind === 'fee'
        ? (this.feeSweepModel as never)
        : (this.penaltySweepModel as never);
    let sweep = await model.findById(sweepId).lean();
    if (!sweep || sweep.status !== FeeSweepStatus.COMPLETED || sweep.ledger_settled_at) {
      return false;
    }
    // A wallet filled in after the sweep completed already counts it.
    await this.ensureInitialised(sweep.user_id);
    sweep = await model.findById(sweepId).lean();
    if (!sweep || sweep.ledger_settled_at) return false;

    const amount = sweep.amount_kobo;
    const applied = await this.applyOnce(sweep.user_id, `${kind}-sweep:${sweepId}`, {
      masterDelta: -amount,
      owedDelta: -amount,
    });
    if (!applied.wallet) return false;
    await model.updateOne(
      { _id: sweepId, ledger_settled_at: null },
      { $set: { ledger_settled_at: new Date() } },
    );
    this.logger.log(
      `${kind === 'fee' ? 'Fee' : 'Penalty'} sweep ${sweep.reference} settled: ${amount} kobo off owed and master for user ${sweep.user_id}`,
    );
    if (!this.mocked()) {
      await this.syncMaster(sweep.user_id, { reason: `after ${kind} sweep ${sweep.reference}` });
    }
    return true;
  }

  /**
   * A nightly (or manual) fee collection COMPLETED: owed −= the total of its
   * lines and master −= the same (the money left SafeHaven for the revenue
   * account), once per collection, then one sync. Each line is flagged
   * settled, which is what expectedOwed subtracts. Safe to call again after
   * a crash: the marker stops a second deduction, the flags are then set.
   */
  async settleFeeCollection(
    userId: string,
    collectionId: string,
  ): Promise<boolean> {
    // A wallet filled in now counts completed lines as already taken.
    await this.ensureInitialised(userId);
    const lines = await this.feeSweepModel
      .find({
        collection_id: collectionId,
        status: FeeSweepStatus.COMPLETED,
        ledger_settled_at: null,
      })
      .select('_id amount_kobo')
      .lean();
    if (lines.length === 0) return true;
    const amount = lines.reduce((s, l) => s + l.amount_kobo, 0);
    const applied = await this.applyOnce(
      userId,
      `fee-collection:${collectionId}`,
      {
        masterDelta: -amount,
        owedDelta: -amount,
      },
    );
    if (!applied.wallet?.ledger_initialised_at) return false;
    await this.feeSweepModel.updateMany(
      { _id: { $in: lines.map((l) => l._id) }, ledger_settled_at: null },
      { $set: { ledger_settled_at: new Date() } },
    );
    this.logger.log(
      `Fee collection ${collectionId} settled: ${amount} kobo (${lines.length} fees) off owed and master for user ${userId}`,
    );
    if (!this.mocked()) {
      await this.syncMaster(userId, {
        reason: `after fee collection ${collectionId}`,
      });
    }
    return true;
  }

  /**
   * A completed payment was reversed. If its BridgePay fee (or bill
   * commission share) is still owed, i.e. not yet taken by a collection,
   * it is cancelled: owed −= fee, so it is the user's to spend again.
   * The transaction is marked `meta.fee_state: 'cancelled'` in one
   * conditional write, which a collection claiming the same fee
   * (`'collecting'`) can never also win. 'collected': the fee already
   * left (or is leaving) for revenue; it must be refunded by an admin.
   */
  async cancelOwedFee(
    tx: { _id: unknown; user_id: string; reference: string },
    feeKobo: number,
  ): Promise<'cancelled' | 'collected' | 'none'> {
    if (!(feeKobo > 0)) return 'none';
    // Swept per transfer before nightly collections (no fee_state): taken.
    const swept = await this.feeSweepModel.exists({
      source_reference: tx.reference,
    });
    if (swept) return 'collected';
    const won = await this.transactionModel.updateOne(
      { _id: tx._id, 'meta.fee_state': { $exists: false } },
      {
        $set: {
          'meta.fee_state': 'cancelled',
          'meta.fee_cancelled_at': new Date().toISOString(),
          'meta.fee_cancelled_kobo': feeKobo,
        },
      },
    );
    if (won.modifiedCount === 0) return 'collected';
    await this.ensureInitialised(tx.user_id);
    await this.applyOnce(tx.user_id, `fee-cancel:${tx.reference}`, {
      owedDelta: -feeKobo,
    });
    this.logger.log(
      `Owed fee of ${feeKobo} kobo on ${tx.reference} cancelled (reversed before collection) for user ${tx.user_id}`,
    );
    return 'cancelled';
  }

  // ─── 6. Savings legs ──────────────────────────────────────────────────────

  /**
   * Savings deposit, wallet leg: available → saved, guarded (available ≥
   * amount) and by the move's marker, so a replay never moves it twice.
   * A wallet not yet on this model takes the old $inc (see initialise).
   */
  async savingsIn(
    walletId: string,
    marker: string,
    amountKobo: number,
  ): Promise<WalletLean | null> {
    const updated = await this.walletModel
      .findOneAndUpdate(
        {
          _id: walletId,
          ledger_initialised_at: { $ne: null },
          pending_savings_moves: { $ne: marker },
          $expr: { $gte: [AVAILABLE_EXPR, amountKobo] },
        },
        [
          {
            $set: {
              saved_kobo: plus('saved_kobo', amountKobo),
              pending_savings_moves: pushTo('pending_savings_moves', marker),
            },
          },
          RECOMPUTE,
        ],
        NO_TIMESTAMPS,
      )
      .lean<WalletLean>();
    if (updated) return updated;
    return this.walletModel
      .findOneAndUpdate(
        {
          _id: walletId,
          ledger_initialised_at: null,
          balance: { $gte: amountKobo },
          pending_savings_moves: { $ne: marker },
        },
        { $inc: { balance: -amountKobo }, $push: { pending_savings_moves: marker } },
        { new: true },
      )
      .lean<WalletLean>();
  }

  /**
   * Savings withdrawal / maturity / close / break, wallet leg: saved −=
   * amount, and for a break owed += penalty (available rises by amount −
   * penalty). Guarded by the move's marker.
   */
  async savingsOut(
    walletId: string,
    marker: string,
    amountKobo: number,
    penaltyKobo = 0,
  ): Promise<WalletLean | null> {
    const updated = await this.walletModel
      .findOneAndUpdate(
        {
          _id: walletId,
          ledger_initialised_at: { $ne: null },
          pending_savings_moves: { $ne: marker },
        },
        [
          {
            $set: {
              saved_kobo: plus('saved_kobo', -amountKobo),
              owed_kobo: plus('owed_kobo', penaltyKobo),
              pending_savings_moves: pushTo('pending_savings_moves', marker),
            },
          },
          RECOMPUTE,
        ],
        NO_TIMESTAMPS,
      )
      .lean<WalletLean>();
    if (updated) return updated;
    return this.walletModel
      .findOneAndUpdate(
        { _id: walletId, ledger_initialised_at: null, pending_savings_moves: { $ne: marker } },
        {
          $inc: { balance: amountKobo - penaltyKobo },
          $push: { pending_savings_moves: marker },
        },
        { new: true },
      )
      .lean<WalletLean>();
  }

  // ─── 7. Incoming money ────────────────────────────────────────────────────

  /**
   * Money arrived in the user's sub-account (credit webhook booked, book
   * transfer received, commission paid). Real SafeHaven: master comes from
   * a sync, never from the claimed amount. Mocked: there is no SafeHaven
   * balance, so the known amount is added to master, once per reference.
   */
  async creditReceived(
    userId: string,
    reference: string,
    amountKobo: number,
    reason = 'credit',
  ): Promise<WalletLean | null> {
    if (this.mocked()) {
      await this.ensureInitialised(userId);
      return (await this.applyOnce(userId, `credit:${reference}`, { masterDelta: amountKobo }))
        .wallet;
    }
    return (await this.syncMaster(userId, { reason })).wallet;
  }

  /**
   * Money left the sub-account without a hold of ours (an outside debit,
   * e.g. a SafeHaven charge). Real SafeHaven: a sync. Mocked: the known
   * amount comes off master, once per reference.
   */
  async debitObserved(
    userId: string,
    reference: string,
    amountKobo: number,
    reason = 'outside debit',
  ): Promise<WalletLean | null> {
    if (this.mocked()) {
      await this.ensureInitialised(userId);
      return (await this.applyOnce(userId, `debit:${reference}`, { masterDelta: -amountKobo }))
        .wallet;
    }
    return (await this.syncMaster(userId, { reason })).wallet;
  }

  /**
   * One-off change to master/owed, applied once per marker (kept in
   * wallet.ledger_ops). master_version is bumped when master changes.
   */
  private async applyOnce(
    userId: string,
    marker: string,
    d: { masterDelta?: number; owedDelta?: number },
  ): Promise<{ applied: boolean; wallet: WalletLean | null }> {
    const masterDelta = d.masterDelta ?? 0;
    const owedDelta = d.owedDelta ?? 0;
    const set: Record<string, unknown> = { ledger_ops: pushOp(marker) };
    if (masterDelta !== 0) {
      set.master_balance = plus('master_balance', masterDelta);
      set.master_version = plus('master_version', 1);
    }
    if (owedDelta !== 0) {
      set.owed_kobo = owedDelta < 0 ? minusOwed(-owedDelta) : plus('owed_kobo', owedDelta);
    }
    const updated = await this.walletModel
      .findOneAndUpdate(
        {
          user_id: userId,
          currency_code: 'NGN',
          ledger_initialised_at: { $ne: null },
          ledger_ops: { $ne: marker },
        },
        [{ $set: set }, RECOMPUTE],
        NO_TIMESTAMPS,
      )
      .lean<WalletLean>();
    if (updated) {
      this.alertIfNegative(updated, marker);
      return { applied: true, wallet: updated };
    }
    return { applied: false, wallet: await this.findWallet(userId) };
  }

  // ─── Admin ────────────────────────────────────────────────────────────────

  /** POST /admin/users/:id/wallet/sync: a forced sync, and the components. */
  async forceSync(userId: string) {
    const result = await this.syncMaster(userId, { reason: 'admin' });
    if (!result.wallet) return null;
    const holds = await this.holdModel
      .find({ user_id: userId, status: { $in: [HoldStatus.ACTIVE, HoldStatus.PENDING, HoldStatus.RELEASING, HoldStatus.CAPTURING] } })
      .select('reference amount_kobo kind status created_at')
      .lean();
    return {
      ...this.toComponents(result.wallet),
      synced: result.ok,
      fetched_from_safehaven: result.fetched,
      mocked: this.mocked(),
      error: result.error ?? null,
      active_holds: holds,
    };
  }

  // ─── Scheduled ────────────────────────────────────────────────────────────

  /**
   * Finishes holds left between writes, and settles active holds whose
   * payment has settled without its capture/release (a crash after the
   * payment's own status flip).
   */
  @Cron(CronExpression.EVERY_MINUTE)
  async recoverHolds(now = new Date()): Promise<void> {
    if (this.recovering) return;
    this.recovering = true;
    try {
      const stale = await this.holdModel
        .find({
          status: { $in: [HoldStatus.PENDING, HoldStatus.RELEASING, HoldStatus.CAPTURING] },
          updated_at: { $lt: new Date(now.getTime() - PENDING_STALE_MS) },
        })
        .limit(200);
      for (const doc of stale) {
        try {
          if (doc.status === HoldStatus.PENDING) await this.resolvePending(doc, false, now);
          else if (doc.status === HoldStatus.RELEASING) await this.release(doc.reference, doc.reason ?? 'recovered');
          else await this.capture(doc.reference);
        } catch (err) {
          this.logger.error(`Recovering hold ${doc.reference} failed`, err);
        }
      }

      const active = await this.holdModel
        .find({
          status: HoldStatus.ACTIVE,
          updated_at: { $lt: new Date(now.getTime() - ACTIVE_RECOVER_AFTER_MS) },
        })
        .limit(200);
      for (const doc of active) {
        try {
          await this.settleFromPayment(doc);
        } catch (err) {
          this.logger.error(`Settling hold ${doc.reference} from its payment failed`, err);
        }
      }
    } finally {
      this.recovering = false;
    }
  }

  private async settleFromPayment(doc: BalanceHoldDocument): Promise<void> {
    const tx = await this.transactionModel
      .findOne({ reference: doc.reference })
      .select('status amount fee_kobo meta')
      .lean();
    if (!tx) return;
    const meta = (tx.meta ?? {}) as Record<string, unknown>;
    if (
      [TransactionStatus.FAILED, TransactionStatus.CANCELLED].includes(tx.status)
    ) {
      await this.release(doc.reference, `payment ${tx.status}`);
      return;
    }
    // A transfer still being finalised is captured by TransferSettlementService.
    if (tx.status === TransactionStatus.COMPLETED && meta.settlement !== 'open') {
      const charge =
        typeof meta.safehaven_charge_taken_kobo === 'number'
          ? meta.safehaven_charge_taken_kobo
          : null;
      await this.capture(
        doc.reference,
        doc.kind === HoldKind.TRANSFER && charge !== null
          ? { takenKobo: tx.amount + charge }
          : {},
      );
    }
  }

  /**
   * Keeps master close to SafeHaven for recently active users even without
   * webhooks: every 30 minutes, users with a transaction in the last 14
   * days, skipping any synced in the last 10 minutes, one read every 250 ms.
   * Off only when SafeHaven is mocked.
   */
  @Cron(CronExpression.EVERY_30_MINUTES)
  async syncActiveUsers(now = new Date()): Promise<number> {
    if (this.syncing || this.mocked()) return 0;
    this.syncing = true;
    let n = 0;
    try {
      const since = new Date(now.getTime() - ACTIVE_USER_DAYS * 24 * 60 * 60 * 1_000);
      const rows = await this.transactionModel.aggregate<{ _id: string }>([
        { $match: { created_at: { $gte: since } } },
        { $group: { _id: '$user_id' } },
        { $limit: CRON_SYNC_MAX_USERS },
      ]);
      for (const row of rows) {
        if (!row._id) continue;
        const r = await this.syncMaster(String(row._id), {
          minIntervalMs: CRON_SYNC_MIN_INTERVAL_MS,
          reason: 'cron',
        });
        if (r.fetched) {
          n++;
          await new Promise((res) => setTimeout(res, CRON_READ_GAP_MS));
        }
      }
    } catch (err) {
      this.logger.error('Background master sync failed', err);
    } finally {
      this.syncing = false;
    }
    return n;
  }

  // ─── Helpers ──────────────────────────────────────────────────────────────

  private async readSafeHaven(
    safehavenId: string,
  ): Promise<{ account: AccountRecord; masterKobo: number }> {
    const account = await this.safeHavenService.accounts().getAccount(safehavenId);
    const raw = account?.accountBalance;
    if (raw === undefined || raw === null || !Number.isFinite(Number(raw))) {
      // Never zero master on a missing figure.
      throw new Error('SafeHaven returned no accountBalance');
    }
    return { account, masterKobo: nairaToKobo(raw) };
  }

  private accountSnapshot(account: AccountRecord) {
    return {
      master_account_status: { $literal: account.status ?? null },
      master_can_debit: { $literal: account.canDebit ?? null },
      master_can_credit: { $literal: account.canCredit ?? null },
    };
  }

  private async safehavenIdFor(userId: string): Promise<string | null> {
    const account = await this.accountModel
      .findOne({ user_id: userId })
      .select('safehaven_id')
      .lean();
    return account?.safehaven_id ?? null;
  }

  /**
   * SafeHaven holds less than the user's savings + holds + owed: a real
   * problem for operations (MerchantOpsAlertsService emails it), never
   * hidden. The apps show 0.
   */
  private alertIfNegative(w: WalletLean, context: string): void {
    if (!w.ledger_initialised_at || w.balance >= 0) return;
    this.logger.error(
      `OPS ALERT: available below zero for user ${w.user_id} (${context}): SafeHaven holds ${w.master_balance} kobo, less than saved ${w.saved_kobo} + held ${w.held_kobo} + owed ${w.owed_kobo}; available ${w.balance}`,
    );
  }
}
