import { HttpStatus, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { FilterQuery, Model, Types } from 'mongoose';
import type { PaginateModel } from 'mongoose';
import { CustomException } from '@common/exceptions/custom.exception';
import { ValidationException } from '@common/exceptions/validation.exception';
import { ErrorCodes } from '@common/exceptions/error-codes.enum';
import { Wallet, WalletDocument } from '../../wallets/schemas/wallet.schema';
import {
  AutoSave,
  AutoSaveFrequency,
  EMPTY_AUTO_SAVE,
  OPEN_PLAN_STATUSES,
  SavingsPlan,
  SavingsPlanDocument,
  SavingsPlanStatus,
  SavingsPlanType,
} from '../schemas/savings-plan.schema';
import {
  SavingsMove,
  SavingsMoveDocument,
  SavingsMoveFailure,
  SavingsMoveInitiator,
  SavingsMoveKind,
  SavingsMoveStatus,
} from '../schemas/savings-move.schema';
import {
  AutoSaveDto,
  BreakSavingsPlanDto,
  CreateSavingsPlanDto,
  DeleteSavingsPlanDto,
  ListSavingsPlansDto,
  PageDto,
  SavingsAmountDto,
  UpdateSavingsPlanDto,
} from '../dtos/savings.dto';
import {
  AUTO_SAVE_HOUR_LAGOS,
  AUTO_SAVE_MAX_SKIPS,
  BREAK_MAX_BPS,
  EMERGENCY_BREAK_ENABLED,
  SAVINGS_TERMS_TEXT,
  LOCK_DAY_OPTIONS,
  MAX_LOCK_DAYS,
  MAX_OPEN_PLANS,
  MIN_KYC_TIER,
  MIN_LOCK_DAYS,
  MIN_MOVE_KOBO,
  earlyWithdrawalMaxKobo,
  lagosDaysBetween,
  lagosMidnightOf,
  lagosStartOfDay,
  nextAutoSaveRun,
} from '../savings-config';
import { SavingsAccessService } from './savings-access.service';
import { SavingsLedgerService } from './savings-ledger.service';
import { SavingsMovesService } from './savings-moves.service';
import { SavingsNotifier } from './savings-notifier.service';

type PlanLike = Pick<
  SavingsPlan,
  | 'name'
  | 'icon'
  | 'color'
  | 'type'
  | 'status'
  | 'balance_kobo'
  | 'target_kobo'
  | 'start_at'
  | 'maturity_at'
  | 'penalty_bps'
  | 'penalty_min_kobo'
  | 'terms_version'
  | 'auto_save'
  | 'pending_moves'
  | 'matured_at'
  | 'broken_at'
  | 'early_withdrawn_at'
  | 'early_withdrawn_kobo'
  | 'closed_at'
  | 'created_at'
> & { _id: Types.ObjectId | string };

/**
 * Savings plans ("Goals"): create, read, change, close, and the user's
 * money actions on them. Every balance change goes through
 * SavingsMovesService. Plan §4.3, §4.4.
 */
@Injectable()
export class SavingsPlansService {
  private readonly logger = new Logger(SavingsPlansService.name);

  constructor(
    @InjectModel(SavingsPlan.name)
    private readonly planModel: PaginateModel<SavingsPlanDocument>,
    @InjectModel(SavingsMove.name)
    private readonly moveModel: PaginateModel<SavingsMoveDocument>,
    @InjectModel(Wallet.name)
    private readonly walletModel: Model<WalletDocument>,
    private readonly access: SavingsAccessService,
    private readonly ledger: SavingsLedgerService,
    private readonly moves: SavingsMovesService,
    private readonly notifier: SavingsNotifier,
  ) {}

  // ─── Read ─────────────────────────────────────────────────────────────────

  /** GET /savings/config: the apps never hardcode these. */
  config() {
    const settings = this.access.settings();
    return {
      // Always on: the apps still read it, so it stays in the response.
      enabled: true,
      types: [
        { type: SavingsPlanType.FLEXIBLE, label: 'Flexible' },
        { type: SavingsPlanType.FIXED, label: 'Locked' },
      ],
      lock_day_options: LOCK_DAY_OPTIONS,
      min_lock_days: MIN_LOCK_DAYS,
      max_lock_days: MAX_LOCK_DAYS,
      // No early-break fee (savings earns no interest): one early
      // withdrawal of up to early_withdrawal_max_pct% instead.
      penalty_bps: 0,
      penalty_min_kobo: 0,
      early_withdrawal_max_pct: BREAK_MAX_BPS / 100,
      emergency_break: EMERGENCY_BREAK_ENABLED, // TEMPORARY emergency break
      min_move_kobo: MIN_MOVE_KOBO,
      max_open_plans: MAX_OPEN_PLANS,
      min_kyc_tier: MIN_KYC_TIER,
      auto_save: {
        frequencies: Object.values(AutoSaveFrequency),
        run_hour_lagos: AUTO_SAVE_HOUR_LAGOS,
        pause_after_skips: AUTO_SAVE_MAX_SKIPS,
      },
      terms: { version: settings.termsVersion, text: SAVINGS_TERMS_TEXT },
    };
  }

  /** GET /savings/summary. */
  async summary(userId: string) {
    const [wallet, saved] = await Promise.all([
      this.walletModel
        .findOne({ user_id: userId, currency_code: 'NGN' })
        .select('balance')
        .lean(),
      this.ledger.savedBreakdown(userId),
    ]);
    return {
      available_kobo: Math.max(0, wallet?.balance ?? 0),
      ...saved,
    };
  }

  async list(userId: string, query: ListSavingsPlansDto) {
    const filter: FilterQuery<SavingsPlanDocument> = { user_id: userId };
    const status = query.status ?? 'open';
    if (status === 'open') filter.status = { $in: OPEN_PLAN_STATUSES };
    else if (status !== 'all') filter.status = status;

    const result = await this.planModel.paginate(filter, {
      page: query.page ?? 1,
      limit: query.limit ?? 20,
      sort: { created_at: -1 },
      lean: true,
    });
    const now = new Date();
    return {
      ...result,
      docs: (result.docs as unknown as PlanLike[]).map((p) =>
        this.toView(p, now),
      ),
    };
  }

  async get(userId: string, planId: string) {
    const plan = await this.findOwned(userId, planId);
    return this.toView(plan, new Date());
  }

  async listMoves(userId: string, planId: string, query: PageDto) {
    await this.findOwned(userId, planId);
    const result = await this.moveModel.paginate(
      { user_id: userId, plan_id: planId },
      {
        page: query.page ?? 1,
        limit: query.limit ?? 20,
        sort: { created_at: -1 },
        lean: true,
      },
    );
    return {
      ...result,
      docs: (result.docs as unknown as SavingsMove[]).map((m) =>
        this.moveView(m),
      ),
    };
  }

  // ─── Create / change ──────────────────────────────────────────────────────

  async create(userId: string, dto: CreateSavingsPlanDto, idempotencyKey: string) {
    const existing = await this.planModel.findOne({
      user_id: userId,
      creation_idempotency_key: idempotencyKey,
    });
    if (existing) {
      // A retry: finish the first deposit if it was interrupted, then answer.
      const initial = dto.initial_amount_kobo
        ? await this.findMove(userId, `${idempotencyKey}:initial`)
        : null;
      if (initial) await this.moves.apply(initial);
      return {
        ...this.toView(await this.reload(existing), new Date()),
        initial_deposit: initial ? this.moveView(initial) : null,
      };
    }

    await this.access.assert(userId, { pin: dto.pin, moneyIn: true });

    const open = await this.planModel.countDocuments({
      user_id: userId,
      status: { $in: OPEN_PLAN_STATUSES },
    });
    if (open >= MAX_OPEN_PLANS) {
      throw new CustomException(
        `You can have up to ${MAX_OPEN_PLANS} goals at a time.`,
        HttpStatus.BAD_REQUEST,
        ErrorCodes.SAVINGS_PLAN_LIMIT,
      );
    }

    const now = new Date();
    const settings = this.access.settings();
    const maturityAt =
      dto.type === SavingsPlanType.FIXED ? this.maturityFrom(dto, now) : null;
    if (dto.type === SavingsPlanType.FLEXIBLE) {
      if (dto.lock_days !== undefined || dto.maturity_date !== undefined) {
        throw new ValidationException('A Flexible goal has no lock.', {
          lock_days: ['Only Locked goals have a length.'],
        });
      }
    } else {
      if (dto.accept_terms !== true) {
        throw new ValidationException('Accept the terms to lock a goal.', {
          accept_terms: ['You must accept the savings terms.'],
        });
      }
      if (dto.terms_version !== settings.termsVersion) {
        throw new ValidationException('The savings terms have changed.', {
          terms_version: [
            `Review and accept the current terms (version ${settings.termsVersion}).`,
          ],
        });
      }
    }

    if (dto.initial_amount_kobo !== undefined) {
      this.assertMinimum(dto.initial_amount_kobo, 'initial_amount_kobo');
      // A friendly early answer; the guarded debit is what decides.
      await this.assertWalletCovers(userId, dto.initial_amount_kobo);
    }
    const autoSave = dto.auto_save?.enabled
      ? this.autoSaveFrom(dto.auto_save, now)
      : { ...EMPTY_AUTO_SAVE };

    let plan: SavingsPlanDocument;
    try {
      plan = await this.planModel.create({
        user_id: userId,
        name: dto.name.trim(),
        icon: dto.icon ?? null,
        color: dto.color ?? null,
        type: dto.type,
        balance_kobo: 0,
        target_kobo: dto.target_kobo,
        status: SavingsPlanStatus.ACTIVE,
        // Open decision (SAVINGS_TODO Pre-work): the lock counts from creation.
        start_at: now,
        maturity_at: maturityAt,
        // No early-break fee on new goals (DEFAULT_PENALTY_BPS).
        penalty_bps: null,
        penalty_min_kobo: null,
        terms_version:
          dto.type === SavingsPlanType.FIXED ? settings.termsVersion : null,
        terms_accepted_at: dto.type === SavingsPlanType.FIXED ? now : null,
        auto_save: autoSave,
        pending_moves: [],
        creation_idempotency_key: idempotencyKey,
      });
    } catch (err) {
      const winner = await this.planModel.findOne({
        user_id: userId,
        creation_idempotency_key: idempotencyKey,
      });
      if (!winner) throw err;
      return this.toView(winner, new Date());
    }

    let initial: SavingsMoveDocument | null = null;
    if (dto.initial_amount_kobo) {
      initial = await this.moves.start({
        userId,
        plan,
        kind: SavingsMoveKind.DEPOSIT,
        amountKobo: dto.initial_amount_kobo,
        idempotencyKey: `${idempotencyKey}:initial`,
        initiatedBy: SavingsMoveInitiator.USER,
      });
    }

    this.logger.log(
      `Savings plan ${plan._id.toString()} (${plan.type}) created for user ${userId}`,
    );
    await this.notifier.notify(
      userId,
      plan._id.toString(),
      'Goal created',
      initial?.status === SavingsMoveStatus.COMPLETED
        ? `Your ${plan.name} goal is set up with ${this.notifier.naira(initial.amount_kobo)}.`
        : `Your ${plan.name} goal is set up.`,
    );
    return {
      ...this.toView(await this.reload(plan), new Date()),
      initial_deposit: initial ? this.moveView(initial) : null,
    };
  }

  async update(userId: string, planId: string, dto: UpdateSavingsPlanDto) {
    const plan = await this.findOwned(userId, planId);
    if (!OPEN_PLAN_STATUSES.includes(plan.status)) {
      throw this.notOpen(plan);
    }
    const set: Record<string, unknown> = {};
    if (dto.name !== undefined) set.name = dto.name.trim();
    if (dto.target_kobo !== undefined) set.target_kobo = dto.target_kobo;
    if (dto.icon !== undefined) set.icon = dto.icon;
    if (dto.color !== undefined) set.color = dto.color;

    if (dto.auto_save?.enabled) {
      // Turning auto-save on or changing it needs the PIN (D7): the crons
      // then run on this consent.
      if (!dto.pin) {
        throw new CustomException(
          'Enter your transaction PIN to set up auto-save.',
          HttpStatus.BAD_REQUEST,
          ErrorCodes.PIN_REQUIRED,
        );
      }
      await this.access.assert(userId, { pin: dto.pin, moneyIn: true });
      if (plan.status !== SavingsPlanStatus.ACTIVE || this.isDue(plan, new Date())) {
        throw this.notOpen(plan);
      }
      const autoSave = this.autoSaveFrom(dto.auto_save, new Date());
      autoSave.last_run_at = plan.auto_save?.last_run_at ?? null;
      set.auto_save = autoSave;
    } else {
      await this.access.assert(userId);
      // Turning it off never needs a PIN.
      if (dto.auto_save && !dto.auto_save.enabled) {
        set['auto_save.enabled'] = false;
      }
    }

    if (Object.keys(set).length > 0) {
      await this.planModel.updateOne({ _id: plan._id, user_id: userId }, { $set: set });
    }
    return this.toView(await this.reload(plan), new Date());
  }

  // ─── Money in / out ───────────────────────────────────────────────────────

  async deposit(
    userId: string,
    planId: string,
    dto: SavingsAmountDto,
    idempotencyKey: string,
  ) {
    await this.access.assert(userId, { pin: dto.pin, moneyIn: true });
    const replay = await this.replay(userId, planId, idempotencyKey);
    if (replay) return replay;

    const plan = await this.findOwned(userId, planId);
    if (plan.status !== SavingsPlanStatus.ACTIVE || this.isDue(plan, new Date())) {
      throw this.notOpen(plan);
    }
    this.assertMinimum(dto.amount_kobo, 'amount_kobo');
    await this.assertWalletCovers(userId, dto.amount_kobo);

    const move = await this.moves.start({
      userId,
      plan,
      kind: SavingsMoveKind.DEPOSIT,
      amountKobo: dto.amount_kobo,
      idempotencyKey,
      initiatedBy: SavingsMoveInitiator.USER,
    });
    await this.throwIfFailed(userId, plan, move);
    await this.notifier.notify(
      userId,
      planId,
      'Money saved',
      `${this.notifier.naira(move.amount_kobo)} moved to your ${plan.name} goal.`,
    );
    return this.moveResult(userId, move);
  }

  async withdraw(
    userId: string,
    planId: string,
    dto: SavingsAmountDto,
    idempotencyKey: string,
  ) {
    await this.access.assert(userId, { pin: dto.pin });
    const replay = await this.replay(userId, planId, idempotencyKey);
    if (replay) return replay;

    let plan = await this.findOwned(userId, planId);
    plan = await this.matureIfDue(plan);
    this.assertWithdrawable(plan);
    if (dto.amount_kobo > plan.balance_kobo) {
      throw new CustomException(
        `Your ${plan.name} goal has ${this.notifier.naira(plan.balance_kobo)}.`,
        HttpStatus.BAD_REQUEST,
        ErrorCodes.INSUFFICIENT_FUNDS,
        { plan_balance_kobo: plan.balance_kobo },
      );
    }
    // Less than the minimum is fine when it empties the goal.
    if (dto.amount_kobo !== plan.balance_kobo) {
      this.assertMinimum(dto.amount_kobo, 'amount_kobo');
    }

    const move = await this.moves.start({
      userId,
      plan,
      kind: SavingsMoveKind.WITHDRAWAL,
      amountKobo: dto.amount_kobo,
      idempotencyKey,
      initiatedBy: SavingsMoveInitiator.USER,
    });
    await this.throwIfFailed(userId, plan, move);
    return this.moveResult(userId, move);
  }

  /**
   * GET break-quote: a Locked goal's early-withdrawal limits right now. One
   * early withdrawal per goal, any amount from min_kobo to max_kobo (50% of
   * the balance), no fee. Nothing is stored: the limit is checked again,
   * atomically, when the withdrawal is applied.
   */
  async breakQuote(userId: string, planId: string) {
    await this.access.assert(userId);
    let plan = await this.findOwned(userId, planId);
    plan = await this.matureIfDue(plan);
    this.assertBreakable(plan);
    const maxKobo = earlyWithdrawalMaxKobo(plan.balance_kobo);
    return {
      balance_kobo: plan.balance_kobo,
      min_kobo: MIN_MOVE_KOBO,
      max_kobo: maxKobo,
      max_pct: BREAK_MAX_BPS / 100,
      emergency_break: EMERGENCY_BREAK_ENABLED, // TEMPORARY emergency break
      penalty_kobo: 0,
      stays_locked_kobo: plan.balance_kobo - maxKobo,
      maturity_at: plan.maturity_at,
    };
  }

  async breakPlan(
    userId: string,
    planId: string,
    dto: BreakSavingsPlanDto,
    idempotencyKey: string,
  ) {
    await this.access.assert(userId, { pin: dto.pin });
    const replay = await this.replay(userId, planId, idempotencyKey);
    if (replay) return replay;

    let plan = await this.findOwned(userId, planId);
    plan = await this.matureIfDue(plan);
    this.assertBreakable(plan);
    const maxKobo = earlyWithdrawalMaxKobo(plan.balance_kobo);
    if (dto.amount_kobo > maxKobo) {
      throw new CustomException(
        `You can take out up to ${this.notifier.naira(maxKobo)} (${BREAK_MAX_BPS / 100}% of this goal) before it matures.`,
        HttpStatus.BAD_REQUEST,
        ErrorCodes.INVALID_TRANSACTION,
        { max_kobo: maxKobo },
      );
    }

    const move = await this.moves.start({
      userId,
      plan,
      kind: SavingsMoveKind.BREAK,
      amountKobo: dto.amount_kobo,
      penaltyKobo: 0,
      idempotencyKey,
      initiatedBy: SavingsMoveInitiator.USER,
    });
    await this.throwIfFailed(userId, plan, move);
    const left = await this.reload(plan);
    await this.notifier.notify(
      userId,
      planId,
      'Early withdrawal',
      left.balance_kobo <= 0
        ? `${this.notifier.naira(move.amount_kobo)} from your ${plan.name} goal is back in your available balance.`
        : `${this.notifier.naira(move.amount_kobo)} from your ${plan.name} goal is back in your available balance. The remaining ${this.notifier.naira(left.balance_kobo)} stays locked until ${plan.maturity_at ? this.lagosLabel(new Date(plan.maturity_at)) : 'it matures'}.`,
    );
    return this.moveResult(userId, move);
  }

  /**
   * DELETE: close an empty goal, or (withdraw_remaining) move what is left
   * to the wallet and close it. A Locked goal with money before maturity
   * can't be deleted (D11). A closed goal keeps its history.
   */
  async close(userId: string, planId: string, dto: DeleteSavingsPlanDto) {
    await this.access.assert(userId, { pin: dto.pin });
    let plan = await this.findOwned(userId, planId);
    if (plan.status === SavingsPlanStatus.CLOSED) {
      return { ...this.toView(plan, new Date()), withdrawal: null };
    }
    plan = await this.matureIfDue(plan);

    let withdrawal: SavingsMoveDocument | null = null;
    if (plan.balance_kobo > 0) {
      if (plan.type === SavingsPlanType.FIXED && plan.status === SavingsPlanStatus.ACTIVE) {
        throw this.locked(plan);
      }
      if (!dto.withdraw_remaining) {
        throw new CustomException(
          `Your ${plan.name} goal still has ${this.notifier.naira(plan.balance_kobo)}. Withdraw it first, or choose "Withdraw all & delete".`,
          HttpStatus.BAD_REQUEST,
          ErrorCodes.SAVINGS_PLAN_NOT_EMPTY,
          { plan_balance_kobo: plan.balance_kobo },
        );
      }
      this.assertWithdrawable(plan);
      withdrawal = await this.moves.start({
        userId,
        plan,
        kind: SavingsMoveKind.WITHDRAWAL,
        amountKobo: plan.balance_kobo,
        // One close per goal and balance: a retry finds the same move.
        idempotencyKey: `close:${plan._id.toString()}:${plan.balance_kobo}`,
        initiatedBy: SavingsMoveInitiator.USER,
        closePlan: true,
      });
      await this.throwIfFailed(userId, plan, withdrawal);
    }

    const closed =
      (await this.moves.closeIfEmpty(plan._id.toString(), userId)) ||
      (await this.reload(plan)).status === SavingsPlanStatus.CLOSED;
    if (!closed) {
      throw new CustomException(
        'Money is moving in this goal right now. Try again in a moment.',
        HttpStatus.CONFLICT,
        ErrorCodes.RESOURCE_CONFLICT,
      );
    }
    return {
      ...this.toView(await this.reload(plan), new Date()),
      withdrawal: withdrawal ? this.moveView(withdrawal) : null,
    };
  }

  // ─── Maturity (shared with the maturity job) ──────────────────────────────

  /** A Locked goal past its maturity date becomes MATURED (once). */
  async matureIfDue(plan: SavingsPlanDocument): Promise<SavingsPlanDocument> {
    if (!this.isDue(plan, new Date())) return plan;
    await this.planModel.updateOne(
      {
        _id: plan._id,
        type: SavingsPlanType.FIXED,
        status: SavingsPlanStatus.ACTIVE,
        maturity_at: { $lte: new Date() },
      },
      {
        $set: {
          status: SavingsPlanStatus.MATURED,
          matured_at: new Date(),
          'auto_save.enabled': false,
          break_quote: null,
        },
      },
    );
    return this.reload(plan);
  }

  // ─── Helpers ──────────────────────────────────────────────────────────────

  private isDue(plan: PlanLike, now: Date): boolean {
    return (
      plan.type === SavingsPlanType.FIXED &&
      plan.status === SavingsPlanStatus.ACTIVE &&
      !!plan.maturity_at &&
      new Date(plan.maturity_at).getTime() <= now.getTime()
    );
  }

  private maturityFrom(dto: CreateSavingsPlanDto, now: Date): Date {
    const hasDays = dto.lock_days !== undefined;
    const hasDate = dto.maturity_date !== undefined;
    if (hasDays === hasDate) {
      throw new ValidationException('Choose how long to lock this goal.', {
        lock_days: ['Give either lock_days or maturity_date.'],
      });
    }
    if (hasDays) {
      if (!LOCK_DAY_OPTIONS.includes(dto.lock_days!)) {
        throw new ValidationException('Choose one of the lock lengths.', {
          lock_days: [`One of ${LOCK_DAY_OPTIONS.join(', ')} days.`],
        });
      }
      return lagosStartOfDay(now, dto.lock_days);
    }
    const date = lagosMidnightOf(dto.maturity_date!);
    const days = date ? lagosDaysBetween(now, date) : NaN;
    if (!date || !(days >= MIN_LOCK_DAYS && days <= MAX_LOCK_DAYS)) {
      throw new ValidationException('Choose a valid maturity date.', {
        maturity_date: [
          `Between ${MIN_LOCK_DAYS} and ${MAX_LOCK_DAYS} days from today.`,
        ],
      });
    }
    return date;
  }

  private autoSaveFrom(dto: AutoSaveDto, now: Date): AutoSave {
    const frequency = dto.frequency!;
    this.assertMinimum(dto.amount_kobo ?? 0, 'auto_save.amount_kobo');
    let day: number | null = null;
    if (frequency === AutoSaveFrequency.WEEKLY) {
      day = dto.day ?? 1;
      if (day < 0 || day > 6) {
        throw new ValidationException('Choose a day of the week.', {
          'auto_save.day': ['0 (Sunday) to 6 (Saturday).'],
        });
      }
    } else if (frequency === AutoSaveFrequency.MONTHLY) {
      day = dto.day ?? 1;
      if (day < 1 || day > 28) {
        throw new ValidationException('Choose a day of the month.', {
          'auto_save.day': ['1 to 28.'],
        });
      }
    }
    return {
      enabled: true,
      amount_kobo: dto.amount_kobo!,
      frequency,
      day,
      next_run_at: nextAutoSaveRun(frequency, day, now),
      last_run_at: null,
      skipped_in_a_row: 0,
      consented_at: now,
    };
  }

  private assertMinimum(amountKobo: number, field: string): void {
    if (amountKobo < MIN_MOVE_KOBO) {
      throw new CustomException(
        `The minimum is ${this.notifier.naira(MIN_MOVE_KOBO)}.`,
        HttpStatus.BAD_REQUEST,
        ErrorCodes.SAVINGS_MIN_AMOUNT,
        { field, min_kobo: MIN_MOVE_KOBO },
      );
    }
  }

  private async assertWalletCovers(userId: string, amountKobo: number) {
    const wallet = await this.walletModel
      .findOne({ user_id: userId, currency_code: 'NGN' })
      .select('balance')
      .lean();
    if (!wallet) throw new NotFoundException('Wallet not found');
    if (wallet.balance < amountKobo) {
      throw await this.ledger.insufficientFunds(userId, amountKobo);
    }
  }

  private assertWithdrawable(plan: SavingsPlanDocument): void {
    if (plan.type === SavingsPlanType.FIXED && plan.status === SavingsPlanStatus.ACTIVE) {
      throw this.locked(plan);
    }
    const ok =
      (plan.type === SavingsPlanType.FLEXIBLE && plan.status === SavingsPlanStatus.ACTIVE) ||
      plan.status === SavingsPlanStatus.MATURED;
    if (!ok) throw this.notOpen(plan);
  }

  private assertBreakable(plan: SavingsPlanDocument): void {
    if (plan.type !== SavingsPlanType.FIXED || plan.status !== SavingsPlanStatus.ACTIVE) {
      throw new CustomException(
        plan.status === SavingsPlanStatus.MATURED
          ? 'This goal has matured; withdraw it instead, at no cost.'
          : 'Only an active Locked goal allows an early withdrawal.',
        HttpStatus.BAD_REQUEST,
        ErrorCodes.INVALID_TRANSACTION,
      );
    }
    // TEMPORARY emergency break: the once-only rule is off while it is enabled.
    if (plan.early_withdrawn_at && !EMERGENCY_BREAK_ENABLED) {
      throw new CustomException(
        `You have already made the one early withdrawal this goal allows. The rest stays locked until ${plan.maturity_at ? this.lagosLabel(new Date(plan.maturity_at)) : 'it matures'}.`,
        HttpStatus.BAD_REQUEST,
        ErrorCodes.SAVINGS_LOCKED,
        { maturity_at: plan.maturity_at ? new Date(plan.maturity_at).toISOString() : null },
      );
    }
    if (earlyWithdrawalMaxKobo(plan.balance_kobo) < MIN_MOVE_KOBO) {
      throw new CustomException(
        `There isn't enough in this goal to take anything out early: up to ${BREAK_MAX_BPS / 100}% can come out, and the minimum is ${this.notifier.naira(MIN_MOVE_KOBO)}.`,
        HttpStatus.BAD_REQUEST,
        ErrorCodes.INVALID_TRANSACTION,
      );
    }
  }

  private locked(plan: PlanLike): CustomException {
    const until = plan.maturity_at ? new Date(plan.maturity_at) : null;
    return new CustomException(
      until
        ? `Your ${plan.name} goal is locked until ${this.lagosLabel(until)}. You can make one early withdrawal of up to ${BREAK_MAX_BPS / 100}%.`
        : `Your ${plan.name} goal is locked.`,
      HttpStatus.BAD_REQUEST,
      ErrorCodes.SAVINGS_LOCKED,
      { maturity_at: until?.toISOString() ?? null },
    );
  }

  private notOpen(plan: PlanLike): CustomException {
    const reason =
      plan.status === SavingsPlanStatus.MATURED || this.isDue(plan, new Date())
        ? 'This goal has matured and no longer takes deposits.'
        : `This goal is ${plan.status.toLowerCase()}.`;
    return new CustomException(reason, HttpStatus.BAD_REQUEST, ErrorCodes.INVALID_TRANSACTION);
  }

  private async throwIfFailed(
    userId: string,
    plan: PlanLike,
    move: SavingsMoveDocument,
  ): Promise<void> {
    if (move.status !== SavingsMoveStatus.FAILED) return;
    switch (move.failure_reason) {
      case SavingsMoveFailure.INSUFFICIENT_WALLET:
        throw await this.ledger.insufficientFunds(userId, move.amount_kobo);
      case SavingsMoveFailure.INSUFFICIENT_PLAN:
        throw new CustomException(
          `Your ${plan.name} goal doesn't have enough for this.`,
          HttpStatus.BAD_REQUEST,
          ErrorCodes.INSUFFICIENT_FUNDS,
        );
      case SavingsMoveFailure.EARLY_WITHDRAWAL_NOT_ALLOWED: {
        const now = await this.reload(plan as SavingsPlanDocument);
        const used = !!now.early_withdrawn_at && !EMERGENCY_BREAK_ENABLED;
        throw new CustomException(
          used
            ? 'You have already made the one early withdrawal this goal allows.'
            : `You can take out up to ${this.notifier.naira(earlyWithdrawalMaxKobo(now.balance_kobo))} from this goal right now.`,
          HttpStatus.BAD_REQUEST,
          ErrorCodes.INVALID_TRANSACTION,
          { max_kobo: used ? 0 : earlyWithdrawalMaxKobo(now.balance_kobo) },
        );
      }
      case SavingsMoveFailure.BALANCE_CHANGED:
        throw new CustomException(
          'The goal balance changed while this was processing. Please try again.',
          HttpStatus.CONFLICT,
          ErrorCodes.RESOURCE_CONFLICT,
        );
      default:
        throw this.notOpen(await this.reload(plan as SavingsPlanDocument));
    }
  }

  /** A retry with the same key: finish and answer the original move. */
  private async replay(userId: string, planId: string, key: string) {
    const move = await this.findMove(userId, key);
    if (!move) return null;
    if (move.plan_id !== planId) {
      throw new CustomException(
        'This idempotency key was already used for another goal.',
        HttpStatus.CONFLICT,
        ErrorCodes.IDEMPOTENCY_KEY_REUSED,
      );
    }
    await this.moves.apply(move);
    if (move.status === SavingsMoveStatus.FAILED) {
      const plan = await this.findOwned(userId, planId);
      await this.throwIfFailed(userId, plan, move);
    }
    return this.moveResult(userId, move);
  }

  private findMove(userId: string, key: string) {
    return this.moveModel.findOne({ user_id: userId, idempotency_key: key });
  }

  private async moveResult(userId: string, move: SavingsMoveDocument) {
    const [wallet, plan] = await Promise.all([
      this.walletModel
        .findOne({ user_id: userId, currency_code: 'NGN' })
        .select('balance')
        .lean(),
      this.planModel.findById(move.plan_id).lean(),
    ]);
    return {
      move: this.moveView(move),
      plan: plan ? this.toView(plan as unknown as PlanLike, new Date()) : null,
      available_kobo: Math.max(0, wallet?.balance ?? 0),
    };
  }

  async findOwned(userId: string, planId: string): Promise<SavingsPlanDocument> {
    const plan = Types.ObjectId.isValid(planId)
      ? await this.planModel.findOne({ _id: planId, user_id: userId })
      : null;
    if (!plan) throw new NotFoundException('Goal not found');
    return plan;
  }

  private async reload(plan: SavingsPlanDocument): Promise<SavingsPlanDocument> {
    return (await this.planModel.findById(plan._id)) ?? plan;
  }

  private lagosLabel(at: Date): string {
    return at.toLocaleDateString('en-NG', {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
      timeZone: 'Africa/Lagos',
    });
  }

  toView(plan: PlanLike, now: Date) {
    const isFixed = plan.type === SavingsPlanType.FIXED;
    const due = this.isDue(plan, now);
    const status = due ? SavingsPlanStatus.MATURED : plan.status;
    const locked = isFixed && status === SavingsPlanStatus.ACTIVE;
    const open = OPEN_PLAN_STATUSES.includes(status);
    const autoSave = plan.auto_save ?? EMPTY_AUTO_SAVE;
    return {
      id: plan._id.toString(),
      name: plan.name,
      icon: plan.icon,
      color: plan.color,
      type: plan.type,
      type_label: isFixed ? 'Locked' : 'Flexible',
      status,
      balance_kobo: plan.balance_kobo,
      target_kobo: plan.target_kobo,
      progress_pct: plan.target_kobo
        ? Math.min(100, Math.floor((plan.balance_kobo * 100) / plan.target_kobo))
        : null,
      start_at: plan.start_at,
      maturity_at: plan.maturity_at,
      days_left:
        locked && plan.maturity_at
          ? Math.max(0, lagosDaysBetween(now, new Date(plan.maturity_at)))
          : null,
      is_locked: locked,
      penalty_bps: plan.penalty_bps,
      terms_version: plan.terms_version,
      auto_save: {
        enabled: autoSave.enabled && status === SavingsPlanStatus.ACTIVE,
        amount_kobo: autoSave.amount_kobo,
        frequency: autoSave.frequency,
        day: autoSave.day,
        next_run_at: autoSave.enabled ? autoSave.next_run_at : null,
        last_run_at: autoSave.last_run_at,
        skipped_in_a_row: autoSave.skipped_in_a_row,
      },
      actions: {
        can_deposit: status === SavingsPlanStatus.ACTIVE,
        can_withdraw: open && !locked && plan.balance_kobo > 0,
        // The one early withdrawal (up to 50%, no fee).
        can_break:
          locked &&
          (!plan.early_withdrawn_at || EMERGENCY_BREAK_ENABLED) &&
          earlyWithdrawalMaxKobo(plan.balance_kobo) >= MIN_MOVE_KOBO,
        can_delete:
          status !== SavingsPlanStatus.CLOSED &&
          (plan.balance_kobo === 0 || !locked),
      },
      move_in_flight: (plan.pending_moves ?? []).length > 0,
      matured_at: plan.matured_at,
      broken_at: plan.broken_at,
      early_withdrawal: {
        used: !!plan.early_withdrawn_at,
        at: plan.early_withdrawn_at ?? null,
        amount_kobo: plan.early_withdrawn_kobo ?? null,
        max_kobo:
          locked && (!plan.early_withdrawn_at || EMERGENCY_BREAK_ENABLED)
            ? earlyWithdrawalMaxKobo(plan.balance_kobo)
            : 0,
      },
      closed_at: plan.closed_at,
      created_at: plan.created_at,
    };
  }

  moveView(m: Pick<
    SavingsMove,
    | 'reference'
    | 'kind'
    | 'amount_kobo'
    | 'penalty_kobo'
    | 'status'
    | 'failure_reason'
    | 'initiated_by'
    | 'plan_id'
    | 'created_at'
    | 'completed_at'
  > & { _id?: Types.ObjectId | string }) {
    const into =
      m.kind === SavingsMoveKind.DEPOSIT || m.kind === SavingsMoveKind.AUTO_SAVE;
    return {
      id: m._id?.toString(),
      reference: m.reference,
      plan_id: m.plan_id,
      kind: m.kind,
      direction: into ? 'in' : 'out',
      amount_kobo: m.amount_kobo,
      penalty_kobo: m.penalty_kobo ?? 0,
      wallet_change_kobo: into
        ? -m.amount_kobo
        : m.amount_kobo - (m.penalty_kobo ?? 0),
      status: m.status,
      failure_reason: m.failure_reason,
      initiated_by: m.initiated_by,
      created_at: m.created_at,
      completed_at: m.completed_at,
    };
  }
}
