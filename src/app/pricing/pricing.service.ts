import {
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { ValidationException } from '@common/exceptions/validation.exception';
import { ErrorCodes } from '@common/exceptions/error-codes.enum';
import {
  DEFAULT_SCHEDULE,
  normaliseSchedule,
  validateSchedule,
  withLimits,
  type PricingSchedule,
} from './pricing-schedule';
import {
  PricingVersion,
  PricingVersionDocument,
  PricingVersionStatus,
  type PricingActor,
} from './schemas/pricing-version.schema';

/** The schedule in force, and which version it is (0 = code defaults). */
export interface PricingSnapshot {
  version: number;
  schedule: PricingSchedule;
}

/** How often each server re-reads approved versions (another may have approved one). */
const REFRESH_MS = 30 * 1_000;

/**
 * BridgePay's fee schedule, edited on the admin dashboard (Pricing page).
 *
 * - The first version is seeded from DEFAULT_SCHEDULE; after that the code
 *   defaults are never written over what admins approved.
 * - A change is proposed, then approved by a different Super Admin, and
 *   takes effect at a set time (now, or later). Approved versions are never
 *   edited, so a charge can always be traced to the prices it was made under.
 * - Fees are worked out from an in-memory copy (`current()`), refreshed every
 *   30 seconds and straight after an approval. It holds the upcoming
 *   versions too, so one scheduled for 09:00 applies at 09:00 exactly.
 * - If the database can't be read, the last good copy is kept (the code
 *   defaults before any was read): pricing never falls to zero.
 */
@Injectable()
export class PricingService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(PricingService.name);
  /** Approved versions, newest `effective_from` first. */
  private approved: {
    version: number;
    effectiveFrom: number;
    schedule: PricingSchedule;
  }[] = [];
  private timer: NodeJS.Timeout | null = null;

  constructor(
    @InjectModel(PricingVersion.name)
    private readonly versionModel: Model<PricingVersionDocument>,
  ) {}

  async onModuleInit(): Promise<void> {
    try {
      await this.seed();
      await this.refresh();
    } catch (err) {
      this.logger.error(
        'Could not load pricing; using the code defaults until it can be read',
        err,
      );
    }
    this.timer = setInterval(
      () => void this.refresh().catch(() => {}),
      REFRESH_MS,
    );
    this.timer.unref?.();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  /** The schedule in force now, for working out a fee. */
  current(now: number = Date.now()): PricingSnapshot {
    const live = this.approved.find((v) => v.effectiveFrom <= now);
    return live
      ? { version: live.version, schedule: live.schedule }
      : { version: 0, schedule: DEFAULT_SCHEDULE };
  }

  /** Re-reads the approved versions into memory. */
  async refresh(): Promise<void> {
    const docs = await this.versionModel
      .find({ status: PricingVersionStatus.APPROVED })
      .sort({ effective_from: -1, version: -1 })
      .limit(20)
      .lean();
    const loaded: typeof this.approved = [];
    for (const d of docs) {
      const schedule = withLimits(d.schedule) as PricingSchedule;
      const errors = validateSchedule(schedule);
      if (errors.length > 0) {
        // Validated before approval, so this means a hand-edited record.
        this.logger.error(
          `Pricing version ${d.version} is not valid and is ignored: ${errors.join(' ')}`,
        );
        continue;
      }
      loaded.push({
        version: d.version,
        effectiveFrom: (d.effective_from ?? new Date(0)).getTime(),
        schedule: normaliseSchedule(schedule),
      });
    }
    if (loaded.length > 0) this.approved = loaded;
  }

  /** Version 1, from the code defaults, when nothing was ever approved. */
  private async seed(): Promise<void> {
    if (
      await this.versionModel.exists({ status: PricingVersionStatus.APPROVED })
    )
      return;
    try {
      await this.versionModel.create({
        version: 1,
        status: PricingVersionStatus.APPROVED,
        schedule: DEFAULT_SCHEDULE,
        effective_from: new Date(0),
        note: 'Seeded from the pricing sheet (28 Nov 2026).',
        proposed_by: { id: 'system', email: null },
        decided_by: { id: 'system', email: null },
        decided_at: new Date(),
      });
      this.logger.log('Seeded pricing version 1 from the code defaults');
    } catch (err) {
      // Another server seeded it first.
      if ((err as { code?: number })?.code !== 11000) throw err;
    }
  }

  // ─── Admin ──────────────────────────────────────────────────────────────────

  /** What the Pricing page shows. */
  async overview() {
    const now = Date.now();
    const [docs, pending] = await Promise.all([
      this.versionModel.find({}).sort({ version: -1 }).limit(30).lean(),
      this.versionModel
        .findOne({ status: PricingVersionStatus.PENDING })
        .lean(),
    ]);
    const live = this.current(now);
    const scheduled = docs
      .filter(
        (d) =>
          d.status === PricingVersionStatus.APPROVED &&
          (d.effective_from?.getTime() ?? 0) > now,
      )
      .map((d) => this.view(d));
    return {
      current: {
        version: live.version,
        schedule: live.schedule,
        effective_from:
          docs.find((d) => d.version === live.version)?.effective_from ?? null,
      },
      scheduled,
      pending: pending ? this.view(pending) : null,
      history: docs.map((d) => this.view(d)),
      defaults: DEFAULT_SCHEDULE,
    };
  }

  async propose(
    actor: PricingActor,
    input: {
      schedule: unknown;
      effective_from?: string | null;
      note?: string | null;
    },
  ) {
    // A proposal that leaves the limits out keeps the ones in force.
    const proposed =
      input.schedule &&
      typeof input.schedule === 'object' &&
      (input.schedule as Partial<PricingSchedule>).transfer_limits === undefined
        ? {
            ...(input.schedule),
            transfer_limits: this.current().schedule.transfer_limits,
          }
        : input.schedule;
    const errors = validateSchedule(proposed);
    if (errors.length > 0) {
      throw new ValidationException(
        'This fee schedule is not valid.',
        { schedule: errors },
        ErrorCodes.VALIDATION_ERROR,
      );
    }
    if (
      await this.versionModel.exists({ status: PricingVersionStatus.PENDING })
    ) {
      throw new ConflictException(
        'A change is already waiting for approval. Approve, reject or withdraw it first.',
      );
    }
    const effective = input.effective_from
      ? new Date(input.effective_from)
      : null;
    if (effective && Number.isNaN(effective.getTime())) {
      throw new ValidationException(
        'The start date is not valid.',
        { effective_from: ['Use an ISO date and time.'] },
        ErrorCodes.VALIDATION_ERROR,
      );
    }
    const latest = await this.versionModel
      .findOne({})
      .sort({ version: -1 })
      .lean();
    const doc = await this.versionModel.create({
      version: (latest?.version ?? 0) + 1,
      status: PricingVersionStatus.PENDING,
      schedule: normaliseSchedule(proposed as PricingSchedule),
      effective_from: effective,
      note: input.note?.trim() || null,
      proposed_by: actor,
    });
    this.logger.log(
      `Pricing version ${doc.version} proposed by ${actor.email ?? actor.id}`,
    );
    return this.view(doc.toObject());
  }

  /** A second admin approves: it takes effect at its start time, or now. */
  async approve(actor: PricingActor, id: string) {
    const doc = await this.findVersion(id);
    if (doc.status !== PricingVersionStatus.PENDING) {
      throw new ConflictException(
        'Only a change waiting for approval can be approved.',
      );
    }
    if (doc.proposed_by?.id === actor.id) {
      throw new ForbiddenException(
        'A fee change needs a second person: someone else must approve it.',
      );
    }
    const errors = validateSchedule(withLimits(doc.schedule));
    if (errors.length > 0) {
      throw new ValidationException(
        'This fee schedule is not valid.',
        { schedule: errors },
        ErrorCodes.VALIDATION_ERROR,
      );
    }
    const now = new Date();
    const effectiveFrom =
      doc.effective_from && doc.effective_from > now ? doc.effective_from : now;
    const updated = await this.versionModel.findOneAndUpdate(
      { _id: doc._id, status: PricingVersionStatus.PENDING },
      {
        $set: {
          status: PricingVersionStatus.APPROVED,
          effective_from: effectiveFrom,
          decided_by: actor,
          decided_at: now,
        },
      },
      { new: true },
    );
    if (!updated)
      throw new ConflictException('This change was decided already.');
    await this.refresh();
    this.logger.warn(
      `Pricing version ${updated.version} approved by ${actor.email ?? actor.id}, in force from ${effectiveFrom.toISOString()}`,
    );
    return this.view(updated.toObject());
  }

  async reject(actor: PricingActor, id: string, reason: string) {
    const doc = await this.findVersion(id);
    const updated = await this.versionModel.findOneAndUpdate(
      { _id: doc._id, status: PricingVersionStatus.PENDING },
      {
        $set: {
          status: PricingVersionStatus.REJECTED,
          decided_by: actor,
          decided_at: new Date(),
          decision_reason: reason.trim(),
        },
      },
      { new: true },
    );
    if (!updated) {
      throw new ConflictException(
        'Only a change waiting for approval can be rejected.',
      );
    }
    return this.view(updated.toObject());
  }

  /**
   * Withdraws a change before it takes effect: a pending one (by whoever
   * proposed it, or a Super Admin), or an approved one not yet in force (a
   * Super Admin).
   */
  async cancel(actor: PricingActor & { isSuperAdmin: boolean }, id: string) {
    const doc = await this.findVersion(id);
    const now = new Date();
    const pending = doc.status === PricingVersionStatus.PENDING;
    const upcoming =
      doc.status === PricingVersionStatus.APPROVED &&
      (doc.effective_from?.getTime() ?? 0) > now.getTime();
    if (!pending && !upcoming) {
      throw new ConflictException(
        'Only a change that is not yet in force can be withdrawn.',
      );
    }
    if (upcoming && !actor.isSuperAdmin) {
      throw new ForbiddenException(
        'Only a Super Admin can withdraw an approved change.',
      );
    }
    if (pending && !actor.isSuperAdmin && doc.proposed_by?.id !== actor.id) {
      throw new ForbiddenException(
        'Only the person who proposed it, or a Super Admin, can withdraw it.',
      );
    }
    const updated = await this.versionModel.findOneAndUpdate(
      { _id: doc._id, status: doc.status },
      {
        $set: {
          status: PricingVersionStatus.CANCELLED,
          decided_by: { id: actor.id, email: actor.email },
          decided_at: now,
        },
      },
      { new: true },
    );
    if (!updated)
      throw new ConflictException('This change was decided already.');
    await this.refresh();
    return this.view(updated.toObject());
  }

  private async findVersion(id: string): Promise<PricingVersionDocument> {
    const doc = Types.ObjectId.isValid(id)
      ? await this.versionModel.findById(id)
      : null;
    if (!doc) throw new NotFoundException('Pricing version not found');
    return doc;
  }

  private view(d: PricingVersion & { _id: unknown }) {
    return {
      id: String(d._id),
      version: d.version,
      status: d.status,
      schedule: withLimits(d.schedule) as PricingSchedule,
      effective_from: d.effective_from,
      note: d.note,
      proposed_by: d.proposed_by,
      decided_by: d.decided_by,
      decided_at: d.decided_at,
      decision_reason: d.decision_reason,
      created_at: d.created_at,
    };
  }
}
